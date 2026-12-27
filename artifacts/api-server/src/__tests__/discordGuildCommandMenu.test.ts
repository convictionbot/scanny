import { ApplicationCommandType, Routes, type REST } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALLFEED_COMMAND } from "../services/discordCallFeedCommand";
import { SLASH_COMMANDS } from "../services/discordBot";
import { discordHelpMessage } from "../services/discordCommandMenu";
import { createDiscordGuildCommandQueue, syncDiscordGuildCommandMenu } from "../services/discordGuildCommandMenu";

vi.mock("@workspace/db", () => ({ db: {} }));

const application = "1111111111111111111";
const guildId = "2222222222222222222";
const route = Routes.applicationGuildCommands(application, guildId);
const definitions = [...SLASH_COMMANDS.map(command => command.toJSON()), CALLFEED_COMMAND.toJSON()];
const standard = definitions.filter(command => command.name !== "ticketpanel");
const names = standard.map(command => command.name);
const noPause = async () => {};

function guildRows() {
  return standard.map(({ integration_types, contexts, dm_permission, ...body }, i) => ({
    ...body, default_member_permissions: body.default_member_permissions ?? null, options: body.options ?? [],
    application_id: application, guild_id: guildId, type: ApplicationCommandType.ChatInput,
    id: String(3300000000000000000n + BigInt(i)),
  }));
}

const callstatus = () => guildRows().find(row => row.name === "callstatus")!;
const ticket = { name: "ticket", id: "4400000000000000001", type: 1, application_id: application, guild_id: guildId };
const unrelated = { name: "communitycustom", id: "4400000000000000002", type: 1, application_id: application, guild_id: guildId };
const contextMenu = { name: "scan", id: "4400000000000000003", type: ApplicationCommandType.User, application_id: application, guild_id: guildId };

function provider(initial: object[]) {
  const table = structuredClone(initial) as Array<Record<string, unknown>>;
  let counter = 5500000000000000000n;
  const get = vi.fn<REST["get"]>().mockImplementation(async () => structuredClone(table));
  const post = vi.fn<REST["post"]>().mockImplementation(async (path, request) => {
    expect(path).toBe(route);
    const body = request?.body as Record<string, unknown>;
    expect(body).not.toHaveProperty("contexts");
    expect(body).not.toHaveProperty("integration_types");
    expect(body).not.toHaveProperty("dm_permission");
    expect(table.some(row => row.name === body.name && row.type === 1)).toBe(false);
    const row = { ...body, application_id: application, guild_id: guildId, id: String(counter++) };
    table.push(row);
    return row;
  });
  const patch = vi.fn<REST["patch"]>().mockImplementation(async (path, request) => {
    const row = table.find(row => Routes.applicationGuildCommand(application, guildId, String(row.id)) === path);
    expect(row).toBeDefined();
    const body = request?.body as Record<string, unknown>;
    for (const forbidden of ["type", "contexts", "integration_types", "dm_permission"]) expect(body).not.toHaveProperty(forbidden);
    Object.assign(row!, body);
    return row;
  });
  const put = vi.fn<REST["put"]>(), del = vi.fn<REST["delete"]>();
  return { get, post, patch, put, delete: del, table };
}

