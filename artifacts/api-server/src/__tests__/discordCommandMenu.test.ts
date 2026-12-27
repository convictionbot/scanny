import { ApplicationCommandType, Routes, type REST } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SLASH_COMMANDS } from "../services/discordBot";
import { syncDiscordCommandMenu } from "../services/discordCommandMenu";

vi.mock("@workspace/db", () => ({ db: {} }));

const application = "123456789";
const route = Routes.applicationCommands(application);
const commands = SLASH_COMMANDS.map(command => command.toJSON());
const names = commands.map(command => command.name);

function provider() {
  return {
    put: vi.fn<REST["put"]>().mockResolvedValue(commands),
    get: vi.fn<REST["get"]>().mockResolvedValue([...commands].reverse()),
  };
}

describe("Discord global slash command menu", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("publishes the full global list and verifies names independently of readback order", async () => {
    const rest = provider();
    expect(await syncDiscordCommandMenu(rest, application, commands)).toEqual({ verified: names, missing: [] });
    expect(names).toEqual(expect.arrayContaining([
      "display", "scan", "pnl", "status", "callstatus", "wallet", "treasury", "help", "commands", "ticketpanel",
    ]));
    expect(names).not.toContain("ticket");
    expect(rest.put).toHaveBeenCalledExactlyOnceWith(route, { body: commands });
    expect(rest.get).toHaveBeenCalledExactlyOnceWith(route);
  });

  it("publishes changed descriptions and new commands even when Discord has matching names", async () => {
    const rest = provider();
    const changed = commands.map(command => ({ ...command, description: "Updated description" }));
    changed.push({ ...changed[0]!, name: "another" });
    rest.get.mockResolvedValue(changed.map(({ name }) => ({ name })));
    expect((await syncDiscordCommandMenu(rest, application, changed)).verified).toEqual([...names, "another"]);
    expect(rest.put).toHaveBeenCalledExactlyOnceWith(route, { body: changed });
  });

  it("rechecks a stale read without another write", async () => {
    const rest = provider();
    rest.get.mockResolvedValueOnce([]);
    const result = syncDiscordCommandMenu(rest, application, commands);
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ verified: names, missing: [] });
    expect(rest.get).toHaveBeenCalledTimes(2);
    expect(rest.put).toHaveBeenCalledTimes(1);
  });

  it("reports missing slash commands despite a successful PUT and a same-name context menu", async () => {
    const rest = provider();
    rest.get.mockResolvedValue([...commands.filter(c => c.name !== "help"), { name: "help", type: ApplicationCommandType.User }]);
    const result = syncDiscordCommandMenu(rest, application, commands);
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ verified: names.filter(name => name !== "help"), missing: ["help"] });
    expect(rest.get).toHaveBeenCalledTimes(2);
    expect(rest.put).toHaveBeenCalledTimes(1);
  });

  it("retries transient write and read failures independently", async () => {
    const rest = provider();
    rest.put.mockRejectedValueOnce({ status: 503 });
    rest.get.mockRejectedValueOnce({ code: "ECONNRESET" });
    const result = syncDiscordCommandMenu(rest, application, commands);
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ verified: names, missing: [] });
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

  it("refuses an empty bulk overwrite", async () => {
    const rest = provider();
    await expect(syncDiscordCommandMenu(rest, application, [])).rejects.toThrow("nonempty");
    expect(rest.put).not.toHaveBeenCalled();
  });
});
