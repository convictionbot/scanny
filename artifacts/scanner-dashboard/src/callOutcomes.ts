import type { CalloutFeedEntry, LeaderboardEntry } from "./types";

type Observation = Pick<CalloutFeedEntry, "athMultiplier" | "entryMarketCapUsd" | "outcomeStatus">;

export function verifiedPeak(call: Observation): number | null {
  return call.outcomeStatus === "verified" &&
    Number.isFinite(call.entryMarketCapUsd) && call.entryMarketCapUsd > 0 &&
    Number.isFinite(call.athMultiplier) && call.athMultiplier >= 1
    ? call.athMultiplier
    : null;
}

export function peakText(call: Observation): string {
  const peak = verifiedPeak(call);
  if (peak !== null) return `${peak.toFixed(2)}×`;
  return call.outcomeStatus === "tracking" ? "Tracking" : "Unverified";
}

export function topVerifiedCall(calls: CalloutFeedEntry[]): CalloutFeedEntry | null {
  return calls.reduce<CalloutFeedEntry | null>((best, call) => {
    const peak = verifiedPeak(call);
    return peak !== null && (!best || peak > best.athMultiplier) ? call : best;
  }, null);
}

// GuildsPanel requests the all-time leaderboard. Weight each counted call
// equally and omit empty profiles from the denominator.
export function summarizeGuild(entries: LeaderboardEntry[]) {
  const calls = entries.reduce((total, entry) => total + entry.totalCalls, 0);
  const hits = entries.reduce((total, entry) => total + entry.certification.positiveCallsCount, 0);
  return {
    calls,
    callers: entries.length,
    hitRatePct: calls ? (hits / calls) * 100 : null,
    bestAth: entries.reduce((best, entry) => entry.totalCalls ? Math.max(best, entry.bestAthMultiplier) : best, 0),
  };
}
