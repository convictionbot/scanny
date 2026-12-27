import { afterEach, describe, expect, it, vi } from "vitest";
import { formatTelegramResult, getTelegramBotStatus, startTelegramBotIfConfigured } from "../services/telegramBot";

vi.mock("@workspace/db", () => ({ db: {} }));

const ok = (result: unknown) => Response.json({ ok: true, result });
const reject = (status: number, seconds?: number) => Response.json({
  ok: false, parameters: { retry_after: seconds },
}, { status });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Telegram command availability", () => {
  it("recovers from setup throttling and a polling conflict without replaying commands", async () => {
    vi.useFakeTimers();
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-fixture");
    const calls: Record<string, number> = {};
    const replies: unknown[] = [];
    const menus = new Map<string, unknown>();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const method = url.split("/").at(-1)!;
      const n = calls[method] = (calls[method] ?? 0) + 1;
      const body = JSON.parse(String(init.body));
      switch (method) {
        case "getMe": return n === 1 ? reject(429, 2) : ok({ username: "Scannydotbot" });
        case "getMyCommands": return ok(menus.get(body.scope.type) ?? []);
        case "setMyCommands":
          if (n === 1) return reject(429, 1);
          menus.set(body.scope.type, body.commands);
          return ok(true);
        case "getChatMenuButton": return ok({ type: "commands" });
        case "getUpdates":
          if (n === 1) return reject(409);
          if (n === 2) return ok([{ update_id: 5, message: {
            text: "/start help", from: { id: 123 }, chat: { id: 123, type: "private" },
          } }]);
          if (n === 3) return reject(429, 15);
          return reject(401);
        case "sendMessage":
          replies.push(body);
          return n === 1 ? reject(429, 8) : ok(true);
        default: throw new Error("Unexpected Telegram request");
      }
    });
    // Startup must return before the retry timer. Other workers await it.
    await startTelegramBotIfConfigured();
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls.getMe).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.getMe).toBe(2);
    expect(calls.getUpdates).toBe(1);
    expect(getTelegramBotStatus().connected).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(menus.size).toBe(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(replies).toHaveLength(1);
    expect(calls.getUpdates).toBe(3);
    await vi.advanceTimersByTimeAsync(7999);
    expect(replies).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(replies).toHaveLength(2);
    expect(replies[1]).toEqual(replies[0]);
    expect(replies[1]).toMatchObject({ text: expect.stringContaining("/scan") });
    await vi.advanceTimersByTimeAsync(7000);
    expect(calls.getUpdates).toBe(4);
    expect(getTelegramBotStatus().connected).toBe(false);
    expect(calls.sendMessage).toBe(2);
  });

  it("shows valid private wallet syntax for Telegram users", () => {
    const text = formatTelegramResult({ command: "wallet", content: "Use `/wallet address:<Solana address>` to add one." });
    expect(text).toContain("<code>/wallet &lt;Solana address&gt;</code>");
    expect(text).not.toContain("address:");
  });

  it("stops on rejected credentials without attempting command registration", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-fixture");
    const requests = vi.fn(async () => reject(401));
    vi.stubGlobal("fetch", requests);
    await startTelegramBotIfConfigured();
    expect(requests).toHaveBeenCalledOnce();
    expect(getTelegramBotStatus().connected).toBe(false);
  });
});
