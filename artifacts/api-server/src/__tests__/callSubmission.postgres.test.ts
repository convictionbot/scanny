import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveTokenAnalytics } from "../services/solanaScanner";
import type { submitCall } from "../services/callSubmission";

const url = process.env["SCANNY_TEST_DATABASE_URL"];
const ids: string[] = [];
const guilds: string[] = [];
const wallet = randomUUID();
const quote = (mint: string, priceUsd: number): LiveTokenAnalytics => ({
  mint, priceUsd, marketCapUsd: priceUsd * 1000, name: "Fixture", symbol: "TST",
  riskFlags: [], dataSources: ["jupiter"], fetchedAt: new Date().toISOString(), quoteRequestedAtMs: Date.now(),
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
    const { getOrCreateCallerGroupProfile } = await import("../services/callerGroupService");
    const profile = await getOrCreateCallerGroupProfile(caller!, guildId);
    const preview = await svc.createCallPreview(source);
    const args: Parameters<typeof submitCall>[0] = {
      ...source, previewId: preview.id, messageId: randomUUID(),
      getCaller: vi.fn(async () => profile),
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
    return { args, source, preview, calls, profile };
  }

  async function certifiedFixture() {
    vi.stubEnv("PRIVATE_TRADER_WEBHOOK_URL", "https://trader.invalid/test");
    vi.stubEnv("PRIVATE_TRADER_WEBHOOK_SECRET", "unit-test-only".repeat(3));
    const item = await fixture(randomUUID(), randomUUID(), "A".repeat(44));
    const [certified] = await pg.db.update(pg.callerGroupProfilesTable)
      .set({ certificationStatus: "certified", certifiedAt: new Date(Date.now() - 3600_000) })
      .where(eq(pg.callerGroupProfilesTable.id, item.profile.id)).returning();
    // Capture the initial read separately from the row locked at enqueue.
    item.args.getCaller = vi.fn(async () => ({ ...item.profile, ...certified! }));
    return item;
  }

  function outbox(callId: number) {
    return pg.db.select().from(pg.privateTraderSignalOutboxTable)
      .where(eq(pg.privateTraderSignalOutboxTable.callId, callId));
  }

  async function waitForBlockedSubmission(admin: Pick<typeof pg.db, "execute">) {
    // Poll on real timers: vi.waitFor can advance the fake quote clock.
    const deadline = performance.now() + 3000;
    for (;;) {
      const result = await admin.execute<{ waiting: boolean }>(sql`
        select exists (select 1 from pg_locks
          where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))) as waiting
      `);
      if (result.rows[0]?.waiting) break;
      if (performance.now() > deadline) throw Error("Submission did not wait on the test lock");
      await delay(10);
    }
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
    const { args, calls } = await certifiedFixture();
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
    expect(await outbox(entries[0]!.id)).toMatchObject([{ payload: {
      callId: entries[0]!.id, scan: { priceUsd: 2 }, caller: { certifiedAtCall: true },
    } }]);
  });

  it.each(["missing timestamp", "slow provider"])("persists the call without queuing on %s", async reason => {
    const { args, calls } = await certifiedFixture();
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now - 300_000);
    const loadScan = vi.fn(async (mint: string) => {
      const scan = quote(mint, 2);
      if (reason === "missing timestamp") delete scan.quoteRequestedAtMs;
      else vi.setSystemTime(now);
      return { ...scan, fetchedAt: new Date().toISOString() };
    });
    const request = { ...args, loadScan };
    expect(await svc.submitCall(request)).toMatchObject({ status: "submitted", queued: false });
    const [call] = await calls();
    expect(await svc.submitCall(request)).toMatchObject({
      status: "duplicate", callId: call!.id, scan: { priceUsd: 2 },
    });
    expect(loadScan).toHaveBeenCalledOnce();
    expect(await calls()).toHaveLength(1);
    expect(await outbox(call!.id)).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([10_000, 10_001])("uses the provider clock at the signal boundary after %i ms", async age => {
    const { args, calls, profile } = await certifiedFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    const requested = Date.now();
    const result = await svc.submitCall({ ...args, loadScan: async mint => {
      const scan = quote(mint, 2);
      vi.setSystemTime(requested + age);
      return { ...scan, fetchedAt: new Date().toISOString() };
    } });
    expect(result).toMatchObject({ status: "submitted", queued: age === 10_000 });
    const [call] = await calls();
    expect(call!.calledAt.getTime()).toBe(requested + age);
    const rows = await outbox(call!.id);
    if (age > 10_000) {
      expect(rows).toHaveLength(0);
      expect(fetch).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body));
    expect(body).toEqual(rows[0]?.payload);
    expect(body).toMatchObject({
      version: 1, callId: call!.id, calledAt: new Date(requested).toISOString(),
      isFirstCall: true, mint: call!.mint, source: { callerId: profile.callerId, guildId: args.guildId },
      caller: { certifiedAtCall: true }, smartMoney: expect.any(Object),
      scan: { priceUsd: 2, marketCapUsd: 2000, liquidityUsd: 500, webacy: expect.any(Object) },
    });
  });

  it.each([45_999, 46_000])("retains valid committed Webacy evidence but strips it from a queued signal at the reserved boundary (%i ms)", async age => {
    const { args, calls } = await certifiedFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    const requested = Date.now();
    const result = await svc.submitCall({ ...args, loadScan: async mint => ({ ...quote(mint, 2),
      mintAuthorityRevoked: true, freezeAuthorityRevoked: true, top10HolderPct: 12,
      dataSources: ["jupiter", "webacy"],
      webacyEvidence: { tradingLite: requested - age, holderAnalysis: null, tokenHistory: null },
    }) });
    expect(result).toMatchObject({ status: "submitted", queued: true,
      scan: { mintAuthorityRevoked: true, freezeAuthorityRevoked: true, top10HolderPct: 12 } });
    const [call] = await calls();
    const rows = await outbox(call!.id);
    const safe = age < 46_000;
    expect(rows).toMatchObject([{ payload: { scan: { mintAuthorityRevoked: safe ? true : null,
      freezeAuthorityRevoked: safe ? true : null, top10HolderPct: safe ? 12 : null,
      webacyEvidence: { tradingLite: safe ? requested - age : null, holderAnalysis: null, tokenHistory: null } },
      calledAt: new Date(requested).toISOString() } }]);
  });

  it("expires Webacy before committing a call if profile lookup waits past its TTL", async () => {
    const { args, calls } = await certifiedFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    const requested = Date.now();
    const originalGetCaller = args.getCaller;
    const result = await svc.submitCall({ ...args, loadScan: async mint => ({ ...quote(mint, 2),
      mintAuthorityRevoked: true, freezeAuthorityRevoked: true, top10HolderPct: 12,
      dataSources: ["jupiter", "webacy"],
      webacyEvidence: { tradingLite: requested - 59_000, holderAnalysis: null, tokenHistory: null },
    }), getCaller: async () => { vi.setSystemTime(requested + 1_000); return originalGetCaller(); } });
    expect(result).toMatchObject({ status: "submitted", queued: true, scan: {
      mintAuthorityRevoked: null, freezeAuthorityRevoked: null, top10HolderPct: null,
      webacyEvidence: { tradingLite: null, holderAnalysis: null, tokenHistory: null },
    } });
    const [call] = await calls();
    expect(call!.calledAt).toEqual(new Date(requested + 1_000));
    // The advanced clock makes this delivery immediately eligible. Let it
    // finish under this test's fetch stub before the next test replaces it.
    await vi.waitFor(async () => expect(await outbox(call!.id)).toMatchObject([{ status: "sent" }]));
    expect(await outbox(call!.id)).toMatchObject([{ payload: { scan: {
      mintAuthorityRevoked: null, freezeAuthorityRevoked: null, top10HolderPct: null },
      calledAt: new Date(requested).toISOString() } }]);
  });

  it("keeps only the durable call if the outbox insert itself waits past expiry", async () => {
    const { args, calls } = await certifiedFixture();
    vi.useFakeTimers({ toFake: ["Date"] });
    const requested = Date.now();
    const { pending } = await pg.db.transaction(async admin => {
      await admin.execute(sql`lock table private_trader_signal_outbox in share mode`);
      const pending = svc.submitCall(args);
      await waitForBlockedSubmission(admin);
      vi.setSystemTime(requested + 10_001);
      return { pending };
    });
    expect(await pending).toMatchObject({ status: "submitted", queued: false });
    const [call] = await calls();
    expect(await outbox(call!.id)).toHaveLength(0);
    expect(await svc.submitCall(args)).toMatchObject({ status: "duplicate", callId: call!.id });
    expect(await calls()).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not authorize a removed profile from the stale registration", async () => {
    const { args, profile, calls } = await certifiedFixture();
    await pg.db.delete(pg.callerGroupProfilesTable).where(eq(pg.callerGroupProfilesTable.id, profile.id));
    expect(await svc.submitCall(args)).toMatchObject({ status: "submitted", caller: null, queued: false });
    const [call] = await calls();
    expect(await outbox(call!.id)).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not backdate a certification granted while the provider was quoting", async () => {
    const { args, profile, calls } = await certifiedFixture();
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now - 500);
    const result = await svc.submitCall({ ...args, loadScan: async mint => {
      const scan = quote(mint, 2);
      await pg.db.update(pg.callerGroupProfilesTable).set({ certifiedAt: new Date(now) })
        .where(eq(pg.callerGroupProfilesTable.id, profile.id));
      vi.useRealTimers();
      return scan;
    } });
    expect(result).toMatchObject({ status: "submitted", queued: true, caller: { certificationStatus: "certified" } });
    const [call] = await calls();
    expect(await outbox(call!.id)).toMatchObject([{ payload: { caller: { certifiedAtCall: false } } }]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  });

  it("retries the same decision without refreshing its age or certification", async () => {
    const { args, profile } = await certifiedFixture();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    const result = await svc.submitCall(args);
    if (result.status !== "submitted") throw Error("Expected a submitted call");
    const id = result.call.id;
    await vi.waitFor(async () => expect(await outbox(id)).toMatchObject([{ status: "pending", attempts: 1 }]));
    await pg.db.update(pg.callerGroupProfilesTable).set({ certificationStatus: "revoked" })
      .where(eq(pg.callerGroupProfilesTable.id, profile.id));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31_000);
    const signal = await import("../services/privateTraderSignal");
    expect(await signal.deliverPrivateTraderOutboxCall(id)).toBe(true);
    const [first, retry] = vi.mocked(fetch).mock.calls;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(retry![1]!.body).toBe(first![1]!.body);
    const payload = JSON.parse(String(retry![1]!.body));
    expect(payload).toMatchObject({ callId: id, caller: { certifiedAtCall: true } });
    expect(Date.now() - Date.parse(payload.calledAt)).toBeGreaterThan(10_000);
    expect(await outbox(id)).toMatchObject([{ status: "sent", attempts: 2 }]);
  });

  it.each([false, true])("reads a concurrent revocation under lock and rechecks freshness (expired: %s)", async expired => {
    const { args, profile, calls } = await certifiedFixture();
    const now = Date.now();
    const requested = now - (expired ? 300_000 : 100);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(requested);
    args.loadScan = vi.fn(async (mint: string) => {
      const scan = quote(mint, 2);
      vi.setSystemTime(requested + 50);
      return { ...scan, fetchedAt: new Date().toISOString() };
    });
    const { pending } = await pg.db.transaction(async admin => {
      await admin.update(pg.callerGroupProfilesTable).set({ certificationStatus: "revoked", certifiedAt: null })
        .where(eq(pg.callerGroupProfilesTable.id, profile.id));
      const pending = svc.submitCall(args);
      await waitForBlockedSubmission(admin);
      // Resume wall time before commit so delivery can claim the DB's now() lease.
      vi.useRealTimers();
      return { pending };
    });
    expect(await pending).toMatchObject({
      status: "submitted", queued: !expired, caller: { certificationStatus: "revoked" },
    });
    const [call] = await calls();
    expect(call!.calledAt).toEqual(new Date(requested + 50));
    const [preview] = await pg.db.select().from(pg.callPreviewsTable).where(eq(pg.callPreviewsTable.id, args.previewId));
    expect(preview?.submittedAt).toEqual(call!.calledAt);
    expect(await svc.submitCall(args)).toMatchObject({ status: "duplicate", callId: call!.id });
    expect(args.loadScan).toHaveBeenCalledOnce();
    expect(await calls()).toHaveLength(1);
    if (expired) {
      expect(await outbox(call!.id)).toHaveLength(0);
      expect(fetch).not.toHaveBeenCalled();
    } else {
      const payload = { callId: call!.id, calledAt: new Date(requested).toISOString(),
        caller: { certifiedAtCall: false }, scan: { priceUsd: 2 } };
      expect(await outbox(call!.id)).toMatchObject([{ payload }]);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]?.body))).toMatchObject(payload);
    }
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
    const future = { ...source.scan, quoteRequestedAtMs: Date.now() + 60_000 };
    for (const scan of [stale, future, quote(randomUUID(), 1)]) {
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
