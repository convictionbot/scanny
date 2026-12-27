import { createHmac } from "node:crypto";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_SESSION_COOKIE,
  createAdminSessionToken,
  getAdminSessionFromToken,
  requireAdminRole,
  roleForWallet,
} from "../services/adminWalletAuth";

const sessionSecret = "discord-team-role-boundary-test-secret-long-enough";
const wallet = "11111111111111111111111111111111";

function requestFor(token: string): Request {
  return { protocol: "http", get: () => undefined, headers: { cookie: `${ADMIN_SESSION_COOKIE}=${token}` } } as unknown as Request;
}

function responseFor() {
  const response = {
    locals: {} as Record<string, unknown>,
    setHeader: vi.fn(),
    status: vi.fn(),
    json: vi.fn(),
  };
  response.status.mockImplementation(() => response);
  return response as unknown as Response & typeof response;
}

afterEach(() => vi.unstubAllEnvs());

describe("Discord-only team administration", () => {
  it("demotes genuine v2 vault team cookies and discards stale ownership / mixed identities", () => {
    vi.stubEnv("SESSION_SECRET", sessionSecret);
    vi.stubEnv("ADMIN_VAULT_ONLY", "true");
    vi.stubEnv("VAULT_WALLET_ADDRESS", wallet);
    const legacy = (fields: object) => {
      const body = Buffer.from(JSON.stringify({ v: 2, expiresAt: Date.now() + 60_000, role: "team",
        guildIds: ["legacy"], memberGuildIds: ["legacy"], ...fields })).toString("base64url");
      return body + "." + createHmac("sha256", sessionSecret).update(body).digest("base64url");
    };
    expect(getAdminSessionFromToken(legacy({ walletAddress: wallet }))).toMatchObject({
      role: "viewer", guildIds: [], memberGuildIds: [], discordUserId: null,
    });
    vi.stubEnv("ADMIN_VAULT_ONLY", "false");
    expect(getAdminSessionFromToken(legacy({ role: "owner", discordUserId: "before-owner-only" }))).toBeNull();
    expect(getAdminSessionFromToken(legacy({ walletAddress: wallet, discordUserId: "mixed" }))).toBeNull();
    expect(createAdminSessionToken({ walletAddress: wallet, discordUserId: "mixed", role: "team" })).toBeNull();
  });

  it("never promotes an allowlisted wallet session to team", () => {
    vi.stubEnv("SESSION_SECRET", sessionSecret);
    vi.stubEnv("ADMIN_WALLET_ALLOWLIST", wallet);

    const token = createAdminSessionToken({ walletAddress: wallet, role: "team" });
    expect(roleForWallet(wallet)).toBe("viewer");
    expect(getAdminSessionFromToken(token ?? undefined)?.role).toBe("viewer");

    const response = responseFor();
    const next = vi.fn();
    requireAdminRole("team")(requestFor(token!), response, next);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("allows a Discord application-team session through team gates", () => {
    vi.stubEnv("SESSION_SECRET", sessionSecret);
    const token = createAdminSessionToken({
      discordUserId: "discord-team-user",
      discordUsername: "team-user",
      role: "team",
    });
    const response = responseFor();
    const next = vi.fn();

    requireAdminRole("team")(requestFor(token!), response, next);

    expect(response.locals.adminSession).toMatchObject({
      discordUserId: "discord-team-user",
      role: "team",
    });
    expect(next).toHaveBeenCalledOnce();
  });

  it("allows Discord owners through owner/team server-management gates", () => {
    vi.stubEnv("SESSION_SECRET", sessionSecret);
    const token = createAdminSessionToken({
      discordUserId: "discord-owner",
      discordUsername: "guild-owner",
      role: "owner",
      guildIds: ["owned-guild"],
    });
    const response = responseFor();
    const next = vi.fn();

    requireAdminRole("owner", "team")(requestFor(token!), response, next);

    expect(response.locals.adminSession).toMatchObject({
      discordUserId: "discord-owner",
      role: "owner",
      guildIds: ["owned-guild"],
    });
    expect(next).toHaveBeenCalledOnce();
  });
});
