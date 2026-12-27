import { priorCallEvidence, HIT_THRESHOLD_MULTIPLIER, type PriorCall } from "./priorCallEvidence";
import { invalidEntry } from "./entryReview";
/** Read-only Scanny decision snapshot delivered to an independently operated private service. */
import { createHmac } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNotNull, lt, lte, not } from "drizzle-orm";
import { db } from "@workspace/db";
import { callOutcomeSnapshotsTable, callPeakObservationsTable, callsTable, callThesesTable,
  privateTraderSignalOutboxTable, type Call, type CallOutcomeSnapshot, type CallPeakObservation } from "@workspace/db/schema";
import type { GroupCaller } from "./callerGroupService";
import { revalidateScanWebacy, type LiveTokenAnalytics } from "./solanaScanner";
import { getSmartMoneyConfluence, getConfiguredSmartMoneyWallets } from "./smartMoneyWatcher";

export interface PriorCallerStats {
  priorCalls: number;
  priorHits: number;
  priorHitRate: number | null;
  priorAvgAth: number | null;
  prior7dCalls: number;
  prior7dHitRate: number | null;
  multiCallerCount1h: number;
}

export function calculatePriorCallerStats(input: {
  at: Date;
  history: PriorCall[];
  snapshots: CallOutcomeSnapshot[];
  peaks?: CallPeakObservation[];
  multiCallerCount1h: number;
}): PriorCallerStats {
  const atMs = input.at.getTime();
  const recentMs = atMs - 7 * 86400_000;
  const latestAth = new Map<number, number>();
  function byCall<T extends { callId: number }>(rows: T[]) {
    const grouped = new Map<number, T[]>();
    for (const row of rows) {
      const group = grouped.get(row.callId) ?? [];
      group.push(row);
      grouped.set(row.callId, group);
    }
    return grouped;
  }
  const snapshots = byCall(input.snapshots);
  const peaks = byCall(input.peaks ?? []);
  const previous = input.history.filter(call => {
    if (+call.calledAt >= atMs) return false;
    const evidence = priorCallEvidence(call, snapshots.get(call.id) ?? [], peaks.get(call.id) ?? [], atMs);
    if (!evidence) return false;
    latestAth.set(call.id, evidence.best);
    return true;
  });
  const hits = previous.filter((call) => (latestAth.get(call.id) ?? 1) >= HIT_THRESHOLD_MULTIPLIER).length;
  const recent = previous.filter((call) => call.calledAt.getTime() >= recentMs);
  const recentHits = recent.filter((call) => (latestAth.get(call.id) ?? 1) >= HIT_THRESHOLD_MULTIPLIER).length;
  return {
    priorCalls: previous.length,
    priorHits: hits,
    priorHitRate: previous.length ? hits / previous.length : null,
    priorAvgAth: previous.length
      ? previous.reduce((sum, call) => sum + (latestAth.get(call.id) ?? 1), 0) / previous.length : null,
    prior7dCalls: recent.length,
    prior7dHitRate: recent.length ? recentHits / recent.length : null,
    multiCallerCount1h: input.multiCallerCount1h,
  };
}

export async function loadPriorCallerStats(call: Call, reader: Pick<typeof db, "select"> = db): Promise<PriorCallerStats> {
  const history = await reader.select({ id: callsTable.id, mint: callsTable.mint,
    calledAt: callsTable.calledAt, entryPriceUsd: callsTable.entryPriceUsd, entryMarketCapUsd: callsTable.entryMarketCapUsd })
    .from(callsTable)
    .where(and(eq(callsTable.callerId, call.callerId), eq(callsTable.guildId, call.guildId), lt(callsTable.calledAt, call.calledAt), not(invalidEntry)));
  const [snapshots, peaks] = history.length
    ? await Promise.all([
      reader.select().from(callOutcomeSnapshotsTable)
      .where(and(inArray(callOutcomeSnapshotsTable.callId, history.map((item) => item.id)), lte(callOutcomeSnapshotsTable.capturedAt, call.calledAt),
        gt(callOutcomeSnapshotsTable.priceUsd, 0), gt(callOutcomeSnapshotsTable.liquidityUsd, 0),
        isNotNull(callOutcomeSnapshotsTable.returnMultiple), eq(callOutcomeSnapshotsTable.pairDead, false))),
      reader.select().from(callPeakObservationsTable)
        .where(and(inArray(callPeakObservationsTable.callId, history.map((item) => item.id)),
          lte(callPeakObservationsTable.observedAt, call.calledAt))),
    ]) : [[], []];
  const sameMint = await reader.select({ callerId: callsTable.callerId }).from(callsTable)
    .where(and(eq(callsTable.mint, call.mint), gte(callsTable.calledAt, new Date(call.calledAt.getTime() - 3600_000)),
      lt(callsTable.calledAt, call.calledAt)));
  return calculatePriorCallerStats({ at: call.calledAt, history, snapshots, peaks,
    multiCallerCount1h: new Set(sameMint.map((item) => item.callerId)).size });
}

