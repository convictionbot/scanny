import { marketFixture } from "./marketFixture";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPrivateTraderSignal, calculatePriorCallerStats } from "../services/privateTraderSignal";
import { revalidateScanWebacy, scanSolanaTokenLive } from "../services/solanaScanner";
import { buildCanonicalScanCard } from "../services/scanCardModel";
import {
  fetchWebacyScanMetrics,
  mapWebacyTradingLiteToMetrics,
  resetWebacyCacheForTests,
  type WebacyTradingLiteResponse,
} from "../services/webacyMetrics";

vi.mock("@workspace/db", () => ({ db: {} }));

it("keeps authority status unknown when providers supply no proof", async () => {
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const fetchImpl: typeof fetch = async (input) => {
    const host = new URL(String(input)).hostname;
    if (new URL(String(input)).hostname === "api.geckoterminal.com") return Response.json(marketFixture(mint, 0.01, 50000));
    if (host === "rugcheck.xyz" || host.endsWith(".rugcheck.xyz")) return Response.json({ score_normalised: 4, risks: [] });
    return Response.json({ result: { value: null } });
  };
  const scan = await scanSolanaTokenLive(mint, { fetchImpl, webacyApiKey: "", rpcUrl: "http://localhost:8899" });
  expect(scan.mintAuthorityRevoked).toBeNull();
  expect(scan.freezeAuthorityRevoked).toBeNull();
});

describe("mapWebacyTradingLiteToMetrics", () => {
  it("maps trading-lite fields onto the scan metrics shape", () => {
    const raw: WebacyTradingLiteResponse = {
      CA: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      DA: "DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj",
      Top10Holders: 40.43,
      TotalHolders: 1020498,
      SniperPercentageHolding: 1.5,
      SniperPercentageOnLaunch: 2,
      SniperConfidence: 88,
      SniperAddresses: [
        { address: "a", initiallyAcquiredPercentage: 1, currentHoldingPercentage: 0 },
        { address: "b", initiallyAcquiredPercentage: 1, currentHoldingPercentage: 0.5 },
      ],
      BundlerPercentageHolding: 0.06,
      BundlerPercentageOnLaunch: 3.2,
      BundlerAddresses: [{ address: "x" }, { address: "y" }, { address: "z" }],
      DevHoldingPercentage: 0,
      DevLaunched24Hours: 1,
      buy_sell_taxes: {
        has_buy_tax: true,
        has_sell_tax: true,
        has_transfer_tax: false,
        buy_tax_percentage: 3,
        sell_tax_percentage: 3,
        transfer_tax_percentage: 0,
      },
      pool_fees: {
        dex: "raydium",
        trade_fee_percentage: 0.25,
        creator_fee_percentage: 0,
        total_fee_percentage: 0.25,
      },
      total_effective_fee_percentage: 6.25,
      mintable: false,
      freezable: true,
    };

    const mapped = mapWebacyTradingLiteToMetrics(raw);
    expect(mapped.top10HolderPct).toBe(40.43);
    expect(mapped.mintable).toBe(false);
    expect(mapped.freezable).toBe(true);
    expect(mapped.deployerAddress).toBe("DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj");
    expect(mapped.totalEffectiveFeePct).toBe(6.25);
    expect(mapped.metrics).toEqual({
      pumpCurvePct: null,
      holderCount: 1020498,
      topHolderPercentages: [40.43],
      averageTopHolderAgeWeeks: null,
      snipers: { count: 2, percentage: 1.5 },
      bundlers: { count: 3, percentage: 0.06, initialPercentage: 3.2 },
      insiders: { count: null, percentage: null },
      freshWallets: {
        count: null,
        percentage: null,
        initialPercentage: null,
      },
      devPercentage: 0,
      sniperConfidence: 88,
      deployerAddress: "DfMxre4cKmvogbLrPigxmibVTTQDuzjdXojWzjCXXhzj",
      devLaunched24Hours: 1,
      buySellTaxes: {
        hasBuyTax: true,
        hasSellTax: true,
        hasTransferTax: false,
        buyTaxPct: 3,
        sellTaxPct: 3,
        transferTaxPct: 0,
      },
      poolFees: {
        dex: "raydium",
        tradeFeePct: 0.25,
        creatorFeePct: 0,
        totalFeePct: 0.25,
      },
      totalEffectiveFeePct: 6.25,
      sniperAddresses: [
        { address: "a", initiallyAcquiredPct: 1, currentHoldingPct: 0 },
        { address: "b", initiallyAcquiredPct: 1, currentHoldingPct: 0.5 },
      ],
      bundlerAddresses: [
        { address: "x", initiallyAcquiredPct: null, currentHoldingPct: null },
        { address: "y", initiallyAcquiredPct: null, currentHoldingPct: null },
        { address: "z", initiallyAcquiredPct: null, currentHoldingPct: null },
      ],
    });
  });

  it("returns null metrics when the payload has no usable signals", () => {
    expect(mapWebacyTradingLiteToMetrics({})).toEqual({
      metrics: null,
      top10HolderPct: null,
      mintable: null,
      freezable: null,
      deployerAddress: null,
      totalEffectiveFeePct: null,
      error: null,
    });
    expect(mapWebacyTradingLiteToMetrics(null).metrics).toBeNull();
  });
});

