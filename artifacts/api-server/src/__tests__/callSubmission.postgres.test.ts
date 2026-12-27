import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveTokenAnalytics } from "../services/solanaScanner";
import type { submitCall } from "../services/callSubmission";

const url = process.env["SCANNY_TEST_DATABASE_URL"];
const ids: string[] = [];
const guilds: string[] = [];
const wallet = randomUUID();
const quote = (mint: string, priceUsd: number): LiveTokenAnalytics => ({
  mint, priceUsd, marketCapUsd: priceUsd * 1000, name: "Fixture", symbol: "TST",
  riskFlags: [], dataSources: ["jupiter"], fetchedAt: new Date().toISOString(),
  pairAddress: null, dexId: null, liquidityUsd: 500, fdvUsd: null,
  volume5mUsd: 0, volume1hUsd: 0, volume6hUsd: 0, volume24hUsd: 0,
  priceChange5m: 0, priceChange1h: 0, priceChange6h: 0, priceChange24h: 0,
  buys5m: 0, sells5m: 0, buys24h: 0, sells24h: 0, top10HolderPct: null,
  analyticsWarning: null, solanaTrackerMetrics: null, riskLevel: "medium", riskScore: null,
  freezeAuthorityRevoked: null, mintAuthorityRevoked: null, lpBurnedPct: null,
  isPumpFun: false, pairCreatedAt: null, imageUrl: null, marketCapBasis: "market_cap",
  links: { chart: "", birdeye: "", solscan: "", rugcheck: "", pumpfun: "", photon: "" },
});