export function buildPrivateTraderSignal(input: {
  call: Call;
  caller: GroupCaller;
  scan: LiveTokenAnalytics;
  stats: PriorCallerStats;
  thesisText: string | null;
  smartMoney?: { walletsInMint5m: number | null; walletsInMint1h: number | null; netSol1h: number | null };
}) {
  const { call, caller, scan, stats } = input;
  return {
    version: 1 as const,
    callId: call.id,
    isFirstCall: call.isFirstCall,
    calledAt: call.calledAt.toISOString(),
    mint: call.mint,
    source: { guildId: call.guildId, channelId: call.channelId, callerId: call.callerId },
    scan: {
      symbol: scan.symbol, name: scan.name, priceUsd: scan.priceUsd,
      marketCapUsd: scan.marketCapUsd, liquidityUsd: scan.liquidityUsd,
      volume5mUsd: scan.volume5mUsd, volume1hUsd: scan.volume1hUsd,
      volume6hUsd: scan.volume6hUsd, volume24hUsd: scan.volume24hUsd,
      priceChange5m: scan.priceChange5m, priceChange1h: scan.priceChange1h,
      priceChange6h: scan.priceChange6h, priceChange24h: scan.priceChange24h,
      buys5m: scan.buys5m, sells5m: scan.sells5m, buys24h: scan.buys24h, sells24h: scan.sells24h,
      top10HolderPct: scan.top10HolderPct, mintAuthorityRevoked: scan.mintAuthorityRevoked,
      freezeAuthorityRevoked: scan.freezeAuthorityRevoked, riskScore: scan.riskScore,
      riskFlags: scan.riskFlags, lpBurnedPct: scan.lpBurnedPct, isPumpFun: scan.isPumpFun,
      pairCreatedAt: scan.pairCreatedAt,
      priceSource: scan.dataSources?.find(source => source === "geckoterminal" || source === "jupiter") ?? null,
      webacyEvidence: scan.webacyEvidence,
      webacy: {
        bundlerPct: scan.solanaTrackerMetrics?.bundlers.percentage ?? null,
        sniperPct: scan.solanaTrackerMetrics?.snipers.percentage ?? null,
        devPct: scan.solanaTrackerMetrics?.devPercentage ?? null,
        holderCount: scan.solanaTrackerMetrics?.holderCount ?? null,
        webacyRisk: scan.solanaTrackerMetrics?.webacyRisk ?? null,
        earlyBuyers: scan.solanaTrackerMetrics?.earlyBuyers ?? null,
        earlyHoldingPct: scan.solanaTrackerMetrics?.earlyHoldingPct ?? null,
        earlyRetention: scan.solanaTrackerMetrics?.earlyRetention ?? null,
      },
    },
    thesisText: input.thesisText,
    // Current certification cannot retroactively qualify a quote requested
    // before a promotion or reinstatement. Never infer a missing grant time.
    caller: { ...stats, certifiedAtCall: caller.certificationStatus === "certified" &&
      caller.certifiedAt != null && caller.certifiedAt.getTime() <= call.calledAt.getTime() },
    smartMoney: input.smartMoney ?? { walletsInMint5m: null, walletsInMint1h: null, netSol1h: null },
  };
}

function validateDestination(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.hash) return null;
    return url.href;
  } catch { return null; }
}

export async function postPrivateTraderSignal(signal: ReturnType<typeof buildPrivateTraderSignal>,
  options: { url?: string; secret?: string; fetch?: typeof globalThis.fetch } = {}): Promise<boolean> {
  const url = validateDestination(options.url ?? process.env["PRIVATE_TRADER_WEBHOOK_URL"]);
  const secret = options.secret ?? process.env["PRIVATE_TRADER_WEBHOOK_SECRET"];
  if (!url || !secret || secret.length < 32) return false;
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify(signal);
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  try {
    const response = await (options.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Scanny-Timestamp": String(timestamp), "X-Scanny-Signature": signature },
      body, redirect: "error", signal: AbortSignal.timeout(4_000),
    });
    return response.ok;
  } catch { return false; }
}

// v1 consumers measure execution age from calledAt. Anchor that field and
// all prior features to the selected provider request, not response completion,
// the end of a lock wait, or the time of a delivery retry.
const SIGNAL_WINDOW_MS = 10_000;
function freshQuote(requestedAtMs: number): boolean {
  const age = Date.now() - requestedAtMs;
  return age >= 0 && age <= SIGNAL_WINDOW_MS;
}

