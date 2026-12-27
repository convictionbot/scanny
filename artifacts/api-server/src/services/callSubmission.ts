import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { callerGroupProfilesTable as profiles, callersTable, callPreviewsTable as previews, callsTable,
  communityFeatureSettingsTable as settings, tokenScansTable as scans, userWalletLinksTable as links } from "@workspace/db/schema";
import { isCommunityFeatureEnabled, normalizeCommunityFeatures } from "./communityDashboard";
import { combineCallerAndProfile, type GroupCaller } from "./callerGroupService";
import { revalidateScanWebacy, type LiveTokenAnalytics } from "./solanaScanner";
import { deliverPrivateTraderOutboxCall, enqueuePrivateTraderSignal } from "./privateTraderSignal";

export const CALL_COOLDOWN_MS = 120_000;
type Source = { senderId: string; guildId: string; channelId: string };
type Preview = Pick<typeof previews.$inferSelect, "senderId" | "guildId" | "channelId" | "callId" | "mint" | "chatCaAttribution">;
const previewFields = {
  senderId: previews.senderId, guildId: previews.guildId, channelId: previews.channelId,
  callId: previews.callId, mint: previews.mint, chatCaAttribution: previews.chatCaAttribution,
};
type Reader = Pick<typeof db, "select">;

function platform(senderId: string) {
  return senderId.startsWith("telegram:") ? "telegram" : "discord";
}

export async function createCallPreview(input: Source & {
  sourceEventId: string;
  scan: LiveTokenAnalytics;
  receivedAt?: Date;
  chatCaAttribution?: boolean;
}) {
  const { senderId, guildId, channelId, sourceEventId, scan } = input;
  if (!sourceEventId || !senderId || !guildId || !channelId || !scan.mint) {
    throw new Error("Missing call source");
  }
  const source = platform(senderId);
  const [created] = await db.insert(previews).values({
    senderId, guildId, channelId, sourceEventId, scan,
    platform: source, mint: scan.mint,
    receivedAt: input.receivedAt, chatCaAttribution: input.chatCaAttribution,
  }).onConflictDoNothing().returning();
  // Resolve a simultaneous insert in a separate statement, once committed.
  const row = created ?? (await db.select().from(previews).where(and(
    eq(previews.platform, source), eq(previews.guildId, guildId),
    eq(previews.channelId, channelId), eq(previews.sourceEventId, sourceEventId),
  )).limit(1))[0];
  if (!row || row.senderId !== senderId || row.mint !== scan.mint) {
    throw new Error("The original scan cannot be replaced");
  }
  return { ...row, scan: row.scan as LiveTokenAnalytics };
}

function rejected(row: Preview | undefined, input: Source) {
  if (!row) return { status: "missing" } as const;
  if (row.senderId !== input.senderId || row.guildId !== input.guildId || row.channelId !== input.channelId) {
    return { status: "forbidden" } as const;
  }
  if (row.callId !== null) return { status: "duplicate", callId: row.callId } as const;
  return null;
}

// Only reached after the preview sender, guild and channel have matched.
// Recover the exact entry, never the preview quote or a later observation.
async function replaySubmission(
  input: Source & { messageId?: string },
  duplicate: { status: "duplicate"; callId: number },
) {
  const [entry] = await db.select({ call: callsTable, scanHistoryId: scans.id, snapshot: scans.rawSnapshot })
    .from(callsTable).innerJoin(scans, and(
      eq(scans.guildId, callsTable.guildId), eq(scans.mint, callsTable.mint),
      eq(scans.scannedAt, callsTable.calledAt), eq(scans.channelId, callsTable.channelId),
      eq(scans.scannedByDiscordId, input.senderId),
      sql`${scans.rawSnapshot} #>> '{_botContext,entryCallId}' = ${String(duplicate.callId)}`,
    )).where(and(
      eq(callsTable.id, duplicate.callId), eq(callsTable.guildId, input.guildId),
      eq(callsTable.channelId, input.channelId),
    )).limit(1);
  // Legacy or incomplete history can still acknowledge the committed call.
  if (!entry?.snapshot || entry.snapshot.mint !== entry.call.mint ||
      (entry.call.messageId !== null && entry.call.messageId !== input.messageId)) return { ...duplicate, call: undefined, scan: undefined } as const;
  const { _botContext, _botAttribution, ...quote } = entry.snapshot;
  return { ...duplicate, call: entry.call, scan: quote as unknown as LiveTokenAnalytics,
    scanHistoryId: entry.scanHistoryId } as const;
}

