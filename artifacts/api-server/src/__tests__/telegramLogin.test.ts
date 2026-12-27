import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminSessionToken, getAdminSessionFromToken, getAdminActor, canManageInstalledGuild } from "../services/adminWalletAuth";
import { parseTelegramLoginStartCode } from "../services/telegramLogin";

vi.mock("@workspace/db", () => ({ db: {} }));

describe("Telegram browser identity", () => {
  beforeEach(() => {
    vi.stubEnv("SESSION_SECRET", "isolated-telegram-test-secret-32-characters");
    vi.stubEnv("ADMIN_ALLOWED_ORIGINS", "https://scanny.cash");
    vi.stubEnv("ADMIN_VAULT_ONLY", "false");
    vi.stubEnv("NODE_ENV", "test");
  });
  afterEach(() => vi.unstubAllEnvs());

  const origin = "https://scanny.cash";
  const now = 1_800_000_000_000;
  it("accepts a complete login deep link only; never a position or community payload", () => {
    const start = "ab".repeat(24);
    expect(parseTelegramLoginStartCode("/start login_" + start)).toBe(start);
    expect(parseTelegramLoginStartCode("/start@Scannydotbot login_" + start.toUpperCase())).toBe(start);
    for (const text of ["/start login_short", "/start login_" + start + " extra", "/start pos_" + "ab".repeat(12), "/link " + start])
      expect(parseTelegramLoginStartCode(text)).toBeNull();
  });
  it("issues only an isolated viewer principal; ignores privilege and guild claims", () => {
    const token = createAdminSessionToken({
      telegramUserId: "42", telegramUsername: "team_owner", role: "team", guildIds: ["guild"], memberGuildIds: ["guild"],
    }, now, origin)!;
    const session = getAdminSessionFromToken(token, now, origin)!;
    expect(session).toMatchObject({ role: "viewer", walletAddress: null, discordUserId: null,
      telegramUserId: "42", telegramUsername: "team_owner", guildIds: [], memberGuildIds: [] });
    expect(getAdminActor(session)).toBe("telegram:42");
    expect(canManageInstalledGuild(session, { id: "guild", ownerId: "42" })).toBe(false);
    expect(getAdminSessionFromToken(token, now + 3600_000, origin)).toBeNull();
    expect(getAdminSessionFromToken(token, now, "https://scannybot.fun")).toBeNull();
    expect(getAdminSessionFromToken(token + "tamper", now, origin)).toBeNull();
  });
  it("rejects mixed, forged or noncanonical Telegram identities", () => {
    const wallet = "11111111111111111111111111111111";
    for (const bad of [
      { telegramUserId: "42", walletAddress: wallet },
      { telegramUserId: "42", discordUserId: "42" },
      { telegramUserId: "not-an-id" }, { telegramUserId: "0" },
    ]) expect(createAdminSessionToken(bad, now, origin)).toBeNull();
    expect(createAdminSessionToken({ telegramUserId: "42" }, now, "https://scannybot.fun")).toBeNull();
    expect(createAdminSessionToken({ telegramUserId: "42" }, now)).toBeNull();
  });
  it("existing Discord and wallet sign-in retain the same role boundaries", () => {
    const discord = createAdminSessionToken({ discordUserId: "42", role: "team", guildIds: ["guild"] }, now, origin)!;
    const wallet = createAdminSessionToken({ walletAddress: "11111111111111111111111111111111", role: "team" }, now, origin)!;
    expect(getAdminSessionFromToken(discord, now, origin)).toMatchObject({ role: "team", discordUserId: "42", guildIds: ["guild"] });
    expect(getAdminSessionFromToken(wallet, now, origin)).toMatchObject({ role: "viewer", discordUserId: null, guildIds: [] });
    expect(getAdminSessionFromToken(discord, now, origin)?.telegramUserId).toBeUndefined();
  });
});
