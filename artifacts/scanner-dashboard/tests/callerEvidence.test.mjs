import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

let vite, evidence;
before(async () => {
  vite = await createServer({
    configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true }, esbuild: { jsx: "automatic" },
  });
  evidence = await vite.ssrLoadModule("/src/CallerEvidence.tsx");
});
after(async () => vite?.close());

test("zero denominator is not a zero rate or peak; measured zero stays zero", () => {
  assert.equal(evidence.countedPct(0, 0), "—");
  assert.equal(evidence.countedPeak(0, 0), "—");
  assert.equal(evidence.countedPct(0, 2), "0.0%");
  assert.equal(evidence.countedPct(-2.5, 2), "-2.5%");
  assert.equal(evidence.countedPeak(1.25, 2), "1.25×");
  assert.equal(evidence.countedPeak(NaN, 2), "—");
});

test("prior certification is retained in the UI with historical review counts", () => {
  const props = { evaluation: {
    totalCallsCount: 0, legacyReviewCount: 8, unverifiedCallsCount: 10,
    meetsAllAutomatedCriteria: false,
  }, certified: true };
  const html = renderToStaticMarkup(createElement(evidence.EvidenceReviewNotice, props));
  assert.match(html, /No completed, verified results yet/);
  assert.match(html, /8 older calls awaiting evidence review/);
  assert.match(html, /10 unverified calls excluded/);
  assert.match(html, /categories can overlap/);
  assert.match(html, /Prior certification retained/);
  assert.doesNotMatch(html, /18 unverified/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(evidence.EvidenceReviewNotice,
    { ...props, certified: false })), /Prior certification retained/);
  const partial = renderToStaticMarkup(createElement(evidence.EvidenceReviewNotice,
    { evaluation: { legacyReviewCount: 1 } }));
  assert.match(partial, /1 older calls awaiting evidence review/);
  assert.match(partial, /Some evidence-review counts are unavailable/);
  assert.match(renderToStaticMarkup(createElement(evidence.EvidenceReviewNotice,
    { evaluation: props.evaluation, compact: true, scopeLabel: "All-time review" })), /All-time review/);
});

test("copy action appears only for a verified requested address; proof is not approval", () => {
  const address = "FixtureAddressOnly";
  for (const status of ["missing", "unverified", "mismatch", "unavailable", undefined]) {
    const html = renderToStaticMarkup(createElement(evidence.PayoutWalletEvidence, { address, status }));
    assert.doesNotMatch(html, /button-copy-payout-wallet/);
    assert.match(html, /not payout eligibility or payment approval/);
  }
  const verified = renderToStaticMarkup(createElement(evidence.PayoutWalletEvidence, { address, status: "verified" }));
  assert.match(verified, /button-copy-payout-wallet/);
  assert.match(verified, /Copy verified address/);
  assert.match(verified, /not payout eligibility or payment approval/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(evidence.PayoutWalletEvidence,
    { address: null, status: "verified" })), /button-copy-payout-wallet/);
});

test("unwanted phone character removed from documents but rules art intact", async () => {
  for (const page of ["docs", "privacy", "eula"]) {
    const html = await readFile(new URL(`../public/${page}.html`, import.meta.url), "utf8");
    assert.doesNotMatch(html, /scanny-shades-phone\.webp/);
    assert.match(html, /class="doc-intro"/);
  }
  const rules = await readFile(new URL("../public/rules.html", import.meta.url), "utf8");
  assert.match(rules, /<img[^>]+src="\/images\//);
});