function validId(id: number) {
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
}

function previewFeature(row: Preview): "autoScan" | "scan" {
  return row.chatCaAttribution ? "autoScan" : "scan";
}

// Refresh is available to viewers. Resolve its origin from the exact stored
// card without exposing sender information or trusting the button's mint.
export async function getPreviewFeature(input: Omit<Source, "senderId"> & { previewId: number; mint: string }) {
  if (!validId(input.previewId)) return null;
  const [row] = await db.select(previewFields).from(previews).where(eq(previews.id, input.previewId));
  if (!row || row.callId !== null || row.guildId !== input.guildId ||
      row.channelId !== input.channelId || row.mint !== input.mint) return null;
  return previewFeature(row);
}

export async function checkCallPreview(input: Source & { previewId: number }, purpose: "submit" | "close" = "submit") {
  if (!validId(input.previewId)) return { status: "missing" } as const;
  const [row] = await db.select(previewFields).from(previews).where(eq(previews.id, input.previewId));
  const denied = rejected(row, input);
  if (denied) return denied;
  const feature = previewFeature(row!);
  if (purpose === "submit" && !await isCommunityFeatureEnabled(input.guildId, feature)) {
    return { status: "disabled", feature } as const;
  }
  return { status: "allowed", feature, mint: row!.mint } as const;
}

// Only explicit verified social links count. A caller's typed payout address
// and legacy account aliases are never proof of cross-platform identity.
async function cooldownIdentities(reader: Reader, senderId: string) {
  const provider = platform(senderId);
  const userId = provider === "telegram" ? senderId.slice("telegram:".length) : senderId;
  const wallet = reader.select({ wallet: links.walletAddress }).from(links)
    .where(and(eq(links.provider, provider), eq(links.providerUserId, userId)));
  const verified = await reader.select({ provider: links.provider, user: links.providerUserId })
    .from(links).where(and(inArray(links.walletAddress, wallet), inArray(links.provider, ["telegram", "discord"])));
  return [...new Set([senderId, ...verified.map(link =>
    link.provider === "telegram" ? "telegram:" + link.user : link.user)])].sort();
}

async function cooldown(reader: Reader, identities: string[], requestedAt: number) {
  const [last] = await reader.select({ at: previews.submittedAt }).from(previews)
    .where(and(inArray(previews.senderId, identities), isNotNull(previews.submittedAt)))
    .orderBy(desc(previews.submittedAt)).limit(1);
  if (!last?.at) return null;
  const remaining = last.at.getTime() + CALL_COOLDOWN_MS - requestedAt;
  return remaining > 0
    ? { status: "cooldown", remainingSeconds: Math.ceil(Math.min(remaining, CALL_COOLDOWN_MS) / 1000) } as const
    : null;
}

