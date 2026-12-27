import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quotesFor, solUsd } from "../services/marketData";
import { fetchMarkets, marketUrl, parseMarkets, tokenLinks } from "../services/geckoMarket";
import { marketFixture } from "./marketFixture";
import { fetchBatchTokenQuotes } from "../services/callOutcomeTracker";
import { normalizeTokenImageUrl } from "../services/pnlCard";
vi.mock("@workspace/db", () => ({ db: {} }));

const mint = "M".repeat(32);
const destination = "D".repeat(32);
function retired() {
  const old = marketFixture(mint, 0.0000025, 90000);
  old.data[0]!.attributes.launchpad_details = { completed: true, migrated_destination_pool_address: destination };
  old.included[0]!.relationships.dex!.data.id = "pump-fun";
  return old;
}
describe("CoinGecko Pro market requests", () => {
  const network = "https://pro-api.coingecko.com/api/v3/onchain/networks/solana";
  beforeEach(() => {
    vi.stubEnv("COINGECKO_API_KEY", "  test-pro-key  ");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("authenticates pool quotes, migrated pools and token links only by header", async () => {
    const feed = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(retired()))
      .mockResolvedValueOnce(Response.json({ data: marketFixture(mint, 1, 5000, destination).included }))
      .mockResolvedValueOnce(Response.json({ data: { id: "solana_" + mint, attributes: { twitter_handle: "scanny" } } }));
    vi.stubGlobal("fetch", feed);
    expect((await quotesFor([mint], fetch, "scan")).get(mint)?.pairAddress).toBe(destination);
    expect((await tokenLinks(mint))?.twitter).toBe("https://x.com/scanny");
    expect(feed.mock.calls.map(([url]) => url)).toEqual([
      network + "/tokens/multi/" + mint + "?include=top_pools",
      network + "/pools/multi/" + destination,
      network + "/tokens/" + mint + "/info",
    ]);
    for (const [, init] of feed.mock.calls) {
      expect(init?.redirect).toBe("error");
      expect(init?.headers).toEqual({ "x-cg-pro-api-key": "test-pro-key" });
    }
  });

  it("keeps the key off Jupiter and respects Pro cooldowns across lookups", async () => {
    const feed = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "60" } }))
      .mockResolvedValueOnce(Response.json([{ id: mint, usdPrice: 1, liquidity: 100 }]));
    vi.stubGlobal("fetch", feed);
    expect((await quotesFor([mint], fetch, "scan")).get(mint)?.source).toBe("jupiter");
    expect(await tokenLinks(mint)).toBeUndefined();
    expect(feed).toHaveBeenCalledTimes(2);
    expect(feed.mock.calls[0]![0]).toBe(network + "/tokens/multi/" + mint + "?include=top_pools");
    expect(feed.mock.calls[1]![0]).toBe("https://api.jup.ag/tokens/v2/search?query=" + mint);
    expect(feed.mock.calls[1]![1]?.headers).toBeUndefined();
  });

  it("keeps injected transports, public probes and unconfigured requests keyless", async () => {
    const feed = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [] }));
    await fetchMarkets([mint], feed);
    vi.stubEnv("COINGECKO_API_KEY", " ");
    vi.stubGlobal("fetch", feed);
    await fetchMarkets([mint]);
    expect(marketUrl([mint])).toBe("https://api.geckoterminal.com/api/v2/networks/solana/tokens/multi/" + mint + "?include=top_pools");
    expect(feed).toHaveBeenCalledTimes(2);
    for (const [url, init] of feed.mock.calls) {
      expect(url).toBe(marketUrl([mint]));
      expect(init?.headers).toBeUndefined();
    }
  });
});

