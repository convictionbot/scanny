import type { Call, CallOutcomeSnapshot, CallPeakObservation } from "@workspace/db/schema";

export const CALL_WINDOW_MS = 24 * 60 * 60 * 1000;
export const HIT_THRESHOLD_MULTIPLIER = 1.5;

export type PriorCall = Pick<Call, "id" | "calledAt" | "mint" | "entryMarketCapUsd" | "entryPriceUsd">;

export function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

// Only the observation writers can mark evidence verified, after matching the
// linked submission's pool, source and valuation. Null means legacy/unknown.
function verified(observation: CallOutcomeSnapshot | CallPeakObservation) {
  return observation.quoteQuality === "verified" &&
    observation.marketCapBasis === "market_cap" &&
    (observation.source === "geckoterminal" || observation.source === "jupiter") &&
    !!observation.pairAddress && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(observation.pairAddress) &&
    positive(observation.priceUsd) && positive(observation.marketCapUsd);
}

export function inPriorCallWindow(call: Pick<Call, "calledAt">, observedAt: Date, decisionMs: number) {
  const start = call.calledAt.getTime();
  const observed = observedAt.getTime();
  return observed > start && observed <= start + CALL_WINDOW_MS && observed <= decisionMs;
}

// A hit is conclusive immediately. Before expiry a nonhit is still tracking.
// After expiry, no liquid in-window checkpoint means unknown, never a loss.
export function priorCallEvidence(call: PriorCall, snapshots: CallOutcomeSnapshot[],
  peaks: CallPeakObservation[], decisionMs: number) {
  if (!positive(call.entryPriceUsd) || !positive(call.entryMarketCapUsd)) return null;
  let best = 1;
  let observedAt: Date | null = null;
  let covered = false;
  function observe(cap: number, at: Date) {
    const multiple = cap / call.entryMarketCapUsd;
    if (Number.isFinite(multiple) && (multiple > best || (multiple === best && observedAt && at < observedAt))) {
      best = multiple;
      observedAt = at;
    }
  }
  for (const snap of snapshots) {
    if (snap.callId !== call.id || snap.mint !== call.mint || snap.pairDead !== false ||
        !positive(snap.liquidityUsd) || !positive(snap.returnMultiple) || !verified(snap) ||
        !(snap.targetAt > call.calledAt && snap.capturedAt >= snap.targetAt) ||
        !inPriorCallWindow(call, snap.capturedAt, decisionMs)) continue;
    covered = true;
    observe(snap.marketCapUsd!, snap.capturedAt);
  }
  for (const peak of peaks) {
    if (peak.callId !== call.id || !verified(peak) || !inPriorCallWindow(call, peak.observedAt, decisionMs)) continue;
    observe(peak.marketCapUsd, peak.observedAt);
  }
  const resolved = covered && decisionMs >= +call.calledAt + CALL_WINDOW_MS;
  const hit = (threshold: number) => best >= threshold ? 1 : resolved ? 0 : null;
  return hit(HIT_THRESHOLD_MULTIPLIER) === null ? null : { best, observedAt: observedAt as Date | null, hit };
}
