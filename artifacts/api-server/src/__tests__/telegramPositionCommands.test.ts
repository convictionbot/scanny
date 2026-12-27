import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isTelegramPositionsCommand,
  isValidTelegramUserId,
  parseTelegramPositionStartCode,
} from "../services/telegramPositionCommands";

vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("../services/telegramLogin", async actual => ({
  ...await actual<typeof import("../services/telegramLogin")>(), approveTelegramLogin: vi.fn(),
}));
vi.mock("../services/userPositionMonitor", () => ({
  claimTelegramPositionLink: vi.fn(), getWalletForTelegramUser: vi.fn(), getUserPositionSnapshot: vi.fn(),
}));
vi.mock("../services/communityDashboard", async (actual) => ({
  ...await actual<typeof import("../services/communityDashboard")>(), claimTelegramCommunityLink: vi.fn(),
}));
import { approveTelegramLogin } from "../services/telegramLogin";
import { handleTelegramDashboardCommand } from "../services/telegramBot";
import { claimTelegramCommunityLink } from "../services/communityDashboard";
import { claimTelegramPositionLink, getUserPositionSnapshot, getWalletForTelegramUser } from "../services/userPositionMonitor";

describe("Telegram user-position commands", () => {
  it("accepts only a complete single-use position deep-link payload", () => {
    expect(parseTelegramPositionStartCode("/start pos_012345abcdef012345abcdef")).toBe("012345ABCDEF012345ABCDEF");
    expect(parseTelegramPositionStartCode("/start@Scannydotbot pos_ABCDEF012345ABCDEF012345")).toBe("ABCDEF012345ABCDEF012345");
    expect(parseTelegramPositionStartCode("/start pos_012345abcdef")).toBeNull();
    expect(parseTelegramPositionStartCode("/start pos_012345abcdef012345abcdef extra")).toBeNull();
    expect(parseTelegramPositionStartCode("/link 012345abcdef0123")).toBeNull();
  });

  it("recognizes private position commands and validates numeric Telegram user IDs", () => {
    expect(isTelegramPositionsCommand("/positions")).toBe(true);
    expect(isTelegramPositionsCommand("/positions@Scannydotbot")).toBe(true);
    expect(isTelegramPositionsCommand("/positions other-user")).toBe(false);
    expect(isValidTelegramUserId("123456789")).toBe(true);
    expect(isValidTelegramUserId("-123456789")).toBe(false);
    expect(isValidTelegramUserId("123abc")).toBe(false);
    expect(isValidTelegramUserId("0")).toBe(false);
    expect(isValidTelegramUserId("0042")).toBe(false);
  });
});

