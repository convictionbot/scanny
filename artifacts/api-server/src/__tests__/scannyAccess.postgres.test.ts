import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db, pool, providerStarts, accessEvents, callersTable, callerGroupProfilesTable, callPreviewsTable, scanRequests, userWalletLinksTable } from "@workspace/db";
import app from "../app";
import { ADMIN_SESSION_COOKIE, createAdminSessionToken } from "../services/adminWalletAuth";
import { admit, withProviderBudget, restricted, scannyAccess } from "../services/scannyAccess";
import { sharedRead } from "../services/scanReadCache";
import { confirmScan, executeDiscordCommand, refreshLiveScanCard } from "../services/discordBot";
import * as scanner from "../services/solanaScanner";
import * as oauth from "../services/discordOAuth";

const url = process.env.SCANNY_TEST_DATABASE_URL;
describe.skipIf(!url)("Scanny team access and admission", () => {
  const sender = String(Date.now());
  const peer = "telegram:" + sender;
  const wallet = randomUUID();
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const ctx = (discordUserId = sender) => ({
    discordUserId, guildId: "discord-dm:" + sender, username: "fixture",
    channelId: sender, sourceEventId: randomUUID(),
  });
  let server: ReturnType<typeof app.listen>, origin: string, path: string;
  beforeAll(async () => {
    if (url !== process.env.DATABASE_URL || new URL(url!).hostname !== "127.0.0.1" ||
      new URL(url!).pathname !== "/scanny_ci") throw Error("Expected disposable local database");
    vi.stubEnv("SESSION_SECRET", randomUUID());
    vi.spyOn(oauth, "isCurrentTeamMember").mockResolvedValue(true);
    const [caller] = await db.insert(callersTable).values({
      discordUserId: sender, username: "fixture", displayName: "fixture", payoutWallet: wallet,
    }).returning();
    const [profile] = await db.insert(callerGroupProfilesTable).values({
      callerId: caller!.id, guildId: sender, certificationStatus: "revoked",
    }).returning();
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    path = origin + "/api/admin/callers/" + profile!.id + "/access";
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (!server) return;
    server.close();
    await db.delete(providerStarts).where(eq(providerStarts.community, ctx().guildId));
    await db.delete(accessEvents).where(inArray(accessEvents.subject, [sender, peer]));
    await db.delete(callPreviewsTable).where(eq(callPreviewsTable.senderId, sender));
    await db.delete(scanRequests).where(inArray(scanRequests.sender, [sender, peer]));
    await db.delete(userWalletLinksTable).where(eq(userWalletLinksTable.walletAddress, wallet));
    await db.delete(callersTable).where(eq(callersTable.discordUserId, sender));
  });
  function request(action?: string, reason = "test reason", role: "team" | "owner" = "team", site = origin) {
    const token = createAdminSessionToken({ role, discordUserId: "moderator" });
    return fetch(path, {
      method: action ? "POST" : "GET",
      headers: { cookie: ADMIN_SESSION_COOKIE + "=" + token, origin: site, "Content-Type": "application/json" },
      body: action ? JSON.stringify({ action, reason }) : undefined,
    });
  }

  it("requires same-origin team decisions and blocks providers across verified links only", async () => {
    expect((await request("ban", "test", "owner")).status).toBe(403);
    expect((await request("ban", "test", "team", "https://invalid.example")).status).toBe(403);
    expect((await request("ban", "  ")).status).toBe(400);
    expect(await (await request()).json()).toEqual({ banned: false, reason: null, updatedAt: null });
    expect(await (await request("ban")).json()).toEqual({
      banned: true, reason: "test reason", updatedAt: expect.any(String),
    });
    await request("ban");
    await db.insert(userWalletLinksTable).values({ provider: "telegram", providerUserId: sender, walletAddress: wallet });
    expect((await scannyAccess({ sender: peer })).banned).toBe(false);
    await db.insert(userWalletLinksTable).values({ provider: "discord", providerUserId: sender, walletAddress: wallet });
    expect((await scannyAccess({ verifiedWallet: wallet })).banned).toBe(true);
    const scan = vi.spyOn(scanner, "scanSolanaTokenLive").mockRejectedValue(Error("unexpected provider"));
    await expect(executeDiscordCommand("/scan " + mint, ctx())).rejects.toThrow(restricted);
    await expect(executeDiscordCommand(mint, ctx(peer))).rejects.toThrow(restricted);
    await expect(refreshLiveScanCard(mint, ctx(peer))).rejects.toThrow(restricted);
    await expect(executeDiscordCommand("/pnl " + mint, ctx())).rejects.toThrow(restricted);
    const http = vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("unexpected HTTP"));
    try {
      await expect(executeDiscordCommand("/conditions", ctx())).rejects.toThrow(restricted);
      await expect(executeDiscordCommand("/conditions solana", ctx(peer))).rejects.toThrow(restricted);
      expect(http).not.toHaveBeenCalled();
    } finally { http.mockRestore(); }
    const [preview] = await db.insert(callPreviewsTable).values({
      platform: "discord", senderId: sender, sourceEventId: randomUUID(),
      guildId: ctx().guildId, channelId: sender, mint, scan: {},
    }).returning();
    await expect(confirmScan(preview!.id, ctx(), "fixture")).rejects.toThrow(restricted);
    expect(scan).not.toHaveBeenCalled();
    expect(await (await request("unban", "appeal accepted")).json()).toMatchObject({ banned: false });
    expect((await scannyAccess({ sender: peer })).banned).toBe(false);
    const rows = await db.select().from(accessEvents).where(eq(accessEvents.subject, sender)).orderBy(accessEvents.id);
    expect(rows.map(r => [r.actor, r.banned, r.reason])).toEqual([
      ["discord:moderator", true, "test reason"], ["discord:moderator", false, "appeal accepted"],
    ]);
    await expect(executeDiscordCommand("/scan " + mint, ctx())).rejects.toThrow("unexpected provider");
    expect(scan).toHaveBeenCalledOnce();
  });

  it("charges one receipt per delivery, caps distinct simultaneous clicks and reserves submit separately", async () => {
    const key = randomUUID();
    const click = ctx();
    await admit(click, key, "refresh");
    await expect(admit(click, key, "refresh")).rejects.toThrow("Already received");
    const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => admit(ctx(), key, "refresh")));
    expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(2);
    await admit(ctx(), key, "submit");
    await expect(admit(ctx(peer), key, "scan")).rejects.toThrow("Too many");
  });

  it("starts the rolling window and timestamps the receipt after waiting for the sender lock", async () => {
    const key = randomUUID();
    const click = ctx(sender + "7");
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(58317, hashtext($1))", [click.discordUserId]);
      const result = admit(click, key, "refresh").catch(error => error);
      // Wait for this specific blocked transaction before placing three receipts
      // just inside its start-time window. They expire before admission.
      await vi.waitFor(async () => {
        const waiters = await holder.query(`
          SELECT pid FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
        expect(waiters.rowCount).toBe(1);
      }, { timeout: 2000, interval: 10 });
      await holder.query(`
        INSERT INTO scanny_requests(delivery, sender, mint, action, created_at)
        SELECT $1::text || i, $2, $1, 'refresh', clock_timestamp() - interval '59.95 seconds'
        FROM generate_series(1,3) AS i`, [key, click.discordUserId]);
      await holder.query("SELECT pg_sleep(0.1)");
      const { rows: [beforeUnlock] } = await holder.query("SELECT clock_timestamp()::text AS stamp");
      await holder.query("COMMIT");
      expect(await result).toMatchObject({ principal: click.discordUserId });
      const receipt = await holder.query(
        "SELECT created_at >= $1::timestamptz AS fresh FROM scanny_requests WHERE delivery = $2",
        [beforeUnlock.stamp, click.sourceEventId]);
      expect(receipt.rows).toEqual([{ fresh: true }]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
      await db.delete(scanRequests).where(eq(scanRequests.mint, key));
    }
  });

  it("rejects anonymous group messages without a trusted delivery", async () => {
    await expect(admit({ discordUserId: "telegram:1", channelId: "telegram:-2" }, mint, "scan"))
      .rejects.toThrow("own account");
  });

  it("reserves provider starts for new people and communities, then stops rotating identities", async () => {
    const community = randomUUID();
    const same = { community, principal: sender };
    const load = vi.fn(async () => true);
    const run = (scope: { community: string; principal: string }) => withProviderBudget(scope, "submit", load);
    try {
      await Promise.all(Array.from({ length: 80 }, () => run(same)));
      await expect(run(same)).rejects.toThrow("Too many");
      await Promise.all(Array.from({ length: 20 }, () => run({ community, principal: randomUUID() })));
      await expect(run({ community, principal: randomUUID() })).rejects.toThrow("Too many");
      const attempts = await Promise.allSettled(Array.from({ length: 25 }, () =>
        run({ community: community + randomUUID(), principal: randomUUID() })));
      expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(20);
      expect(load).toHaveBeenCalledTimes(120);
      await withProviderBudget(same, "chart", load);
      expect(load).toHaveBeenCalledTimes(121);
    } finally {
      await pool.query("DELETE FROM scanny_provider_starts WHERE community LIKE $1", [community + "%"]);
    }
  });

  it.each([80, 100, 120])("handles concurrent same-mint reservations at %i starts", async count => {
    const key = randomUUID();
    const known = { community: key, principal: sender };
    const load = vi.fn(async () => ({ mint: key }) as scanner.LiveTokenAnalytics);
    const reserve = vi.fn((scope: typeof known) => withProviderBudget(scope, "read", load));
    const read = (scope: typeof known) => sharedRead(key, () => reserve(scope), scope);
    try {
      await pool.query(`
        INSERT INTO scanny_provider_starts(lane, community, principal, started_at)
        SELECT 'read', $1, $2, clock_timestamp() FROM generate_series(1,$3)`, [key, sender, count]);
      const newcomers = Array.from({ length: 12 }, () => ({
        principal: randomUUID(), community: count === 80 ? key : randomUUID(),
      }));
      const [leader, blocked, ...followers] = await Promise.allSettled([
        read(known), read(known), ...newcomers.map(read),
      ]);
      expect(leader.status).toBe("rejected");
      expect(blocked.status).toBe("rejected");
      expect(followers.every(r => r.status === (count === 120 ? "rejected" : "fulfilled"))).toBe(true);
      expect(reserve).toHaveBeenCalledTimes(count === 120 ? 1 : 2);
      expect(load).toHaveBeenCalledTimes(count === 120 ? 0 : 1);
      if (count < 120) expect(reserve).toHaveBeenLastCalledWith(newcomers[0]);
    } finally {
      await pool.query("DELETE FROM scanny_provider_starts WHERE community = $1 OR principal = ANY($2)",
        [key, reserve.mock.calls.map(([scope]) => scope.principal)]);
    }
  });

  it("does not promote again if the final slot disappears during handoff", async () => {
    const key = randomUUID();
    const load = vi.fn(async () => ({ mint: key }) as scanner.LiveTokenAnalytics);
    const reserve = vi.fn(async (scope: { principal: string; community: string }) => {
      if (scope.principal !== sender) {
        await pool.query("INSERT INTO scanny_provider_starts(lane, community, principal, started_at) VALUES ('read',$1,'other',clock_timestamp())", [key]);
      }
      return withProviderBudget(scope, "read", load);
    });
    try {
      await pool.query(`
        INSERT INTO scanny_provider_starts(lane, community, principal, started_at)
        SELECT 'read', $1, $2, clock_timestamp() FROM generate_series(1,119)`, [key, sender]);
      const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => {
        const scope = { community: i ? randomUUID() : key, principal: i ? randomUUID() : sender };
        return sharedRead(key, () => reserve(scope), scope);
      }));
      expect(results.every(r => r.status === "rejected")).toBe(true);
      expect(reserve).toHaveBeenCalledTimes(2);
      expect(load).not.toHaveBeenCalled();
    } finally {
      await db.delete(providerStarts).where(eq(providerStarts.community, key));
    }
  });

  it("shares a provider failure without retrying followers", async () => {
    const key = randomUUID();
    const load = vi.fn(async () => { throw new Error("offline"); });
    try {
      const results = await Promise.allSettled(Array.from({ length: 12 }, () => {
        const scope = { community: key, principal: randomUUID() };
        return sharedRead(key, () => withProviderBudget(scope, "read", load), scope);
      }));
      expect(results.every(r => r.status === "rejected" && r.reason.message === "offline")).toBe(true);
      expect(load).toHaveBeenCalledOnce();
    } finally {
      await db.delete(providerStarts).where(eq(providerStarts.community, key));
    }
  });

  it("charges only the shared loader, including when Webacy is configured", async () => {
    const community = randomUUID();
    const key = randomUUID();
    const load = vi.fn(async () => ({ mint: key }) as scanner.LiveTokenAnalytics);
    try {
      vi.stubEnv("WEBACY_API_KEY", "fixture");
      await Promise.all(Array.from({ length: 25 }, () =>
        sharedRead(key, () => withProviderBudget({ community, principal: randomUUID() }, "read", load))));
      expect(load).toHaveBeenCalledOnce();
      expect(await db.select().from(providerStarts).where(eq(providerStarts.community, community))).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      await db.delete(providerStarts).where(eq(providerStarts.community, community));
    }
  });

  it("limits a sender across mints without starving other people or communities", async () => {
    const id = sender + "5";
    const key = randomUUID();
    const otherMint = randomUUID();
    try {
      const attempts = await Promise.allSettled(Array.from({ length: 12 }, () => admit(ctx(id), randomUUID(), "scan")));
      expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(10);
      // Model worst-case sequential cache misses. Every admitted call must
      // reach the provider gate even when all requests target the same mint.
      const load = vi.fn(async () => true);
      const start = async (ticket: ReturnType<typeof admit>) =>
        withProviderBudget(await ticket, "read", load);
      const crowd = Array.from({ length: 21 }, (_, i) => {
        const account = sender + "4" + Math.floor(i / 3);
        return start(admit({ ...ctx(account), guildId: key }, key, "scan"));
      });
      await Promise.all(crowd);
      await Promise.all(Array.from({ length: 21 }, (_, i) => {
        const channelId = "telegram:-" + sender + Math.floor(i / 3);
        return start(admit({ discordUserId: channelId, channelId, guildId: channelId, channelDelivery: randomUUID() }, key, "scan"));
      }));
      await start(admit({ ...ctx(sender + "81"), guildId: key }, key, "refresh"));
      await start(admit({ ...ctx(sender + "82"), guildId: otherMint }, key, "pnl"));
      await start(admit({ ...ctx(sender + "83"), guildId: otherMint }, key, "scan"));
      expect(load).toHaveBeenCalledTimes(45);
      await admit(ctx(sender + "40"), otherMint, "scan");
    } finally {
      await pool.query("DELETE FROM scanny_provider_starts WHERE community IN ($1,$2) OR community LIKE $3",
        [key, otherMint, "telegram:-" + sender + "%"]);
      await db.delete(scanRequests).where(eq(scanRequests.sender, id));
      await db.delete(scanRequests).where(inArray(scanRequests.mint, [key, otherMint]));
    }
  });
});

it("coalesces matching reads only, isolates data and does not cache rejection", async () => {
  vi.stubEnv("WEBACY_API_KEY", "");
  const key = randomUUID();
  const load = vi.fn(async () => ({ mint: key }) as scanner.LiveTokenAnalytics);
  const [a,b] = await Promise.all([sharedRead(key, load), sharedRead(key, load)]);
  expect(a).not.toBe(b);
  await sharedRead(key, load);
  expect(load).toHaveBeenCalledOnce();
  await expect(sharedRead("other", async () => { throw Error("offline"); })).rejects.toThrow("offline");
  await sharedRead("other", load);
  expect(load).toHaveBeenCalledTimes(2);
  vi.unstubAllEnvs();
});