describe.skipIf(!url)("durable call submission (PostgreSQL)", () => {
  let pg: typeof import("@workspace/db"), svc: typeof import("../services/callSubmission");
  beforeAll(async () => {
    if (new URL(url!).hostname !== "127.0.0.1") throw Error("Expected disposable local PostgreSQL");
    vi.stubEnv("DATABASE_URL", url);
    pg = await import("@workspace/db");
    svc = await import("../services/callSubmission");
  });
  beforeEach(() => {
    vi.stubEnv("PRIVATE_TRADER_WEBHOOK_URL", "");
    vi.stubEnv("SMART_MONEY_WALLET_ADDRESSES", "");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    if (!pg) return;
    await pg.db.delete(pg.userWalletLinksTable).where(eq(pg.userWalletLinksTable.walletAddress, wallet));
    await pg.db.delete(pg.communityFeatureSettingsTable).where(inArray(pg.communityFeatureSettingsTable.communityId, guilds));
    await pg.db.delete(pg.callPreviewsTable).where(inArray(pg.callPreviewsTable.guildId, guilds));
    await pg.db.delete(pg.tokenScansTable).where(inArray(pg.tokenScansTable.guildId, guilds));
    await pg.db.delete(pg.callersTable).where(inArray(pg.callersTable.discordUserId, ids));
    await pg.pool.end();
    vi.unstubAllEnvs();
  });

  async function fixture(senderId: string = randomUUID(), guildId: string = randomUUID(), mint: string = randomUUID(), chatCaAttribution = false) {
    guilds.push(guildId);
    ids.push(senderId);
    const source = { senderId, guildId, chatCaAttribution, channelId: randomUUID(), sourceEventId: randomUUID(), scan: quote(mint, 1) };
    const [caller] = await pg.db.insert(pg.callersTable).values({
      discordUserId: senderId, username: "fixture", displayName: "fixture", guildId,
    }).onConflictDoUpdate({ target: pg.callersTable.discordUserId, set: { username: "fixture" } }).returning();
    const preview = await svc.createCallPreview(source);
    const args: Parameters<typeof submitCall>[0] = {
      ...source, previewId: preview.id, messageId: randomUUID(),
      getCaller: vi.fn(async () => ({ ...caller!, guildId, callerId: caller!.id })),
      loadScan: vi.fn(async (value: string) => quote(value, 2)),
      saveSnapshot: async (scan, tx, callId, _chat, scannedAt) => {
        const [row] = await tx.insert(pg.tokenScansTable).values({
          guildId, mint, name: scan.name, symbol: scan.symbol, scannedAt,
          scannedByDiscordId: senderId, channelId: source.channelId,
          priceUsd: scan.priceUsd, marketCapUsd: scan.marketCapUsd, liquidityUsd: 500,
          rawSnapshot: { ...scan, _botContext: { entryCallId: callId } },
        }).returning();
        return row!.id;
      },
    };
    const calls = () => pg.db.select().from(pg.callsTable).where(eq(pg.callsTable.guildId, guildId));
    return { args, source, preview, calls };
  }

  it.each(["discord", "telegram"])("authorizes only the original %s sender and channel before any write or quote", async platform => {
    const { source, args, preview, calls } = await fixture((platform === "discord" ? "" : "telegram:") + randomUUID());
    const replay = await svc.createCallPreview({ ...source, scan: quote(source.scan.mint, 3) });
    expect(replay.id).toBe(preview.id);
    expect(replay.scan.priceUsd).toBe(1);
    for (const mismatch of [{ senderId: randomUUID() }, { guildId: randomUUID() }, { channelId: randomUUID() }]) {
      expect(await svc.submitCall({ ...args, ...mismatch })).toEqual({ status: "forbidden" });
    }
    expect(args.loadScan).not.toHaveBeenCalled();
    expect(args.getCaller).not.toHaveBeenCalled();
    expect(await calls()).toHaveLength(0);
    expect(await svc.submitCall(args)).toMatchObject({ status: "submitted", call: { entryPriceUsd: 2, messageId: args.messageId } });
    expect(await svc.createCallPreview(source)).toMatchObject({ scan: { priceUsd: 1 }, submittedAt: expect.any(Date) });
    const [entry] = await calls();
    for (const mismatch of [{ senderId: randomUUID() }, { guildId: randomUUID() }, { channelId: randomUUID() }]) {
      expect(await svc.submitCall({ ...args, ...mismatch })).toEqual({ status: "forbidden" });
    }
    expect(await svc.submitCall({ ...args, messageId: randomUUID() })).toEqual({ status: "duplicate", callId: entry!.id });
    expect(await svc.submitCall(args)).toMatchObject({
      status: "duplicate", callId: entry!.id, call: entry, scan: { mint: source.scan.mint, priceUsd: 2 },
    });
    expect(args.loadScan).toHaveBeenCalledOnce();
    expect(args.getCaller).toHaveBeenCalledOnce();
    expect(await calls()).toHaveLength(1);
  });

  it.each(["discord", "telegram"])("checks %s pending ownership before the original scan permission", async provider => {
    const prefix = provider === "telegram" ? "telegram:" : "";
    const guildId = prefix + randomUUID();
    const automatic = await fixture(prefix + randomUUID(), guildId, randomUUID(), true);
    const slash = await fixture(prefix + randomUUID(), guildId);
    const features = { scan: true, autoScan: false, pnl: true, callerStatus: true };
    await pg.db.insert(pg.communityFeatureSettingsTable).values({
      communityId: guildId, platform: provider, features,
    });
    const viewer = { ...automatic.args, senderId: prefix + randomUUID() };
    for (const action of ["close", "submit"] as const) {
      expect(await svc.checkCallPreview(viewer, action)).toEqual({ status: "forbidden" });
    }
    expect(await svc.checkCallPreview(automatic.args, "close")).toMatchObject({ status: "allowed", feature: "autoScan" });
    expect(await svc.submitCall(automatic.args)).toEqual({ status: "disabled", feature: "autoScan" });
    expect(automatic.args.loadScan).not.toHaveBeenCalled();
    expect(automatic.args.getCaller).not.toHaveBeenCalled();
    const card = { ...automatic.args, mint: automatic.source.scan.mint };
    expect(await svc.getPreviewFeature(card)).toBe("autoScan");
    expect(await svc.getPreviewFeature({ ...card, mint: randomUUID() })).toBeNull();
    expect(await svc.getPreviewFeature({ ...card, channelId: randomUUID() })).toBeNull();
    expect(await svc.checkCallPreview(slash.args)).toMatchObject({ status: "allowed", feature: "scan" });
    await pg.db.update(pg.communityFeatureSettingsTable).set({ features: { ...features, scan: false, autoScan: true } })
      .where(eq(pg.communityFeatureSettingsTable.communityId, guildId));
    expect(await svc.submitCall(slash.args)).toEqual({ status: "disabled", feature: "scan" });
    expect(await svc.submitCall(automatic.args)).toMatchObject({ status: "submitted" });
    expect(await svc.getPreviewFeature(card)).toBeNull();
    expect(await svc.checkCallPreview(automatic.args, "close")).toMatchObject({ status: "duplicate" });
  });

  it("rechecks feature permission after the submission quote resolves", async () => {
    const { args, calls } = await fixture();
    const result = await svc.submitCall({ ...args, loadScan: async mint => {
      await pg.db.insert(pg.communityFeatureSettingsTable).values({
        communityId: args.guildId, platform: "discord",
        features: { scan: false, autoScan: true, pnl: true, callerStatus: true },
      });
      return quote(mint, 2);
    } });
    expect(result).toEqual({ status: "disabled", feature: "scan" });
    expect(await calls()).toHaveLength(0);
  });

  it("serializes a retried callback and enqueues one event at submission price", async () => {
    const { args, calls } = await fixture();
    vi.stubEnv("PRIVATE_TRADER_WEBHOOK_URL", "https://trader.invalid/test");
    vi.stubEnv("PRIVATE_TRADER_WEBHOOK_SECRET", "unit-test-only".repeat(3));
    const results = await Promise.all(Array.from({ length: 5 }, () => svc.submitCall(args)));
    expect(results.filter(r => r.status === "submitted")).toHaveLength(1);
    expect(results.filter(r => r.status === "duplicate")).toHaveLength(4);
    const entries = await calls();
    expect(entries).toHaveLength(1);
    for (const replay of results.filter(r => r.status === "duplicate")) {
      expect(replay).toMatchObject({ call: { id: entries[0]!.id }, scan: { priceUsd: 2 } });
    }
    const signal = await import("../services/privateTraderSignal");
    await Promise.all([signal.deliverPrivateTraderOutboxCall(entries[0]!.id), signal.deliverPrivateTraderOutboxCall(entries[0]!.id)]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const rows = await pg.db.select().from(pg.privateTraderSignalOutboxTable)
      .where(eq(pg.privateTraderSignalOutboxTable.callId, entries[0]!.id));
    expect(rows).toMatchObject([{ payload: { callId: entries[0]!.id, scan: { priceUsd: 2 } } }]);
  });

  it("uses the stored submission time across groups and verified platforms at 119s and 120s", async () => {
    const discord = randomUUID(), telegram = randomUUID();
    const first = await fixture(discord), other = await fixture(discord), linked = await fixture("telegram:" + telegram);
    await pg.db.insert(pg.userWalletLinksTable).values([
      { provider: "telegram", providerUserId: telegram, walletAddress: wallet },
      { provider: "discord", providerUserId: discord, walletAddress: wallet },
    ]);
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    vi.setSystemTime(start);
    expect(await svc.submitCall(first.args)).toMatchObject({ status: "submitted" });
    vi.setSystemTime(start + 119_000);
    for (const next of [other, linked]) {
      expect(await svc.submitCall(next.args)).toEqual({ status: "cooldown", remainingSeconds: 1 });
      expect(next.args.loadScan).not.toHaveBeenCalled();
    }
    vi.setSystemTime(start + 120_000);
    expect(await svc.submitCall({ ...linked.args, receivedAt: new Date(start + 119_999) }))
      .toEqual({ status: "cooldown", remainingSeconds: 1 });
    expect(await svc.submitCall(linked.args)).toMatchObject({ status: "submitted" });
    expect(await svc.submitCall(other.args)).toEqual({ status: "cooldown", remainingSeconds: 120 });
  });

  it("honors durable state loaded by a fresh worker with no process memory", async () => {
    const original = await fixture(), later = await fixture(original.args.senderId);
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = Date.now();
    vi.setSystemTime(at);
    // Model a previously accepted event. No service code ran for this sender.
    const [prior] = await pg.db.insert(pg.callsTable).values({
      callerId: (await original.args.getCaller()).callerId,
      guildId: original.args.guildId, channelId: original.args.channelId,
      mint: original.source.scan.mint, symbol: "TST", name: "Fixture",
      entryPriceUsd: 1, entryMarketCapUsd: 1000, currentPriceUsd: 1, currentMarketCapUsd: 1000,
      athPriceUsd: 1, athMarketCapUsd: 1000, calledAt: new Date(at),
    }).returning();
    await pg.db.update(pg.callPreviewsTable).set({ submittedAt: new Date(at), callId: prior!.id })
      .where(eq(pg.callPreviewsTable.id, original.args.previewId));
    vi.setSystemTime(at + 119_999);
    expect(await svc.submitCall(original.args)).toEqual({ status: "duplicate", callId: prior!.id });
    expect(await svc.submitCall(later.args)).toEqual({ status: "cooldown", remainingSeconds: 1 });
    expect(later.args.loadScan).not.toHaveBeenCalled();
  });

  it("admits one concurrent event per sender and credits exactly one first call for competing senders", async () => {
    const first = await fixture(), second = await fixture(first.args.senderId);
    const competing = await Promise.all([svc.submitCall(first.args), svc.submitCall(second.args)]);
    expect(competing.map(r => r.status).sort()).toEqual(["cooldown", "submitted"]);
    const mint = randomUUID(), guild = randomUUID();
    const authors = await Promise.all(Array.from({ length: 4 }, () => fixture(randomUUID(), guild, mint)));
    const results = await Promise.all(authors.map(author => svc.submitCall(author.args)));
    expect(results.every(r => r.status === "submitted")).toBe(true);
    expect((await authors[0]!.calls()).filter(call => call.isFirstCall)).toHaveLength(1);
  });

  it("rejects stale and wrong-mint quote results without consuming the preview", async () => {
    const { args, source, calls } = await fixture();
    const stale = { ...source.scan, quoteRequestedAtMs: Date.now() - 1_000 };
    for (const scan of [stale, quote(randomUUID(), 1)]) {
      await expect(svc.submitCall({ ...args, loadScan: async () => scan })).rejects.toThrow("fresh price");
    }
    expect(await calls()).toHaveLength(0);
    expect(await svc.submitCall(args)).toMatchObject({ status: "submitted" });
  });

  it("rolls back the call, first credit and cooldown if the entry snapshot fails", async () => {
    const { args, calls } = await fixture();
    await expect(svc.submitCall({ ...args, saveSnapshot: async () => { throw Error("rollback"); } })).rejects.toThrow("rollback");
    expect(await calls()).toHaveLength(0);
    expect(await svc.submitCall(args)).toMatchObject({ status: "submitted", call: { isFirstCall: true } });
  });
});