describe("Telegram position privacy and community claim permissions", () => {
  const code = "0123456789ABCDEF01234567";
  const from = { id: 42, username: "owner", first_name: "Example" };
  const direct = { chat: { id: 42, type: "private" }, from };
  const group = { chat: { id: -123, type: "supergroup" }, from };
  let memberStatus = "member";
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  beforeEach(() => {
    vi.clearAllMocks(); calls.length = 0; memberStatus = "member";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const method = url.split("/").at(-1)!;
      calls.push({ method, body: JSON.parse(String(init.body)) });
      if (method === "getChatMember") return Response.json({ ok: true, result: { status: memberStatus } });
      if (method === "sendMessage") return Response.json({ ok: true, result: {} });
      throw new Error("Unexpected Telegram method");
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("approves sign-in only from the actual human sender’s DM; never leaks a code to group or channel", async () => {
    const start = "ab".repeat(24);
    const text = `/start login_${start}`;
    for (const message of [group, { ...direct, from: undefined }, { ...direct, from: { ...from, is_bot: true } },
      { ...direct, sender_chat: { id: 42 } }, { ...direct, chat: { id: 999, type: "private" } }])
      expect(await handleTelegramDashboardCommand("offline", { message: { ...message, text } })).toBe(true);
    expect(await handleTelegramDashboardCommand("offline", { channel_post: { ...group, text } })).toBe(true);
    expect(approveTelegramLogin).not.toHaveBeenCalled(); expect(calls).toEqual([]);
    vi.mocked(approveTelegramLogin).mockResolvedValue("AB".repeat(12));
    await handleTelegramDashboardCommand("offline", { message: { ...direct, text } });
    expect(approveTelegramLogin).toHaveBeenCalledExactlyOnceWith({ start, telegramUserId: "42", telegramUsername: "owner" });
    expect(claimTelegramPositionLink).not.toHaveBeenCalled();
    expect(claimTelegramCommunityLink).not.toHaveBeenCalled();
    expect(calls[0]?.body).toMatchObject({ chat_id: 42, text: expect.stringContaining("AB".repeat(12)) });
    expect(calls[0]?.body.text).not.toContain(start);
  });

  it("consumes a link only in the actual human sender’s DM and never echoes the code", async () => {
    const text = `/start pos_${code}`;
    for (const message of [group, { ...direct, from: undefined }, { ...direct, from: { ...from, is_bot: true } },
      { ...direct, sender_chat: { id: 42 } }, { ...direct, chat: { id: 999, type: "private" } }]) {
      expect(await handleTelegramDashboardCommand("offline", { message: { ...message, text } })).toBe(true);
    }
    expect(claimTelegramPositionLink).not.toHaveBeenCalled(); expect(calls).toEqual([]);
    vi.mocked(claimTelegramPositionLink).mockResolvedValue(true);
    await handleTelegramDashboardCommand("offline", { message: { ...direct, text } });
    expect(claimTelegramPositionLink).toHaveBeenCalledWith({ code, telegramUserId: "42", telegramUsername: "owner" });
    expect(calls[0]?.body).toMatchObject({ chat_id: 42, text: expect.stringContaining("linked") });
    expect(calls[0]?.body.text).not.toContain(code);
  });

  it("sends balances only to the linked person's DM; public commands do not even look up a wallet", async () => {
    vi.mocked(getWalletForTelegramUser).mockResolvedValue("linked-wallet");
    vi.mocked(getUserPositionSnapshot).mockResolvedValue({ walletAddress: "linked-wallet", positions: [], lastSyncedAt: null });
    await handleTelegramDashboardCommand("offline", { message: { ...group, text: "/positions" } });
    await handleTelegramDashboardCommand("offline", { channel_post: { chat: { id: -2, type: "channel" }, text: "/positions" } });
    expect(getWalletForTelegramUser).not.toHaveBeenCalled(); expect(getUserPositionSnapshot).not.toHaveBeenCalled();
    expect(calls.map(c => c.body.text)).toEqual(Array(2).fill("For privacy, use /positions in a private chat with Scanny."));
    await handleTelegramDashboardCommand("offline", { message: { ...direct, text: "/positions" } });
    expect(getWalletForTelegramUser).toHaveBeenCalledWith("42");
    expect(getUserPositionSnapshot).toHaveBeenCalledWith("linked-wallet");
    expect(calls.at(-1)?.body).toMatchObject({ chat_id: 42, text: expect.stringContaining("Wallet linked-wallet") });
  });

  it("requires verified group admin membership or an actual channel post to claim a community", async () => {
    const text = "/link 0123456789abcdef";
    vi.mocked(claimTelegramCommunityLink).mockResolvedValue({ ok: true, communityId: "telegram:-123", title: "Test" });
    const channel = { chat: { id: -123, type: "channel", title: "Test" }, sender_chat: { id: -123 }, text };
    await handleTelegramDashboardCommand("offline", { message: { ...group, text } });
    await handleTelegramDashboardCommand("offline", { message: channel });
    await handleTelegramDashboardCommand("offline", { channel_post: { ...channel, sender_chat: { id: -404 } } });
    expect(claimTelegramCommunityLink).not.toHaveBeenCalled();
    expect(calls[0]).toEqual({ method: "getChatMember", body: { chat_id: -123, user_id: 42 } });
    memberStatus = "administrator";
    await handleTelegramDashboardCommand("offline", { message: { ...group, text } });
    await handleTelegramDashboardCommand("offline", { channel_post: channel });
    expect(vi.mocked(claimTelegramCommunityLink).mock.calls.map(([input]) => input.chatType)).toEqual(["supergroup", "channel"]);
    expect(claimTelegramCommunityLink).toHaveBeenLastCalledWith({ code: "0123456789ABCDEF", chatId: "-123", title: "Test", chatType: "channel" });
  });
});
