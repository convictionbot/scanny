import assert from "node:assert/strict";
import { test } from "node:test";
import { isWorkspaceRoute, signedInDestination } from "../src/siteRoutes.ts";
import { validOverview, validLeaderboard, validCalls } from "../src/overviewValidation.ts";

const url = path => new URL(path, "https://scanny.cash");
const online = { connected: true, botTag: "Scanny", lastError: null };
const counts = { totalCallers: 2, certifiedCallers: 1, eligibleCallers: 1, recentCallouts: 0 };
const botStatus = { telegram: online, discord: { ...online, guildCount: 3, mode: "live_discord" } };
const snapshot = { counts, botStatus, topCallers: [] };

test("home stays public while login and Discord callback lead to the gated dashboard", () => {
  for (const path of ["/", "/?ref=discord", "/#rules"]) {
    assert.equal(isWorkspaceRoute(url(path)), false);
    assert.equal(signedInDestination(url(path)), null);
  }
  for (const path of ["/login", "/login/", "/?discord_signed_in=owner", "/login?discord_error=state"]) {
    assert.equal(isWorkspaceRoute(url(path)), true);
    assert.equal(signedInDestination(url(path)), "/dashboard");
  }
  assert.equal(isWorkspaceRoute(url("/dashboard")), true);
  assert.equal(signedInDestination(url("/dashboard")), null);
});

test("scan-card links keep their destination through login", () => {
  for (const path of ["/#scan-cards", "/login#scan-cards", "/dashboard#scan-cards", "/?discord_signed_in=viewer#scan-cards"]) {
    assert.equal(isWorkspaceRoute(url(path)), true);
    assert.equal(signedInDestination(url(path)), "/dashboard#scan-cards");
  }
});

test("a valid disconnected bot and a real zero count are distinct from missing data", () => {
  assert.equal(validOverview(snapshot), true);
  assert.equal(validOverview({
    counts: { totalCallers: 0, eligibleCallers: 0, certifiedCallers: 0, recentCallouts: 0 },
    botStatus: { ...botStatus, telegram: { ...online, connected: false, lastError: "offline" } },
    topCallers: [],
  }), true);
});

test("malformed payloads cannot advance the live overview", () => {
  for (const value of [null, [], {}, { ...snapshot, botStatus: null },
    { ...snapshot, botStatus: { ...botStatus, telegram: { ...online, connected: "yes" } } },
    { ...snapshot, botStatus: { ...botStatus, discord: {} } },
    { ...snapshot, topCallers: [null] }, { ...snapshot, topCallers: undefined },
    { ...snapshot, counts: { ...counts, totalCallers: 1 } }]) {
    assert.equal(validOverview(value), false);
  }
  for (const invalid of [-1, 1.5, false, "1", null, undefined, Infinity, NaN]) {
    assert.equal(validOverview({ ...snapshot, counts: { ...counts, eligibleCallers: invalid } }), false);
  }
  assert.equal(validLeaderboard([{}]), false);
  assert.equal(validCalls([{}]), false);
  assert.equal(validCalls([]), true);
});

test("a missing caller is valid but malformed rows cannot crash the call feed", () => {
  const caller = { username: "jane", displayName: "Jane", certificationStatus: "eligible" };
  const call = {
    id: 1, caller, mint: "M", symbol: "TOK", name: "Token", calledAt: "2026-01-01T00:00:00Z",
    currentMultiplier: 1, athMultiplier: 1, entryMarketCapUsd: 1, currentMarketCapUsd: 1, netReturnPct: null,
  };
  const row = {
    caller: { ...caller, id: 1 }, rank: 1, totalCalls: 0, hitRatePct: 0,
    aggregateReturnPct: 0, bestAthMultiplier: 0,
  };
  assert.equal(validCalls([call, { ...call, caller: null }]), true);
  assert.equal(validLeaderboard([row]), true);
  for (const field of ["name", "id", "currentMultiplier", "athMultiplier"]) {
    assert.equal(validCalls([{ ...call, [field]: {} }]), false);
  }
  const invalid = { ...caller, id: 1, certificationStatus: {} };
  assert.equal(validCalls([{ ...call, caller: invalid }]), false);
  assert.equal(validOverview({ ...snapshot, topCallers: [{ ...row, caller: invalid }] }), false);
  assert.equal(validLeaderboard([{ ...row, caller }]), false);
});
