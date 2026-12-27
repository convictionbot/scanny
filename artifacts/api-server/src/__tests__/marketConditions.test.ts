import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conditionsChain, getMarketConditions, marketConditionsEmbed, resetMarketConditionsForTests } from "../services/marketConditions";
import { executeDiscordCommand, SLASH_COMMANDS } from "../services/discordBot";
import { formatTelegramResult, normalizeTelegramCommand } from "../services/telegramBot";
import { discordHelpMessage } from "../services/discordCommandMenu";
import { telegramPrivateCommandNames } from "../services/telegramCommandMenu";

vi.mock("@workspace/db", () => ({ db: {} }));
const gates = vi.hoisted(() => ({
  admit: vi.fn(async () => ({ principal: "fixture", community: "guild" })),
  budget: vi.fn(async (_scope: unknown, _lane: string, load: () => Promise<void>) => load()),
}));
vi.mock("../services/scannyAccess", async importOriginal => ({
  ...await importOriginal<typeof import("../services/scannyAccess")>(),
  admit: gates.admit, withProviderBudget: gates.budget,
}));
const time = new Date("2026-12-27T12:00:00Z").getTime();
const today = Date.parse("2026-12-27T00:00:00Z") / 1000;
const day = 86400;
const dex = Array.from({ length: 15 }, (_, i) => [today - i * day, i === 0 ? 999e9 : i <= 7 ? 100e6 : 50e6]);
const tvl = Array.from({ length: 9 }, (_, i) => ({ date: today - i * day, tvl: i === 0 ? 999e9 : i === 1 ? 10e9 : i === 2 ? 8e9 : 5e9 }));
const stable = Array.from({ length: 9 }, (_, i) => ({ date: String(today - i * day), totalCirculatingUSD: { peggedUSD: i === 0 ? 999e9 : i === 1 ? 4e9 : 2e9, peggedEUR: 99e9 } }));
const coin = () => ({ coins: { "coingecko:solana": { price: 123.45, timestamp: Math.floor(Date.now()/1000) - 15 } } });
function kind(url: string) {
  const parsed = new URL(url);
  if (parsed.hostname === "coins.llama.fi") return "price";
  if (parsed.pathname.startsWith("/overview/dexs/")) return "dex";
  if (parsed.pathname.startsWith("/v2/historicalChainTvl/")) return "tvl";
  if (parsed.hostname === "stablecoins.llama.fi") return "stablecoins";
  throw Error("Unexpected provider");
}
function fixture(input: string) {
  switch (kind(input)) {
    case "price": return coin();
    case "dex": return { total24h: 999e9, totalDataChart: dex };
    case "tvl": return tvl;
    case "stablecoins": return stable;
  }
}
const context = { discordUserId: "fixture", username: "fixture", channelId: "channel", guildId: "guild" };