describe("Webacy bot-scan details", () => {
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const lite = {
    TotalHolders: 320, Top10Holders: 12, SniperPercentageHolding: 1,
    BundlerPercentageHolding: 2, DevHoldingPercentage: 3, mintable: false, freezable: false,
  };
  const holders = {
    token_address: mint, total_holders_count: 321,
    first_buyers_analysis: {
      unique_buyers_count: 50, buyers_still_holding_count: 9, current_holding_percentage: 25.09,
      bundled_current_holding_percentage: 91, snipers_current_holding_percentage: 82,
      dev_holdings_percentage: 76, wallets: ["do not publish"],
    },
    top_10_holders_analysis: { percentageHeldByTop10: 99 },
  };
  const history = {
    risk: { overallRisk: 14.14213562373095 },
    metadata: { chain: "sol", contract_address: mint },
    metrics: { current_price: 99999 },
  };
  const fields = { webacyRisk: history.risk.overallRisk, earlyBuyers: 50, earlyHoldingPct: 25.09, earlyRetention: 9 };
  const missing = { webacyRisk: null, earlyBuyers: null, earlyHoldingPct: null, earlyRetention: null };

  afterEach(() => {
    vi.useRealTimers();
    resetWebacyCacheForTests();
  });

  it("opts in explicitly, shares pending requests and independently expires the lite cache", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-07T00:01:00Z"));
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const path = new URL(String(input)).pathname;
      return Response.json(path.startsWith("/tokens/") ? history : path.startsWith("/holder-analysis/") ? holders : lite);
    });
    const scan = (enabled = false) => fetchWebacyScanMetrics(mint, "fixture", fetchImpl, enabled);
    await fetchWebacyScanMetrics(mint, "", fetchImpl, true);
    expect(fetchImpl).not.toHaveBeenCalled();
    const quick = scan();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const full = Promise.all([scan(true), scan(true)]);
    expect((await quick).metrics?.webacyRisk).toBeUndefined();
    expect((await full)[0]?.metrics).toMatchObject(fields);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const root = "https://api.webacy.com";
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      root + "/trading-lite/" + mint + "?chain=sol",
      root + "/holder-analysis/" + mint + "?chain=sol",
      root + "/tokens/" + mint + "?chain=sol&metrics-date=07-03-2026",
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("x-api-key")).toBe("fixture");
    }
    vi.advanceTimersByTime(60_001);
    await scan(true);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(240_000);
    await scan(true);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true, true);
    expect(fetchImpl).toHaveBeenCalledTimes(7);
  });

  it("preserves decision inputs and limits private history to scalar values", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetchImpl: typeof fetch = async input => {
      const url = new URL(String(input));
      if (url.host === "api.webacy.com") {
        return Response.json(url.pathname.startsWith("/tokens/") ? history :
          url.pathname.startsWith("/holder-analysis/") ? holders : lite);
      }
      if (new URL(String(input)).hostname === "api.geckoterminal.com") return Response.json(marketFixture(mint, 0.01, 50000));
      if (url.host === "api.rugcheck.xyz") return Response.json({ score_normalised: 4, risks: [] });
      return Response.json({ result: { value: null } });
    };
    const options = { fetchImpl, webacyApiKey: "fixture", rpcUrl: "http://localhost:8899" };
    const base = await scanSolanaTokenLive(mint, options);
    const scan = await scanSolanaTokenLive(mint, { ...options, includeWebacyDetails: true });
    expect(scan).toEqual({ ...base, webacyEvidence: { ...base.webacyEvidence, holderAnalysis: scan.webacyEvidence?.holderAnalysis, tokenHistory: scan.webacyEvidence?.tokenHistory }, solanaTrackerMetrics: { ...base.solanaTrackerMetrics, ...fields } });
    expect(scan.solanaTrackerMetrics?.freshWallets.count).toBeNull();
    expect(scan.solanaTrackerMetrics?.insiders.count).toBeNull();
    const calledAt = new Date();
    type Input = Parameters<typeof buildPrivateTraderSignal>[0];
    const payload = buildPrivateTraderSignal({
      scan, thesisText: null,
      call: { id: 1, mint, calledAt, callerId: 4, isFirstCall: true } as Input["call"],
      caller: { certificationStatus: "certified" } as Input["caller"],
      stats: calculatePriorCallerStats({ at: calledAt, history: [], snapshots: [], multiCallerCount1h: 0 }),
    });
    expect(payload.scan.webacy).toEqual({ bundlerPct: 2, sniperPct: 1, devPct: 3, holderCount: 320, ...fields });
  });

  it("bounds slow optional requests without discarding the other source", async () => {
    vi.useFakeTimers();
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/tokens/")) {
        return new Promise<Response>((_, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
        });
      }
      return Response.json(path.startsWith("/holder-analysis/") ? holders : lite);
    };
    const result = fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    await vi.advanceTimersByTimeAsync(2_501);
    expect(await result).toMatchObject({ error: null, metrics: { ...fields, webacyRisk: null, devPercentage: 3 } });
  });

  it.each(["provider_unavailable", "unsupported_token_age", "unknown"])(
    "keeps unavailable %s and unanalyzed risk separate from observed zero", async data_availability => {
      const fetchImpl: typeof fetch = async input => {
        const path = new URL(String(input)).pathname;
        return Response.json(path.startsWith("/tokens/") ? { risk: { overallRisk: 0, analyzed: false } } :
          path.startsWith("/holder-analysis/") ? { ...holders, data_availability } : lite);
      };
      expect((await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true)).metrics).toMatchObject(missing);
    },
  );

  it("retains confirmed zero values even if trading-lite is unavailable", async () => {
    const fetchImpl: typeof fetch = async input => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/trading-lite/")) return new Response(null, { status: 503 });
      return Response.json(path.startsWith("/tokens/") ? { risk: { overallRisk: 0, analyzed: true } } :
        { first_buyers_analysis: { unique_buyers_count: 0, buyers_still_holding_count: 0, current_holding_percentage: 0 } });
    };
    const result = await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    expect(result).toMatchObject({
      error: "HTTP 503", mintable: null, freezable: null, top10HolderPct: null,
      metrics: { webacyRisk: 0, earlyBuyers: 0, earlyHoldingPct: 0, earlyRetention: 0, devPercentage: null },
    });
  });

  it("ignores mismatched token addresses and malformed optional payloads", async () => {
    for (const [holderBody, historyBody] of [
      [{ ...holders, token_address: "other" }, { ...history, metadata: { contract_address: "other" } }],
      [{ first_buyers_analysis: { unique_buyers_count: -1, current_holding_percentage: 101,
        buyers_still_holding_count: 1.5 } }, { risk: { overallRisk: "0" } }],
    ]) {
      const fetchImpl: typeof fetch = async input => {
        const path = new URL(String(input)).pathname;
        return Response.json(path.startsWith("/tokens/") ? historyBody :
          path.startsWith("/holder-analysis/") ? holderBody : lite);
      };
      expect((await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true)).metrics).toMatchObject(missing);
    }
  });

  it("uses long display cache on real scan entry path but refreshes five-minute decision enrichment on Submit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-07T00:01:00Z"));
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.host === "api.webacy.com") return Response.json(url.pathname.startsWith("/tokens/") ? history :
        url.pathname.startsWith("/holder-analysis/") ? holders : lite);
      if (url.hostname === "api.geckoterminal.com") return Response.json(marketFixture(mint, 0.01, 50000));
      if (url.host === "api.rugcheck.xyz") return Response.json({ score_normalised: 4, risks: [] });
      return Response.json({ result: { value: null } });
    });
    const scan = (freshEntry = false) => scanSolanaTokenLive(mint, {
      fetchImpl, webacyApiKey: "fixture", rpcUrl: "http://localhost:8899", includeWebacyDetails: true, freshEntry,
    });
    const webacyCount = () => fetchImpl.mock.calls.filter(([url]) => new URL(String(url)).host === "api.webacy.com").length;
    const first = await scan();
    expect(webacyCount()).toBe(3);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    const refresh = await scan();
    expect(webacyCount()).toBe(4);
    expect(refresh.webacyEvidence?.holderAnalysis).toBe(first.webacyEvidence?.holderAnalysis);
    expect(refresh.webacyEvidence?.tokenHistory).toBe(first.webacyEvidence?.tokenHistory);
    expect(refresh.webacyEvidence?.tradingLite).toBeGreaterThan(first.webacyEvidence?.tradingLite ?? 0);
    const card = buildCanonicalScanCard(refresh);
    expect(JSON.stringify(card)).toContain("cached 6m");
    const submit = await scan(true);
    expect(webacyCount()).toBe(6);
    expect(submit.webacyEvidence?.holderAnalysis).toBe(Date.now());
    expect(submit.webacyEvidence?.tokenHistory).toBe(Date.now());
    vi.setSystemTime(Date.now() + 30 * 60_000);
    await scan();
    expect(webacyCount()).toBe(9);
  });

  it("uses independent credentials and case-sensitive mint keys", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => Response.json({
      ...lite, TotalHolders: new Headers(init?.headers).get("x-api-key") === "A" ? 7 : 8,
    }));
    expect((await fetchWebacyScanMetrics(mint, "A", fetchImpl)).metrics?.holderCount).toBe(7);
    expect((await fetchWebacyScanMetrics(mint, "B", fetchImpl)).metrics?.holderCount).toBe(8);
    await fetchWebacyScanMetrics(mint.toLowerCase(), "A", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each([402, 429])("honors retry-after on HTTP %s across all endpoints/mints without returning expired risk", async status => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let failed = false;
    const fetchImpl = vi.fn<typeof fetch>(async () => failed
      ? new Response(null, { status, headers: { "Retry-After": "120" } })
      : Response.json(lite));
    await fetchWebacyScanMetrics(mint, "fixture", fetchImpl);
    vi.setSystemTime(Date.now() + 61_000);
    failed = true;
    const current = await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    expect(current).toMatchObject({ metrics: null, mintable: null, freezable: null, top10HolderPct: null,
      evidence: { tradingLite: null, holderAnalysis: null, tokenHistory: null } });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const other = await fetchWebacyScanMetrics("other", "fixture", fetchImpl, true);
    expect(other.error).toContain("cooling down");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 121_000);
    failed = false;
    expect((await fetchWebacyScanMetrics(mint, "fixture", fetchImpl)).metrics?.holderCount).toBe(lite.TotalHolders);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("holds an exhausted account one hour absent Retry-After but does not block a different credential", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => new Headers(init?.headers).get("x-api-key") === "bad"
      ? new Response(null, { status: 402 }) : Response.json(lite));
    await fetchWebacyScanMetrics(mint, "bad", fetchImpl, true);
    vi.setSystemTime(Date.now() + 59 * 60_000);
    await fetchWebacyScanMetrics("other", "bad", fetchImpl, true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await fetchWebacyScanMetrics(mint, "good", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 61_000);
    await fetchWebacyScanMetrics(mint, "bad", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("retries unknown responses after brief negative TTL and never admits mismatched mint evidence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let body = { ...lite, CA: "other" };
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(body));
    expect((await fetchWebacyScanMetrics(mint, "fixture", fetchImpl)).metrics).toBeNull();
    await fetchWebacyScanMetrics(mint, "fixture", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 60_001);
    body = { ...lite, CA: mint };
    expect((await fetchWebacyScanMetrics(mint, "fixture", fetchImpl)).metrics?.holderCount).toBe(lite.TotalHolders);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("bounds settled entries without evicting active duplicates or launching unlimited requests", async () => {
    const resolvers: Array<(r: Response) => void> = [];
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>(resolve => resolvers.push(resolve)));
    const burst = Array.from({ length: 32 }, (_, i) => fetchWebacyScanMetrics(`mint-${i}`, "fixture", fetchImpl));
    const duplicate = fetchWebacyScanMetrics("mint-0", "fixture", fetchImpl);
    expect((await fetchWebacyScanMetrics("overflow", "fixture", fetchImpl)).error).toContain("capacity exhausted");
    expect(fetchImpl).toHaveBeenCalledTimes(32);
    for (const resolve of resolvers) resolve(Response.json(lite));
    await Promise.all([...burst, duplicate]);
    const settled = vi.fn<typeof fetch>(async () => Response.json(lite));
    for (let i = 0; i < 501; i++) await fetchWebacyScanMetrics(`mint-${i}`, "fixture", settled);
    await fetchWebacyScanMetrics("mint-500", "fixture", settled);
    expect(settled).toHaveBeenCalledTimes(501);
    await fetchWebacyScanMetrics("mint-0", "fixture", settled);
    expect(settled).toHaveBeenCalledTimes(502);
  });


  it("does not extend lite evidence age while waiting for optional endpoints", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/holder-analysis/")) {
        vi.setSystemTime(Date.now() + 2_000);
        return Response.json(holders);
      }
      return Response.json(path.startsWith("/tokens/") ? history : lite);
    });
    await fetchWebacyScanMetrics(mint, "fixture", fetchImpl);
    vi.setSystemTime(Date.now() + 59_000);
    const full = await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    expect(full).toMatchObject({ error: "Webacy evidence expired", mintable: null, freezable: null,
      top10HolderPct: null, evidence: { tradingLite: null }, metrics: { ...fields, holderCount: null } });
  });

  it("does not treat zero Retry-After as a positive cooldown for another mint", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 429, headers: { "Retry-After": "0" } }));
    await fetchWebacyScanMetrics(mint, "fixture", fetchImpl);
    await fetchWebacyScanMetrics("other", "fixture", fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });


  it.each([
    { age: 59_000, delay: 1_000, freshEntry: false, liteExpired: true, detailsExpired: false },
    { age: 59_000, delay: 999, freshEntry: false, liteExpired: false, detailsExpired: false },
    { age: 299_000, delay: 1_000, freshEntry: true, liteExpired: false, detailsExpired: true },
    { age: 299_000, delay: 999, freshEntry: true, liteExpired: false, detailsExpired: false },
    { age: 1_799_000, delay: 1_000, freshEntry: false, liteExpired: false, detailsExpired: true },
  ])("expires Webacy at actual scanner return after another provider stalls ($age + $delay)", async ({ age, delay, freshEntry, liteExpired, detailsExpired }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-07T00:01:00Z"));
    let release: ((response: Response) => void) | undefined;
    let holdRug = false;
    const rug = { score_normalised: 4, risks: [{ name: "Mint authority active" }] };
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.host === "api.webacy.com") return Response.json(url.pathname.startsWith("/tokens/") ? history :
        url.pathname.startsWith("/holder-analysis/") ? holders : lite);
      if (url.hostname === "api.geckoterminal.com") return Response.json(marketFixture(mint, 0.01, 50000));
      if (url.host === "api.rugcheck.xyz") return holdRug
        ? new Promise<Response>(resolve => { release = resolve; }) : Response.json(rug);
      const method = init?.body ? JSON.parse(String(init.body)).method : "";
      return Response.json({ result: { value: method === "getTokenSupply" ? { uiAmount: 100 }
        : method === "getTokenLargestAccounts" ? [{ uiAmount: 50 }] : null } });
    });
    const scan = () => scanSolanaTokenLive(mint, { fetchImpl, webacyApiKey: "fixture", rpcUrl: "http://localhost:8899", includeWebacyDetails: true, freshEntry });
    const first = await scan();
    expect(first.mintAuthorityRevoked).toBe(true);
    expect(first.top10HolderPct).toBe(12);
    const boundaryStart = first.webacyEvidence!.tradingLite!;
    vi.setSystemTime(boundaryStart + age);
    holdRug = true;
    const pending = scan();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    // Allow the Webacy lane and other immediately-resolved providers to finish
    // before the unrelated delayed RugCheck response advances the fake clock.
    await new Promise(resolve => setTimeout(resolve, 0));
    vi.setSystemTime(boundaryStart + age + delay);
    release!(Response.json(rug));
    const result = await pending;
    expect(result.mintAuthorityRevoked).toBe(!liteExpired);
    expect(result.top10HolderPct).toBe(liteExpired ? 50 : 12);
    expect(result.riskFlags).toContain("Mint authority active");
    expect(result.riskFlags.includes("Top 10 holders own 50%")).toBe(liteExpired);
    expect(result.solanaTrackerMetrics?.holderCount).toBe(liteExpired ? null : lite.TotalHolders);
    expect(result.solanaTrackerMetrics?.webacyRisk).toBe(detailsExpired ? null : fields.webacyRisk);
    expect(result.webacyEvidence?.tradingLite === null).toBe(liteExpired);
    expect(result.webacyEvidence?.holderAnalysis === null).toBe(detailsExpired);
    // A later Submit transaction wait has the same source-preserving behavior;
    // it must not add provider calls or alter the original market quote time.
    const before = fetchImpl.mock.calls.length;
    const later = revalidateScanWebacy(result, Date.now() + 300_000, true);
    expect(later).toMatchObject({ top10HolderPct: 50, mintAuthorityRevoked: false,
      fetchedAt: result.fetchedAt, quoteRequestedAtMs: result.quoteRequestedAtMs,
      webacyEvidence: { tradingLite: null, holderAnalysis: null, tokenHistory: null } });
    expect(later.solanaTrackerMetrics).toBeNull();
    expect(fetchImpl.mock.calls.length).toBe(before);
  });

  it.each([0, "", false, null, [], "any-other-mint"])("rejects malformed explicit token identity %j without rejecting omitted identity", async identity => {
    const fetchImpl: typeof fetch = async input => {
      const path = new URL(String(input)).pathname;
      return Response.json(path.startsWith("/tokens/") ? { ...history, metadata: { chain: "sol", contract_address: identity } }
        : path.startsWith("/holder-analysis/") ? { ...holders, token_address: identity }
        : { ...lite, CA: identity });
    };
    const scan = await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    expect(scan).toMatchObject({ error: "invalid or mismatched provider response", metrics: null, mintable: null,
      evidence: { tradingLite: null, holderAnalysis: null, tokenHistory: null } });
  });


  it("caps optional in-flight requests at eight per endpoint independently of trading-lite", async () => {
    const resolvers: Array<(r: Response) => void> = [];
    const fetchImpl = vi.fn<typeof fetch>(async input => {
      const path = new URL(String(input)).pathname;
      if (path.startsWith("/trading-lite/")) return Response.json(lite);
      return new Promise<Response>(resolve => resolvers.push(resolve));
    });
    const first = Array.from({ length: 8 }, (_, i) => fetchWebacyScanMetrics(`mint-${i}`, "fixture", fetchImpl, true));
    await vi.waitFor(() => expect(resolvers).toHaveLength(16));
    const overflow = await fetchWebacyScanMetrics("overflow", "fixture", fetchImpl, true);
    expect(overflow).toMatchObject({ error: null, metrics: { holderCount: lite.TotalHolders, ...missing },
      evidence: { holderAnalysis: null, tokenHistory: null } });
    expect(fetchImpl).toHaveBeenCalledTimes(25);
    for (const resolve of resolvers) resolve(Response.json({}));
    await Promise.all(first);
  });


  it.each(["holder", "history"])("drops all Webacy provenance when the last optional %s expires and lite is unavailable", async endpoint => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-07T00:01:00Z"));
    const fetchImpl: typeof fetch = async input => {
      const url = new URL(String(input));
      if (url.host === "api.webacy.com") {
        if (url.pathname.startsWith("/trading-lite/")) return new Response(null, { status: 503 });
        if (url.pathname.startsWith("/tokens/")) return Response.json(endpoint === "history" ? history : {});
        return Response.json(endpoint === "holder" ? holders : {});
      }
      if (url.host === "api.geckoterminal.com") return Response.json(marketFixture(mint, 0.01, 50000));
      if (url.host === "api.rugcheck.xyz") return Response.json({ score_normalised: 4, risks: [] });
      return Response.json({ result: { value: null } });
    };
    const scan = await scanSolanaTokenLive(mint, { fetchImpl, webacyApiKey: "fixture", rpcUrl: "http://localhost:8899", includeWebacyDetails: true, freshEntry: true });
    expect(scan.dataSources).toContain("webacy");
    expect(scan.solanaTrackerMetrics).not.toBeNull();
    expect(scan.webacyEvidence?.tradingLite).toBeNull();
    const expiredAt = Date.now() + 300_000;
    // Test both the actual scanner's retained independent provenance and the
    // conservative deserialized-snapshot fallback.
    for (const input of [scan, JSON.parse(JSON.stringify(scan))]) {
      const later = revalidateScanWebacy(input, expiredAt, true);
      expect(later.webacyEvidence).toEqual({ tradingLite: null, holderAnalysis: null, tokenHistory: null });
      expect(later.solanaTrackerMetrics).toBeNull();
      expect(later.dataSources).not.toContain("webacy");
      expect(later.analyticsWarning).toContain("Webacy metrics unavailable");
      expect(later.riskScore).toBe(4);
    }
  });

  it.each([null, 0, false, "", "sol", [], [mint]].map(metadata => ({ metadata })))("rejects supplied malformed metadata object $metadata but accepts omitted metadata", async ({ metadata }) => {
    const fetchImpl: typeof fetch = async input => {
      const path = new URL(String(input)).pathname;
      return Response.json(path.startsWith("/tokens/") ? { risk: history.risk, metadata }
        : path.startsWith("/holder-analysis/") ? holders : lite);
    };
    const malformed = await fetchWebacyScanMetrics(mint, "fixture", fetchImpl, true);
    expect(malformed.metrics?.webacyRisk).toBeNull();
    expect(malformed.evidence?.tokenHistory).toBeNull();
    expect(malformed.metrics?.earlyBuyers).toBe(50);
    const omittedFetch: typeof fetch = async input => {
      const path = new URL(String(input)).pathname;
      return Response.json(path.startsWith("/tokens/") ? { risk: history.risk }
        : path.startsWith("/holder-analysis/") ? holders : lite);
    };
    const omitted = await fetchWebacyScanMetrics(mint, "fixture", omittedFetch, true);
    expect(omitted.metrics?.webacyRisk).toBe(fields.webacyRisk);
    expect(omitted.evidence?.tokenHistory).not.toBeNull();
  });


  it("keeps opaque credential partitions consistent for duplicate details, cooldowns and reset without exposing credentials", async () => {
    const credentials = { first: "mock-cache-key-alpha", second: "mock-cache-key-beta" };
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const credential = new Headers(init?.headers).get("x-api-key");
      const path = new URL(String(input)).pathname;
      if (credential === credentials.second) return new Response(null, { status: 402 });
      return Response.json(path.startsWith("/tokens/") ? history : path.startsWith("/holder-analysis/") ? holders : lite);
    });
    const [first, duplicate] = await Promise.all([
      fetchWebacyScanMetrics(mint, credentials.first, fetchImpl, true),
      fetchWebacyScanMetrics(mint, credentials.first, fetchImpl, true),
    ]);
    expect(first).toEqual(duplicate);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const exhausted = await fetchWebacyScanMetrics(mint, credentials.second, fetchImpl, true);
    expect(exhausted.metrics).toBeNull();
    await fetchWebacyScanMetrics("another-mint", credentials.second, fetchImpl, true);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(await fetchWebacyScanMetrics(mint, credentials.first, fetchImpl, true)).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    for (const value of Object.values(credentials)) {
      expect(JSON.stringify([first, duplicate, exhausted])).not.toContain(value);
    }
    resetWebacyCacheForTests();
    await fetchWebacyScanMetrics(mint, credentials.first, fetchImpl, true);
    expect(fetchImpl).toHaveBeenCalledTimes(7);
  });


  it("fails closed at sixteen credential slots without evicting earlier cooldowns, and scopes slots to the transport", async () => {
    const exhausted = vi.fn<typeof fetch>(async () => new Response(null, { status: 402 }));
    for (let i = 0; i < 16; i++) {
      const result = await fetchWebacyScanMetrics(mint, `mock-key-${i}`, exhausted, true);
      expect(result.error).toContain("HTTP 402");
    }
    expect(exhausted).toHaveBeenCalledTimes(16);
    const overflow = await fetchWebacyScanMetrics(mint, "mock-overflow", exhausted, true);
    expect(overflow).toMatchObject({ error: "Webacy credential partition capacity exhausted", metrics: null,
      mintable: null, freezable: null, top10HolderPct: null });
    await fetchWebacyScanMetrics("another-mint", "mock-key-0", exhausted, true);
    expect(exhausted).toHaveBeenCalledTimes(16);
    const separateTransport = vi.fn<typeof fetch>(async () => Response.json(lite));
    expect((await fetchWebacyScanMetrics(mint, "mock-overflow", separateTransport)).metrics?.holderCount).toBe(lite.TotalHolders);
    expect(separateTransport).toHaveBeenCalledTimes(1);
    resetWebacyCacheForTests();
    await fetchWebacyScanMetrics(mint, "mock-overflow", exhausted, true);
    expect(exhausted).toHaveBeenCalledTimes(17);
  });

});
