import { randomInt, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ADMIN_SESSION_COOKIE, createAdminSessionToken, type AdminSessionInput } from "../services/adminWalletAuth";

const testUrl = process.env["SCANNY_TEST_DATABASE_URL"];
const ownGuild = randomUUID(), otherGuild = randomUUID();
const ownerId = randomUUID(), viewerId = randomUUID();
const owner: AdminSessionInput = { discordUserId: ownerId, role: "owner", guildIds: [ownGuild], memberGuildIds: [ownGuild, otherGuild] };
const viewer: AdminSessionInput = { discordUserId: viewerId, role: "viewer" };
const walletViewer = { walletAddress: "11111111111111111111111111111111" };
const team: AdminSessionInput = { discordUserId: "verified-staff", role: "team" };
const localFetch = globalThis.fetch;
vi.mock("../services/discordBot", () => ({ getInstalledGuilds: () => [
  { id: ownGuild, ownerId, name: "Owned", iconUrl: null, memberCount: 3 },
  { id: otherGuild, ownerId: "other", name: "Other", iconUrl: null, memberCount: 8 },
] }));
vi.mock("../services/telegramBot", () => ({ getTelegramBotStatus: () => ({
  connected: false, botTag: "fixture", lastError: "private operator details",
}) }));
vi.mock("../services/discordOAuth", () => ({ isCurrentTeamMember: (id: string) => id === team.discordUserId }));

