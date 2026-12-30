import { generateKeyPairSync, randomInt, randomUUID, sign } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { CreateTelegramPositionLinkCodeResponse, CreateUserWalletLinkChallengeResponse, GetUserWalletIdentityResponse, GetUserPositionsResponse } from "@workspace/api-zod";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ADMIN_SESSION_COOKIE, createAdminSessionToken, getAdminSessionFromToken, type AdminSessionInput } from "../services/adminWalletAuth";

// No production bot, RPC, quote or OAuth requests. Exercise the real route
// guard, signed cookies, signature verification, Postgres and position reducer.
const teamId = "804200000000000001";
vi.mock("../services/discordOAuth", async (actual) => ({
  ...await actual<typeof import("../services/discordOAuth")>(),
  isCurrentTeamMember: (id: string) => Promise.resolve(id === teamId),
}));
const localFetch = globalThis.fetch;
const testUrl = process.env["SCANNY_TEST_DATABASE_URL"];

const testWallets: string[] = [];
function wallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt(`0x${raw.toString("hex")}`), address = "";
  while (n) { address = alphabet[Number(n % 58n)] + address; n /= 58n; }
  address = "1".repeat((raw.toString("hex").match(/^(?:00)*/)?.[0].length ?? 0) / 2) + address;
  testWallets.push(address);
  return { address, signature: (message: string) => Array.from(sign(null, Buffer.from(message), privateKey)) };
}