describe("market data", () => {
  it("resolves the destination while the top pool still points to the old curve", async () => {
    const calls: string[] = [];
    const feed: typeof fetch = async (url, options) => {
      expect(options?.redirect).toBe("error");
      expect(new URL(String(url)).hostname).toBe("api.geckoterminal.com");
      calls.push(String(url));
      return Response.json(calls.length === 1 ? retired() :
        { data: marketFixture(mint, 0.000049, 14244, destination).included });
    };
    const result = await fetchMarkets([mint, mint], feed);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatch("/pools/multi/" + destination);
    expect(result.get(mint)).toMatchObject({ pairAddress: destination, priceUsd: 0.000049, liquidityUsd: 14244 });
  });
  it("rejects a migrated token when the destination is absent or for another mint", async () => {
    expect(parseMarkets(retired(), [mint]).size).toBe(0);
    const wrong = marketFixture("B".repeat(32), 4, 900, destination);
    const result = await fetchMarkets([mint], async url =>
      Response.json(String(url).includes("/pools/") ? { data: wrong.included } : retired()));
    expect(result.size).toBe(0);
  });
  it("excludes absent liquidity or invalid prices from outcomes and refuses legacy images", async () => {
    for (const body of [marketFixture(mint, 1, null), marketFixture(mint, 0, 40), { data: [] }]) {
      expect((await fetchBatchTokenQuotes([mint], async () => Response.json(body))).size).toBe(0);
    }
    expect(normalizeTokenImageUrl("https://cdn.dexscreener.com/token.png")).toBeNull();
  });
  it("uses an independent SOL/USD ticker, rejecting stale or invalid rates", async () => {
    const get = (price: string, at = Date.now()) => solUsd(async input => {
      expect(String(input)).toBe("https://api.exchange.coinbase.com/products/SOL-USD/ticker");
      return Response.json({ price, time: new Date(at).toISOString() });
    });
    expect(await get("59")).toBe(59);
    await expect(get("NaN")).rejects.toThrow("unavailable");
    await expect(get("91", Date.now() - 130000)).rejects.toThrow("unavailable");
  });
  it("uses only the requested mint from Jupiter when the pool feed throttles", async () => {
    const fetcher: typeof fetch = async input => {
      if (new URL(String(input)).hostname === "api.geckoterminal.com") return new Response(null, { status: 429 });
      expect(String(input)).toBe("https://api.jup.ag/tokens/v2/search?query=" + mint);
      return Response.json([{ id: "other", usdPrice: 99, liquidity: 60 },
        { id: mint, usdPrice: 0.05, liquidity: 5000, graduatedPool: destination, stats5m: { buyVolume: 10, sellVolume: 5 } }]);
    };
    const result = await quotesFor([mint], fetcher, "scan");
    expect(result.size).toBe(1);
    expect(result.get(mint)).toMatchObject({ source: "jupiter", pairAddress: destination, priceUsd: 0.05, volume: { m5: 15 } });
  });
  it("deduplicates, batches and propagates rate limits without a fallback provider", async () => {
    const mints = Array.from({ length: 31 }, (_, i) => mint + (i+11).toString().replaceAll("0","X"));
    const get = vi.fn(async () => Response.json({ data: [] }));
    await fetchMarkets([...mints, mint, mint], get);
    expect(get).toHaveBeenCalledTimes(2);
    await expect(fetchMarkets([mint], async () => new Response(null, { status: 429 }))).rejects.toThrow("429");
  });
});

it("coalesces simultaneous scanner requests without sharing another mint's price", async () => {
  const { jupiterQueue } = await import("../services/marketData");
  const other = "N".repeat(32);
  const fetcher = vi.fn(async () => Response.json([
    { id: mint, liquidity: 100, usdPrice: 1 }, { id: other, liquidity: 200, usdPrice: 2 },
  ]));
  const request = jupiterQueue(fetcher);
  const results = await Promise.all(Array.from({ length: 15 }, (_, i) => request([i % 2 ? mint : other])));
  expect(fetcher).toHaveBeenCalledTimes(1);
  results.forEach((items, i) => {
    expect(items).toHaveLength(1);
    expect(items[0]?.priceUsd).toBe(i % 2 ? 1 : 2);
  });
});

