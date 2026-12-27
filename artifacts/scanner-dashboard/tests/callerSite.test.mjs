import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite;
let DashboardSummary;

before(async () => {
  vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    esbuild: { jsx: "automatic" },
  });
  ({ default: DashboardSummary } = await vite.ssrLoadModule("/src/DashboardSummary.tsx"));
});
after(async () => vite?.close());

function summary(props) {
  return renderToStaticMarkup(createElement(DashboardSummary, {
    overview: null, lastUpdatedAt: null, onRetry() {}, ...props,
  }));
}

test("summary separates loading and initial failure from count values", () => {
  const loading = summary({ loading: true });
  assert.match(loading, /Loading caller data/);
  assert.doesNotMatch(loading, /summary-certified|Retry/);
  const failed = summary({ error: "offline" });
  assert.match(failed, /Caller data unavailable/);
  assert.equal(failed.match(/<button/g)?.length, 1);
  assert.doesNotMatch(failed, /summary-certified|Last successful refresh/);
});

test("summary distinguishes zero, unavailable and stale counts", () => {
  const missing = summary({ overview: {} });
  assert.equal(missing.match(/>—</g)?.length, 2);
  const data = {
    overview: { counts: { certifiedCallers: 128, eligibleCallers: 0 } },
    lastUpdatedAt: new Date("2026-12-27T02:17:16Z"),
  };
  for (const body of [summary(data), summary({ ...data, error: "network" })]) {
    assert.match(body, /summary-certified">128</);
    assert.match(body, /summary-eligible">0</);
    assert.match(body, /2026-12-27T02:17:16.000Z/);
  }
  assert.match(summary({ ...data, error: "network" }), /figures are stale/);
  assert.doesNotMatch(summary(data), /stale|Retry/);
});

test("public guides agree on caller submission, scoring and wallet ownership", async () => {
  for (const page of ["rules", "docs"]) {
    const html = await readFile(new URL(`../public/${page}.html`, import.meta.url), "utf8");
    assert.match(html, /Only the original sender can press (?:<strong>)?Submit/);
    assert.match(html, /120 seconds.+across groups/);
    assert.match(html, /market.cap.+24.hour/i);
    assert.match(html, /separate human approval/);
    assert.match(html, /Hits and misses count toward rates and certification only after the full 24 hours/);
    assert.match(html, /stay in your history for review/);
    assert.match(html, /across groups on that platform/);
    assert.doesNotMatch(html, /15 seconds|recorded price multiple instead/);
  }
});

test("guild hit rate uses counted calls rather than mean profile percentages", async () => {
  const { summarizeGuild } = await import("../src/callOutcomes.ts");
  const profile = (totalCalls, positiveCallsCount) => ({
    totalCalls, certification: { positiveCallsCount }, bestAthMultiplier: 2,
  });
  assert.equal(summarizeGuild([profile(1, 1), profile(9, 0), profile(0, 0)]).hitRatePct, 10);
  assert.equal(summarizeGuild([profile(0, 0)]).hitRatePct, null);
  assert.equal(summarizeGuild([profile(2, 0)]).hitRatePct, 0);
});

test("only verified cap outcomes qualify for peak display and ranking", async () => {
  const { peakText, topVerifiedCall } = await import("../src/callOutcomes.ts");
  const unknown = { entryMarketCapUsd: 100, athMultiplier: 1 };
  const tracking = { ...unknown, outcomeStatus: "tracking" };
  const unverified = { ...unknown, outcomeStatus: "unverified", athMultiplier: 50 };
  const verified = { ...unknown, outcomeStatus: "verified", athMultiplier: 1.5 };
  const invalid = { ...verified, entryMarketCapUsd: 0, athMultiplier: 60 };
  const unresolved = [unknown, tracking, unverified, invalid];
  assert.deepEqual(unresolved.map(peakText), ["Unverified", "Tracking", "Unverified", "Unverified"]);
  assert.equal(topVerifiedCall(unresolved), null);
  assert.equal(topVerifiedCall([...unresolved, verified]), verified);
  assert.equal(peakText(verified), "1.50×");
});
