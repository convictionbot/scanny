import { positive } from "./priorCallEvidence";
import { invalidEntry } from "./entryReview";
import { quotesFor } from "./marketData";
/**
 * Fixed-Horizon Call Outcome Tracker (Counterfactual Rewards for RL/ML)
 * =====================================================================
 * Captures price, market cap, liquidity, volume, and return multiples at
 * fixed horizons (+5m, +15m, +1h, +4h, +24h) for EVERY Scanny call — both
 * taken and skipped — using only observed quotes with positive liquidity,
 * while leaving unobserved outcomes unknown until the capture window expires.
 */

import { and, gte, inArray, eq, desc, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callOutcomeSnapshotsTable,
  callPeakObservationsTable,
  callsTable,
} from "@workspace/db/schema";
import { logger } from "../lib/logger";
import {
  isNetPositiveCall,
  CALL_WINDOW_MS,
  syncCallerEligibility,
} from "./certificationEngine";
import { reconcileScanPeaks, type CallerToSync } from "./scanPeaks";
import { recordOperationSignal } from "./operationsHealth";

export type OutcomeHorizon = "5m" | "15m" | "1h" | "4h" | "24h";

export interface HorizonSpec {
  name: OutcomeHorizon;
  offsetSec: number;
  /** Maximum acceptable capture lag so stale restarts don't pollute short-horizon labels. */
  maxLagSec: number;
}

export const OUTCOME_HORIZONS: readonly HorizonSpec[] = [
  { name: "5m", offsetSec: 5 * 60, maxLagSec: 10 * 60 },
  { name: "15m", offsetSec: 15 * 60, maxLagSec: 20 * 60 },
  { name: "1h", offsetSec: 60 * 60, maxLagSec: 60 * 60 },
  { name: "4h", offsetSec: 4 * 60 * 60, maxLagSec: 2 * 60 * 60 },
  { name: "24h", offsetSec: 24 * 60 * 60, maxLagSec: 6 * 60 * 60 },
] as const;

const POLL_INTERVAL_MS = 60_000;
const LOOKBACK_WINDOW_MS = 32 * 60 * 60 * 1000; // Covers 24h + 6h lag window
export const LIVE_ATH_REFRESH_WINDOW_MS = CALL_WINDOW_MS; // Refresh candidates through the 24h boundary

// Same (calledAt, calledAt + 24h] convention as scanPeaks and scoredCallFields.
// A paced batch may receive its quote well after the scheduler selected a call.
function inPeakWindow(calledAt: Date, receivedAt: Date): boolean {
  const ageMs = receivedAt.getTime() - calledAt.getTime();
  return ageMs > 0 && ageMs <= CALL_WINDOW_MS;
}

export interface DueHorizonTask {
  callId: number;
  mint: string;
  entryPriceUsd: number;
  entryMarketCapUsd: number;
  athPriceUsd: number;
  athMarketCapUsd: number;
  athMultiplier: number;
  horizon: OutcomeHorizon;
  targetAt: Date;
  captureLagSec: number;
}

export interface TokenMarketQuote {
  source: "jupiter" | "geckoterminal";
  pairAddress: string | null;
  marketCapBasis: "market_cap" | "fdv" | "unknown";
  requestedAtMs: number;
  receivedAt: Date;
  mint: string;
  priceUsd: number;
  marketCapUsd: number | null;
  liquidityUsd: number;
  volume5mUsd: number | null;
  volume1hUsd: number | null;
}

let trackerTimer: NodeJS.Timeout | null = null;
let pollInFlight = false;

/**
 * Pure scheduler that identifies which `(callId, horizon)` checkpoints are due
 * right now and still within their freshness window.
 */