// Never use a developer's ambient DATABASE_URL for an integration write.
describe.skipIf(!testUrl)("scoped community dashboard (PostgreSQL)", () => {
  let pg: typeof import("@workspace/db"), svc: typeof import("../services/communityDashboard");
  let base: string, server: ReturnType<ReturnType<typeof express>["listen"]>;
  const chatId = "-" + randomInt(1_000_000_000, 9_000_000_000);
  const contestId = chatId + "1";
  const callerId = randomUUID();
  const principal = `discord:${ownerId}`;
  const request = (path: string, session?: AdminSessionInput, method = "GET", body?: object, Origin?: string) =>
    localFetch(base + "/api/dashboard" + path, { method, headers: {
      ...(session && { Cookie: `${ADMIN_SESSION_COOKIE}=${createAdminSessionToken(session)}` }),
      ...(method !== "GET" && { Origin: Origin ?? base }), "Content-Type": "application/json",
    }, body: body && JSON.stringify(body) });
  const claim = (code: string, id = chatId) => svc.claimTelegramCommunityLink({
    code, chatId: id, chatType: "supergroup", title: "Claimed chat",
  });
  beforeAll(async () => {
    const url = new URL(testUrl!);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        !/^\/scanny(?:_[a-z0-9]+)*_ci$/.test(url.pathname) || url.search || url.hash) throw new Error("Expected a disposable local scanny*_ci database");
    vi.stubEnv("DATABASE_URL", testUrl!); vi.stubEnv("SESSION_SECRET", "local community integration test secret");
    vi.stubEnv("ADMIN_VAULT_ONLY", "false"); vi.stubEnv("ADMIN_DISCORD_TEAM_ORIGIN", ""); vi.stubEnv("ADMIN_ALLOWED_ORIGINS", "");
    vi.stubGlobal("fetch", () => { throw new Error("Unexpected outbound request"); });
    pg = await import("@workspace/db"); svc = await import("../services/communityDashboard");
    const app = express(); app.use(express.json());
    app.use("/api", (await import("../lib/dashboardAccessGuard")).dashboardAccessGuard, (await import("../routes/communityDashboard")).default);
    server = app.listen(0, "127.0.0.1"); await new Promise<void>(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    if (pg) {
      await pg.db.delete(pg.callersTable).where(eq(pg.callersTable.discordUserId, callerId));
      await pg.db.delete(pg.communityFeatureSettingsTable).where(inArray(pg.communityFeatureSettingsTable.communityId, [ownGuild, `telegram:${chatId}`]));
      await pg.db.delete(pg.telegramCommunityLinksTable).where(inArray(pg.telegramCommunityLinksTable.chatId, [chatId, contestId]));
      await pg.db.delete(pg.telegramCommunityLinkChallengesTable).where(inArray(pg.telegramCommunityLinkChallengesTable.ownerPrincipal,
        [principal, `discord:${viewerId}`, `wallet:${walletViewer.walletAddress}`]));
      await pg.pool.end();
    }
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });

  it("isolates list, mutations and all analytics queries to managed guilds", async () => {
    const [caller] = await pg.db.insert(pg.callersTable).values({ discordUserId: callerId, username: "fixture", displayName: "Fixture" }).returning();
    const fixtureCalls = await pg.db.insert(pg.callsTable).values([ownGuild, otherGuild].map(guildId => ({ guildId, callerId: caller!.id, mint: guildId,
      name: "test", symbol: "T", entryPriceUsd: 1, entryMarketCapUsd: 1, currentPriceUsd: 1, currentMarketCapUsd: 1,
      athPriceUsd: 2, athMarketCapUsd: 2, athMultiplier: 99, calledAt: new Date(Date.now() - 2 * 86_400_000) }))).returning();
    await pg.db.insert(pg.callPeakObservationsTable).values(fixtureCalls.map(call => ({
      callId: call.id, observedAt: new Date(+call.calledAt + 1000), marketCapUsd: 2, priceUsd: 1,
      athMultiplier: 99, source: "jupiter", marketCapBasis: "market_cap", pairAddress: "P".repeat(32), quoteQuality: "verified",
    })));
    expect((await request("/communities")).status).toBe(401);
    const list = await request("/communities", owner);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    expect(await list.json()).toMatchObject({ communities: [{ communityId: ownGuild }], telegramBot: { connected: false, botTag: "fixture" } });
    expect(await (await request("/communities", viewer)).json()).toMatchObject({ communities: [] });
    const staff = await (await request("/communities", team)).json() as { communities: { id: string }[] };
    expect(staff.communities.map(c => c.id)).toEqual(expect.arrayContaining([ownGuild, otherGuild]));
    const features = (id: string) => `/communities/discord/${id}/features`;
    const update = { features: { scan: false } };
    expect((await request(features(otherGuild), owner, "PUT", update)).status).toBe(403);
    expect((await request(features(ownGuild), viewer, "PUT", update)).status).toBe(403);
    expect((await request(features(ownGuild), owner, "PUT", update, "https://sibling.test")).status).toBe(403);
    for (const key of ["unknown", "constructor", "toString", "__proto__"]) {
      const mixed = { features: { scan: false, [key]: true } };
      expect((await request(features(ownGuild), owner, "PUT", mixed)).status).toBe(400);
    }
    expect((await request(features(ownGuild), owner, "PUT", { features: { scan: "false" } })).status).toBe(400);
    expect((await svc.getCommunityFeatures("discord", ownGuild)).scan).toBe(true);
    expect((await request(features(ownGuild), owner, "PUT", update)).status).toBe(200);
    const analytics = (id: string) => `/trading?platform=discord&communityId=${id}&range=7d`;
    expect((await request(analytics(otherGuild), owner)).status).toBe(403);
    const data = await (await request(analytics(ownGuild), owner)).json();
    expect(data).toMatchObject({ communityId: ownGuild, summary: { calls: 1, positiveCalls: 1, bestAth: 2, averageAth: 2 }, daily: [{ calls: 1 }], recent: [{ mint: ownGuild }] });
    expect(JSON.stringify(data)).not.toContain(otherGuild);
  });

  it("keeps an early hit and a priced non-hit out of every result until exactly 24 hours", async () => {
    const guildId = randomUUID();
    const start = Date.now() - 3_600_000;
    const end = start + 86_400_000;
    await pg.db.transaction(async tx => {
      const [caller] = await tx.insert(pg.callersTable).values({
        discordUserId: randomUUID(), username: "timing", displayName: "Timing",
      }).returning();
      const rows = await tx.insert(pg.callsTable).values(["win", "miss", "unknown"].map(symbol => ({
        guildId, callerId: caller!.id, mint: guildId + symbol, symbol, name: symbol,
        calledAt: new Date(start), entryPriceUsd: 1, entryMarketCapUsd: 100,
        currentPriceUsd: 1, currentMarketCapUsd: 100, athPriceUsd: 9, athMarketCapUsd: 900,
      }))).returning();
      const observed = new Date(start + 300_000);
      await tx.insert(pg.callOutcomeSnapshotsTable).values(rows.slice(0, 2).map((call, i) => ({
        callId: call.id, mint: call.mint, horizon: "5m", targetAt: observed, capturedAt: observed,
        captureLagSec: 0, source: "jupiter", marketCapBasis: "market_cap", pairAddress: "P".repeat(32),
        quoteQuality: "verified", liquidityUsd: 200, priceUsd: 1, marketCapUsd: i ? 110 : 150, returnMultiple: i ? 1.1 : 1.5,
      })));
      const clock = vi.spyOn(Date, "now").mockReturnValue(end - 1);
      try {
        expect(await svc.getCommunityTradingAnalytics(guildId, "7d", tx)).toMatchObject({
          summary: { calls: 0, positiveCalls: 0, hitRatePct: 0 }, daily: [], recent: [],
        });
        clock.mockReturnValue(end);
        expect(await svc.getCommunityTradingAnalytics(guildId, "7d", tx)).toMatchObject({
          summary: { calls: 2, positiveCalls: 1, hitRatePct: 50 },
          daily: [{ calls: 2, positiveCalls: 1 }], recent: [{ symbol: "miss" }, { symbol: "win" }],
        });
      } finally {
        clock.mockRestore();
      }
      await tx.delete(pg.callersTable).where(eq(pg.callersTable.id, caller!.id));
    });
  });

  it("aggregates all resolved calls in SQL but returns only the latest 30 verified details", async () => {
    const { evaluateCallerCertification, scoredCallFields } = await import("../services/certificationEngine");
    const guildId = randomUUID();
    const day = 86_400_000;
    const now = Date.now();
    const evidence = { source: "jupiter", marketCapBasis: "market_cap", pairAddress: "P".repeat(32), quoteQuality: "verified" };
    await pg.db.transaction(async tx => {
      const [caller] = await tx.insert(pg.callersTable).values({
        discordUserId: randomUUID(), username: "analyst", displayName: "Analyst",
      }).returning();
      // Keep the highest verified peak outside both the recent page and the 30-day range.
      const ages = [...Array.from({ length: 31 }, (_, i) => day + (i + 1) * 60_000), 40 * day, 3 * day, day + 1_000, day + 2_000, day + 3_000];
      const rows = await tx.insert(pg.callsTable).values(ages.map((age, i) => ({
        callerId: caller!.id, guildId, mint: guildId + i, symbol: "T", name: "Test",
        calledAt: new Date(now - age), entryPriceUsd: i === 35 ? 0 : 1, entryMarketCapUsd: 100,
        currentPriceUsd: 1, currentMarketCapUsd: 100, netReturnPct: i === 32 ? -5 : 2.235,
        athPriceUsd: 99, athMarketCapUsd: 9900, athMultiplier: 99,
      }))).returning();
      await tx.insert(pg.callPeakObservationsTable).values(rows.map((call, i) => ({
        ...evidence, callId: call.id, observedAt: new Date(+call.calledAt + 100),
        priceUsd: 1, marketCapUsd: i === 31 ? 500 : i === 32 || i === 33 ? 110 : 150,
        quoteQuality: i === 34 ? null : "verified", athMultiplier: 99,
      })));
      const loss = rows[32]!;
      const checkpoint = new Date(+loss.calledAt + 300_000);
      await tx.insert(pg.callOutcomeSnapshotsTable).values({
        ...evidence, callId: loss.id, mint: loss.mint, horizon: "5m", targetAt: checkpoint, capturedAt: checkpoint,
        captureLagSec: 0, priceUsd: 1, liquidityUsd: 250, marketCapUsd: 125, returnMultiple: 1.25,
      });
      const reference = evaluateCallerCertification(await tx.select(scoredCallFields)
        .from(pg.callsTable).where(eq(pg.callsTable.guildId, guildId)), now);
      const query = vi.spyOn(tx, "execute");
      const all = await svc.getCommunityTradingAnalytics(guildId, "all", tx);
      expect(query).toHaveBeenCalledOnce();
      // An application-side slice would return identical data while transferring the whole history.
      const statement = query.mock.results[0]!.value.getQuery().sql;
      expect(statement).toMatch(/group by/i);
      expect(statement).toMatch(/limit 30\b[\s\S]+join callers/i);
      expect(all.summary).toEqual({
        calls: 33, positiveCalls: 32, bestAth: 5, averageAth: reference.avgAthMultiplier,
        hitRatePct: reference.hitRatePct, averageReturnPct: reference.avgReturnPct,
      });
      expect(all.daily[0]).toEqual({ day: rows[31]!.calledAt.toISOString().slice(0, 10), calls: 1, positiveCalls: 1 });
      expect(all.daily[1]).toMatchObject({ calls: 1, positiveCalls: 0 });
      expect(all.daily.reduce((sum, bucket) => sum + bucket.calls, 0)).toBe(33);
      expect(all.recent.map(c => c.id)).toEqual(rows.slice(0, 30).map(c => c.id));
      expect(all.recent[0]).toMatchObject({ callerName: "Analyst", callerUsername: "analyst", athMultiplier: 1.5, calledAt: rows[0]!.calledAt });
      expect((await svc.getCommunityTradingAnalytics(guildId, "30d", tx)).summary).toMatchObject({ calls: 32, bestAth: 1.5 });
      expect(await svc.getCommunityTradingAnalytics(randomUUID(), "all", tx)).toMatchObject({
        daily: [], recent: [], summary: { calls: 0, hitRatePct: 0, bestAth: 0, averageAth: 0, averageReturnPct: 0 },
      });
      await tx.delete(pg.callersTable).where(eq(pg.callersTable.id, caller!.id));
    });
  });

  it("claims a chat once, scopes reads and atomic updates to its dashboard principal, revokes on unlink", async () => {
    const issued = await request("/telegram/link-code", owner, "POST", { ownerPrincipal: `discord:${viewerId}` });
    const { code } = await issued.json() as { code: string };
    expect(issued.status).toBe(200);
    const attempts = await Promise.all([claim(code), claim(code)]);
    expect(attempts.map(r => r.ok).sort()).toEqual([false, true]);
    const expired = await svc.issueTelegramLinkCode(principal, Date.now() - 11 * 60_000);
    expect(await claim(expired.code)).toEqual({ ok: false, reason: "invalid_or_expired" });
    expect(await (await request("/communities", viewer)).json()).toMatchObject({ communities: [] });
    const path = `/communities/telegram/${chatId}/features`;
    const trading = `/trading?platform=telegram&communityId=${chatId}`;
    expect((await request(trading, viewer)).status).toBe(403);
    expect((await request(trading, owner)).status).toBe(200);
    const denied = await request(path, viewer, "PUT", { features: { pnl: false }, ownerPrincipal: principal });
    expect(denied.status).toBe(403);
    const updates = await Promise.all(["scan", "pnl"].map(key => request(path, owner, "PUT", { features: { [key]: false } })));
    expect(updates.map(r => r.status)).toEqual([200, 200]);
    expect(await svc.getCommunityFeatures("telegram", `telegram:${chatId}`)).toMatchObject({ scan: false, pnl: false, autoScan: true });
    expect((await request(`/telegram/${chatId}`, viewer, "DELETE")).status).toBe(403);
    expect((await request(`/telegram/${chatId}`, owner, "DELETE")).status).toBe(200);
    expect((await request(trading, owner)).status).toBe(403);
    expect(await svc.getCommunityFeatures("telegram", `telegram:${chatId}`)).toMatchObject({ scan: true, pnl: true });
  });

  it("lets wallet and Discord viewers manage only their own Telegram community without owning a guild", async () => {
    const trading = `/trading?platform=telegram&communityId=${chatId}`;
    for (const session of [walletViewer, viewer]) {
      const issued = await request("/telegram/link-code", session, "POST");
      expect(issued.status).toBe(200);
      const { code } = await issued.json() as { code: string };
      expect((await claim(code)).ok).toBe(true);
      expect(await (await request("/communities", session)).json()).toMatchObject({
        canLinkTelegram: true, communities: [{ platform: "telegram", communityId: chatId }],
      });
      expect((await request(trading, session)).status).toBe(200);
      expect((await request(trading, session === viewer ? walletViewer : viewer)).status).toBe(403);
      expect((await request(`/telegram/${chatId}`, session, "DELETE")).status).toBe(200);
    }
  });

  it("does not transfer ownership when two principals claim a new chat concurrently", async () => {
    const principals = [principal, `discord:${viewerId}`];
    // Exercise the speculative insert path on both unique indexes repeatedly.
    for (let i = 0; i < 12; i++) {
      const codes = await Promise.all(principals.map(p => svc.issueTelegramLinkCode(p)));
      const results = await Promise.all(codes.map(({code}) => claim(code, contestId)));
      expect(results.filter(r => r.ok)).toHaveLength(1);
      expect(results.find(r => !r.ok)).toEqual({ ok: false, reason: "already_linked" });
      const [row] = await pg.db.select().from(pg.telegramCommunityLinksTable).where(eq(pg.telegramCommunityLinksTable.chatId, contestId));
      expect(row?.ownerPrincipal).toBe(principals[results.findIndex(r => r.ok)]);
      await pg.db.delete(pg.telegramCommunityLinksTable).where(eq(pg.telegramCommunityLinksTable.chatId, contestId));
    }
  });
});
