import { randomBytes } from "node:crypto";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAdminSessionToken, getAdminSessionFromToken } from "../services/adminWalletAuth";
import { requestWithHost } from "./requestWithHost";
import { dashboardAccessGuard } from "../lib/dashboardAccessGuard";
import adminRouter from "../routes/admin";
import { createOAuthState, fetchDiscordTeamMemberIds, verifyOAuthState } from "../services/discordOAuth";

vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("../services/discordBot", () => ({ discordInstallUrl: (id: string) => `/invite/${id}`,
  getInstalledGuilds: () => [
  { id: "owned", ownerId: "server-owner" }, { id: "administered", ownerId: "another-owner" },
] }));

const headers = { Host: "scanny.cash", "X-Forwarded-Host": "service-alias.test", "X-Forwarded-Proto": "https" };
const path = "/api/admin/auth/discord";
const origin = "https://scanny.cash";
const app = express();
app.use("/api", dashboardAccessGuard, adminRouter);
let base: string, server: ReturnType<typeof app.listen>;
let application: object = { id: "app", team: { members: [{ membership_state: 1, user: { id: "server-owner" } }] } };
let exchangedUri: string | null = null;
let username = "server-owner";
const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.endsWith("/oauth2/token")) {
    exchangedUri = (init?.body as URLSearchParams).get("redirect_uri");
    return Response.json({ access_token: "test-only" });
  }
  if (url.endsWith("/users/@me")) return Response.json({ id: username, username });
  if (url.endsWith("/users/@me/guilds")) return Response.json([
    { id: "owned", owner: username === "server-owner" }, { id: "administered", owner: false, permissions: "8" },
  ]);
  if (url.endsWith("/oauth2/applications/@me")) return Response.json(application);
  throw Error("Unexpected Discord request");
});

beforeAll(async () => {
  vi.stubEnv("SESSION_SECRET", "same-origin-and-cookie-test".repeat(2));
  vi.stubEnv("ADMIN_VAULT_ONLY", "true"); vi.stubEnv("ADMIN_DISCORD_TEAM_ORIGIN", "https://legacy.test");
  vi.stubEnv("ADMIN_ALLOWED_ORIGINS", origin + ",https://legacy.test");
  vi.stubEnv("DISCORD_CLIENT_ID", "app"); vi.stubEnv("DISCORD_BOT_TOKEN", "fixture");
  vi.stubEnv("DISCORD_CLIENT_SECRET", "fixture"); vi.stubGlobal("fetch", fetcher);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
});