export function selectDueCallHorizons(
  calls: Array<{
    id: number;
    mint: string;
    calledAt: Date;
    entryPriceUsd: number;
    entryMarketCapUsd: number;
    athPriceUsd: number;
    athMarketCapUsd: number;
    athMultiplier: number;
  }>,
  existingKeys: ReadonlySet<string>,
  now = new Date(),
): DueHorizonTask[] {
  const nowMs = now.getTime();
  const due: DueHorizonTask[] = [];

  for (const call of calls) {
    const calledMs = call.calledAt.getTime();
    for (const spec of OUTCOME_HORIZONS) {
      const key = `${call.id}:${spec.name}`;
      if (existingKeys.has(key)) continue;

      const targetMs = calledMs + spec.offsetSec * 1000;
      const lagSec = (nowMs - targetMs) / 1000;
      if (lagSec < 0 || lagSec > spec.maxLagSec) continue;

      due.push({
        callId: call.id,
        mint: call.mint,
        entryPriceUsd: call.entryPriceUsd,
        entryMarketCapUsd: call.entryMarketCapUsd,
        athPriceUsd: call.athPriceUsd,
        athMarketCapUsd: call.athMarketCapUsd,
        athMultiplier: call.athMultiplier,
        horizon: spec.name,
        targetAt: new Date(targetMs),
        captureLagSec: lagSec,
      });
    }
  }

  return due;
}

type Entry = { source: string; pairAddress: string; marketCapBasis: string };

export function quoteQuality(entry: Entry | null, quote: TokenMarketQuote) {
  if (!entry || !entry.pairAddress || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(entry.pairAddress)) return "missing_entry";
  if (entry.marketCapBasis !== "market_cap" || quote.marketCapBasis !== "market_cap" ||
      !positive(quote.marketCapUsd)) return "unsupported_basis";
  if (entry.pairAddress !== quote.pairAddress) return "pool_mismatch";
  if (entry.source !== quote.source) return "source_mismatch";
  if (!positive(quote.liquidityUsd) || !positive(quote.priceUsd)) return "unexecutable";
  return "verified";
}

export async function fetchBatchTokenQuotes(mints: string[], fetcher = fetch, preferGecko = false) {
  const quotes = new Map<string, TokenMarketQuote>();
  for (const [mint, item] of await quotesFor(mints, fetcher, preferGecko ? "scan" : "outcomes")) {
    if (!item.liquidityUsd) continue;
    quotes.set(mint, {
      mint, requestedAtMs: item.requestedAtMs, receivedAt: item.receivedAt,
      priceUsd: item.priceUsd, marketCapUsd: item.marketCap ?? null,
      source: item.source, pairAddress: item.pairAddress ?? null,
      marketCapBasis: item.marketCap ? "market_cap" : item.fdv ? "fdv" : "unknown",
      liquidityUsd: item.liquidityUsd, volume5mUsd: item.volume.m5 ?? null,
      volume1hUsd: item.volume.h1 ?? null,
    });
  }
  return quotes;
}

async function syncCrossings(targets: Iterable<CallerToSync>) {
  let callersSynced = 0;
  let callersAutoCertified = 0;
  for (const target of targets) {
    try {
      const [profile] = await db
        .select({ id: callerGroupProfilesTable.id })
        .from(callerGroupProfilesTable)
        .where(
          and(
            eq(callerGroupProfilesTable.callerId, target.callerId),
            eq(callerGroupProfilesTable.guildId, target.guildId),
          ),
        )
        .limit(1);
      if (!profile) continue;
      const result = await syncCallerEligibility(profile.id);
      callersSynced += 1;
      if (result.autoCertified) {
        callersAutoCertified += 1;
        logger.info(
          {
            callerId: target.callerId,
            guildId: target.guildId,
            profileId: profile.id,
          },
          "Background tracker auto-certified caller after a verified outcome",
        );
      }
    } catch (syncErr) {
      logger.warn(
        {
          err: syncErr,
          callerId: target.callerId,
          guildId: target.guildId,
        },
        "Background caller eligibility sync failed",
      );
    }
  }
  return { callersSynced, callersAutoCertified };
}