// Prepare and persist exactly one event alongside the submitted call. Never
// issue a network request until the transaction has successfully committed.
export async function enqueuePrivateTraderSignal(
  tx: Pick<typeof db, "insert" | "select" | "delete">,
  call: Call,
  caller: GroupCaller,
  scan: LiveTokenAnalytics,
): Promise<boolean> {
  if (!process.env["PRIVATE_TRADER_WEBHOOK_URL"]) return false;
  const requested = scan.quoteRequestedAtMs;
  if (requested === undefined || !Number.isSafeInteger(requested) ||
      requested > call.calledAt.getTime() || !freshQuote(requested)) return false;
  // Preserve the durable call and cooldown timestamps, even for slow quotes.
  const decision = { ...call, calledAt: new Date(requested) };
  const [stats, theses, smartMoney] = await Promise.all([
    loadPriorCallerStats(decision, tx),
    tx.select({ thesis: callThesesTable.thesis }).from(callThesesTable)
      .where(and(eq(callThesesTable.callId, call.id), lte(callThesesTable.createdAt, decision.calledAt))).limit(1),
    getConfiguredSmartMoneyWallets().length ? getSmartMoneyConfluence(call.mint, decision.calledAt, tx) : Promise.resolve(undefined),
  ]);
  // Preserve the receiver's existing 10-second decision window plus outbound
  // HTTP timeout: do not put evidence into a potentially executable queued
  // signal if it could expire by that window. Historic retries keep the same
  // immutable payload; the receiver already rejects stale calls for execution.
  const signalScan = revalidateScanWebacy(scan, Math.max(Date.now(), requested + SIGNAL_WINDOW_MS) + 4_000, true);
  const payload = buildPrivateTraderSignal({ call: decision, caller, scan: signalScan, stats,
    thesisText: theses[0]?.thesis ?? null, smartMoney });
  if (!freshQuote(requested)) return false;
  const [inserted] = await tx.insert(privateTraderSignalOutboxTable).values({ callId: call.id, payload })
    .onConflictDoNothing().returning({ callId: privateTraderSignalOutboxTable.callId });
  if (!inserted) return false;
  // INSERT itself can block. Undo only our still-uncommitted insert, never
  // a conflicting event or the caller's durable submission.
  if (!freshQuote(requested)) {
    await tx.delete(privateTraderSignalOutboxTable).where(eq(privateTraderSignalOutboxTable.callId, inserted.callId));
    return false;
  }
  return true;
}

export async function deliverPrivateTraderOutboxCall(callId: number, now = new Date()): Promise<boolean> {
  // Lease the row before sending. An immediate delivery and the background
  // poller can race. A crashed process leaves the same call ID retryable.
  const leaseUntil = new Date(Math.max(now.getTime(), Date.now()) + 30_000);
  const [row] = await db.update(privateTraderSignalOutboxTable)
    .set({ nextAttemptAt: leaseUntil })
    .where(and(eq(privateTraderSignalOutboxTable.callId, callId),
      eq(privateTraderSignalOutboxTable.status, "pending"),
      lte(privateTraderSignalOutboxTable.nextAttemptAt, now)))
    .returning();
  if (!row) return false;
  const ownsLease = and(eq(privateTraderSignalOutboxTable.callId, callId),
    eq(privateTraderSignalOutboxTable.status, "pending"),
    eq(privateTraderSignalOutboxTable.nextAttemptAt, leaseUntil));
  const delivered = await postPrivateTraderSignal(row.payload as ReturnType<typeof buildPrivateTraderSignal>);
  if (delivered) {
    await db.update(privateTraderSignalOutboxTable).set({ status: "sent", sentAt: new Date(), attempts: row.attempts + 1 })
      .where(ownsLease);
  } else {
    const delayMs = Math.min(3600_000, 30_000 * 2 ** Math.min(row.attempts, 7));
    await db.update(privateTraderSignalOutboxTable).set({ attempts: row.attempts + 1,
      nextAttemptAt: new Date(Date.now() + delayMs) })
      .where(ownsLease);
  }
  return delivered;
}

let outboxTimer: NodeJS.Timeout | null = null;
let outboxInFlight = false;
export async function pollPrivateTraderOutboxOnce(now = new Date()): Promise<number> {
  if (outboxInFlight || !process.env["PRIVATE_TRADER_WEBHOOK_URL"]) return 0;
  outboxInFlight = true;
  try {
    const pending = await db.select({ callId: privateTraderSignalOutboxTable.callId })
      .from(privateTraderSignalOutboxTable)
      .where(and(eq(privateTraderSignalOutboxTable.status, "pending"),
        lte(privateTraderSignalOutboxTable.nextAttemptAt, now)))
      .orderBy(asc(privateTraderSignalOutboxTable.nextAttemptAt)).limit(100);
    let sent = 0;
    for (const item of pending) if (await deliverPrivateTraderOutboxCall(item.callId, now)) sent += 1;
    return sent;
  } finally { outboxInFlight = false; }
}

export function startPrivateTraderOutbox(): void {
  if (outboxTimer || !process.env["PRIVATE_TRADER_WEBHOOK_URL"]) return;
  void pollPrivateTraderOutboxOnce().catch(() => {});
  outboxTimer = setInterval(() => { void pollPrivateTraderOutboxOnce().catch(() => {}); }, 30_000);
  outboxTimer.unref?.();
}