// Explicit opt-in. Never import the shared database client before validating
// and installing this dedicated URL: DATABASE_URL alone is not permission.
describe.skipIf(!testUrl)("user positions (PostgreSQL)", () => {
  let pg: typeof import("@workspace/db");
  let service: typeof import("../services/userPositionMonitor");
  let watcher: typeof import("../services/tradingWalletWatcher");
  let server: Server, base: string;
  function request(path: string, session?: AdminSessionInput, body?: unknown, origin?: string) {
    const headers = new Headers();
    if (session) {
      const cookie = createAdminSessionToken(session);
      if (!cookie) throw new Error("Invalid test principal");
      headers.set("cookie", `${ADMIN_SESSION_COOKIE}=${cookie}`);
    }
    if (body !== undefined) { headers.set("content-type", "application/json"); headers.set("origin", origin ?? base); }
    return localFetch(base + path, { method: body === undefined ? "GET" : "POST", headers, body: JSON.stringify(body) });
  }
  beforeAll(async () => {
    const url = new URL(testUrl!);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        !/^\/scanny(?:_[a-z0-9]+)*_ci$/.test(url.pathname) || url.search || url.hash) throw new Error("Expected a disposable local scanny*_ci database");
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("SESSION_SECRET", "test-only-positions-secret-not-used-by-the-app");
    vi.stubEnv("ADMIN_ALLOWED_ORIGINS", ""); vi.stubEnv("ADMIN_DISCORD_TEAM_ORIGIN", ""); vi.stubEnv("ADMIN_VAULT_ONLY", "false");
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected outbound network request"); }));
    pg = await import("@workspace/db"); service = await import("../services/userPositionMonitor");
    watcher = await import("../services/tradingWalletWatcher");
    const market = await import("../services/openPositionMonitor");
    vi.spyOn(market, "fetchQuotes").mockResolvedValue(new Map());
    const app = express();
    app.use(express.json()); app.use("/api", (await import("../routes/index")).default);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    if (pg) {
      try {
        await pg.db.delete(pg.walletChangeRequests).where(inArray(pg.walletChangeRequests.replacement, testWallets));
        for (const table of [pg.userWalletLinksTable, pg.userWalletTradesTable, pg.userWalletWatcherStateTable,
          pg.telegramPositionLinkChallengesTable, pg.userWalletLinkChallengesTable]) {
          await pg.db.delete(table).where(inArray(table.walletAddress, testWallets));
        }
      } finally { await pg.pool.end(); }
    }
    vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  });

  it("shows only the signed account wallet without requiring a position snapshot", async () => {
    const address = wallet().address;
    const owner = { discordUserId: randomUUID(), role: "viewer" as const };
    const other = { discordUserId: randomUUID(), role: "viewer" as const };
    const path = "/api/user/positions/identity";
    expect((await request(path)).status).toBe(401);
    expect(await (await request(path, { walletAddress: address })).json()).toEqual({
      walletAddress: address, discordUserId: null, telegramUserId: null,
    });
    expect((await request("/api/user/positions", { walletAddress: address })).status).toBe(409);
    await pg.db.insert(pg.userWalletLinksTable).values({ provider: "discord", providerUserId: owner.discordUserId, walletAddress: address });
    const response = await request(path, owner);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ walletAddress: address, discordUserId: owner.discordUserId, telegramUserId: null });
    expect(await (await request(path + "?walletAddress=" + address, other)).json()).toEqual({
      walletAddress: null, discordUserId: other.discordUserId, telegramUserId: null,
    });
  });

  it("binds a signature to one Discord principal, wallet, origin and unexpired single-use nonce", async () => {
    const key = wallet();
    const owner = { discordUserId: randomUUID(), role: "owner" as const };
    const viewer = { discordUserId: randomUUID(), role: "viewer" as const };
    const issue = async () => CreateUserWalletLinkChallengeResponse.parse(
      await (await request("/api/user/positions/wallet-link/challenge", owner, { walletAddress: key.address })).json());
    const verify = (actor: AdminSessionInput, payload: object) => request("/api/user/positions/wallet-link/verify", actor, payload);
    expect((await request("/api/user/positions")).status).toBe(401);
    expect((await request("/api/user/positions", owner)).status).toBe(409);
    expect((await request("/api/user/positions/wallet-link/challenge", owner, { walletAddress: key.address }, "https://unrelated.invalid")).status).toBe(403);
    const first = await issue();
    const challenge = await issue();
    const payload = { nonce: challenge.nonce, walletAddress: key.address, signature: key.signature(challenge.message) };
    const walletOnly = { walletAddress: key.address };
    expect((await verify(walletOnly, { ...payload, discordUserId: owner.discordUserId })).status).toBe(400);
    expect((await verify(owner, { ...payload, nonce: first.nonce, signature: key.signature(first.message) })).status).toBe(401);
    expect((await verify(viewer, { ...payload, discordUserId: owner.discordUserId })).status).toBe(401);
    expect((await verify(owner, { ...payload, signature: wallet().signature(challenge.message) })).status).toBe(401);
    expect((await verify(owner, { ...payload, walletAddress: wallet().address })).status).toBe(401);
    const results = await Promise.all([verify(owner, payload), verify(owner, payload)]);
    expect(results.map((response) => response.status).sort()).toEqual([200, 401]);
    expect(await (await request("/api/user/positions", owner)).json()).toMatchObject({ walletAddress: key.address, positions: [] });
    expect((await request(`/api/user/positions?walletAddress=${key.address}`, viewer)).status).toBe(409);
    const expired = await issue();
    await pg.db.update(pg.userWalletLinkChallengesTable).set({ expiresAt: new Date(0) }).where(eq(pg.userWalletLinkChallengesTable.nonce, expired.nonce));
    expect((await verify(owner, { ...payload, nonce: expired.nonce, signature: key.signature(expired.message) })).status).toBe(401);
  });

  it("changes only the signing Discord user's wallet and rejects stale Telegram links", async () => {
    const first = wallet(), replacement = wallet();
    const owner = { discordUserId: randomUUID(), role: "viewer" as const };
    const other = { ...owner, discordUserId: randomUUID() };
    await pg.db.insert(pg.userWalletLinksTable).values([owner, other].map(user => ({
      provider: "discord", providerUserId: user.discordUserId, walletAddress: first.address,
    })));
    const oldLink = CreateTelegramPositionLinkCodeResponse.parse(await (await request("/api/user/positions/telegram-link-code", owner, {})).json());
    const challenge = CreateUserWalletLinkChallengeResponse.parse(await (await request("/api/user/positions/wallet-link/challenge", owner,
      { walletAddress: replacement.address })).json());
    const verify = (key: ReturnType<typeof wallet>) => request("/api/user/positions/wallet-link/verify", owner, {
      nonce: challenge.nonce, walletAddress: replacement.address, signature: key.signature(challenge.message),
    });
    const address = async (user: typeof owner) => GetUserWalletIdentityResponse.parse(await (await request("/api/user/positions/identity", user)).json()).walletAddress;
    expect((await verify(first)).status).toBe(401);
    expect(await address(owner)).toBe(first.address);
    expect(await (await verify(replacement)).json()).toMatchObject({ linked: false });
    expect(await address(owner)).toBe(first.address);
    const queue = "/api/admin/wallet-changes";
    const team = { discordUserId: teamId, role: "team" as const };
    const [pending] = await pg.db.select().from(pg.walletChangeRequests).where(eq(pg.walletChangeRequests.subject, owner.discordUserId));
    const approve = { id: pending!.id, decision: "approve", reason: "Verified recovery ticket", walletAddress: wallet().address };
    expect((await request(queue)).status).toBe(401);
    for (const denied of [owner, { ...owner, role: "owner" as const }, { ...owner, role: "team" as const }, { walletAddress: first.address }]) {
      expect((await request(queue, denied)).status).toBe(403);
      expect((await request(queue, denied, approve)).status).toBe(403);
    }
    expect((await request(queue, team, approve, "https://unrelated.invalid")).status).toBe(403);
    expect((await request(queue, team, { ...approve, reason: " " })).status).toBe(400);
    expect(await address(owner)).toBe(first.address);
    expect(await (await request(queue, team)).json()).toContainEqual(expect.objectContaining({
      subject: owner.discordUserId, previous: first.address, replacement: replacement.address,
    }));
    const attempts = await Promise.all([request(queue, team, approve), request(queue, team, approve)]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await pg.db.select().from(pg.walletChangeRequests).where(eq(pg.walletChangeRequests.id, pending!.id)))
      .toMatchObject([{ decision: "approve", actor: "discord:" + teamId, reason: approve.reason }]);
    expect(await address(owner)).toBe(replacement.address);
    expect(await address(other)).toBe(first.address);
    expect(oldLink.code).toBeTruthy();
    expect(await service.claimTelegramPositionLink({ code: oldLink.code, telegramUserId: "84213567" })).toBe(false);
  });

  it("keeps Telegram replacements pending and blocks stale, denied or expired decisions", async () => {
    const subject = String(randomInt(100000000, 999999999));
    const previous = wallet().address;
    await pg.db.insert(pg.userWalletLinksTable).values({ provider: "telegram", providerUserId: subject, walletAddress: previous });
    const team = { discordUserId: teamId, role: "team" as const };
    const queue = "/api/admin/wallet-changes";
    const issue = async () => {
      const replacement = wallet().address;
      const { code } = CreateTelegramPositionLinkCodeResponse.parse(
        await (await request("/api/user/positions/telegram-link-code", { walletAddress: replacement }, {})).json());
      expect(await service.claimTelegramPositionLink({ code, telegramUserId: subject })).toBe("pending");
      expect(await service.getWalletForTelegramUser(subject)).toBe(previous);
      const [row] = await pg.db.select().from(pg.walletChangeRequests).where(eq(pg.walletChangeRequests.replacement, replacement));
      return { id: row!.id, decision: "approve", reason: "verified account" };
    };
    const stale = await issue(), denied = await issue();
    expect((await request(queue, team, stale)).status).toBe(409);
    expect((await request(queue, team, { ...denied, decision: "reject" })).status).toBe(200);
    expect((await request(queue, team, denied)).status).toBe(409);
    const expired = await issue();
    await pg.db.update(pg.walletChangeRequests).set({ requestedAt: new Date(0) }).where(eq(pg.walletChangeRequests.id, expired.id));
    expect((await request(queue, team, expired)).status).toBe(409);
    expect(await service.getWalletForTelegramUser(subject)).toBe(previous);
  });

  it("limits manual refreshes per signed identity and rate-limits all wallet linking operations separately", async () => {
    const { adminAuthRateLimit } = await import("../lib/rateLimits");
    const viewer = { discordUserId: randomUUID(), role: "viewer" as const };
    const other = { ...viewer, discordUserId: randomUUID() };
    const post = (path: string, session = viewer) =>
      request(`/api/user/positions/${path}`, session, { discordUserId: randomUUID() });
    for (let i = 0; i < 10; i++) expect((await post("refresh")).status).toBe(409);
    expect((await post("refresh")).status).toBe(429);
    expect((await post("refresh", other)).status).toBe(409);

    // Requests use the same loopback IP as the other integration tests.
    await adminAuthRateLimit.resetKey("127.0.0.1");
    try {
      for (let i = 0; i < 60; i++) {
        const route = i % 2 ? "wallet-link/verify" : "wallet-link/challenge";
        expect((await post(route)).status).toBe(400);
      }
      for (const route of ["wallet-link/verify", "wallet-link/challenge", "telegram-link-code"]) {
        expect((await post(route)).status).toBe(429);
      }
      expect((await post("refresh", other)).status).toBe(409);
    } finally {
      await adminAuthRateLimit.resetKey("127.0.0.1");
    }
  });

  it("rotates Telegram codes, claims each once under contention, and reads only the winning Telegram ID", async () => {
    const key = wallet();
    const signed = { walletAddress: key.address };
    await pg.db.insert(pg.userWalletLinksTable).values({ provider: "wallet", providerUserId: key.address, walletAddress: key.address });
    expect((await request("/api/user/positions", signed)).status).toBe(409);
    expect((await request("/api/user/positions/refresh", signed, {})).status).toBe(409);
    const issue = async () => CreateTelegramPositionLinkCodeResponse.parse(
      await (await request("/api/user/positions/telegram-link-code", signed, { walletAddress: wallet().address })).json());
    const old = await issue(), fresh = await issue();
    const ids = [String(randomInt(100000000, 999999999)), String(randomInt(1000000000, 1999999999))];
    expect(await service.claimTelegramPositionLink({ code: old.code, telegramUserId: ids[0]! })).toBe(false);
    const results = await Promise.all(ids.map((telegramUserId) => service.claimTelegramPositionLink({ code: fresh.code, telegramUserId })));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await service.getWalletForTelegramUser(ids[results.indexOf(true)]!)).toBe(key.address);
    expect(await service.getWalletForTelegramUser(ids[results.indexOf(false)]!)).toBeNull();
    const telegramSession = (id: string) => getAdminSessionFromToken(
      createAdminSessionToken({ telegramUserId: id }, Date.now(), "https://scanny.cash")!,
      Date.now(), "https://scanny.cash",
    )!;
    const winner = telegramSession(ids[results.indexOf(true)]!);
    expect(await service.getWalletForSession(winner)).toBe(key.address);
    expect(await service.getWalletForSession(telegramSession(ids[results.indexOf(false)]!))).toBeNull();
    expect(await service.createTelegramPositionLinkCode(winner, "Scannydotbot")).toBeNull();
    const { dashboardPrincipal } = await import("../services/communityDashboard");
    expect(dashboardPrincipal(winner)).toBeNull();

    expect((await request("/api/user/positions", signed)).status).toBe(200);
    const expired = await issue();
    await pg.db.update(pg.telegramPositionLinkChallengesTable).set({ expiresAt: new Date(0) }).where(eq(pg.telegramPositionLinkChallengesTable.walletAddress, key.address));
    expect(await service.claimTelegramPositionLink({ code: expired.code, telegramUserId: ids[1]! })).toBe(false);
  });

  it("syncs only the signed wallet, deduplicates trades, and serves another linked wallet only to current Discord team support", async () => {
    const a = wallet().address, b = wallet().address, mintA = wallet().address, mintB = wallet().address;
    await pg.db.insert(pg.userWalletLinksTable).values({ provider: "discord", providerUserId: randomUUID(), walletAddress: a });
    const signature = randomUUID();
    const signatures = vi.spyOn(watcher, "fetchNewSignaturesForWallet").mockResolvedValue({
      signatures: [{ signature, slot: 42, err: null }], newestSignature: signature,
    });
    vi.spyOn(watcher, "getSolPriceUsd").mockResolvedValue(200);
    vi.spyOn(watcher, "rpc").mockResolvedValue({ slot: 42, blockTime: 1760000000,
      transaction: { message: { accountKeys: [a] } }, meta: { preBalances: [2e9], postBalances: [1e9],
        postTokenBalances: [{ accountIndex: 1, owner: a, mint: mintA, uiTokenAmount: { uiAmount: 100 } }] },
    });
    await pg.db.insert(pg.userWalletLinksTable).values({ provider: "discord", providerUserId: randomUUID(), walletAddress: b });
    await pg.db.insert(pg.userWalletTradesTable).values({ walletAddress: b, transactionSignature: randomUUID(), blockTime: new Date(),
      side: "buy", mint: mintB, tokenAmount: 30, quoteAsset: "USDC", quoteAmount: 60, quoteUsd: 60 });
    const refresh = () => request(`/api/user/positions/refresh?walletAddress=${b}`, { walletAddress: a }, { walletAddress: b });
    const refreshed = await refresh();
    expect(refreshed.status).toBe(200);
    expect(refreshed.headers.get("cache-control")).toBe("private, no-store");
    expect(await refreshed.json()).toMatchObject({ walletAddress: a, recordedTrades: 1, positions: [{ mint: mintA, remainingTokens: 100 }] });
    expect(await (await refresh()).json()).toMatchObject({ recordedTrades: 0 });
    expect(signatures.mock.calls).toEqual([[a, null, false], [a, signature, true]]);
    const self = GetUserPositionsResponse.parse(await (await request(`/api/user/positions?walletAddress=${b}`, { walletAddress: a })).json());
    expect(self.positions.map((p: { mint: string }) => p.mint)).toEqual([mintA]);
    expect(self.lastSyncedAt).toEqual(expect.any(Date));
    const support = `/api/admin/user-positions/${b}`;
    expect((await request(support, { walletAddress: b })).status).toBe(403);
    expect((await request(support, { role: "owner", discordUserId: randomUUID(), guildIds: ["our-guild"] })).status).toBe(403);
    expect((await request(support, { role: "team", discordUserId: "no-longer-a-member" })).status).toBe(403);
    const team = { role: "team" as const, discordUserId: teamId };
    const allowed = await request(support, team);
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ walletAddress: b, lastSyncedAt: null, positions: [{ walletAddress: b, mint: mintB }] });
    expect((await request(`/api/admin/user-positions/${wallet().address}`, team)).status).toBe(404);
    expect(await pg.db.select().from(pg.tradingWalletTradesTable).where(eq(pg.tradingWalletTradesTable.walletAddress, a))).toEqual([]);
    expect(await pg.db.select().from(pg.tradingWalletWatcherStateTable).where(eq(pg.tradingWalletWatcherStateTable.walletAddress, a))).toEqual([]);
    signatures.mockRejectedValueOnce(new Error("private RPC error fixture"));
    const unavailable = await refresh();
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).not.toContain("private RPC error fixture");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("keeps the old cursor until unavailable transactions can be retried without duplicate trades", async () => {
    const walletAddress = wallet().address, mint = wallet().address;
    const state = pg.userWalletWatcherStateTable;
    await pg.db.insert(state).values({ walletAddress, lastSignature: "previous", backfillCompleted: true });
    const readState = async () => (await pg.db.select().from(state).where(eq(state.walletAddress, walletAddress)))[0];
    const original = await readState();
    const signatures = vi.spyOn(watcher, "fetchNewSignaturesForWallet").mockClear().mockResolvedValue({
      signatures: [
        { signature: "buy", err: null },
        { signature: "missing", err: null },
        { signature: "failed", err: null },
      ],
      newestSignature: "failed",
    });
    const buy = {
      blockTime: 1760000000,
      transaction: { message: { accountKeys: [walletAddress] } },
      meta: { preBalances: [2e9], postBalances: [1e9],
        postTokenBalances: [{ accountIndex: 1, owner: walletAddress, mint, uiTokenAmount: { uiAmount: 100 } }] },
    };
    vi.spyOn(watcher, "getSolPriceUsd").mockResolvedValue(200);
    vi.spyOn(watcher, "rpc")
      .mockResolvedValueOnce(buy).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(buy).mockResolvedValueOnce(buy).mockResolvedValueOnce({ meta: { err: "failed" } });

    await expect(service.refreshUserWalletPositions(walletAddress)).rejects.toThrow("not yet available");
    expect(await readState()).toEqual(original);
    expect(await service.refreshUserWalletPositions(walletAddress)).toMatchObject({
      recordedTrades: 1, positions: [{ mint, remainingTokens: 200 }],
    });
    expect(signatures.mock.calls).toEqual([[walletAddress, "previous", true], [walletAddress, "previous", true]]);
    expect((await readState()).lastSignature).toBe("failed");
  });
});
