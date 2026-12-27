import { ApplicationCommandType, Routes, type REST } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SLASH_COMMANDS } from "../services/discordBot";
import { discordHelpMessage, readDiscordCommandMenu, syncDiscordCommandMenu } from "../services/discordCommandMenu";

vi.mock("@workspace/db", () => ({ db: {} }));

const application = "123456789";
const route = Routes.applicationCommands(application);
const commands = SLASH_COMMANDS.map(command => command.toJSON());
const names = commands.map(command => command.name);

function registered(definitions = commands) {
  return definitions.map((command, index) => ({
    ...command, id: String(1100000000000000000n + BigInt(index)), application_id: application,
  }));
}

function provider() {
  return {
    put: vi.fn<REST["put"]>().mockResolvedValue(commands),
    get: vi.fn<REST["get"]>().mockResolvedValue(registered().reverse()),
  };
}

describe("Discord global slash command menu", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("publishes the full global list and verifies names independently of readback order", async () => {
    const rest = provider();
    expect(await syncDiscordCommandMenu(rest, application, commands)).toMatchObject({ verified: names, missing: [] });
    expect(names).toEqual(expect.arrayContaining([
      "display", "scan", "pnl", "conditions", "status", "callstatus", "wallet", "treasury", "help", "commands", "ticketpanel",
    ]));
    expect(names).not.toContain("ticket");
    expect(rest.put).toHaveBeenCalledExactlyOnceWith(route, { body: commands });
    expect(rest.get).toHaveBeenCalledExactlyOnceWith(route);
  });

  it("publishes changed descriptions and new commands even when Discord has matching names", async () => {
    const rest = provider();
    const changed = commands.map(command => ({ ...command, description: "Updated description" }));
    changed.push({ ...changed[0]!, name: "another" });
    rest.get.mockResolvedValue(registered(changed));
    expect((await syncDiscordCommandMenu(rest, application, changed)).verified).toEqual([...names, "another"]);
    expect(rest.put).toHaveBeenCalledExactlyOnceWith(route, { body: changed });
  });

  it("rechecks a stale read without another write", async () => {
    const rest = provider();
    rest.get.mockResolvedValueOnce([]);
    const result = syncDiscordCommandMenu(rest, application, commands);
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ verified: names, missing: [] });
    expect(rest.get).toHaveBeenCalledTimes(2);
    expect(rest.put).toHaveBeenCalledTimes(1);
  });

  it("reports missing slash commands despite a successful PUT and a same-name context menu", async () => {
    const rest = provider();
    rest.get.mockResolvedValue([...registered().filter(c => c.name !== "help"), { name: "help", type: ApplicationCommandType.User }]);
    const result = syncDiscordCommandMenu(rest, application, commands);
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ verified: names.filter(name => name !== "help"), missing: ["help"] });
    expect(rest.get).toHaveBeenCalledTimes(2);
    expect(rest.put).toHaveBeenCalledTimes(1);
  });

  it("retries transient write and read failures independently", async () => {
    const rest = provider();
    rest.put.mockRejectedValueOnce({ status: 503 });
    rest.get.mockRejectedValueOnce({ code: "ECONNRESET" });
    const result = syncDiscordCommandMenu(rest, application, commands);
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ verified: names, missing: [] });
    expect(rest.get).toHaveBeenCalledTimes(2);
    expect(rest.put).toHaveBeenCalledTimes(2);
  });

  it.each([403, 429, 503])("bounds retries on HTTP %i and leaves rate limits to discord.js", async status => {
    const rest = provider();
    rest.put.mockRejectedValue({ status });
    const check = expect(syncDiscordCommandMenu(rest, application, commands)).rejects.toMatchObject({ status });
    await vi.runAllTimersAsync();
    await check;
    expect(rest.put).toHaveBeenCalledTimes(status === 503 ? 2 : 1);
    expect(rest.get).not.toHaveBeenCalled();
  });

  it("checks the server contexts on rejoin without writing, even when readback order changes", async () => {
    const rest = provider();
    rest.get.mockResolvedValue(registered().map(row => ({
      ...row, contexts: row.contexts?.slice().reverse(), integration_types: row.integration_types?.slice().reverse(),
    })));
    const menu = await readDiscordCommandMenu(rest, application, commands);
    expect(menu).toMatchObject({ verified: names, missing: [], mismatched: [] });
    expect(rest.put).not.toHaveBeenCalled();
    expect(rest.get).toHaveBeenCalledExactlyOnceWith(route);
    const help = discordHelpMessage(menu.ids);
    for (const { name, id } of registered().filter(c => c.name !== "ticketpanel")) {
      expect(help).toContain(`</${name}:${id}>`);
    }
    expect(help).toContain("`<mint>`");
    expect(help).not.toContain("ticketpanel");
    expect(help.length).toBeLessThanOrEqual(2000);
  });

  it.each([
    { contexts: [1] }, { integration_types: [1] }, { default_member_permissions: "0" },
    { application_id: "another" }, { guild_id: "another" }, { id: "invalid" }, { contexts: null },
  ])("uses plain-text help when a returned command cannot be verified %o", async change => {
    const rest = provider();
    rest.get.mockResolvedValue(registered().map(row => row.name === "scan" ? { ...row, ...change } : row));
    const pending = readDiscordCommandMenu(rest, application, commands);
    await vi.runAllTimersAsync();
    const menu = await pending;
    expect(menu.mismatched).toEqual(["scan"]);
    expect(menu.verified).not.toContain("scan");
    const help = discordHelpMessage(menu.ids);
    expect(help).toContain("`/scan <mint>`");
    expect(help).not.toContain("</scan:");
    expect(rest.put).not.toHaveBeenCalled();
    expect(rest.get).toHaveBeenCalledTimes(2);
  });

  it("refuses an empty bulk overwrite", async () => {
    const rest = provider();
    await expect(syncDiscordCommandMenu(rest, application, [])).rejects.toThrow("nonempty");
    expect(rest.put).not.toHaveBeenCalled();
  });
});
