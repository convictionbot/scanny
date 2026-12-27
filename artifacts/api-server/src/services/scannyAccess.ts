import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { accessEvents as events, scanRequests as requests, providerStarts, userWalletLinksTable as links } from "@workspace/db/schema";
import { platformIdentity } from "./callerWalletEvidence";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Account = { sender: string } | { verifiedWallet: string };
type Change = { actor: string; reason: string; banned: boolean };

async function subjects(tx: Tx, account: Account) {
  const identity = "sender" in account ? platformIdentity(account.sender) : null;
  if ("sender" in account && !identity) throw new AccessError("Use your own Discord or Telegram account.");
  const wallet = "verifiedWallet" in account ? account.verifiedWallet :
    tx.select({ wallet: links.walletAddress }).from(links)
      .where(and(eq(links.provider, identity!.provider), eq(links.providerUserId, identity!.id)));
  const rows = await tx.select({ provider: links.provider, id: links.providerUserId })
    .from(links).where(and(eq(links.walletAddress, wallet), inArray(links.provider, ["discord", "telegram"])));
  const ids = new Set("sender" in account ? [account.sender] : []);
  for (const row of rows) ids.add(row.provider === "telegram" ? "telegram:" + row.id : row.id);
  return [...ids].sort();
}

// Serialize linked identities across replicas. Release before network I/O.
async function lock(tx: Tx, ids: string[]) {
  for (const key of ids) {
    await tx.execute(sql`select pg_advisory_xact_lock(58317, hashtext(${key}))`);
  }
}

async function latest(tx: Tx, ids: string[]) {
  const rows = await tx.selectDistinctOn([events.subject]).from(events)
    .where(inArray(events.subject, ids)).orderBy(events.subject, desc(events.id));
  return rows.sort((a,b) => Number(b.banned) - Number(a.banned) || b.id - a.id);
}

export async function scannyAccess(account: Account, change?: Change) {
  return db.transaction(async tx => {
    const ids = await subjects(tx, account);
    if (change) await lock(tx, ids);
    const history = await latest(tx, ids);
    let row = history[0];
    if (change && "sender" in account && Boolean(row?.banned) !== change.banned) {
      // Anchor a ban to its target. Unban through any currently verified profile.
      const targets = change.banned ? [account.sender] : history.filter(r => r.banned).map(r => r.subject);
      [row] = await tx.insert(events).values(targets.map(subject => ({ subject, ...change }))).returning();
    }
    return { banned: row?.banned ?? false, reason: row?.reason ?? null, updatedAt: row?.createdAt.toISOString() ?? null };
  });
}

export class AccessError extends Error {}
export const restricted = "Scanny access is restricted. Contact support to appeal.";
const busy = "Too many requests. Please wait a minute and try again.";
type Action = "conditions" | "scan" | "refresh" | "pnl" | "submit";

export async function admit(ctx: { discordUserId: string; guildId?: string; sourceEventId?: string; channelDelivery?: string; channelId?: string }, mint: string, action: Action) {
  // Channel posts have no human principal and cannot create a submit preview.
  const channel = !ctx.sourceEventId && ctx.channelDelivery && action !== "submit"
    ? ctx.channelId : undefined;
  const sender = channel ? "channel:" + channel : ctx.discordUserId;
  const delivery = ctx.sourceEventId ?? (channel && ctx.channelDelivery);
  if (!delivery) throw new AccessError("Please retry from your own account.");
  try {
    return await db.transaction(async tx => {
      const ids = channel ? [sender] : await subjects(tx, { sender });
      await lock(tx, ids);
      if ((await latest(tx, ids))[0]?.banned) throw new AccessError(restricted);
      // Only trusted ingress IDs are receipts. Historical snapshots never enter this ledger.
      if ((await tx.select({ delivery: requests.delivery }).from(requests).where(eq(requests.delivery, delivery))).length)
        throw new AccessError("Already received.");
      // now() is fixed at BEGIN and can predate a long advisory lock wait.
      // Preserve PostgreSQL precision for both the cutoff and the new receipt.
      const clock = await tx.execute<{ stamp: string }>(sql`select clock_timestamp()::text as stamp`);
      const admittedAt = sql`${clock.rows[0]!.stamp}::timestamptz`;
      const own = await tx.select({ mint: requests.mint }).from(requests)
        .where(and(inArray(requests.sender, ids), gte(requests.createdAt, sql`${admittedAt} - interval '1 minute'`),
          action === "submit" ? eq(requests.action, "submit") : sql`${requests.action} <> 'submit'`));
      if (own.length >= 10 || own.filter(r => r.mint === mint).length >= 3) throw new AccessError(busy);
      await tx.insert(requests).values({ delivery, sender, mint, action, createdAt: admittedAt });
      await tx.execute(sql`delete from scanny_requests where delivery in
        (select delivery from scanny_requests where created_at < ${admittedAt} - interval '24 hours'
          order by created_at limit 50 for update skip locked)`);
      return { principal: ids[0]!, community: ctx.guildId || sender };
    });
  } catch (error) {
    if (error instanceof AccessError) throw error;
    // Driver errors can contain SQL parameters. Never echo them into a chat.
    throw new AccessError("Scanny is temporarily unavailable. Please try again later.");
  }
}

export type ProviderScope = { principal: string; community: string };

function eligible(recent: ProviderScope[], scope: ProviderScope) {
  return recent.length < 120 &&
    (recent.length < 100 || !recent.some(r => r.community === scope.community)) &&
    (recent.length < 80 || !recent.some(r => r.principal === scope.principal));
}

// Only a refused reservation can promote another caller. Keep the eligibility
// snapshot private, and always recheck under the database lock on promotion.
export class ReservationRefused extends AccessError {
  #recent: ProviderScope[];
  constructor(recent: ProviderScope[]) {
    super(busy);
    this.#recent = recent;
  }
  canPromote(scope: ProviderScope) {
    return eligible(this.#recent, scope);
  }
}

// Call inside the shared loader so coalesced viewers never spend start capacity.
// Keep submissions and optional chart work independent of live market reads.
export async function withProviderBudget<T>(
  scope: ProviderScope,
  lane: "read" | "submit" | "chart",
  load: () => Promise<T>,
): Promise<T> {
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(58318, hashtext(${lane}))`);
      const clock = await tx.execute<{ stamp: string }>(sql`select clock_timestamp()::text as stamp`);
      const startedAt = sql`${clock.rows[0]!.stamp}::timestamptz`;
      const sameLane = eq(providerStarts.lane, lane);
      await tx.delete(providerStarts).where(and(sameLane,
        lt(providerStarts.startedAt, sql`${startedAt} - interval '1 minute'`)));
      const recent = await tx.select({
        principal: providerStarts.principal, community: providerStarts.community,
      }).from(providerStarts).where(sameLane);
      // At high load reserve 20 starts for new principals and the final
      // 20 for new communities. Rotating either cannot lift the hard cap.
      if (!eligible(recent, scope)) throw new ReservationRefused(recent);
      await tx.insert(providerStarts).values({ ...scope, lane, startedAt });
    });
  } catch (error) {
    if (error instanceof AccessError) throw error;
    throw new AccessError("Scanny is temporarily unavailable. Please try again later.");
  }
  return load();
}