describe("quote cooldowns and in-flight sharing", () => {
  const other = "N".repeat(32);
  const epoch = Date.parse("2026-06-01T12:00:00Z");
  const elapsed = () => Date.now() - epoch;
  const limited = (delay?: string) => new Response(null, {
    status: 429, headers: delay === undefined ? {} : { "Retry-After": delay },
  });
  const jupiter = (id: string) => Response.json([{ id, usdPrice: 2, liquidity: 1000 }]);

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(epoch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("pauses a pending Jupiter batch, allows Gecko and resumes exactly once", async () => {
    const { quotesFor } = await import("../services/marketData");
    const requests: number[] = [];
    const fallback: number[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("api.jup.ag")) {
        requests.push(elapsed());
        return requests.length === 1 ? limited("5") : jupiter(other);
      }
      fallback.push(elapsed());
      return Response.json(marketFixture(mint, 1, 5000));
    });
    const first = quotesFor([mint]);
    const rest = Array.from({ length: 29 }, (_, i) => other + String(i + 11).replaceAll("0", "X"));
    const second = quotesFor([other, ...rest]);
    // Both batches together exceed 30 mints. The second is
    // queued before the first response advertises its new retry window.
    await vi.advanceTimersByTimeAsync(40);
    expect((await first).get(mint)?.source).toBe("geckoterminal");
    const during = quotesFor([mint]);
    await vi.advanceTimersByTimeAsync(4999);
    expect((await during).get(mint)?.source).toBe("geckoterminal");
    expect(requests).toEqual([40]);
    expect(fallback).toEqual([40, 40]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await second).get(other)?.source).toBe("jupiter");
    await vi.advanceTimersByTimeAsync(6000);
    expect(requests).toEqual([40, 5040]);
  });

  it.each([
    ["HTTP date", new Date(epoch + 8000).toUTCString(), 8000],
    ["missing header", undefined, 60000],
    ["malformed header", "bad", 60000],
  ] as const)("blocks early Gecko scans with %s and admits a fresh lookup at expiry", async (_, header, wait) => {
    const { quotesFor, scanLinks } = await import("../services/marketData");
    const times: number[] = [];
    const feed: typeof fetch = async url => {
      if (String(url).includes("api.jup.ag")) return jupiter(mint);
      times.push(elapsed());
      return times.length === 1 ? limited(header) : Response.json(marketFixture(mint, 3, 4000));
    };
    const scan = () => quotesFor([mint], feed, "scan");
    expect((await scan()).get(mint)?.source).toBe("jupiter");
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect((await scan()).get(mint)?.source).toBe("jupiter");
    await scanLinks(mint, feed);
    expect(times).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    expect((await scan()).get(mint)?.priceUsd).toBe(3);
    expect(times).toEqual([0, wait]);
  });

  it.each(["Jupiter", "Gecko"] as const)("honors zero Retry-After for %s and never shortens an existing pause", async provider => {
    const { quoteCooldown } = await import("../services/quoteCooldown");
    const service = quoteCooldown(provider);
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    let count = 0;
    const feed: typeof fetch = async () => {
      count++;
      if (count === 1) return limited("0");
      if (count === 2) return delayed;
      return limited("5");
    };
    const send = () => service.request(feed, "https://example.invalid", {});
    await send();
    expect(service.remaining(feed)).toBe(0);
    const old = send();
    await send();
    expect(service.remaining(feed)).toBe(5000);
    release(limited("0"));
    await old;
    expect(service.remaining(feed)).toBe(5000);
  });

  it("preserves the good pool and cools the provider when the migration lookup returns 429", async () => {
    const { quotesFor } = await import("../services/marketData");
    const good = marketFixture(mint, 1, 1000);
    const retired = marketFixture(other, 2, 1000, "B".repeat(32));
    retired.data[0]!.attributes.launchpad_details = {
      completed: true, migrated_destination_pool_address: "D".repeat(32),
    };
    retired.included[0]!.relationships.dex!.data.id = "pump-fun";
    const gecko: number[] = [];
    const feed: typeof fetch = async url => {
      if (String(url).includes("api.jup.ag")) return jupiter(other);
      gecko.push(elapsed());
      if (String(url).includes("/pools/multi/")) return limited("8");
      return Response.json({ data: [...good.data, ...retired.data], included: [...good.included, ...retired.included] });
    };
    const quotes = await quotesFor([mint, other], feed, "scan");
    expect([...quotes.keys()]).toEqual([mint]);
    await vi.advanceTimersByTimeAsync(7999);
    expect((await quotesFor([other], feed, "scan")).get(other)?.source).toBe("jupiter");
    expect(gecko).toEqual([0, 0]);
  });

  it("keeps previously completed batches when both providers throttle", async () => {
    const { quotesFor } = await import("../services/marketData");
    const ids = [mint, ...Array.from({ length: 30 }, (_, i) => other + String(i + 11).replaceAll("0", "X"))];
    const feed = vi.fn(async (url: Parameters<typeof fetch>[0]) =>
      String(url).includes(mint) ? jupiter(mint) : limited("9"));
    const result = await quotesFor(ids, feed);
    expect([...result.keys()]).toEqual([mint]);
    expect(feed).toHaveBeenCalledTimes(3);
    await expect(quotesFor([other], feed)).rejects.toThrow(/cooling down/);
    expect(feed).toHaveBeenCalledTimes(3);
  });

  it.each(["scan", "monitor", "outcomes"] as const)(
    "shares one in-flight %s lookup across ten callers and refreshes after success",
    async (purpose) => {
      const { quotesFor } = await import("../services/marketData");
      const lookup = () => quotesFor([mint], fetch, purpose);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let price = 1;
      const upstream = vi.fn(async (url: string) => {
        await held;
        return Response.json(url.includes("api.jup.ag")
          ? [{ id: mint, usdPrice: price, liquidity: 90000 }]
          : marketFixture(mint, price, 90000));
      });
      vi.stubGlobal("fetch", upstream);
      const pending = Array.from({ length: 9 }, lookup);
      await vi.advanceTimersByTimeAsync(100);
      expect(upstream).toHaveBeenCalled();
      pending.push(lookup()); // Another caller arrives after dispatch, before settlement.
      await vi.advanceTimersByTimeAsync(2200);
      release();
      const maps = await Promise.all(pending);
      expect(upstream).toHaveBeenCalledTimes(1);
      expect(new Set(maps).size).toBe(10);
      for (const map of maps) {
        expect(map.size).toBe(1);
        expect(map.get(mint)).toMatchObject({
          source: purpose === "scan" ? "geckoterminal" : "jupiter", priceUsd: 1,
        });
      }
      maps[0]!.clear();
      expect(maps[1]!.has(mint)).toBe(true);
      price = 2;
      const fresh = lookup();
      await vi.advanceTimersByTimeAsync(2200);
      expect((await fresh).get(mint)?.priceUsd).toBe(2);
      expect(upstream).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["geckoterminal", "jupiter"])(
    "takes a new submission quote despite an in-flight %s preview", async source => {
      const { scanSolanaTokenLive } = await import("../services/solanaScanner");
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let requests = 0;
      vi.stubGlobal("fetch", async (url: string) => {
        if (url.includes("/tokens/multi/") && source === "jupiter") return new Response(null, { status: 503 });
        if (!url.includes("/tokens/multi/") && !url.includes("api.jup.ag")) return Response.json({});
        const price = ++requests;
        if (price === 1) await held;
        return Response.json(source === "jupiter"
          ? [{ id: mint, usdPrice: price, liquidity: 90000 }]
          : marketFixture(mint, price, 90000));
      });
      const preview = scanSolanaTokenLive(mint, { webacyApiKey: "" });
      await vi.advanceTimersByTimeAsync(100);
      expect(requests).toBe(1);
      const submitted = scanSolanaTokenLive(mint, { webacyApiKey: "", freshEntry: true });
      await vi.advanceTimersByTimeAsync(2200);
      release();
      expect((await preview).priceUsd).toBe(1);
      expect((await submitted).priceUsd).toBe(2);
      expect(requests).toBe(2);
    },
  );

  it("clears a failed shared scan and fallback so the next scan can recover", async () => {
    const { quotesFor } = await import("../services/marketData");
    const upstream = vi.fn(async () => new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", upstream);
    const lookup = () => quotesFor([mint], fetch, "scan");
    const batch = Promise.allSettled(Array.from({ length: 10 }, lookup));
    await vi.advanceTimersByTimeAsync(2200);
    expect((await batch).every(r => r.status === "rejected")).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(2); // One Gecko request and one Jupiter fallback.
    upstream.mockImplementation(async () => Response.json(marketFixture(mint, 3, 90000)));
    const fresh = lookup();
    await vi.advanceTimersByTimeAsync(2200);
    expect((await fresh).get(mint)?.priceUsd).toBe(3);
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it("shares pending token info separately from the price, then releases both", async () => {
    const { quotesFor, scanLinks } = await import("../services/marketData");
    const feed = vi.fn(async (url: Parameters<typeof fetch>[0]) =>
      String(url).endsWith("/info")
        ? Response.json({ data: { id: "solana_" + mint, attributes: { twitter_handle: "demo" } } })
        : Response.json(marketFixture(mint, 1, 5000)));
    const scan = () => Promise.all([quotesFor([mint], feed, "scan"), scanLinks(mint, feed)]);
    const results = await Promise.all(Array.from({ length: 10 }, scan));
    expect(feed).toHaveBeenCalledTimes(2);
    for (const [quotes, links] of results) {
      expect(quotes.get(mint)?.priceUsd).toBe(1);
      expect(links?.twitter).toBe("https://x.com/demo");
    }
    await scan();
    expect(feed).toHaveBeenCalledTimes(4);
  });

  it("registers shared work before the transport can re-enter", async () => {
    const { quotesFor } = await import("../services/marketData");
    let nested: ReturnType<typeof quotesFor> | undefined;
    let calls = 0;
    const feed: typeof fetch = async () => {
      if (++calls === 1) nested = quotesFor([mint], feed, "scan");
      return Response.json(marketFixture(mint, 1, 5000));
    };
    const result = await quotesFor([mint], feed, "scan");
    expect((await nested)?.get(mint)).toEqual(result.get(mint));
    expect(calls).toBe(1);
  });
});

describe("prospective direct pool entry evidence", () => {
  const pool = "A".repeat(32), different = "B".repeat(32);
  const fdv = (id=mint, pair=pool, asQuote=false) => {
    const body=marketFixture(id,1,1000,pair,asQuote);
    const attrs=body.data[0]!.attributes as Record<string,unknown>;
    delete attrs.market_cap_usd; attrs.fdv_usd="8000";
    return body;
  };
  const direct = (id=mint, pair=pool) => {
    const row=marketFixture(id,2,2000,pair).included[0]!;
    Object.assign(row.attributes,{market_cap_usd:"12000",fdv_usd:"15000"});
    return row;
  };
  it("uses a fresh direct provider pool response on Submit only, exact base identity and true cap", async()=>{
    const calls:string[]=[];
    const fetcher:typeof fetch=async url=>{
      calls.push(String(url));
      return Response.json(String(url).includes("/pools/multi/")?{data:[direct()]}:fdv());
    };
    const preview=(await quotesFor([mint],fetcher,"scan")).get(mint)!;
    expect(preview).toMatchObject({source:"geckoterminal",pairAddress:pool,priceUsd:1,fdv:8000});
    expect(preview.marketCap).toBeUndefined();
    expect(calls).toHaveLength(1);
    const entry=(await quotesFor([mint],fetcher,"entry")).get(mint)!;
    expect(entry).toMatchObject({source:"geckoterminal",pairAddress:pool,priceUsd:2,liquidityUsd:2000,marketCap:12000,fdv:15000});
    expect(entry.requestedAtMs).toBeGreaterThanOrEqual(preview.requestedAtMs);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toContain("/pools/multi/"+pool);
    expect(calls.every(c=>!c.includes("api.jup.ag"))).toBe(true);
  });

  it.each([
    ["wrong pool",[direct(mint,different)]],
    ["wrong base",[direct("N".repeat(32))]],
    ["duplicate",[direct(),direct()]],
    ["missing cap",[{...direct(),attributes:{...direct().attributes,market_cap_usd:null}}]],
    ["missing price",[{...direct(),attributes:{...direct().attributes,base_token_price_usd:null}}]],
    ["wrong DEX",[{...direct(),relationships:{...direct().relationships,dex:{data:{id:"pump-fun"}}}}]],
  ])("retains the original FDV quote when direct response has %s",async(_reason,rows)=>{
    const fetcher:typeof fetch=async url=>Response.json(String(url).includes("/pools/multi/")?{data:rows}:fdv());
    const entry=(await quotesFor([mint],fetcher,"entry")).get(mint)!;
    expect(entry).toMatchObject({source:"geckoterminal",pairAddress:pool,priceUsd:1,liquidityUsd:1000,fdv:8000});
    expect(entry.marketCap).toBeUndefined();
  });

  it("does not look up quote-side or already comparable entries",async()=>{
    const calls:string[]=[];
    const quoteMint="N".repeat(32);
    const valid=marketFixture(mint,3,3000,pool);
    const quoteSide=fdv(quoteMint,different,true);
    const fetcher:typeof fetch=async url=>{
      calls.push(String(url));
      return Response.json({data:[...valid.data,...quoteSide.data],included:[...valid.included,...quoteSide.included]});
    };
    const result=await quotesFor([mint,quoteMint],fetcher,"entry");
    expect(calls).toHaveLength(1);
    expect(result.get(mint)?.marketCap).toBe(100000);
    expect(result.get(quoteMint)?.marketCap).toBeUndefined();
  });

  it("drops late direct receipt, does not retry or queue, and paces the optional lane",async()=>{
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T00:00:00Z"));
    try{
      const start=Date.now(), calls:string[]=[];
      const fetcher:typeof fetch=async url=>{
        calls.push(String(url));
        if(!String(url).includes("/pools/multi/"))return Response.json(fdv());
        await new Promise(resolve=>setTimeout(resolve,4001));
        return Response.json({data:[direct()]});
      };
      const first=quotesFor([mint],fetcher,"entry");
      await vi.advanceTimersByTimeAsync(4002);
      const entry=(await first).get(mint)!;
      expect(entry.marketCap).toBeUndefined();
      expect(entry.requestedAtMs).toBe(start);
      expect(+entry.receivedAt).toBe(start);
      expect((await quotesFor([mint],fetcher,"entry")).get(mint)?.marketCap).toBeUndefined();
      expect(calls.filter(c=>c.includes("/pools/multi/"))).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(15_000);
      const later=quotesFor([mint],fetcher,"entry");
      await vi.advanceTimersByTimeAsync(4002);
      expect((await later).get(mint)?.marketCap).toBeUndefined();
      expect(calls.filter(c=>c.includes("/pools/multi/"))).toHaveLength(2);
    }finally{vi.useRealTimers();}
  });

  it("if already past its absolute deadline, dispatches no lookup",async()=>{
    const {fetchBoundEntryPools}=await import("../services/geckoMarket");
    const pending=parseMarkets(fdv(),[mint]).get(mint)!;
    const transport=vi.fn(async()=>Response.json({data:[direct()]}));
    expect((await fetchBoundEntryPools([pending],Date.now()-1,transport)).size).toBe(0);
    expect(transport).not.toHaveBeenCalled();
  });

  it("uses Jupiter only as existing token-reference fallback, never verified pool evidence",async()=>{
    const {quoteQuality}=await import("../services/callOutcomeTracker");
    const fetcher:typeof fetch=async url=>String(url).includes("api.jup.ag")
      ? Response.json([{id:mint,usdPrice:2,liquidity:2000,mcap:12000,graduatedPool:pool}])
      : new Response(null,{status:503});
    const entry=(await quotesFor([mint],fetcher,"entry")).get(mint)!;
    expect(entry).toMatchObject({source:"jupiter",pairAddress:pool,marketCap:12000});
    const later=(await fetchBatchTokenQuotes([mint],fetcher)).get(mint)!;
    expect(quoteQuality({source:"jupiter",pairAddress:pool,marketCapBasis:"market_cap"},later)).toBe("unbound_token_quote");
  });
});
