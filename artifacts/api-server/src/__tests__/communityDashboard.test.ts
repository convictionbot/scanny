import { describe, expect, it, vi } from "vitest";

vi.mock("@workspace/db", () => ({ db: {} }));

import type { AdminSession } from "../services/adminWalletAuth";
import {
  canManageDiscordCommunity,
  canManageTelegramCommunity,
  dashboardPrincipal,
  hashTelegramLinkCode,
} from "../services/communityDashboard";

function session(role: AdminSession["role"], overrides: Partial<AdminSession> = {}): AdminSession {
  return {
    walletAddress: null,
    discordUserId: "user-1",
    discordUsername: "scanny-user",
    role,
    guildIds: ["guild-owned"],
    memberGuildIds: ["guild-owned", "guild-member"],
    expiresAt: Date.now() + 60_000,
    ...overrides,
  };
}

describe("community dashboard ownership boundaries", () => {
  it("lets owners manage only Discord servers in their signed session", () => {
    const owner = session("owner");
    const guild = { id: "guild-owned", ownerId: owner.discordUserId };
    expect(canManageDiscordCommunity(owner, guild)).toBe(true);
    expect(canManageDiscordCommunity(owner, { ...guild, id: "guild-member" })).toBe(false);
    expect(canManageDiscordCommunity(owner, { ...guild, ownerId: "new-owner" })).toBe(false);
    expect(canManageDiscordCommunity(session("viewer"), guild)).toBe(false);
    expect(canManageDiscordCommunity(session("team"), { id: "other", ownerId: "somebody" })).toBe(true);
  });

  it("binds Telegram access to the account that created the one-time claim", () => {
    const owner = session("owner");
    const ownerPrincipal = dashboardPrincipal(owner)!;
    expect(ownerPrincipal).toBe("discord:user-1");
    expect(canManageTelegramCommunity(owner, ownerPrincipal)).toBe(true);
    expect(canManageTelegramCommunity(session("owner", { discordUserId: "another-user" }), ownerPrincipal)).toBe(false);
    expect(canManageTelegramCommunity(session("team"), ownerPrincipal)).toBe(true);
  });

  it("hashes Telegram claim codes before persistence", () => {
    expect(hashTelegramLinkCode("aabbccddeeff0011")).toBe(hashTelegramLinkCode(" AABBCCDDEEFF0011 "));
    expect(hashTelegramLinkCode("AABBCCDDEEFF0011")).not.toBe("AABBCCDDEEFF0011");
  });
});
