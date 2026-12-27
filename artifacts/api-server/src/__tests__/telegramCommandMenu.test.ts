import { describe, expect, it } from "vitest";
import { syncTelegramCommandMenu, telegramPrivateCommandNames } from "../services/telegramCommandMenu";

type Command = { command: string; description: string };
const scopes = ["default", "all_private_chats", "all_group_chats"];
const all = ["start", "help", "commands", "scan", "pnl", "conditions", "status", "callstatus", "wallet", "positions", "link", "treasury"];

function provider() {
  const menus = new Map<string, Command[]>();
  const calls: string[] = [];
  const state = {
    button: "default",
    before: (_method: string, _scope: string) => {},
    ignoreScopeWrite: "",
    ignoreButtonWrite: false,
  };
  const request = async <T>(method: string, body: Record<string, unknown> = {}): Promise<T> => {
    const scope = (body.scope as { type?: string } | undefined)?.type ?? "";
    calls.push(scope ? method + "/" + scope : method);
    if ("chat_id" in body || "language_code" in body) throw Error("Only default menus should change");
    state.before(method, scope);
    switch (method) {
      case "getMyCommands":
        return structuredClone(menus.get(scope) ?? []) as T;
      case "setMyCommands":
        if (state.ignoreScopeWrite !== scope) menus.set(scope, structuredClone(body.commands as Command[]));
        return true as T;
      case "getChatMenuButton":
        return { type: state.button } as T;
      case "setChatMenuButton":
        if (!state.ignoreButtonWrite) state.button = (body.menu_button as { type: string }).type;
        return true as T;
      default:
        throw Error("Unexpected method");
    }
  };
  return { request, menus, calls, state };
}

describe("Telegram command menus", () => {
  it("registers scoped lists and verifies both lists and the private commands button", async () => {
    const { request, menus, calls } = provider();
    expect(await syncTelegramCommandMenu(request)).toEqual({ verified: scopes, failed: [], menuButton: "commands" });
    const names = (scope: string) => menus.get(scope)?.map(c => c.command);
    expect(names("default")).toEqual(all);
    expect(names("all_private_chats")).toEqual(all.filter(c => c !== "link"));
    expect(telegramPrivateCommandNames()).toEqual(names("all_private_chats"));
    expect(names("all_group_chats")).toEqual(all.filter(c => c !== "wallet" && c !== "positions"));
    for (const entry of menus.get("default")!) {
      expect(entry.command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeLessThanOrEqual(256);
    }
    expect(calls).toEqual([
      ...scopes.flatMap(s => ["getMyCommands/" + s, "setMyCommands/" + s, "getMyCommands/" + s]),
      "getChatMenuButton", "setChatMenuButton", "getChatMenuButton",
    ]);
    calls.length = 0;
    expect(await syncTelegramCommandMenu(request)).toEqual({ verified: scopes, failed: [], menuButton: "commands" });
    expect(calls).toEqual([...scopes.map(s => "getMyCommands/" + s), "getChatMenuButton"]);
  });

  it("repairs description and order drift only in affected scopes while preserving a Web App", async () => {
    const { request, menus, calls, state } = provider();
    state.button = "web_app";
    await syncTelegramCommandMenu(request);
    expect(calls).not.toContain("setChatMenuButton");
    menus.get("default")![0]!.description = "Old description";
    menus.get("all_group_chats")!.reverse();
    calls.length = 0;
    expect(await syncTelegramCommandMenu(request)).toEqual({ verified: scopes, failed: [], menuButton: "web_app" });
    expect(calls.filter(call => call.startsWith("set"))).toEqual(["setMyCommands/default", "setMyCommands/all_group_chats"]);
  });

  it("isolates provider failures, rejects stale readbacks and emits no provider text", async () => {
    const { request, state } = provider();
    state.before = (_method, scope) => { if (scope === "default") throw Error("sensitive failure"); };
    state.ignoreScopeWrite = "all_private_chats";
    state.ignoreButtonWrite = true;
    expect(await syncTelegramCommandMenu(request)).toEqual({
      verified: ["all_group_chats"], failed: ["default", "all_private_chats"], menuButton: "failed",
    });
  });

  it("does not overwrite a button when the original configuration cannot be read", async () => {
    const { request, state, calls } = provider();
    state.before = method => { if (method === "getChatMenuButton") throw Error("unavailable"); };
    expect(await syncTelegramCommandMenu(request)).toEqual({ verified: scopes, failed: [], menuButton: "failed" });
    expect(calls).not.toContain("setChatMenuButton");
  });

  it.each(["setMyCommands", "getChatMenuButton"])("stops immediately when %s exhausts the rate-limit budget", async method => {
    const { request, state, calls } = provider();
    const rateLimit = Object.assign(new Error("rate limited"), { statusCode: 429 });
    state.before = current => { if (current === method) throw rateLimit; };
    await expect(syncTelegramCommandMenu(request)).rejects.toBe(rateLimit);
    expect(calls.at(-1)?.split("/")[0]).toBe(method);
    expect(calls.filter(call => call.startsWith(method))).toHaveLength(1);
  });
});
