import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getTelegramBotStatus, startTelegramBotIfConfigured } from "../services/telegramBot";

const claims = vi.hoisted(() => ({ users: [] as string[], communities: 0 }));
vi.mock("../lib/logger", () => ({ logger: { info() {}, warn() {}, error() {} } }));
vi.mock("@workspace/db", () => ({ db: {} }));
vi.mock("../services/userPositionMonitor", () => ({
  async claimTelegramPositionLink(input: { telegramUserId: string }) {
    claims.users.push(input.telegramUserId);
    return true;
  },
}));
vi.mock("../services/communityDashboard", async (actual) => ({
  ...await actual<typeof import("../services/communityDashboard")>(),
  async claimTelegramCommunityLink() {
    claims.communities++;
    return { ok: false, reason: "invalid_or_expired" };
  },
}));

const positionCode = "0123456789ABCDEF01234567";
function update(id: number, type: "private" | "supergroup" | "channel", text: string) {
  const chat = { id: type === "private" ? id : -id, type };
  const message = { chat, text, message_id: id };
  return type === "channel"
    ? { update_id: id, channel_post: message }
    : { update_id: id, message: { ...message, from: { id, first_name: "Tester" } } };
}

const batch = [
  update(1, "private", "/start"),
  update(2, "private", "/help"),
  update(3, "private", "/commands"),
  update(4, "supergroup", "/help@Scannydotbot"),
  update(5, "supergroup", "/link"),
  update(6, "supergroup", "/help@OtherBot"),
  update(7, "supergroup", "/link@OtherBot 0123456789ABCDEF"),
  update(8, "private", `/start@OtherBot pos_${positionCode}`),
  update(9, "private", `/start pos_${positionCode}`),
  update(10, "channel", "/help"),
  update(11, "supergroup", "/link@OtherBot"),
];

interface Command { command: string; description: string }
interface Reply {
  chat_id: number;
  text: string;
  parse_mode?: string;
  keyboard?: { text: string }[][];
}
const replies: Reply[] = [];
const menus = new Map<string, Command[]>();
const methods: string[] = [];
let receivedBatch = false;

// Never record a request URL, headers, credentials or the raw update batch.
async function fakeTelegram(url: string, init: RequestInit) {
  const method = url.split("/").at(-1)!;
  methods.push(method);
  const body = JSON.parse(String(init.body ?? "{}"));
  const scope = body.scope?.type ?? "default";
  const ok = (result: unknown) => Response.json({ ok: true, result });
  switch (method) {
    case "getMe": return ok({ id: 100, username: "Scannydotbot", is_bot: true });
    case "setMyCommands":
      menus.set(scope, body.commands);
      return ok(true);
    case "getMyCommands": return ok(menus.get(scope) ?? []);
    case "setChatMenuButton": return ok(true);
    case "getChatMenuButton": return ok({ type: "commands" });
    case "getUpdates":
      if (!receivedBatch) {
        receivedBatch = true;
        return ok(batch);
      }
      // End the real polling loop through its terminal response path.
      return Response.json({ ok: false, description: "Fixture stopped" }, { status: 401 });
    case "sendMessage":
      replies.push({ chat_id: body.chat_id, text: body.text, parse_mode: body.parse_mode,
        keyboard: body.reply_markup?.keyboard });
      return ok({ message_id: replies.length });
    case "getChatMember": return ok({ status: "administrator" });
    default: throw new Error("Unexpected Telegram API method");
  }
}

function replyFor(chatId: number) {
  const messages = replies.filter(reply => reply.chat_id === chatId);
  expect(messages).toHaveLength(1);
  return messages[0]!;
}

function checkHelpHtml(reply: Reply) {
  expect(reply.parse_mode).toBe("HTML");
  expect(reply.text.length).toBeLessThanOrEqual(4096);
  const stack: string[] = [];
  const plain = reply.text.replace(/<(\/?)(b|i|code|strong|em|pre|u|s)>/g, (_, close, tag) => {
    if (close) expect(stack.pop()).toBe(tag);
    else stack.push(tag);
    return "";
  });
  expect(stack).toEqual([]);
  expect(plain).not.toMatch(/[<>]|&(?!(?:amp|lt|gt|quot|#\d+);)/);
  return plain;
}

describe("Telegram command discovery through the live poll handler", () => {
  beforeAll(async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "offline-test-only");
    vi.stubGlobal("fetch", fakeTelegram);
    await startTelegramBotIfConfigured();
    await vi.waitFor(() => {
      expect(methods.filter(method => method === "getUpdates")).toHaveLength(2);
      expect(methods).toContain("getChatMenuButton");
      expect(getTelegramBotStatus().connected).toBe(false);
    });
  });

  afterAll(async () => {
    await new Promise<void>(resolve => setImmediate(resolve));
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("publishes discoverable commands in the default, private and group menus", () => {
    for (const scope of ["default", "all_private_chats", "all_group_chats"]) {
      const names = menus.get(scope)?.map(item => item.command);
      expect(names).toEqual(expect.arrayContaining(["start", "help", "commands", "scan", "pnl"]));
      if (scope === "all_private_chats") expect(names).toContain("positions");
      if (scope === "all_group_chats") expect(names).toContain("link");
    }
  });

  it("shows a commands keyboard only in private discovery replies", () => {
    for (const id of [1, 2, 3]) {
      const buttons = replyFor(id).keyboard?.flat().map(button => button.text);
      expect(buttons).toEqual(expect.arrayContaining(["/scan", "/positions"]));
    }
    for (const id of [-4, -5, 9, -10]) expect(replyFor(id).keyboard).toBeUndefined();
  });

  it("gives a new private user a concrete scan example and a path to help", () => {
    const welcome = checkHelpHtml(replyFor(1));
    expect(welcome).toMatch(/\/scan\s+\S+/i);
    expect(welcome).toContain("/help");
  });

  it.each([2, 3, -4])("explains commands and private wallet handling in chat %i", chatId => {
    const help = checkHelpHtml(replyFor(chatId));
    expect(help).toMatch(/\/scan\s+\S+/i);
    expect(help).toContain("/positions");
    expect(help).toMatch(/\/link\s+\S+/i);
    expect(help).toMatch(/\/wallet[^\n]*(?:privat|\bDM\b)|(?:privat\w*|\bDM\b)[^\n]*\/wallet/i);
  });

  it("explains how to get a group link code without starting a claim", () => {
    const usage = replyFor(-5).text;
    expect(usage).toMatch(/\/link\s+\S+/i);
    expect(usage).toMatch(/communities|dashboard/i);
    expect(usage).not.toContain("/scan");
    expect(claims.communities).toBe(0);
  });

  it("ignores commands for other bots before any membership check or token claim", () => {
    expect(replies.filter(reply => [-6, -7, 8, -11].includes(reply.chat_id))).toEqual([]);
    expect(methods).not.toContain("getChatMember");
    expect(claims.users).toEqual(["9"]);
  });

  it("preserves private position deep links without replying with help or echoing the code", () => {
    const linked = replyFor(9).text;
    expect(linked).toContain("/positions");
    expect(linked).not.toContain(positionCode);
    expect(linked).not.toContain("/scan");
  });

  it("answers channel /help without a personal sender", () => {
    expect(checkHelpHtml(replyFor(-10))).toContain("/scan");
  });
});
