import { describe, expect, it, vi } from "vitest";
import { fetchBatchTokenQuotes, pollCallOutcomesOnce, quoteQuality, stopCallOutcomeTracker } from "../services/callOutcomeTracker";
import { parseMarkets, tradedPoolMinutes } from "../services/geckoMarket";
import * as marketData from "../services/marketData";
import { scanSolanaTokenLive } from "../services/solanaScanner";
import { marketFixture } from "./marketFixture";
import { callOutcomeSnapshotsTable, callPeakObservationsTable, callsTable } from "@workspace/db/schema";

const db = vi.hoisted(() => ({
  transaction: vi.fn(), execute: vi.fn(), select: vi.fn(), insert: vi.fn(), update: vi.fn(),
}));
vi.mock("@workspace/db", () => ({ db }));

const mint = "M".repeat(32);
const other = "N".repeat(32);
const pool = "P".repeat(32);
const minute = 1_740_000_000;
const start = minute * 1000 + 1;
const end = start + 300_000;
const feed = (rows: number[][], base = mint) => Response.json({
  meta: { base: { address: base }, quote: { address: other } },
  data: { attributes: { ohlcv_list: rows } },
});

describe("independent pool price evidence", () => {
  it("keeps only whole post-call minutes with trades and valid USD prices", async () => {
    const data = await tradedPoolMinutes(mint, pool, start, end, async url => {
      const request = new URL(String(url));
      expect(request.pathname).toMatch("/pools/" + pool + "/ohlcv/minute");
      expect(request.searchParams.get("token")).toBe(mint);
      expect(request.searchParams.get("before_timestamp")).toBe(String(minute + 299));
      return feed([
        [minute + 300, 1, 50, 1, 1, 90], // outside the window
        [minute + 240, 1, 2, 1, 1, 0], // no trades
        [minute + 180, 3, 1, 1, 1, 4], // high below open
        [minute + 120, 0.000007129, 0.00001361425, 0.000007, 0.0000127, 610],
        [minute + 60, 0.000007129, 0.000008, 0.000007, 0.0000079, 20],
        [minute, 1, 100, 1, 1, 90], // may predate the call
      ]);
    });
    expect(data.map(c => c.startSec)).toEqual([minute + 60, minute + 120]);
    expect(data[1]!.highUsd / 0.000007129).toBeCloseTo(1.91, 2);
  });

  it("does not turn wrong-token, conflicting or unavailable data into misses", async () => {
    const row = [minute + 60, 1, 2, 1, 2, 5];
    await expect(tradedPoolMinutes(mint, pool, start, end, async () => feed([row], other))).rejects.toThrow("mint");
    await expect(tradedPoolMinutes(mint, pool, start, end, async () =>
      feed([row, [minute + 60, 1, 3, 1, 2, 5]]))).rejects.toThrow("Conflicting");
    await expect(tradedPoolMinutes(mint, pool, start, end, async () =>
      new Response(null, { status: 429 }))).rejects.toThrow("429");
    expect(await tradedPoolMinutes(mint, pool, start, end, async () => feed([]))).toEqual([]);
    await expect(tradedPoolMinutes(mint, "../bad", start, end)).rejects.toThrow("Invalid");
  });

  it("pages a full day with no overlap or gap", async () => {
    const pages: number[][] = [];
    const t = minute * 1000;
    await tradedPoolMinutes(mint, pool, t, t + 86_400_000, async url => {
      const params = new URL(String(url)).searchParams;
      pages.push([Number(params.get("limit")), Number(params.get("before_timestamp"))]);
      return feed([]);
    });
    expect(pages).toEqual([[1000, minute + 59_999], [440, minute + 86_399]]);
  });
});

