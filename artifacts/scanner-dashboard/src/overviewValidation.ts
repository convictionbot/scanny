import type { OverviewResponse } from "./types";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function bot(value: unknown): value is Record<string, unknown> {
  return record(value) && typeof value.connected === "boolean" &&
    (value.botTag === null || typeof value.botTag === "string") &&
    (value.lastError === null || typeof value.lastError === "string");
}

// The three requests form one snapshot. Reject an incomplete response before
// changing any of the displayed figures or their last successful refresh.
export function validOverview(value: unknown): value is OverviewResponse {
  if (!record(value) || !record(value.counts) || !record(value.botStatus)) return false;
  const { totalCallers, certifiedCallers, eligibleCallers, recentCallouts } = value.counts;
  const { discord, telegram } = value.botStatus;
  return count(totalCallers) && count(certifiedCallers) && count(eligibleCallers) &&
    count(recentCallouts) && certifiedCallers + eligibleCallers <= totalCallers &&
    bot(discord) && count(discord.guildCount) &&
    (discord.mode === "live_discord" || discord.mode === "offline") &&
    bot(telegram) && validLeaderboard(value.topCallers);
}

function caller(value: unknown): value is Record<string, unknown> {
  return record(value) && (value.profileId === undefined || value.profileId === null ||
    (count(value.profileId) && value.profileId > 0)) && typeof value.username === "string" &&
    typeof value.displayName === "string" && typeof value.certificationStatus === "string";
}

export function validLeaderboard(entries: unknown): boolean {
  return Array.isArray(entries) && entries.every(row =>
    record(row) && caller(row.caller) && count(row.caller.id) &&
    count(row.rank) && count(row.totalCalls) &&
    (row.certification === undefined || (record(row.certification) &&
      (row.certification.legacyReviewCount === undefined || count(row.certification.legacyReviewCount)))) &&
    Number.isFinite(row.hitRatePct) && Number.isFinite(row.aggregateReturnPct) &&
    Number.isFinite(row.bestAthMultiplier));
}

export function validCalls(calls: unknown): boolean {
  return Array.isArray(calls) && calls.every(row =>
    record(row) && count(row.id) && typeof row.name === "string" &&
    typeof row.symbol === "string" && typeof row.mint === "string" &&
    typeof row.calledAt === "string" && Number.isFinite(Date.parse(row.calledAt)) &&
    Number.isFinite(row.entryMarketCapUsd) && Number.isFinite(row.currentMarketCapUsd) &&
    Number.isFinite(row.athMultiplier) && Number.isFinite(row.currentMultiplier) &&
    (row.netReturnPct === null || Number.isFinite(row.netReturnPct)) &&
    (row.caller === null || caller(row.caller)));
}