export async function submitCall(input: Source & {
  previewId: number;
  messageId?: string;
  receivedAt?: Date;
  getCaller: () => Promise<GroupCaller>;
  loadScan: (mint: string) => Promise<LiveTokenAnalytics>;
  saveSnapshot: (scan: LiveTokenAnalytics, tx: Pick<typeof db, "insert">, callId: number,
    chatCaAttribution: boolean, submittedAt: Date) => Promise<number>;
}) {
  // Time the click at server receipt. A blocked click can never age into
  // eligibility while waiting for a quote or a competing transaction.
  const now = Date.now();
  const requestedAt = Math.min(now, input.receivedAt?.getTime() ?? now);
  if (!Number.isFinite(requestedAt)) throw new Error("Invalid callback receipt time");
  const preview = await checkCallPreview(input);
  if (preview.status === "duplicate") return replaySubmission(input, preview);
  if (preview.status !== "allowed") return preview;
  const match = eq(previews.id, input.previewId);
  const blocked = await cooldown(db, await cooldownIdentities(db, input.senderId), requestedAt);
  if (blocked) {
    // Another click may have committed this very preview since our first read.
    const latest = await checkCallPreview(input);
    return latest.status === "duplicate" ? replaySubmission(input, latest) : blocked;
  }

  // All provider I/O happens outside the lock. The preview quote never
  // becomes an entry, even when the user clicks Submit much later.
  let scan = await input.loadScan(preview.mint);
  if (scan.mint !== preview.mint || !Number.isFinite(scan.priceUsd) || scan.priceUsd <= 0 ||
      (scan.quoteRequestedAtMs !== undefined &&
       (!Number.isSafeInteger(scan.quoteRequestedAtMs) || scan.quoteRequestedAtMs < requestedAt ||
        scan.quoteRequestedAtMs > Date.now()))) {
    throw new Error("A fresh price for the original mint is required");
  }
  const registration = await input.getCaller();
  if (registration.guildId !== input.guildId || registration.discordUserId !== input.senderId) {
    throw new Error("Caller profile does not match the submission");
  }

  const result = await db.transaction(async tx => {
    const [current] = await tx.select(previewFields).from(previews).where(match).for("update");
    const invalid = rejected(current, input);
    if (invalid) return invalid;

    // Lock linked senders in the same order in every process. Then serialize
    // the first-credit decision for this group and mint, including a new mint
    // which has no existing calls row to lock.
    const identities = await cooldownIdentities(tx, input.senderId);
    for (const id of identities) {
      await tx.execute(sql`select pg_advisory_xact_lock(1, hashtext(${id}))`);
    }
    const limited = await cooldown(tx, identities, requestedAt);
    if (limited) return limited;
    await tx.execute(sql`select pg_advisory_xact_lock(2, hashtext(${JSON.stringify([input.guildId, scan.mint])}))`);
    // A community setting can change while the provider is quoting.
    if (!input.guildId.startsWith("discord-dm:") && !input.guildId.startsWith("telegram-private:")) {
      const [rule] = await tx.select({ flags: settings.features }).from(settings).where(and(
        eq(settings.platform, platform(input.senderId)), eq(settings.communityId, input.guildId),
      )).for("share");
      if (!normalizeCommunityFeatures(rule?.flags)[preview.feature]) {
        return { status: "disabled", feature: preview.feature } as const;
      }
    }
    const [prior] = await tx.select({ id: callsTable.id }).from(callsTable)
      .where(and(eq(callsTable.guildId, input.guildId), eq(callsTable.mint, scan.mint))).limit(1);
    const submittedAt = new Date();
    scan = revalidateScanWebacy(scan, submittedAt.getTime(), true);
    const [call] = await tx.insert(callsTable).values({
      callerId: registration.callerId, guildId: input.guildId, channelId: input.channelId,
      messageId: input.messageId, mint: scan.mint, symbol: scan.symbol, name: scan.name,
      entryPriceUsd: scan.priceUsd, entryMarketCapUsd: scan.marketCapUsd,
      currentPriceUsd: scan.priceUsd, currentMarketCapUsd: scan.marketCapUsd,
      athPriceUsd: scan.priceUsd, athMarketCapUsd: scan.marketCapUsd,
      calledAt: submittedAt, lastUpdatedAt: submittedAt, isFirstCall: !prior,
    }).returning();
    if (!call) throw new Error("Call was not saved");
    const scanHistoryId = await input.saveSnapshot(scan, tx, call.id, current!.chatCaAttribution, submittedAt);
    await tx.update(previews).set({ submittedAt, callId: call.id }).where(match);
    // The pre-transaction lookup only established identity. Wait for an
    // in-flight revocation and hold the exact group standing through commit.
    // A removed/replaced profile cannot authorize a signal or a later sync.
    const [locked] = await tx.select({ profile: profiles, identity: callersTable })
      .from(profiles).innerJoin(callersTable, eq(callersTable.id, profiles.callerId))
      .where(and(eq(profiles.id, registration.id), eq(profiles.callerId, call.callerId),
        eq(profiles.guildId, call.guildId), eq(callersTable.discordUserId, input.senderId)))
      .for("share", { of: profiles });
    const caller = locked ? combineCallerAndProfile(locked.identity, locked.profile) : null;
    const queued = caller ? await enqueuePrivateTraderSignal(tx, call, caller, scan) : false;
    return { status: "submitted", call, scan, caller, scanHistoryId, queued } as const;
  });
  if (result.status === "duplicate") return replaySubmission(input, result);
  if (result.status === "submitted" && result.queued) {
    void deliverPrivateTraderOutboxCall(result.call.id).catch(() => {
      // The durable outbox worker will retry this same event.
    });
  }
  return result;
}
