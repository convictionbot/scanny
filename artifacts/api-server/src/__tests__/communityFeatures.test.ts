import { executeDiscordCommand, refreshLiveScanCard } from "../services/discordBot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockedDb = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("@workspace/db", () => ({ db: mockedDb }));

import {
  getCommunityFeatures,
  isCommunityFeatureEnabled,
  normalizeCommunityFeatures,
} from "../services/communityDashboard";

function mockFeatureRow(features: unknown) {
  const limit = vi.fn().mockResolvedValue(features === undefined ? [] : [{ features }]);
  const where = vi.fn().mockReturnValue({ limit });
  const from = vi.fn().mockReturnValue({ where });
  mockedDb.select.mockReturnValue({ from });
}

describe("community feature settings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("gates explicit and pasted scans independently, including card actions and both status commands", async () => {
    const ctx = { guildId: "guild", discordUserId: "caller", username: "caller" };
    const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    mockFeatureRow({ scan: false, autoScan: false, pnl: false, callerStatus: false });
    for (const command of ["/scan " + mint, "!dp " + mint, mint, "/pnl " + mint, "/status", "/callstatus"]) {
      expect((await executeDiscordCommand(command, ctx)).content).toContain("disabled");
    }
    await expect(refreshLiveScanCard(mint, ctx)).rejects.toThrow(/disabled/);
    mockFeatureRow({ scan: true, autoScan: false });
    expect((await executeDiscordCommand("/scan", ctx)).content).toContain("Usage:");
    expect((await executeDiscordCommand(mint, ctx)).content).toContain("disabled");
  });

  it("keeps omitted and unconfigured features enabled", () => {
    expect(normalizeCommunityFeatures({ scan: false })).toEqual({
      scan: false,
      autoScan: true,
      pnl: true,
      callerStatus: true,
    });
    expect(normalizeCommunityFeatures(null).autoScan).toBe(true);
  });

  it("does not apply community settings to Discord or Telegram private messages", async () => {
    expect(await isCommunityFeatureEnabled("discord-dm:1234", "scan")).toBe(true);
    expect(await isCommunityFeatureEnabled("telegram-private:1234", "scan")).toBe(true);
    expect(mockedDb.select).not.toHaveBeenCalled();
  });

  it("reads stored overrides and gates only the selected feature", async () => {
    mockFeatureRow({ scan: true, autoScan: false, pnl: true, callerStatus: false });
    expect(await getCommunityFeatures("telegram", "telegram:-100123")).toEqual({
      scan: true,
      autoScan: false,
      pnl: true,
      callerStatus: false,
    });
    mockFeatureRow({ scan: true, autoScan: false, pnl: true, callerStatus: false });
    expect(await isCommunityFeatureEnabled("telegram:-100123", "autoScan")).toBe(false);
  });

  it("uses enabled defaults for new communities and fails open during unprovisioned rollout", async () => {
    mockFeatureRow(undefined);
    expect(await isCommunityFeatureEnabled("guild-1", "scan")).toBe(true);
    mockedDb.select.mockImplementationOnce(() => { throw Object.assign(new Error("missing table"), { code: "42P01" }); });
    expect(await isCommunityFeatureEnabled("guild-1", "pnl")).toBe(true);
    mockedDb.select.mockImplementationOnce(() => { throw new Error("database unavailable"); });
    expect(await isCommunityFeatureEnabled("guild-1", "pnl")).toBe(false);
  });
});