describe("outcome quote coverage", () => {
  it("fills only missing or illiquid mints without replacing good primary quotes", async () => {
    const requests: string[] = [];
    const results = await fetchBatchTokenQuotes([mint, other, other], async url => {
      requests.push(String(url));
      if (requests.length === 1) return Response.json([
        { id: mint, usdPrice: 2, liquidity: 40 },
        { id: other, usdPrice: 100, liquidity: 0 },
      ]);
      return Response.json(marketFixture(other, 3, 50));
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain("multi/" + other + "?");
    expect(results.get(mint)).toMatchObject({ priceUsd: 2, liquidityUsd: 40 });
    expect(results.get(other)).toMatchObject({ priceUsd: 3, liquidityUsd: 50 });
  });

  it("keeps a partial batch when the second provider is unavailable", async () => {
    const results = await fetchBatchTokenQuotes([mint, other], async url =>
      String(url).includes("api.jup.ag") ? Response.json([{ id: mint, usdPrice: 3, liquidity: 40 }])
        : new Response(null, { status: 429 }));
    expect([...results.keys()]).toEqual([mint]);
  });

  it("limits extra requests to one batch and leaves the open-position monitor unchanged", async () => {
    const mints = Array.from({ length: 65 }, (_, i) => mint + String(i + 11).replaceAll("0", "X"));
    const fetcher = vi.fn(async (url: Parameters<typeof fetch>[0]) => String(url).includes("api.jup.ag")
      ? Response.json([]) : Response.json({ data: [] }));
    expect((await fetchBatchTokenQuotes(mints, fetcher)).size).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(4);
    fetcher.mockClear();
    await marketData.quotesFor(mints, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});

describe.each(["geckoterminal", "jupiter"] as const)("shared %s preview", source => {
  it.each([
    { timing: "pre-entry", entryMs: 50, peak: false, checkpoint: false },
    { timing: "pre-target", entryMs: 50 - 300_000, peak: true, checkpoint: false },
    { timing: "on target", entryMs: -300_000, peak: true, checkpoint: true },
  ])("checks the original dispatch time of a $timing quote", async ({ entryMs, peak, checkpoint }) => {
    vi.useFakeTimers();
    vi.setSystemTime(start);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const dispatched: number[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/tokens/multi/") && source === "jupiter") return new Response(null, { status: 503 });
      if (!url.includes("/tokens/multi/") && !url.includes("api.jup.ag")) return Response.json({});
      dispatched.push(Date.now());
      await held;
      return Response.json(source === "jupiter"
        ? [{ id: mint, usdPrice: 2, mcap: 100_000, liquidity: 500, graduatedPool: pool }]
        : marketFixture(mint, 2, 500, pool));
    });
    const call = {
      id: 1, mint, callerId: 7, guildId: "g", calledAt: new Date(start + entryMs),
      entryPriceUsd: 1, entryMarketCapUsd: 50_000,
      entry: { source, pairAddress: pool, marketCapBasis: "market_cap" },
      athMultiplier: 1, athMarketCapUsd: 50_000, athPriceUsd: 1,
    };
    db.transaction.mockImplementation(async work => work(db));
    db.execute.mockResolvedValue({ rows: [] });
    db.select
      .mockReturnValueOnce({ from: () => ({ where: () => ({ orderBy: async () => [call] }) }) })
      .mockReturnValueOnce({ from: () => ({ where: async () => [] }) })
      .mockReturnValue({ from: () => ({ where: () => ({ limit: async () => [] }) }) });
    db.update.mockReturnValue({ set: () => ({ where: async () => [] }) });
    const inserted = vi.fn(() => ({ onConflictDoUpdate: () => ({ returning: async () => [{ id: 1 }] }) }));
    db.insert.mockReturnValue({ values: inserted });
    try {
      const preview = marketData.quotesFor([mint], fetch, "scan");
      await vi.advanceTimersByTimeAsync(100);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]).toBeLessThan(start + 50);
      const laterScan = scanSolanaTokenLive(mint, { webacyApiKey: "" });
      const poll = pollCallOutcomesOnce();
      await vi.advanceTimersByTimeAsync(100);
      release();
      const [, scan, result] = await Promise.all([preview, laterScan, poll]);
      expect(dispatched).toHaveLength(1);
      expect(scan.quoteRequestedAtMs).toBe(dispatched[0]);
      expect(result.snapshotsRecorded).toBe(Number(checkpoint));
      const verifiedPeak = source === "geckoterminal" && peak;
      expect(db.update).toHaveBeenCalledTimes(Number(verifiedPeak));
      expect(db.insert.mock.calls.filter(([table]) => table === callPeakObservationsTable)).toHaveLength(Number(verifiedPeak));
      if (source === "jupiter" && checkpoint) {
        expect(inserted).toHaveBeenCalledWith(expect.objectContaining({quoteQuality:"unbound_token_quote"}));
      }
    } finally {
      release();
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetAllMocks();
    }
  });
});

describe("official call peak deadline", () => {
  // Times relative to the 24h deadline. The scheduler runs before batch quotes arrive.
  it.each([
    { pollMs: -60_000, receivedMs: -60_000, score: true },
    { pollMs: -60_000, receivedMs: 60_000, score: false },
    { pollMs: 0, receivedMs: 0, score: true },
    { pollMs: 0, receivedMs: 1, score: false },
    { pollMs: 60_000, receivedMs: 60_000, score: false },
  ])("poll $pollMs ms, receipt $receivedMs ms, score $score", async ({ pollMs, receivedMs, score }) => {
    const expiry = Date.parse("2026-01-02T00:00:00Z");
    const receivedAt = new Date(expiry + receivedMs);
    const call = {
      id: 1, mint, callerId: 7, guildId: "g", calledAt: new Date("2026-01-01T00:00:00Z"),
      entryPriceUsd: 1, entryMarketCapUsd: 50_000,
      entry: { source: "geckoterminal", pairAddress: "A".repeat(32), marketCapBasis: "market_cap" },
      athMultiplier: 1.1, athMarketCapUsd: 55_000, athPriceUsd: 1.1,
    };
    const market = parseMarkets(marketFixture(mint, 2, 500), [mint]).get(mint)!;
    const quotes = vi.spyOn(marketData, "quotesFor").mockResolvedValue(
      new Map([[mint, { ...market, source: "geckoterminal" as const, requestedAtMs: expiry + pollMs, receivedAt }]]),
    );
    const eligibilityLookup = vi.fn(async () => []);
    const checkpoint = vi.fn(() => ({ onConflictDoUpdate: () => ({ returning: async () => [{ id: 1 }] }) }));
    db.transaction.mockImplementation(async work => work(db));
    db.execute.mockResolvedValue({ rows: [] }); // No independent scan evidence.
    db.select
      .mockReturnValueOnce({ from: () => ({ where: () => ({ orderBy: async () => [call] }) }) })
      .mockReturnValueOnce({ from: () => ({ where: async () => [] }) })
      .mockReturnValueOnce({ from: () => ({ where: () => ({ limit: eligibilityLookup }) }) });
    db.update.mockReturnValue({ set: () => ({ where: async () => [] }) });
    db.insert.mockImplementation(table => ({
      values: table === callOutcomeSnapshotsTable ? checkpoint : async () => undefined,
    }));
    try {
      const result = await pollCallOutcomesOnce(new Date(expiry + pollMs));
      expect(result.snapshotsRecorded).toBe(pollMs >= 0 ? 1 : 0);
      if (pollMs >= 0) {
        expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({
          source: "geckoterminal", pairAddress: "A".repeat(32), marketCapBasis: "market_cap",
          quoteQuality: score ? "verified" : "late",
          horizon: "24h", capturedAt: receivedAt, captureLagSec: receivedMs / 1000,
          returnMultiple: 2, priceUsd: 2, athMultipleSoFar: score ? 2 : 1.1,
        }));
      }
      expect(db.update).toHaveBeenCalledTimes(Number(score));
      expect(db.insert.mock.calls.filter(([table]) => table === callPeakObservationsTable)).toHaveLength(Number(score));
      expect(eligibilityLookup).toHaveBeenCalledTimes(Number(pollMs >= 0));
    } finally {
      stopCallOutcomeTracker();
      quotes.mockRestore();
      vi.resetAllMocks();
    }
  });
});


it("bounds maturity checks after restart, coalesces each group and retries failed lookups", async () => {
  const now = new Date("2026-01-02T12:00:00Z");
  // Outside the final capture lag, still inside the 32-hour restart window.
  const calls = Array.from({ length: 35 }, (_, i) => ({
    id: i + 1, callerId: Math.max(i, 1), guildId: "g", calledAt: new Date(+now - 31 * 3_600_000),
  }));
  const lookup = vi.fn(async () => []).mockRejectedValueOnce(new Error("temporary database error"));
  db.execute.mockResolvedValue({ rows: [] });
  db.select.mockImplementation(() => ({
    from: (table: unknown) => ({
      where: () => table === callsTable ? { orderBy: async () => calls }
        : table === callOutcomeSnapshotsTable ? [] : { limit: lookup },
    }),
  }));
  try {
    await pollCallOutcomesOnce(now);
    expect(lookup).toHaveBeenCalledTimes(32);
    await pollCallOutcomesOnce(new Date(+now + 60_000));
    expect(lookup).toHaveBeenCalledTimes(35); // 34 groups plus one retry
    await pollCallOutcomesOnce(new Date(+now + 120_000));
    expect(lookup).toHaveBeenCalledTimes(35);
  } finally {
    stopCallOutcomeTracker();
    vi.resetAllMocks();
  }
});

it("does not score a changed pool, basis, unsupported price or fallback provider", () => {
  const entry = { source: "geckoterminal", pairAddress: pool, marketCapBasis: "market_cap" } as const;
  const quote = { ...entry, mint, marketCapUsd: 100, priceUsd: 5, liquidityUsd: 1,
    volume5mUsd: null, volume1hUsd: null, requestedAtMs: Date.now(), receivedAt: new Date() };
  expect(quoteQuality(entry, quote)).toBe("verified");
  expect(quoteQuality(null, quote)).toBe("missing_entry");
  expect(quoteQuality(entry, { ...quote, pairAddress: other })).toBe("pool_mismatch");
  expect(quoteQuality(entry, { ...quote, marketCapUsd: null })).toBe("unsupported_basis");
  expect(quoteQuality(entry, { ...quote, marketCapBasis: "fdv" })).toBe("unsupported_basis");
  expect(quoteQuality({ ...entry, marketCapBasis: "fdv" }, quote)).toBe("unsupported_basis");
  expect(quoteQuality(entry, { ...quote, source: "jupiter" })).toBe("source_mismatch");
  expect(quoteQuality({ ...entry, source: "jupiter" }, { ...quote, source: "jupiter" })).toBe("unbound_token_quote");
  expect(quoteQuality(entry, { ...quote, liquidityUsd: 0 })).toBe("unexecutable");
});