describe("public chain conditions", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(time); resetMarketConditionsForTests(); });
  afterEach(() => { resetMarketConditionsForTests(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("refuses a cold refresh before HTTP and permits a later retry", async () => {
    const fetcher = vi.fn<typeof fetch>(async input => Response.json(fixture(String(input))));
    vi.stubGlobal("fetch", fetcher);
    gates.budget.mockRejectedValueOnce(Error("busy"));
    await expect(executeDiscordCommand("/conditions", context)).rejects.toThrow("busy");
    expect(fetcher).not.toHaveBeenCalled();
    await executeDiscordCommand("/conditions", context);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("uses the same live user command dispatcher for Discord and Telegram, menus and shared cache", async () => {
    const fetcher = vi.fn<typeof fetch>(async input => Response.json(fixture(String(input))));
    vi.stubGlobal("fetch", fetcher);
    const discord = await executeDiscordCommand("/conditions", context);
    const telegram = await executeDiscordCommand(normalizeTelegramCommand("/conditions@ScannyBot solana"), { ...context, discordUserId: "telegram:fixture" });
    expect(discord).toEqual(telegram);
    expect(gates.admit).toHaveBeenCalledTimes(2);
    expect(gates.budget).toHaveBeenCalledExactlyOnceWith(
      { principal: "fixture", community: "guild" }, "read", expect.any(Function));
    gates.admit.mockRejectedValueOnce(Error("restricted"));
    await expect(executeDiscordCommand("/conditions", context)).rejects.toThrow("restricted");
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(expect.arrayContaining([
      "https://coins.llama.fi/prices/current/coingecko:solana",
      "https://api.llama.fi/overview/dexs/solana?excludeTotalDataChart=false&excludeTotalDataChartBreakdown=true",
      "https://api.llama.fi/v2/historicalChainTvl/Solana",
      "https://stablecoins.llama.fi/stablecoincharts/Solana",
    ]));
    expect(discord.embed).toMatchObject({ title: "Solana market conditions", url: "https://defillama.com/chain/Solana" });
    const text = formatTelegramResult(telegram);
    expect(text).toContain("$123.45");
    expect(text).toContain("$100M");
    expect(text).toContain("$700M");
    expect(text).toContain("+100.0%");
    expect(text).toContain("$10B");
    expect(text).toContain("$4B");
    expect(text).toContain("2026-12-26");
    expect(text).toContain("daily metrics exclude the current UTC day");
    expect(text).not.toContain("$999B");
    expect(SLASH_COMMANDS.find(command => command.toJSON().name === "conditions")?.toJSON().options).toMatchObject([{ name: "chain", choices: [{ name: "Solana", value: "solana" }] }]);
    expect(telegramPrivateCommandNames()).toContain("conditions");
    expect(discordHelpMessage(new Map())).toContain("/conditions");
    expect(await executeDiscordCommand("/conditions https://example.invalid", context)).toMatchObject({ command: "conditions", content: expect.stringContaining("only supported chain") });
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("coalesces simultaneous requests, expires successful rows at 30 minutes, isolates transports and rejects unknown chains", async () => {
    const fetcher = vi.fn<typeof fetch>(async input => Response.json(fixture(String(input))));
    const [a,b] = await Promise.all([getMarketConditions("solana",fetcher),getMarketConditions("solana",fetcher)]);
    expect(a).toEqual(b);
    expect(fetcher).toHaveBeenCalledTimes(4);
    vi.setSystemTime(time + 30*60_000 - 1);
    await getMarketConditions("solana",fetcher);
    expect(fetcher).toHaveBeenCalledTimes(4);
    vi.setSystemTime(time + 30*60_000);
    await getMarketConditions("solana",fetcher);
    expect(fetcher).toHaveBeenCalledTimes(8);
    expect(conditionsChain("SOL")).toBe("solana");
    expect(conditionsChain("ETH")).toBeNull();
    await expect(getMarketConditions("eth" as "solana", fetcher)).rejects.toThrow("Unsupported");
    expect(fetcher).toHaveBeenCalledTimes(8);
    const other = vi.fn<typeof fetch>(async input => Response.json(fixture(String(input))));
    await getMarketConditions("solana",other);
    expect(other).toHaveBeenCalledTimes(4);
  });

  it("honors provider cooldown and uses dated stale fallback, then removes it after six hours", async () => {
    let fail = false;
    const fetcher = vi.fn<typeof fetch>(async input => {
      const url = String(input);
      if (fail && kind(url) === "dex") return new Response(null, { status:429, headers: { "Retry-After": "28800" } });
      return Response.json(fixture(url));
    });
    await getMarketConditions("solana",fetcher);
    fail = true; vi.setSystemTime(time + 30*60_000);
    const partial = await getMarketConditions("solana",fetcher);
    expect(partial.rows.dex).toMatchObject({ stale:true, fetchedAt:time });
    expect(marketConditionsEmbed(partial).description).toContain("Partial / stale");
    expect(marketConditionsEmbed(partial).fields.find(field => field.name === "DEX volume")?.value).toContain("STALE");
    vi.setSystemTime(time + 31*60_000);
    await getMarketConditions("solana",fetcher);
    expect(fetcher.mock.calls.filter(([url]) => kind(String(url)) === "dex")).toHaveLength(2);
    vi.setSystemTime(time + 6*60*60_000);
    expect((await getMarketConditions("solana",fetcher)).rows.dex).toBeNull();
    expect(fetcher.mock.calls.filter(([url]) => kind(String(url)) === "dex")).toHaveLength(2);
    // DEX and chain TVL share the api.llama.fi origin; cooldown stops further
    // requests to both after the first concurrent request returns 429.
    expect(fetcher.mock.calls.filter(([url]) => kind(String(url)) === "tvl")).toHaveLength(2);
  });

  it("never fills missing daily buckets, rejects duplicates/future price, and shows unavailable values explicitly", async () => {
    const fetcher: typeof fetch = async input => {
      const src = kind(String(input));
      if (src === "price") return Response.json({ coins: { "coingecko:solana": { price: 123, timestamp: time/1000 + 100 } } });
      if (src === "dex") return Response.json({ total24h: 999, totalDataChart: [...dex.filter(row => row[0] !== today - 2*day),[today-day,42]] });
      if (src === "tvl") return Response.json([{date:today,tvl: 999}, {date:today-3*day,tvl:100}]);
      return Response.json([{date:String(today-day),totalCirculatingUSD:{peggedEUR:12}}]);
    };
    const result = await getMarketConditions("solana", fetcher);
    expect(result.rows.price).toBeNull();
    expect(result.rows.stablecoins).toBeNull();
    expect(result.rows.dex?.metric).toMatchObject({ sourceAt:(today-3*day)*1000, previousDayPct:0, previousWeekPct:null });
    expect(result.rows.tvl).toMatchObject({ stale: true, metric: { sourceAt:(today-3*day)*1000, previousDayPct:null, previousWeekPct:null } });
    const card = marketConditionsEmbed(result);
    expect(card.fields.filter(field => field.value === "Unavailable")).toHaveLength(2);
    expect(card.fields.find(field => field.name === "DeFi TVL")?.value).toContain("vs previous day: unavailable");
  });

  it("bounds oversized and malformed responses independently and retries failed rows only after five minutes", async () => {
    const fetcher = vi.fn<typeof fetch>(async input => {
      switch(kind(String(input))) {
        case "price": return new Response("not JSON");
        case "dex": return new Response("x", { headers: { "Content-Length": String(3*1024*1024) } });
        case "tvl": return Response.json(tvl);
        case "stablecoins": return new Response("x".repeat(2*1024*1024+1));
      }
    });
    const snapshot = await getMarketConditions("solana",fetcher);
    expect(snapshot.rows.price).toBeNull(); expect(snapshot.rows.dex).toBeNull(); expect(snapshot.rows.stablecoins).toBeNull();
    expect(snapshot.rows.tvl?.metric.amount).toBe(10e9);
    vi.setSystemTime(time + 5*60_000 -1);
    await getMarketConditions("solana",fetcher);
    expect(fetcher).toHaveBeenCalledTimes(4);
    vi.setSystemTime(time + 5*60_000);
    await getMarketConditions("solana",fetcher);
    expect(fetcher).toHaveBeenCalledTimes(7);
  });

  it("bounds a hung fetch via abort timeout without discarding other providers", async () => {
    vi.useRealTimers(); vi.useFakeTimers(); vi.setSystemTime(time);
    const fetcher: typeof fetch = async (input, init) => kind(String(input)) === "price"
      ? new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(Error("timeout")), { once:true }))
      : Response.json(fixture(String(input)));
    const pending = getMarketConditions("solana",fetcher);
    await vi.advanceTimersByTimeAsync(4000);
    const result = await pending;
    expect(result.rows.price).toBeNull();
    expect(result.rows.dex).not.toBeNull();
  });
});