export async function pollCallOutcomesOnce(now = new Date()): Promise<{
  snapshotsRecorded: number;
  callsChecked: number;
  callersSynced: number;
  callersAutoCertified: number;
}> {
  if (pollInFlight) {
    return {
      snapshotsRecorded: 0,
      callsChecked: 0,
      callersSynced: 0,
      callersAutoCertified: 0,
    };
  }
  pollInFlight = true;

  try {
    const windowStart = new Date(now.getTime() - LOOKBACK_WINDOW_MS);
    // A provider outage must not suppress evidence already collected locally.
    const targets = await reconcileScanPeaks(windowStart, now).catch((err) => {
      logger.warn({ err }, "Scan peak reconciliation failed, retrying next poll");
      return [];
    });
    const recovered = await syncCrossings(targets);
    const liveRefreshCutoffMs = now.getTime() - LIVE_ATH_REFRESH_WINDOW_MS;
    const recentCalls = await db
      .select({
        id: callsTable.id,
        entry: sql<Entry | null>`(
          select jsonb_build_object('source', e.raw_snapshot #>> '{dataSources,0}',
            'pairAddress', e.pair_address, 'marketCapBasis', e.raw_snapshot ->> 'marketCapBasis')
          from token_scans e
          where e.guild_id = "calls"."guild_id" and e.mint = "calls"."mint"
            and e.scanned_at = "calls"."called_at"
            and e.raw_snapshot #>> '{_botContext,entryCallId}' = "calls"."id"::text
            and e.price_usd = "calls"."entry_price_usd" and e.market_cap_usd = "calls"."entry_market_cap_usd"
            and e.liquidity_usd > 0 and e.liquidity_usd < 'Infinity'::float8
          order by e.id limit 1
        )`.as("entry"),
        callerId: callsTable.callerId,
        guildId: callsTable.guildId,
        mint: callsTable.mint,
        calledAt: callsTable.calledAt,
        entryPriceUsd: callsTable.entryPriceUsd,
        entryMarketCapUsd: callsTable.entryMarketCapUsd,
        athPriceUsd: callsTable.athPriceUsd,
        athMarketCapUsd: callsTable.athMarketCapUsd,
        athMultiplier: callsTable.athMultiplier,
      })
      .from(callsTable)
      .where(and(gte(callsTable.calledAt, windowStart), sql`not ${invalidEntry}`,
        sql`exists (select 1 from call_previews p where p.call_id = "calls"."id")`))
      .orderBy(desc(callsTable.calledAt));

    if (recentCalls.length === 0) {
      recordOperationSignal("callOutcomeTracker", true);
      return {
        snapshotsRecorded: 0,
        callsChecked: 0,
        ...recovered,
      };
    }

    const callIds = recentCalls.map((c) => c.id);
    // Retry explicit diagnostics while the horizon is open. Preserve priced
    // legacy rows with no quality tag and completed verified or late marks.
    const emptyCheckpoint = sql`(${callOutcomeSnapshotsTable.priceUsd} is null and ${callOutcomeSnapshotsTable.returnMultiple} is null)`;
    const retryableCheckpoint = sql`(${emptyCheckpoint} or coalesce(${callOutcomeSnapshotsTable.quoteQuality} in
      ('missing_entry','unsupported_basis','pool_mismatch','source_mismatch','unexecutable'), false))`;
    const existingRows = await db
      .select({
        callId: callOutcomeSnapshotsTable.callId,
        horizon: callOutcomeSnapshotsTable.horizon,
      })
      .from(callOutcomeSnapshotsTable)
      .where(and(
        inArray(callOutcomeSnapshotsTable.callId, callIds),
        sql`not ${retryableCheckpoint}`,
      ));

    const existingKeys = new Set(
      existingRows.map((row) => `${row.callId}:${row.horizon}`),
    );
    const due = selectDueCallHorizons(recentCalls, existingKeys, now);
    const activeAthCalls = recentCalls.filter(
      (call) => call.calledAt.getTime() >= liveRefreshCutoffMs,
    );

    if (!due.length && !activeAthCalls.length) {
      recordOperationSignal("callOutcomeTracker", true);
      return {
        snapshotsRecorded: 0,
        callsChecked: recentCalls.length,
        ...recovered,
      };
    }

    // Keep each batch on the entry provider. Provider fallback can inform a
    // diagnostic mark but cannot silently replace the submitted valuation.
    const callsById = new Map(recentCalls.map(c => [c.id, c]));
    const requested = [...due.map(task => callsById.get(task.callId)!), ...activeAthCalls];
    const bySource = async (gecko: boolean) => {
      const mints = requested.filter(c => (c.entry?.source === "geckoterminal") === gecko).map(c => c.mint);
      return mints.length ? fetchBatchTokenQuotes(mints, fetch, gecko) : new Map<string, TokenMarketQuote>();
    };
    const [geckoQuotes, jupiterQuotes] = await Promise.allSettled([bySource(true), bySource(false)]);
    const lookup = (call: (typeof recentCalls)[number]) => {
      const batch = call.entry?.source === "geckoterminal" ? geckoQuotes : jupiterQuotes;
      const quote = batch.status === "fulfilled" ? batch.value.get(call.mint) : undefined;
      // A preview request may already be in flight at submission time.
      if (quote && quote.requestedAtMs > call.calledAt.getTime() &&
          quote.requestedAtMs <= quote.receivedAt.getTime()) return quote;
      return undefined;
    };
    // A paced run can span multiple batches. Preserve each batch's receipt time.
    let snapshotsRecorded = 0;
    const refreshedCallIds = new Set<number>();
    const callersToSync = new Map<string, CallerToSync>();

    const updateCallPeak = async (call: (typeof recentCalls)[number]) => {
      if (refreshedCallIds.has(call.id)) return;
      const quote = lookup(call);
      if (!quote || quoteQuality(call.entry, quote) !== "verified" || !positive(quote.marketCapUsd) ||
          !positive(call.entryMarketCapUsd)) return;
      if (call.entryPriceUsd <= 0 || !inPeakWindow(call.calledAt, quote.receivedAt)) return;

      const capturedAt = quote.receivedAt;
      refreshedCallIds.add(call.id);
      const returnMultiple = quote.priceUsd / call.entryPriceUsd;
      const marketCapUsd = quote.marketCapUsd;
      const nextAthPrice = Math.max(call.athPriceUsd, quote.priceUsd);
      const nextAthMcap = Math.max(call.athMarketCapUsd, marketCapUsd);
      const nextAthMult = nextAthMcap / call.entryMarketCapUsd;

      // A failed evidence insert must not advance the watermark and make
      // this peak unrecoverable on retry. Ordinary marks need no transaction.
      const writeMark = (writer: Pick<typeof db, "update">) => writer
        .update(callsTable)
        .set({
          currentPriceUsd: quote.priceUsd,
          currentMarketCapUsd: marketCapUsd,
          currentMultiplier: returnMultiple,
          netReturnPct: (returnMultiple - 1) * 100,
          athPriceUsd: sql`greatest(${callsTable.athPriceUsd}, ${nextAthPrice})`,
          athMarketCapUsd: sql`greatest(${callsTable.athMarketCapUsd}, ${nextAthMcap})`,
          athMultiplier: sql`greatest(${callsTable.athMarketCapUsd}, ${nextAthMcap}) / ${callsTable.entryMarketCapUsd}`,
          lastUpdatedAt: capturedAt,
        })
        .where(eq(callsTable.id, call.id));

      if (marketCapUsd > call.athMarketCapUsd) {
        await db.transaction(async tx => {
          await writeMark(tx);
          await tx.insert(callPeakObservationsTable).values({
            callId: call.id, observedAt: capturedAt, priceUsd: quote.priceUsd,
            marketCapUsd, athMultiplier: nextAthMult,
            source: quote.source, pairAddress: quote.pairAddress,
            marketCapBasis: quote.marketCapBasis, quoteQuality: "verified",
          });
        });
      } else {
        await writeMark(db);
      }

      // Trigger background eligibility check whenever a call crosses the 1.5x hit threshold
      const crossedHitGate =
        !isNetPositiveCall(call) && isNetPositiveCall({
          entryMarketCapUsd: call.entryMarketCapUsd,
          athMarketCapUsd: nextAthMcap,
          athMultiplier: nextAthMult,
        });
      if (crossedHitGate) {
        callersToSync.set(`${call.callerId}:${call.guildId}`, {
          callerId: call.callerId,
          guildId: call.guildId,
        });
      }
    };

    for (const task of due) {
      const parentCall = callsById.get(task.callId)!;
      const quote = lookup(parentCall);
      // A missing market is not a verified loss. Leave it due for a bounded retry.
      if (!quote || quote.requestedAtMs < task.targetAt.getTime() || task.entryPriceUsd <= 0) continue;
      const capturedAt = quote.receivedAt;
      const lag = (capturedAt.getTime() - task.targetAt.getTime()) / 1000;
      if (lag < 0 || lag > OUTCOME_HORIZONS.find(spec => spec.name === task.horizon)!.maxLagSec) continue;
      const priceUsd = quote.priceUsd;
      const returnMultiple = priceUsd / task.entryPriceUsd;
      const returnPct = (returnMultiple - 1) * 100;
      const marketCapUsd = quote.marketCapUsd;
      const quality = quoteQuality(parentCall.entry, quote);
      const inside = inPeakWindow(parentCall.calledAt, capturedAt);
      const nextAthMult = quality === "verified" && positive(task.entryMarketCapUsd)
        ? Math.max(task.athMarketCapUsd, inside ? marketCapUsd! : 0) / task.entryMarketCapUsd
        : null;

      const checkpoint = {
        callId: task.callId,
        mint: task.mint,
        horizon: task.horizon,
        source: quote.source, pairAddress: quote.pairAddress, marketCapBasis: quote.marketCapBasis,
        quoteQuality: !inside && quality === "verified" ? "late" : quality,
        targetAt: task.targetAt,
        capturedAt,
        captureLagSec: lag,
        priceUsd,
        marketCapUsd,
        liquidityUsd: quote.liquidityUsd,
        volume5mUsd: quote.volume5mUsd,
        volume1hUsd: quote.volume1hUsd,
        returnMultiple,
        returnPct,
        athMultipleSoFar: nextAthMult,
        pairDead: false,
      };
      const inserted = await db
        .insert(callOutcomeSnapshotsTable)
        .values(checkpoint)
        .onConflictDoUpdate({
          target: [callOutcomeSnapshotsTable.callId, callOutcomeSnapshotsTable.horizon],
          set: checkpoint,
          // A second diagnostic cannot overwrite the first or race a recovery.
          setWhere: quality === "verified" ? retryableCheckpoint : emptyCheckpoint,
        })
        .returning({ id: callOutcomeSnapshotsTable.id });

      if (inserted.length > 0) {
        snapshotsRecorded += 1;
      }

      // A resolved miss can be the tenth qualifying call. Sync once on
      // terminal capture even if a delayed price cannot change the peak.
      if (task.horizon === "24h" && inserted.length) {
        callersToSync.set(`${parentCall.callerId}:${parentCall.guildId}`, {
          callerId: parentCall.callerId, guildId: parentCall.guildId,
        });
      }
      await updateCallPeak(parentCall);
    }

    // Also keep live ATH fresh for all calls in the last 24h so newly hitting calls
    // trigger monetization checks within 60 seconds without waiting for /pnl.
    for (const call of activeAthCalls) {
      await updateCallPeak(call);
    }

    const synced = await syncCrossings(callersToSync.values());
    if (geckoQuotes.status === "rejected") throw geckoQuotes.reason;
    if (jupiterQuotes.status === "rejected") throw jupiterQuotes.reason;
    const callersSynced = recovered.callersSynced + synced.callersSynced;
    const callersAutoCertified = recovered.callersAutoCertified + synced.callersAutoCertified;
    recordOperationSignal("callOutcomeTracker", true);
    if (snapshotsRecorded > 0 || callersAutoCertified > 0) {
      logger.info(
        {
          snapshotsRecorded,
          callsChecked: recentCalls.length,
          callersSynced,
          callersAutoCertified,
        },
        "Captured fixed-horizon call outcome snapshots",
      );
    }
    return {
      snapshotsRecorded,
      callsChecked: recentCalls.length,
      callersSynced,
      callersAutoCertified,
    };
  } catch (err) {
    recordOperationSignal(
      "callOutcomeTracker",
      false,
      "Call outcome tracker polling failed.",
    );
    logger.warn({ err }, "Call outcome tracker poll failed");
    throw err;
  } finally {
    pollInFlight = false;
  }
}

export function startCallOutcomeTracker(): void {
  if (trackerTimer) return;
  logger.info("Starting fixed-horizon call outcome tracker");
  void pollCallOutcomesOnce().catch(() => {});
  trackerTimer = setInterval(() => {
    void pollCallOutcomesOnce().catch(() => {});
  }, POLL_INTERVAL_MS);
  trackerTimer.unref?.();
}

export function stopCallOutcomeTracker(): void {
  if (!trackerTimer) return;
  clearInterval(trackerTimer);
  trackerTimer = null;
}
