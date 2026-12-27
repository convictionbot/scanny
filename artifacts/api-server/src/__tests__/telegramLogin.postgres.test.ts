import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import express from "express";
import { ADMIN_SESSION_COOKIE, createAdminSessionToken, getAdminSessionFromToken, requireAdminRole } from "../services/adminWalletAuth";

const testUrl = process.env["SCANNY_TEST_DATABASE_URL"];
const origin = "https://scanny.cash";
vi.mock("../services/telegramBot", () => ({ getTelegramBotStatus: () => ({ connected: true, botTag: "Scannydotbot" }) }));
vi.mock("../services/discordOAuth", () => ({ isCurrentTeamMember: () => false }));

describe.skipIf(!testUrl)("Telegram login atomic browser-bound challenge (PostgreSQL)", () => {
  let svc: typeof import("../services/telegramLogin");
  let pg: typeof import("@workspace/db");
  let base: string;
  let server: ReturnType<ReturnType<typeof express>["listen"]>;

  beforeAll(async () => {
    const url = new URL(testUrl!);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.pathname !== "/scanny_ci" ||
      url.username !== "scanny_ci" || url.search || url.hash) throw new Error("Expected a disposable loopback CI DB");
    vi.stubEnv("DATABASE_URL", testUrl!);
    vi.stubEnv("ADMIN_ALLOWED_ORIGINS", origin);
    vi.stubEnv("ADMIN_VAULT_ONLY", "false");
    vi.stubEnv("SESSION_SECRET", "test-only-telegram-login-isolated-secret");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubGlobal("fetch", () => { throw new Error("Unexpected outbound request"); });
    pg = await import("@workspace/db"); svc = await import("../services/telegramLogin");
    const app = express();
    app.use(express.json());
    app.use("/api", (await import("../lib/dashboardAccessGuard")).dashboardAccessGuard, (await import("../routes/telegramLogin")).default);
    app.get("/api/test-team", requireAdminRole("team"), (_req, res) => { res.json({ ok: true }); });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    if (pg) await pg.pool.end();
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });

  // Node fetch may replace Host; use HTTP directly against the loopback fixture
  // to exercise the same canonical origin and secure-cookie rules as HTTPS.
  async function localRequest(path: string, method: string, body?: object, cookies?: string, requestOrigin = origin) {
    return new Promise<Response>((resolve, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = httpRequest(base + path, { method, headers: {
        Host: "scanny.cash", "X-Forwarded-Proto": "https", Origin: requestOrigin,
        ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}),
        ...(cookies ? { Cookie: cookies } : {}),
      }}, res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("error", reject);
        res.on("end", () => {
          const headers = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i]!, res.rawHeaders[i+1]!);
          resolve(new Response(Buffer.concat(chunks), { status: res.statusCode!, headers }));
        });
      });
      req.on("error", reject); req.end(data);
    });
  }
  async function request(path: string, body: object, cookie?: string, requestOrigin = origin) {
    return localRequest("/api/admin/auth/telegram/" + path, "POST", body, cookie, requestOrigin);
  }
  async function challenge() {
    const response = await request("challenge", {});
    expect(response.status).toBe(200);
    const cookie = response.headers.getSetCookie().find(value => value.startsWith(svc.TELEGRAM_LOGIN_COOKIE + "="))!;
    expect(cookie).toMatch(/HttpOnly/i); expect(cookie).toMatch(/Secure/i); expect(cookie).toMatch(/SameSite=Strict/i);
    const data = await response.json() as { deepLink: string };
    const start = new URL(data.deepLink).searchParams.get("start")!.slice("login_".length);
    expect(data).not.toHaveProperty("browser");
    return { cookie: cookie.split(";")[0]!, start };
  }
  it("rejects cross-origin requests, then grants only the original browser after private proof", async () => {
    expect((await request("challenge", {}, undefined, "https://evil.example")).status).toBe(403);
    const one = await challenge(), another = await challenge();
    expect((await request("verify", { proof: "a".repeat(24) }, one.cookie)).status).toBe(401);
    const claimed = await svc.approveTelegramLogin({ start: one.start, telegramUserId: "123456789", telegramUsername: "team_owner" });
    expect(claimed).toMatch(/^[0-9A-F]{24}$/);
    expect(await svc.approveTelegramLogin({ start: one.start, telegramUserId: "987654321" })).toBeNull();
    expect((await request("verify", { proof: claimed }, another.cookie)).status).toBe(401);
    expect((await request("verify", { proof: claimed })).status).toBe(401);
    expect((await request("verify", { proof: "b".repeat(24) }, one.cookie)).status).toBe(401);
    const results = await Promise.all([request("verify", { proof: claimed, role: "team", discordUserId: "injection" }, one.cookie),
      request("verify", { proof: claimed }, one.cookie)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 401]);
    const success = results.find(result => result.status === 200)!;
    const sessionCookie = success.headers.getSetCookie().find(value => value.startsWith(ADMIN_SESSION_COOKIE + "="))!.split(";")[0]!;
    const token = decodeURIComponent(sessionCookie.split("=")[1]!);
    expect(getAdminSessionFromToken(token, Date.now(), origin)).toMatchObject({
      telegramUserId: "123456789", telegramUsername: "team_owner", role: "viewer", discordUserId: null, walletAddress: null,
    });
    const team = await localRequest("/api/test-team", "GET", undefined, sessionCookie);
    expect(team.status).toBe(403);
    expect((await request("verify", { proof: claimed }, one.cookie)).status).toBe(401);
  });
  it("expires both stages, rejects an already-authenticated browser, and revokes start-over", async () => {
    const expired = (await svc.issueTelegramLogin(origin, undefined, new Date(Date.now() - svc.TELEGRAM_LOGIN_TTL_MS - 1)))!;
    expect(await svc.approveTelegramLogin({ start: expired.start, telegramUserId: "42" })).toBeNull();
    const approved = await svc.issueTelegramLogin(origin);
    const proof = await svc.approveTelegramLogin({ start: approved!.start, telegramUserId: "42" });
    expect(await svc.consumeTelegramLogin({ browser: approved!.browser, proof, origin }, new Date(Date.now() + svc.TELEGRAM_LOGIN_TTL_MS + 1))).toBeNull();
    expect(await svc.consumeTelegramLogin({ browser: approved!.browser, proof, origin: "https://evil.example" })).toBeNull();
    await svc.issueTelegramLogin(origin, approved!.browser);
    expect(await svc.consumeTelegramLogin({ browser: approved!.browser, proof, origin })).toBeNull();
    const loggedIn = `${ADMIN_SESSION_COOKIE}=${createAdminSessionToken({ discordUserId: "42", role: "viewer" }, Date.now(), origin)}`;
    expect((await request("challenge", {}, loggedIn)).status).toBe(409);
    expect((await request("verify", { proof }, loggedIn)).status).toBe(409);
  });
});
