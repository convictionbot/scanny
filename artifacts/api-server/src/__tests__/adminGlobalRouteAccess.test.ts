import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../app";
import {
  ADMIN_SESSION_COOKIE,
  createAdminSessionToken,
} from "../services/adminWalletAuth";

const sessionSecret = "global-route-access-test-secret-long-enough";
const walletAddress = "11111111111111111111111111111111";
let server: ReturnType<typeof app.listen>;
let baseUrl: string;

beforeAll(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterEach(() => vi.unstubAllEnvs());

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

function sessionCookie(input: Parameters<typeof createAdminSessionToken>[0]): string {
  vi.stubEnv("SESSION_SECRET", sessionSecret);
  const token = createAdminSessionToken(input);
  if (!token) throw new Error("Could not create test session.");
  return `${ADMIN_SESSION_COOKIE}=${token}`;
}

const globalRoutes = [
  "/overview",
  "/scanner/scans",
  "/callers/leaderboard",
  "/calls",
  "/admin/operations",
  "/admin/callers/1/access",
  "/admin/recommendations",
  "/admin/trading/status",
  "/admin/trading/trades",
  "/admin/trading/positions",
  "/admin/trading/dataset",
  "/admin/trading/exit-quotes",
  "/admin/trading/reward-positions",
  "/admin/trading/desk-context",
  "/admin/user-positions/11111111111111111111111111111111",
];

describe("team-only global data and user-position support routes", () => {
  it.each(globalRoutes)("rejects a wallet-only viewer on %s", async (route) => {
    const cookie = sessionCookie({ walletAddress, role: "team" });
    const response = await fetch(`${baseUrl}${route}`, { headers: { cookie } });
    expect(response.status).toBe(403);
  });

  it.each(globalRoutes)("rejects a Discord server owner on %s", async (route) => {
    const cookie = sessionCookie({
      discordUserId: "discord-server-owner",
      role: "owner",
      guildIds: ["owned-guild"],
    });
    const response = await fetch(`${baseUrl}${route}`, { headers: { cookie } });
    expect(response.status).toBe(403);
  });

  it("does not extend a machine GET exception to HEAD, aliases, or other routes even with a viewer cookie", async () => {
    vi.stubEnv("TRADING_DATASET_EXPORT_TOKEN", "x".repeat(40));
    vi.stubEnv("REWARD_RECIPIENT_TOKEN", "y".repeat(40));
    const cookie = sessionCookie(walletAddress);
    const machine = (path: string, token: string, method = "GET") => fetch(`${baseUrl}${path}`, {
      method, headers: { Cookie: cookie, Authorization: `Bearer ${token}` },
    });
    const dataset = "x".repeat(40), reward = "y".repeat(40);
    expect((await machine("/admin/trading/desk-context", dataset)).status).toBe(400); // input validation, not auth
    expect((await machine("/admin/trading/desk-context", dataset, "HEAD")).status).toBe(403);
    expect((await machine("/admin/trading/desk-context/", dataset)).status).toBe(403);
    expect((await machine("/admin/trading/positions", dataset)).status).toBe(403);
    expect((await machine("/admin/trading/reward-recipient", dataset)).status).toBe(401);
    expect((await machine("/admin/trading/reward-recipient", reward, "HEAD")).status).toBe(401);
    expect((await machine("/admin/trading/reward-recipient", reward)).status).toBe(400);
  });

  it("rejects anonymous access before handler data is read", async () => {
    const response = await fetch(`${baseUrl}/overview`);
    expect(response.status).toBe(401);
  });
});