describe("Discord guild-local command registry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reads first, creates only the ten missing standards, preserves existing callstatus, ticket and unrelated commands", async () => {
    const localCall = callstatus();
    const rest = provider([localCall, ticket, unrelated, contextMenu]);
    const result = await syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
    expect(rest.get.mock.calls).toEqual([[route], [route]]);
    expect(rest.post).toHaveBeenCalledTimes(10);
    expect(rest.patch).not.toHaveBeenCalled();
    expect(rest.put).not.toHaveBeenCalled();
    expect(rest.delete).not.toHaveBeenCalled();
    expect(result.verified).toEqual(names);
    expect(result.ids.get("callstatus")).toBe(localCall.id);
    expect(result.created.map(row => row.name)).not.toContain("callstatus");
    expect(result.created.map(row => row.name)).toContain("conditions");
    expect(result.created).toHaveLength(10);
    expect(result.updated).toEqual([]);
    expect(rest.table).toEqual(expect.arrayContaining([localCall, ticket, unrelated, contextMenu]));
    expect(discordHelpMessage(result.ids)).toContain(`</callstatus:${localCall.id}>`);

    rest.post.mockClear(); rest.patch.mockClear(); rest.get.mockClear();
    const again = await syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
    expect(again.verified).toEqual(names);
    expect(rest.post).not.toHaveBeenCalled();
    expect(rest.patch).not.toHaveBeenCalled();
    expect(rest.get).toHaveBeenCalledExactlyOnceWith(route);
  });

  it("edits only an exact mismatched managed ID, resetting stale standardized options and default permissions", async () => {
    const rows = guildRows();
    const local = rows.find(row => row.name === "callstatus")!;
    const rest = provider(rows.map(row => row === local
      ? { ...row, description: "old", default_member_permissions: "32", options: [{ type: 3, name: "stale", description: "stale" }] } : row));
    const result = await syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
    expect(rest.patch).toHaveBeenCalledExactlyOnceWith(Routes.applicationGuildCommand(application, guildId, local.id), {
      body: expect.objectContaining({ name: local.name, description: local.description, options: [], default_member_permissions: null }),
    });
    expect(result.updated).toEqual([{ name: local.name, id: local.id }]);
    expect(rest.post).not.toHaveBeenCalled();
  });

  it("treats absent default-false option flags as equivalent", async () => {
    const rows = guildRows().map(row => ({ ...row, options: row.options.map(option => {
      const changed = { ...option } as Record<string, unknown>;
      if (changed.required === false) delete changed.required;
      if (changed.autocomplete === false) delete changed.autocomplete;
      return changed;
    }) }));
    const rest = provider(rows);
    expect((await syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause)).verified).toEqual(names);
    expect(rest.patch).not.toHaveBeenCalled();
    expect(rest.post).not.toHaveBeenCalled();
  });

  it("does not write a duplicate or mismatched identity in another guild/application", async () => {
    const rows = guildRows();
    const local = rows.find(row => row.name === "callstatus")!;
    for (const invalid of [
      [...rows, { ...local, id: "4400000000000000010" }],
      rows.map(row => row === local ? { ...row, guild_id: "other" } : row),
      rows.map(row => row === local ? { ...row, application_id: "other" } : row),
      rows.map(row => row === local ? { ...row, id: "malformed" } : row),
    ]) {
      const rest = provider(invalid);
      const result = await syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
      expect(result.mismatched).toEqual(["callstatus"]);
      expect(result.ids.has("callstatus")).toBe(false);
      expect(rest.post).not.toHaveBeenCalled();
      expect(rest.patch).not.toHaveBeenCalled();
    }
  });

  it("does not treat a malformed registry response as a mass-create opportunity", async () => {
    const rest = provider([]);
    rest.get.mockResolvedValue({ error: "bad" });
    await expect(syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause)).rejects.toThrow("Invalid");
    expect(rest.post).not.toHaveBeenCalled();
    expect(rest.patch).not.toHaveBeenCalled();
  });

  it("rechecks incomplete readback without a second write and reports unverified command", async () => {
    const existing = guildRows().filter(row => row.name !== "callstatus");
    const rest = provider(existing);
    rest.get.mockResolvedValue(existing);
    const pending = syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(rest.get).toHaveBeenCalledTimes(3);
    expect(rest.post).toHaveBeenCalledTimes(1);
    expect(result.missing).toEqual(["callstatus"]);
    expect(result.created).toEqual([]);
    expect(discordHelpMessage(result.ids)).toContain("`/callstatus`");
  });

  it("does not retry a failed/ambiguous POST blindly; next pass discovers the committed ID", async () => {
    const rest = provider(guildRows().filter(row => row.name !== "callstatus"));
    rest.post.mockImplementationOnce(async () => {
      rest.table.push(callstatus());
      throw { status: 503 };
    });
    const failed = syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
    await expect(failed).rejects.toMatchObject({ status: 503 });
    expect(rest.post).toHaveBeenCalledTimes(1);
    const next = await syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
    expect(next.ids.get("callstatus")).toBe(callstatus().id);
    expect(rest.post).toHaveBeenCalledTimes(1);
  });

  it("does not write anything when the registry is forbidden or unavailable", async () => {
    for (const status of [403, 429, 503]) {
      const rest = provider([]);
      rest.get.mockRejectedValue({ status });
      const pending = syncDiscordGuildCommandMenu(rest, application, guildId, definitions, noPause);
      const check = expect(pending).rejects.toMatchObject({ status });
      await vi.runAllTimersAsync();
      await check;
      expect(rest.get).toHaveBeenCalledTimes(status === 503 ? 2 : 1);
      expect(rest.post).not.toHaveBeenCalled();
      expect(rest.patch).not.toHaveBeenCalled();
    }
  });
});

describe("Discord guild registration queue", () => {
  it("serializes and deduplicates startup and join work, skips disconnected guilds and continues after a failure", async () => {
    const installed = new Set(["a", "b", "c"]);
    const completed: string[] = [];
    let release!: () => void;
    const blocker = new Promise<void>(resolve => { release = resolve; });
    const onError = vi.fn();
    const sync = vi.fn(async (id: string) => {
      if (id === "a") await blocker;
      if (id === "b") throw new Error("mock failure");
      completed.push(id);
    });
    const queue = createDiscordGuildCommandQueue({ isInstalled: id => installed.has(id), sync, onError, pause: noPause });
    const first = queue.enqueue(["a", "b", "b", "c", "offline"]);
    const second = queue.enqueue(["a", "c"]);
    queue.forget("c");
    expect(sync.mock.calls).toEqual([["a"]]);
    release();
    await Promise.all([first, second]);
    expect(sync.mock.calls).toEqual([["a"], ["b"]]);
    expect(completed).toEqual(["a"]);
    expect(onError).toHaveBeenCalledExactlyOnceWith("b", expect.any(Error));

    await queue.enqueue(["c"]);
    expect(completed).toEqual(["a", "c"]);
  });
});
