import { and, asc, eq, inArray, isNotNull, lt, lte, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { monetizedFeedSettingsTable as settings, monetizedFeedOutboxTable as outbox } from "@workspace/db/schema";
import { logger } from "../lib/logger";
import type { FeedGateway, FeedSendOutcome } from "./discordMonetizedFeedGateway";
import {
  discordId, feedNonce, FEED_EVENT_TTL_MS, FEED_LEASE_MS, FEED_MAX_ATTEMPTS,
  FEED_MAX_DESTINATIONS, FEED_MAX_PENDING, isDiscordPublicFeedSource, projectPublicFeedQuote, publicFeedMessage,
  type PublicFeedQuote,
} from "./monetizedFeedPolicy";

export function monetizedFeedEnabled() {
  return process.env.MONETIZED_FEED_MIRROR_ENABLED === "true";
}
type Settings = typeof settings.$inferSelect;
type Job = typeof outbox.$inferSelect;
type FeedChoice = { sharePublicCalls: boolean; receiveChannelId: string | null };

export function settingsView(row: Settings | undefined, ownerId: string): FeedChoice {
  if (!row || row.ownerId !== ownerId) return { sharePublicCalls: false, receiveChannelId: null };
  return { sharePublicCalls: row.sourceEnabledAt !== null, receiveChannelId: row.receiveEnabledAt ? row.receiveChannelId : null };
}

export async function getFeedSettings(guildId: string, ownerId: string): Promise<FeedChoice> {
  const [row] = await db.select().from(settings).where(eq(settings.guildId, guildId));
  return settingsView(row, ownerId);
}

export async function saveFeedSettings(guildId: string, ownerId: string, choice: Partial<FeedChoice>, now = new Date()) {
  // Caller has already verified the actual installed guild owner and channel.
  if (!discordId(guildId) || !discordId(ownerId) || (choice.receiveChannelId !== undefined && choice.receiveChannelId !== null && !discordId(choice.receiveChannelId))) {
    throw new Error("Invalid feed settings");
  }
  return db.transaction(async tx => {
    // Serialize admission and a transfer of ownership without allowing more
    // than the bounded fanout. Guilds never inherit a previous owner's consent.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('scanny:monetized-feed-settings'))`);
    const [old] = await tx.select().from(settings).where(eq(settings.guildId, guildId)).for("update");
    const prior = old?.ownerId === ownerId ? old : undefined;
    const previousChoice = settingsView(prior, ownerId);
    const sharePublicCalls = choice.sharePublicCalls ?? previousChoice.sharePublicCalls;
    const receiveChannelId = choice.receiveChannelId === undefined ? previousChoice.receiveChannelId : choice.receiveChannelId;
    if (receiveChannelId && !old?.receiveEnabledAt) {
      const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(settings).where(isNotNull(settings.receiveEnabledAt));
      if ((count?.count ?? 0) >= FEED_MAX_DESTINATIONS) return null;
    }
    const values = {
      guildId, ownerId,
      sourceEnabledAt: sharePublicCalls ? prior?.sourceEnabledAt ?? now : null,
      receiveChannelId,
      receiveEnabledAt: receiveChannelId === null ? null
        : prior?.receiveChannelId === receiveChannelId ? prior.receiveEnabledAt ?? now : now,
      updatedAt: now,
    };
    const [saved] = await tx.insert(settings).values(values).onConflictDoUpdate({
      target: settings.guildId, set: values,
    }).returning();
    return settingsView(saved, ownerId);
  });
}

function activeAt(at: Date | null | undefined, calledAt: Date) {
  return !!at && Number.isFinite(+at) && +at <= +calledAt;
}

export function settingsAuthorizeJob(source: Settings | undefined, dest: Settings | undefined, job: Pick<Job,
  "sourceOwnerId" | "destinationOwnerId" | "destinationChannelId" | "calledAt">) {
  return source?.ownerId === job.sourceOwnerId && activeAt(source.sourceEnabledAt, job.calledAt) &&
    dest?.ownerId === job.destinationOwnerId && dest.receiveChannelId === job.destinationChannelId &&
    activeAt(dest.receiveEnabledAt, job.calledAt);
}

/** Called only from successful committed Submit + the existing certified-call
 * notification decision. No replay/backfill; no private event payload saved. */
export async function enqueueMonetizedFeed(input: {
  callId: number; calledAt: Date; guildId: string; channelId: string;
  ephemeral?: boolean; publicChannel?: boolean; certified: boolean;
  scan: Partial<Record<keyof PublicFeedQuote, unknown>>;
}, now = new Date()) {
  if (!monetizedFeedEnabled() || !input.certified || !isDiscordPublicFeedSource(input) ||
      !Number.isSafeInteger(input.callId) || input.callId <= 0 ||
      !Number.isFinite(+input.calledAt) || +input.calledAt > +now ||
      +now - +input.calledAt >= FEED_EVENT_TTL_MS) return 0;
  const payload = projectPublicFeedQuote(input.scan);
  if (!payload) return 0;
  return db.transaction(async tx => {
    // Read the settings at enqueue time, not at a later historical replay.
    // This lock bounds the total pending queue even across workers.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('scanny:monetized-feed-enqueue'))`);
    const [source] = await tx.select().from(settings).where(eq(settings.guildId, input.guildId)).for("share");
    if (!source || !activeAt(source.sourceEnabledAt, input.calledAt)) return 0;
    const destinations = await tx.select().from(settings).where(isNotNull(settings.receiveEnabledAt))
      .orderBy(asc(settings.guildId)).limit(FEED_MAX_DESTINATIONS + 1).for("share");
    if (destinations.length > FEED_MAX_DESTINATIONS) return 0;
    const eligible = destinations.filter(destination =>
      activeAt(destination.receiveEnabledAt, input.calledAt) && discordId(destination.receiveChannelId) &&
      !(destination.guildId === input.guildId && destination.receiveChannelId === input.channelId));
    if (!eligible.length) return 0;
    const [pending] = await tx.select({ count: sql<number>`count(*)::int` }).from(outbox)
      .where(inArray(outbox.status, ["pending", "sending"]));
    if ((pending?.count ?? 0) + eligible.length > FEED_MAX_PENDING) {
      logger.warn("Public certified-call feed queue capacity reached; new fanout skipped");
      return 0;
    }
    const rows = await tx.insert(outbox).values(eligible.map(destination => ({
      callId: input.callId, calledAt: input.calledAt, expiresAt: new Date(+input.calledAt + FEED_EVENT_TTL_MS),
      sourceGuildId: input.guildId, sourceChannelId: input.channelId, sourceOwnerId: source.ownerId,
      destinationGuildId: destination.guildId, destinationChannelId: destination.receiveChannelId!,
      destinationOwnerId: destination.ownerId, payload, nextAttemptAt: now,
    }))).onConflictDoNothing().returning({ id: outbox.id });
    return rows.length;
  });
}

async function claim(now: Date) {
  // A crashed or long-stalled sender might have reached Discord: never
  // automatically re-send an expired lease, even after a process restart.
  await db.update(outbox).set({ status: "uncertain", reason: "claim_expired" })
    .where(and(eq(outbox.status, "sending"), lt(outbox.claimedAt, new Date(+now - FEED_LEASE_MS))));
  await db.update(outbox).set({ status: "canceled", reason: "event_expired" })
    .where(and(eq(outbox.status, "pending"), lte(outbox.expiresAt, now)));
  return db.transaction(async tx => {
    const [job] = await tx.select().from(outbox).where(and(eq(outbox.status, "pending"), lte(outbox.nextAttemptAt, now)))
      .orderBy(asc(outbox.nextAttemptAt), asc(outbox.id)).limit(1).for("update", { skipLocked: true });
    if (!job) return undefined;
    const [claimed] = await tx.update(outbox).set({ status: "sending", attempts: job.attempts + 1, claimedAt: now })
      .where(eq(outbox.id, job.id)).returning();
    return claimed;
  });
}

async function complete(job: Job, outcome: FeedSendOutcome | { status: "canceled"; reason: string }, now: Date, conn: Pick<typeof db, "update"> = db) {
  const condition = and(eq(outbox.id, job.id), eq(outbox.status, "sending"), eq(outbox.attempts, job.attempts));
  if (outcome.status === "sent") {
    await conn.update(outbox).set({ status: "sent", sentAt: now, messageId: outcome.messageId, reason: null }).where(condition);
    return;
  }
  const retryAt = outcome.status === "retry"
    ? new Date(+now + Math.max(1000, outcome.retryMs ?? 30_000 * job.attempts)) : null;
  if (retryAt && job.attempts < FEED_MAX_ATTEMPTS && +retryAt < +job.expiresAt) {
    await conn.update(outbox).set({ status: "pending", nextAttemptAt: retryAt, claimedAt: null, reason: outcome.reason }).where(condition);
  } else {
    await conn.update(outbox).set({ status: outcome.status === "retry" ? "failed" : outcome.status, reason: outcome.reason }).where(condition);
  }
}

/** One bounded attempt. The Discord source and destination are validated
 * outside transaction; then actual consent is checked again and held across
 * the bounded send so disabling settings cannot overtake a send in flight. */
export async function dispatchMonetizedFeedOnce(gateway: FeedGateway, now = new Date()): Promise<boolean> {
  if (!monetizedFeedEnabled()) return false;
  const job = await claim(now);
  if (!job) return false;
  let destination: Awaited<ReturnType<FeedGateway["destination"]>>;
  try {
    const sourcePublic = await gateway.isPublicSource(job.sourceGuildId, job.sourceOwnerId, job.sourceChannelId);
    if (!sourcePublic) { await complete(job, { status: "canceled", reason: "source_not_public" }, new Date()); return true; }
    destination = await gateway.destination(job.destinationGuildId, job.destinationOwnerId, job.destinationChannelId);
    if (!destination) { await complete(job, { status: "canceled", reason: "destination_unavailable" }, new Date()); return true; }
  } catch {
    await complete(job, { status: "retry", reason: "permission_check_unavailable" }, new Date());
    return true;
  }
  const prepared = destination;
  await db.transaction(async tx => {
    // Lock settings in a consistent order. The row lock prevents a lease
    // sweep from racing with this send/reconciliation transaction.
    const [current] = await tx.select().from(outbox).where(eq(outbox.id, job.id)).for("update");
    if (!current || current.status !== "sending" || current.attempts !== job.attempts) return;
    const consent = await tx.select().from(settings).where(inArray(settings.guildId, [...new Set([job.sourceGuildId, job.destinationGuildId])]))
      .orderBy(asc(settings.guildId)).for("share");
    const source = consent.find(row => row.guildId === job.sourceGuildId);
    const dest = consent.find(row => row.guildId === job.destinationGuildId);
    const at = new Date();
    if (!monetizedFeedEnabled() || +at >= +job.expiresAt || !settingsAuthorizeJob(source, dest, job)) {
      await complete(job, { status: "canceled", reason: "consent_expired_or_changed" }, at, tx);
      return;
    }
    const quote = projectPublicFeedQuote(job.payload);
    if (!quote) { await complete(job, { status: "failed", reason: "invalid_public_quote" }, at, tx); return; }
    let result: FeedSendOutcome;
    try {
      result = await prepared.send(publicFeedMessage(quote, job.calledAt, feedNonce(job.callId, job.destinationGuildId, job.destinationChannelId)));
    } catch {
      result = { status: "uncertain", reason: "send_unconfirmed" };
    }
    await complete(job, result, new Date(), tx);
  });
  return true;
}

export function startMonetizedFeedWorker(gateway: FeedGateway) {
  if (!monetizedFeedEnabled()) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (let i = 0; i < 5; i++) {
        if (!await dispatchMonetizedFeedOnce(gateway)) break;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } catch {
      // Never log a public quote, private routing details or REST error body.
      logger.warn("Public certified-call feed delivery worker failed");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 5000);
  timer.unref?.();
  void tick();
}