describe("public dashboard Discord sign-in", () => {
  it("binds the callback to the requested allowed host, browser and Discord principal", async () => {
    const unknown = await requestWithHost(base + path, { headers: { ...headers, Host: "not-allowed.test" } });
    expect(unknown.status).toBe(403);
    for (const alias of ["scannybot.fun", "legacy.test", "www.scanny.cash"]) {
      const blocked = await requestWithHost(base + path, { headers: { ...headers, Host: alias, "X-Forwarded-Host": "scanny.cash" } });
      expect(blocked.status).toBe(403);
      expect(blocked.headers.has("location")).toBe(false);
      expect(blocked.headers.has("set-cookie")).toBe(false);
    }
    const start = await requestWithHost(base + path, { headers });
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get("location")!);
    expect(authorize.searchParams.get("scope")).toBe("identify guilds");
    expect(authorize.searchParams.get("redirect_uri")).toBe(origin + path + "/callback");
    const Cookie = start.headers.get("set-cookie")!.split(";")[0]!;
    const callback = base + path + "/callback?code=test&state=" + authorize.searchParams.get("state");
    const tampered = await requestWithHost(callback + "x", { headers: { ...headers, Cookie } });
    expect(tampered.headers.get("location")).toBe("/login?discord_error=bad_state");
    const mismatch = await requestWithHost(callback, { headers: { ...headers, Host: "legacy.test", Cookie } });
    expect(mismatch.status).toBe(400);
    expect(mismatch.headers.has("location")).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    const success = await requestWithHost(callback, { headers: { ...headers, Cookie } });
    expect(success.headers.get("location")).toBe(origin + "/?discord_signed_in=owner");
    expect(exchangedUri).toBe(origin + path + "/callback");
    const setCookie = success.headers.get("set-cookie")!;
    expect(setCookie.split("scanny_admin_session=")[1]).toContain("HttpOnly; Secure; SameSite=Strict");
    const session = setCookie.match(/scanny_admin_session=[^;,]+/)![0]!;
    const state = await requestWithHost(base + "/api/admin/auth/session", { headers: { ...headers, Cookie: session } });
    expect(await state.json()).toMatchObject({ authenticated: true, role: "owner", discordUserId: "server-owner",
      walletAddress: null, guildIds: ["owned"], memberGuildIds: ["owned", "administered"] });

    const ownerHeaders = { ...headers, Cookie: session, Origin: origin };
    const guilds = base + "/api/admin/discord/guilds/";
    expect((await requestWithHost(guilds + "owned/invite", { headers: ownerHeaders })).status).toBe(200);
    expect((await requestWithHost(guilds + "administered/invite", { headers: ownerHeaders })).status).toBe(403);
    expect((await requestWithHost(guilds + "administered/uninstall", { method: "POST", headers: ownerHeaders })).status).toBe(403);
    expect((await requestWithHost(guilds + "owned/uninstall", { method: "POST", headers: { ...ownerHeaders, Origin: "https://legacy.test" } })).status).toBe(403);
    const wrongSite = await requestWithHost(base + "/api/admin/auth/session", { headers: { ...headers, Host: "legacy.test", Cookie: session } });
    expect(await wrongSite.json()).toMatchObject({ authenticated: false, role: null });
    username = "ordinary-admin";
    const second = await requestWithHost(base + path, { headers });
    const secondState = new URL(second.headers.get("location")!).searchParams.get("state");
    const ordinary = await requestWithHost(base + path + "/callback?code=second&state=" + secondState, {
      headers: { ...headers, Cookie: second.headers.get("set-cookie")!.split(";")[0]! },
    });
    expect(ordinary.headers.get("location")).toContain("discord_signed_in=viewer");
  });

  it("does not promote standalone app owners, invitations, or members of a different application", async () => {
    application = { id: "app", owner: { id: "owner" } };
    expect(await fetchDiscordTeamMemberIds()).toEqual([]);
    application = { id: "app", team: { members: [
      { membership_state: 2, user: { id: "accepted" } }, { membership_state: 1, user: { id: "invited" } },
    ] } };
    expect(await fetchDiscordTeamMemberIds()).toEqual(["accepted"]);
    application = { id: "wrong-app", team: { members: [{ membership_state: 2, user: { id: "accepted" } }] } };
    await expect(fetchDiscordTeamMemberIds()).rejects.toThrow(/application mismatch/);
  });

  it("keeps the legacy vault filter and the public wallet viewer bound to separate origins", () => {
    const wallet = "11111111111111111111111111111111";
    vi.stubEnv("VAULT_WALLET_ADDRESS", "other");
    const at = Date.now();
    const token = createAdminSessionToken({ walletAddress: wallet, role: "team" }, at, origin);
    expect(getAdminSessionFromToken(token ?? undefined, at, origin)).toMatchObject({ role: "viewer", walletAddress: wallet });
    expect(getAdminSessionFromToken(token ?? undefined, at, "https://legacy.test")).toBeNull();
    expect(createAdminSessionToken(wallet, at, "https://legacy.test")).toBeNull();
  });

  it("requires the canonical public origin opt-in before opening a legacy vault-only deployment", async () => {
    vi.stubEnv("ADMIN_ALLOWED_ORIGINS", "https://legacy.test");
    const locked = await requestWithHost(base + path, { headers });
    expect(locked.status).toBe(403);
    expect(locked.headers.has("location")).toBe(false);
    vi.stubEnv("ADMIN_ALLOWED_ORIGINS", origin + ",https://legacy.test");
  });

  it("accepts in-flight state signed by the previous release", async () => {
    // The previous createHmac implementation with the test secret and a fixed nonce.
    const state = "eyJuIjoicHJldmlvdXMtc3RhdGUtZml4dHVyZSIsIm8iOiJodHRwczovL3NjYW5ueS5jYXNoIiwiZSI6NjAwMTAwfQ._2COK4JxFM7ntBR_YYxF08EpVXcV_RUnG1cbf-WKiU8";
    expect(await verifyOAuthState(state, origin, "a".repeat(43), 100)).toBe(true);
    expect(await verifyOAuthState(state.replace(/8$/, "9"), origin, "a".repeat(43), 100)).toBe(false);
  });

  it("binds signed state to the browser nonce, exact origin, payload and expiry", async () => {
    const nonce = randomBytes(32).toString("base64url");
    const state = await createOAuthState(origin, nonce, 100);
    expect(await verifyOAuthState(state, origin, nonce, 100)).toBe(true);
    expect(await verifyOAuthState(state, origin, randomBytes(32).toString("base64url"), 100)).toBe(false);
    expect(await verifyOAuthState(state, "https://legacy.test", nonce, 100)).toBe(false);
    const changedBody = (await createOAuthState(origin, nonce, 101)).split(".")[0];
    expect(await verifyOAuthState(`${changedBody}.${state.split(".")[1]}`, origin, nonce, 100)).toBe(false);
    expect(await verifyOAuthState(state, origin, nonce, 600_100)).toBe(false);
  });
});
