import { ApplicationIntegrationType, InteractionContextType, PermissionFlagsBits } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { SLASH_COMMANDS } from "../services/discordBot";
import { TICKET_COMMAND } from "../services/supportTickets";

vi.mock("@workspace/db", () => ({ db: {} }));

const commands = SLASH_COMMANDS.map(command => command.toJSON());
const { Guild, BotDM } = InteractionContextType;
const { GuildInstall } = ApplicationIntegrationType;

describe("Discord server command registration", () => {
  it("offers the ten standard commands in servers and bot DMs without additional member permissions", () => {
    const standard = commands.filter(command => command.name !== "ticketpanel");
    expect(standard.map(command => command.name).sort()).toEqual([
      "callstatus", "commands", "conditions", "display", "help", "pnl", "scan", "status", "treasury", "wallet",
    ]);
    for (const command of standard) {
      expect(command.integration_types, command.name).toContain(GuildInstall);
      expect(new Set(command.contexts), command.name).toEqual(new Set([Guild, BotDM]));
      expect(command.default_member_permissions ?? null, command.name).toBeNull();
    }
  });

  it("limits the panel to server managers and keeps /ticket out of global registration", () => {
    expect(commands.filter(command => command.name === "ticketpanel")).toEqual([
      expect.objectContaining({
        integration_types: [GuildInstall],
        contexts: [Guild],
        default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
      }),
    ]);
    expect(TICKET_COMMAND.toJSON()).toMatchObject({ name: "ticket", contexts: [Guild] });
    expect(commands.some(command => command.name === "ticket")).toBe(false);
  });
});
