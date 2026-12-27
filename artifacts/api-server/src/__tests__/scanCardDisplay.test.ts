import { MessageFlags, MessageFlagsBitField } from "discord.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FIELDS, SCAN_FIELDS } from "../../../../shared/scanDisplay.mjs";
import {
  SLASH_COMMANDS,
  executeDiscordCommand,
  previewLiveScan,
  startDiscordBotIfConfigured,
} from "../services/discordBot";
import { handleTelegramCallbackQuery } from "../services/telegramBot";
import { buildScanCardContainer, withThesesOnContainer } from "../services/scanCard";
import { buildCanonicalScanCard, renderScanCardDiscordEmbed } from "../services/scanCardModel";
import { scanSolanaTokenLive, type LiveTokenAnalytics } from "../services/solanaScanner";

// Exercise the bot's actual event listeners and SDK component builders offline.
const { listeners, query, eligibility, privateSignal, monetized } = vi.hoisted(() => ({
  eligibility: vi.fn(async () => ({ caller: { certificationStatus: "certified" } })),
  privateSignal: vi.fn(),
  monetized: vi.fn(),
  listeners: new Map<string, (event: unknown) => Promise<void>>(),
  query: vi.fn<(sql: string, params: unknown[]) => Promise<{ rows: unknown[][] }>>(),
}));
vi.mock("discord.js", async (load) => ({
  ...await load<typeof import("discord.js")>(),
  Client: class {
    user = { id: "222" };
    on(event: string, handler: (event: unknown) => Promise<void>) {
      listeners.set(event, handler);
    }
    once() {}
    async login() {}
  },
}));
vi.mock("@workspace/db", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  const db = drizzle(query);
  // pg-proxy does not provide a transaction adapter.
  return { db: Object.assign(db, { transaction: (work: (tx: typeof db) => unknown) => work(db) }) };
});
vi.mock("../services/solanaScanner", async (load) => ({
  ...await load<typeof import("../services/solanaScanner")>(),
  scanSolanaTokenLive: vi.fn(),
}));
vi.mock("../services/callerGroupService", () => ({
  getOrCreateCallerGroupProfile: async () => ({ id: 1, callerId: 1 }),
}));
vi.mock("../services/certificationEngine", async (load) => ({
  ...await load<typeof import("../services/certificationEngine")>(),
  syncCallerEligibility: eligibility,
}));

vi.mock("../services/callSubmission", () => ({
  createCallPreview: async (input: { scan: LiveTokenAnalytics }) => ({ ...input, id: 99 }),
  submitCall: privateSignal,
  getPreviewFeature: async () => "scan",
  checkCallPreview: async () => ({ status: "forbidden" }),
}));
vi.mock("../services/monetizationWebhook", () => ({ postMonetizedCallWebhook: monetized }));

const scan: LiveTokenAnalytics = {
  mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  name: "Bonk", symbol: "BONK", pairAddress: null, dexId: null,
  priceUsd: 0.000824, marketCapUsd: 824_000, fdvUsd: 900_000, liquidityUsd: 92_400,
  volume5mUsd: 1000, volume1hUsd: 2000, volume6hUsd: 3000, volume24hUsd: 4000,
  priceChange5m: 1, priceChange1h: 2, priceChange6h: 3, priceChange24h: 4,
  buys5m: 10, sells5m: 8, buys24h: 100, sells24h: 80, top10HolderPct: 25,
  solanaTrackerMetrics: {
    pumpCurvePct: 40, holderCount: 1200, topHolderPercentages: [5, 4],
    averageTopHolderAgeWeeks: 4, devPercentage: 1,
    snipers: { count: 3, percentage: 2 }, insiders: { count: 0, percentage: 0 },
    bundlers: { count: 3, percentage: 2, initialPercentage: 5 },
    freshWallets: { count: 5, percentage: 1, initialPercentage: 2 },
    sniperAddresses: [{ address: null, initiallyAcquiredPct: 0.1, currentHoldingPct: 0 }],
    earlyBuyers: 62, earlyRetention: 0, earlyHoldingPct: 0, webacyRisk: 14.14213562373095,
  },
  analyticsWarning: "Partial snapshot", riskLevel: "high", riskScore: 73, riskFlags: [],
  totalEffectiveFeePct: 1, deployerAddress: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", isPumpFun: true,
  mintAuthorityRevoked: true, freezeAuthorityRevoked: true, lpBurnedPct: 100,
  pairCreatedAt: null, imageUrl: null, dataSources: ["webacy"], fetchedAt: new Date().toISOString(),
  links: {
    chart: "https://example.com/chart", photon: "https://example.com/photon",
    solscan: "https://example.com/scan", rugcheck: "https://example.com/rug",
    birdeye: "https://example.com/bird", pumpfun: "https://example.com/pump",
  },
};
const user = { id: "111", username: "alice", displayName: "Alice", displayAvatarURL: () => null };
const bot = { id: "222" };
const guildId = "333";
const saved = new Map<string, string[]>();
const interact = (event: unknown) => listeners.get("interactionCreate")!(event);

function interaction(kind: "slash" | "select" | "button") {
  return {
    authorizingIntegrationOwners: { guildId, userId: null },
    id: "3339", user, guildId, channelId: "444", applicationId: bot.id, client: { application: bot, user: bot },
    message: {
      author: bot, applicationId: bot.id, interactionMetadata: { user }, components: [],
      flags: new MessageFlagsBitField(MessageFlags.Ephemeral),
    },
    isChatInputCommand: () => kind === "slash",
    isButton: () => kind === "button",
    isStringSelectMenu: () => kind === "select",
    commandName: "display", options: { getString: () => null },
    customId: kind === "select" ? "display:fields:111" : "display:reset:111",
    values: ["price"],
    deferReply: vi.fn(), deferUpdate: vi.fn(), reply: vi.fn(),
    followUp: vi.fn().mockResolvedValue({ id: "555" }),
    editReply: vi.fn().mockResolvedValue({ id: "555" }),
  };
}

beforeAll(async () => {
  vi.stubEnv("DISCORD_BOT_TOKEN", "offline-test");
  vi.stubEnv("PRIVATE_TRADER_WEBHOOK_URL", "https://trader.invalid");
  await startDiscordBotIfConfigured();
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  saved.clear();
  for (const effect of [eligibility, privateSignal, monetized]) effect.mockClear();
  vi.mocked(scanSolanaTokenLive).mockReset().mockResolvedValue(scan);
  query.mockReset().mockImplementation(async (sql, params) => {
    if (sql.includes('"scan_display_preferences"')) {
      const scope = String(params[0]);
      if (sql.startsWith("select")) return { rows: saved.has(scope) ? [[saved.get(scope)]] : [] };
      if (sql.startsWith("insert")) saved.set(scope, JSON.parse(String(params[1])));
      if (sql.startsWith("delete")) saved.delete(scope);
      return { rows: [] };
    }
    return { rows: sql.startsWith("insert") ? [[1]] : [] };
  });
});

describe("canonical scan display", () => {
  it("keeps every available row aligned with the shared catalog in canonical order", () => {
    const ids = SCAN_FIELDS.map(({ id }) => id);
    const card = buildCanonicalScanCard(scan, undefined, undefined, [...ids].reverse());
    for (const section of card.sections) {
      expect(section.fieldIds).toHaveLength(section.lines.length);
      expect(section.fieldIds).toEqual([
        ...(section.name === "Risk" ? ["risk"] : []),
        ...SCAN_FIELDS.filter((field) => field.group === section.name).map((field) => field.id),
      ]);
    }
    const text = renderScanCardDiscordEmbed(card).fields.map((field) => field.value).join("\n");
    expect(text).toContain("0 of 62 holding · 0% of supply");
    expect(text).toContain("14.1 / 100");
    expect(text).toContain("Price: **$0.000824**");
    expect(text).toContain("Market cap: **$824.0K**");
    expect(text).toContain("Liquidity: **$92.4K**");
    expect(scan.solanaTrackerMetrics?.webacyRisk).toBe(14.14213562373095);
  });

  it("does not display placeholder zeros from missing market data", () => {
    const card = buildCanonicalScanCard(
      { ...scan, priceUsd: 0, liquidityUsd: 0, marketCapUsd: 0 }, undefined, undefined,
      ["price", "marketCap", "liquidity"],
    );
    expect(card.sections.map(section => section.fieldIds)).toEqual([["risk"]]);
  });

  it("keeps all essentials when no fields are selected or available", () => {
    const context = { firstCallPerformance: {
      username: "alice", entryMarketCapUsd: 500_000, callAge: "1h",
      currentMultiplier: 1.5, peakMultiplier: 2,
    } };
    const card = buildCanonicalScanCard(scan, context, undefined, []);
    const unavailable = buildCanonicalScanCard(
      { ...scan, solanaTrackerMetrics: null }, context, undefined,
      ["curve", "holders", "webacyRisk", "earlyBuyers"],
    );
    expect(unavailable).toEqual(card);
    expect(card.sections.map((section) => section.fieldIds)).toEqual([["risk"]]);
    const embed = renderScanCardDiscordEmbed(card);
    expect(embed.description).toContain(scan.mint);
    expect(embed.description).toContain(scan.analyticsWarning);
    expect(embed.fields[0]?.value).toContain("HIGH · Score 73");
    expect(embed.footerText).toContain("@alice");
    const container = buildScanCardContainer({ payload: embed, scan, callId: 42 }).toJSON();
    const updated = withThesesOnContainer(container, [
      { name: "📝 Thesis · Alice", value: "Updated notes" },
    ]).toJSON();
    const content = JSON.stringify(updated);
    expect(content).toContain("Updated notes");
    expect(content).toContain("call:thesis:42");
    expect(content).not.toContain("FDV:");
  });
});

describe("Discord command discovery", () => {
  it.each([null, "999"])("refuses server data access without this server's install (%s)", async installedGuild => {
    const slash = interaction("slash");
    await interact({
      ...slash, commandName: "scan", options: { getString: () => scan.mint },
      authorizingIntegrationOwners: { guildId: installedGuild, userId: user.id },
    });
    expect(slash.reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    expect(scanSolanaTokenLive).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(privateSignal).not.toHaveBeenCalled();
  });

  it("still opens a personal bot DM with no server install", async () => {
    const slash = interaction("slash");
    await interact({ ...slash, guildId: null, authorizingIntegrationOwners: { guildId: null, userId: user.id } });
    expect(slash.editReply.mock.calls[0]?.[0].content).toContain("Your DM scan cards");
  });

  it.each([
    ["<@222> help", false], ["<@!222> commands", false], ["<@222>", false],
    ["help", true], ["/commands", true], ["!help", true],
  ])("lists commands without embeds or side effects for %s", async (content, dm) => {
    const reply = vi.fn();
    await listeners.get("messageCreate")!({ author: user, content, channel: { isDMBased: () => dm }, reply });
    expect(reply).toHaveBeenCalledOnce();
    const response = reply.mock.calls[0]![0];
    expect(response.allowedMentions).toEqual({ parse: [], repliedUser: false });
    expect(response.content).toContain("/scan");
    expect(response.content).toContain("/commands");
    expect(response.content.length).toBeLessThanOrEqual(2000);
    expect(query).not.toHaveBeenCalled();
    expect(scanSolanaTokenLive).not.toHaveBeenCalled();
  });

  it.each(["help", "<@999> help", "<@222> hello", "we need help"])("ignores unrelated guild text %s", async content => {
    const reply = vi.fn();
    await listeners.get("messageCreate")!({ author: user, content, channel: { isDMBased: () => false }, reply });
    expect(reply).not.toHaveBeenCalled();
  });
});

describe("Discord scan audiences", () => {
  it.each([guildId, null])("applies audience preferences to pasted mints in %s", async (guild) => {
    saved.set("discord:111", ["price"]);
    saved.set("guild:333", ["liquidity"]);
    const reply = vi.fn().mockResolvedValue({ id: "555" });
    await listeners.get("messageCreate")!({
      id: "789", author: user, content: scan.mint, guildId: guild, channelId: "444",
      channel: { isDMBased: () => !guild }, reply,
    });
    expect(scanSolanaTokenLive).toHaveBeenCalledWith(scan.mint, { includeWebacyDetails: true });
    const json = JSON.stringify(reply.mock.calls[0]?.[0].components);
    expect(json).toContain(guild ? "Liquidity:" : "Price:");
    expect(json).not.toContain(guild ? "Price:" : "Liquidity:");
    expect(json).toContain("HIGH · Score 73");
    expect(json).toContain("scan:refresh:");
    expect(json).toContain("scan:submit:99");
    expect(json).toContain("Preview only");
    expect(query.mock.calls.some(([sql]) => sql.startsWith("insert"))).toBe(false);
    expect(privateSignal).not.toHaveBeenCalled();
  });

  it("re-reads settings for slash scans and refresh, preserving private replies", async () => {
    saved.set("guild:333", ["fdv"]);
    saved.set("discord:111", ["price"]);
    const slash = interaction("slash");
    await interact({ ...slash, commandName: "scan", options: { getString: () => scan.mint } });
    expect(JSON.stringify(slash.editReply.mock.calls)).toContain("FDV:");
    saved.set("guild:333", ["marketCap"]);
    for (const privateReply of [false, true]) {
      const refresh = interaction("button");
      refresh.customId = `scan:refresh:${scan.mint}`;
      if (!privateReply) refresh.message.flags = new MessageFlagsBitField();
      await interact(refresh);
      expect(refresh.followUp).not.toHaveBeenCalled();
      const card = refresh.editReply.mock.calls[0]?.[0];
      expect(JSON.stringify(card.components)).toContain(privateReply ? "Price:" : "Market cap:");
      // Editing the original message leaves its existing visibility unchanged.
      expect(card.flags).toBe(MessageFlags.IsComponentsV2);
    }
  });

  it("refreshes the same Discord card twice without crediting the viewer or publishing a call", async () => {
    const slash = interaction("slash");
    await interact({ ...slash, commandName: "scan", options: { getString: () => scan.mint } });
    expect(query.mock.calls.filter(([sql]) => sql.startsWith('insert into "calls"'))).toHaveLength(0);
    let components = slash.editReply.mock.calls[0]![0].components;
    const controls = (card: typeof components) => card[0].toJSON().components.filter((row: {type: number}) => row.type === 1);
    const original = controls(components);
    expect(JSON.stringify(original)).toContain("scan:submit:99");
    for (const effect of [eligibility, privateSignal, monetized]) expect(effect).not.toHaveBeenCalled();

    const defaultQuery = query.getMockImplementation()!;
    const scannedAt = scan.fetchedAt.slice(0, -1); // PostgreSQL timestamp without time zone
    query.mockClear().mockImplementation(async (sql, params) => {
      if (sql.startsWith('select "fdv_usd", "scanned_at"')) return { rows: [[900000, scannedAt]] };
      if (sql.includes("_botAttribution")) return { rows: [[824000, scannedAt, user.id, user.username, null]] };
      return defaultQuery(sql, params);
    });
    saved.set("guild:333", ["price"]);
    for (const priceUsd of [0.001, 0.002]) {
      vi.mocked(scanSolanaTokenLive).mockResolvedValueOnce({ ...scan, priceUsd });
      const refresh = interaction("button");
      await interact({ ...refresh, customId: `scan:refresh:${scan.mint}`,
        user: { ...user, id: "888", username: "viewer", displayName: "Viewer" },
        message: { ...refresh.message, flags: new MessageFlagsBitField(), id: "555", components },
      });
      expect(refresh.deferUpdate).toHaveBeenCalledOnce();
      expect(refresh.followUp).not.toHaveBeenCalled();
      expect(refresh.editReply).toHaveBeenCalledOnce();
      components = refresh.editReply.mock.calls[0]![0].components;
      expect(controls(components)).toEqual(original);
      expect(JSON.stringify(components)).toContain(`Price: **$${priceUsd}`);
      expect(JSON.stringify(components)).toContain("@alice");
      expect(JSON.stringify(components)).not.toContain("@viewer");
    }
    const writes = query.mock.calls.filter(([sql]) => /^(insert|update|delete)/i.test(sql));
    expect(writes).toHaveLength(2);
    for (const [sql, params] of writes) {
      expect(sql).toContain('insert into "token_scans"');
      expect(params).toContainEqual(expect.stringContaining('"observation":"refresh"'));
      expect(params).not.toContain("888");
      expect(JSON.stringify(params)).not.toContain("viewer");
      expect(JSON.stringify(params)).not.toContain("entryCallId");
    }
    for (const effect of [eligibility, privateSignal, monetized]) expect(effect).not.toHaveBeenCalled();
  });

  it("uses the authenticated button sender and preserves the original card on rejection", async () => {
    const click = interaction("button");
    privateSignal.mockResolvedValueOnce({ status: "forbidden" });
    await interact({ ...click, customId: "scan:submit:99", message: { ...click.message, id: "555" } });
    expect(privateSignal).toHaveBeenCalledWith(expect.objectContaining({
      previewId: 99, senderId: user.id, guildId, channelId: "444", messageId: "555",
    }));
    expect(click.followUp).toHaveBeenCalledWith(expect.objectContaining({
      flags: MessageFlags.Ephemeral, content: expect.stringContaining("original sender"),
    }));
    expect(click.editReply).not.toHaveBeenCalled();
    expect(eligibility).not.toHaveBeenCalled();
    expect(monetized).not.toHaveBeenCalled();
  });

  it("replaces Submit with a confirmed entry and publishes only once on replay", async () => {
    privateSignal.mockResolvedValueOnce({
      status: "submitted", scan, caller: { id: 1 }, call: { id: 17, channelId: "444", isFirstCall: true },
    }).mockResolvedValueOnce({ status: "duplicate", callId: 17 });
    const click = interaction("button");
    const event = { ...click, customId: "scan:submit:99", message: { ...click.message, id: "555" } };
    await interact(event);
    await interact(event);
    expect(eligibility).toHaveBeenCalledOnce();
    expect(monetized).toHaveBeenCalledOnce();
    expect(click.editReply).toHaveBeenCalledOnce();
    const updated = JSON.stringify(click.editReply.mock.calls);
    expect(updated).toContain("call:thesis:17");
    expect(updated).not.toContain("scan:submit:");
    expect(JSON.stringify(click.followUp.mock.calls)).toContain("already been submitted");
  });

  it.each(["Discord", "Telegram"])("restores the saved entry after a failed %s card edit", async platform => {
    const call = { id: 17, channelId: "444", isFirstCall: true };
    privateSignal.mockResolvedValueOnce({ status: "submitted", scan, caller: { id: 1 }, call })
      .mockResolvedValueOnce({ status: "duplicate", callId: call.id, call, scan });
    const edits: unknown[] = [];
    if (platform === "Discord") {
      const click = interaction("button");
      click.editReply.mockRejectedValueOnce(new Error("Edit failed"));
      const event = { ...click, customId: "scan:submit:99", message: { ...click.message, id: "555" } };
      await interact(event);
      await interact(event);
      edits.push(...click.editReply.mock.calls.map(([card]) => card));
    } else {
      vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
        if (url.endsWith("/editMessageText")) {
          edits.push(JSON.parse(String(options.body)));
          if (edits.length === 1) return Response.json({ ok: false }, { status: 500 });
        }
        return Response.json({ ok: true, result: true });
      });
      const click = (id: string) => handleTelegramCallbackQuery("offline", {
        id, data: "submit:99", from: { id: 111, first_name: "Viewer" },
        message: { message_id: 555, chat: { id: -44, type: "group" } },
      });
      try {
        await expect(click("first")).rejects.toThrow("editMessageText");
        await click("retry");
      } finally {
        vi.unstubAllGlobals();
      }
    }
    expect(edits).toHaveLength(2);
    const restored = JSON.stringify(edits[1]);
    expect(restored).toContain(platform === "Discord" ? "call:thesis:17" : "thesis:c:17");
    expect(restored).toContain("Call submitted");
    expect(restored).toContain("900.0K");
    expect(restored).not.toMatch(/Preview only|submit:99/);
    expect(eligibility).toHaveBeenCalledOnce();
    expect(monetized).toHaveBeenCalledOnce();
    expect(scanSolanaTokenLive).not.toHaveBeenCalled();
  });

  it("leaves Telegram on defaults without reading Discord preferences", async () => {
    const result = await previewLiveScan({
      mint: scan.mint, ctx: { discordUserId: "telegram:111", username: "alice", guildId: "telegram:333" },
    });
    expect(result.scanCard).toEqual(buildCanonicalScanCard(scan, undefined, undefined, DEFAULT_FIELDS));
    expect(query.mock.calls.some(([sql]) => sql.includes("scan_display_preferences"))).toBe(false);
  });
});

describe("personal Discord /display", () => {
  it("applies edits in a DM to the next DM scan, then returns to defaults", async () => {
    const open = interaction("slash");
    await interact({ ...open, guildId: null });
    expect(open.editReply.mock.calls[0]?.[0].content).toContain("Your DM scan cards");
    const dm = { ...open.message, flags: new MessageFlagsBitField() };
    const scanInDm = async () => {
      const slash = interaction("slash");
      await interact({
        ...slash, guildId: null, commandName: "scan", options: { getString: () => scan.mint },
      });
      return JSON.stringify(slash.editReply.mock.calls[0]?.[0].components);
    };
    await interact({ ...interaction("select"), guildId: null, message: dm });
    const filtered = await scanInDm();
    expect(filtered).toContain("Price: **$0.000824**");
    expect(filtered).not.toContain("FDV:");
    await interact({ ...interaction("button"), guildId: null, message: dm });
    const restored = await scanInDm();
    expect(restored).toContain("FDV:");
    expect(restored).not.toContain("Price:");
    expect(scanSolanaTokenLive).toHaveBeenCalledTimes(2);
  });

  it("opens privately and persists selection, clear and reset without a scan or guild write", async () => {
    expect(SLASH_COMMANDS.map((command) => command.toJSON().name)).toContain("display");
    saved.set("guild:333", ["liquidity"]);
    const slash = interaction("slash");
    await interact(slash);
    expect(slash.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const menu = slash.editReply.mock.calls[0]?.[0].components[0].toJSON().components[0];
    expect(menu).toMatchObject({ custom_id: "display:fields:111", min_values: 0, max_values: 21 });
    expect(menu.options).toHaveLength(SCAN_FIELDS.length);
    expect(menu.options.filter((item: { default: boolean }) => item.default)
      .map((item: { value: string }) => item.value)).toEqual(DEFAULT_FIELDS);
    await interact(interaction("select"));
    expect(saved.get("discord:111")).toEqual(["price"]);
    await interact({ ...interaction("select"), values: [] });
    expect(saved.get("discord:111")).toEqual([]);
    await interact(interaction("button"));
    expect([...saved]).toEqual([["guild:333", ["liquidity"]]]);
    expect(scanSolanaTokenLive).not.toHaveBeenCalled();
  });

  it("rejects mismatched owner, app, author, visibility, scope and fields before any DB access", async () => {
    const select = interaction("select");
    for (const overrides of [
      { user: { ...user, id: "999" } },
      { applicationId: "999" },
      { message: { ...select.message, applicationId: "999" } },
      { message: { ...select.message, author: { id: "999" } } },
      { message: { ...select.message, interactionMetadata: null } },
      { message: { ...select.message, flags: new MessageFlagsBitField() } },
      { customId: "display:fields:333" },
      { values: ["unknown"] },
      { values: ["price", "price"] },
    ]) {
      const reply = vi.fn();
      await interact({ ...select, ...overrides, reply });
      expect(reply).toHaveBeenCalledWith(expect.objectContaining({ flags: MessageFlags.Ephemeral }));
    }
    expect(query).not.toHaveBeenCalled();
    expect(scanSolanaTokenLive).not.toHaveBeenCalled();
  });

  it("shows errors privately when settings cannot be read or written", async () => {
    const slash = interaction("slash");
    query.mockRejectedValueOnce(new Error("unavailable"));
    await interact({ ...slash, guildId: null });
    expect(slash.editReply.mock.calls[0]?.[0].content).toContain("Could not load");
    const select = interaction("select");
    query.mockRejectedValueOnce(new Error("unavailable"));
    await interact(select);
    expect(select.followUp.mock.calls[0]?.[0].flags).toBe(MessageFlags.Ephemeral);
    expect(saved.size).toBe(0);
  });
});

describe("Discord server /display", () => {
  const guild = { id: guildId, ownerId: user.id };
  const command = { getString: () => "server" };
  const fetch = vi.fn().mockResolvedValue(guild);
  const client = { application: bot, user: bot, guilds: { fetch } };
  const owned = { guild, client };
  it("lets the verified owner set and reset shared cards only for this server", async () => {
    saved.set("discord:111", ["liquidity"]);
    const open = { ...interaction("slash"), ...owned, options: command };
    await interact(open);
    expect(open.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    const components = open.editReply.mock.calls[0]?.[0].components;
    const selectId = components[0].toJSON().components[0].custom_id;
    const resetId = components[1].toJSON().components[0].custom_id;
    await interact({ ...interaction("select"), ...owned, customId: selectId });
    expect(saved.get("guild:333")).toEqual(["price"]);
    await interact({ ...interaction("button"), ...owned, customId: resetId });
    expect([...saved]).toEqual([["discord:111", ["liquidity"]]]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch).toHaveBeenCalledWith({ guild: guildId, force: true, withCounts: false });
  });

  it("denies members, DMs, ownership transfers and mismatched servers", async () => {
    const open = { ...interaction("slash"), ...owned, options: command };
    await interact({ ...open, guildId: null });
    await interact({ ...open, user: { id: "999" } });
    const change = { ...interaction("select"), ...owned, customId: "display:fields:111:guild:333" };
    await interact({ ...change, guildId: "888" });
    await interact({ ...change, guildId: null });
    fetch.mockResolvedValueOnce({ ...guild, ownerId: "999" });
    await interact(change);
    expect(change.editReply).toHaveBeenCalledWith(expect.objectContaining({ components: [] }));
    fetch.mockRejectedValueOnce(new Error("Discord unavailable"));
    await interact(change);
    expect(query).not.toHaveBeenCalled();
    expect(saved.size).toBe(0);
  });
});

describe("PnL display and official call window", () => {
  it.each([
    { scanMs: -60_000, chartMs: -30_000 },
    { scanMs: 0, chartMs: 0 },
    { scanMs: -60_000, chartMs: 60_000 },
    { scanMs: 1, chartMs: 1 },
    { scanMs: 60_000, chartMs: 60_000 },
  ])("scan $scanMs ms and chart $chartMs ms relative to expiry", async ({ scanMs, chartMs }) => {
    const calledAt = "2026-01-01 00:00:00.000";
    const expiry = Date.parse("2026-01-02T00:00:00Z");
    const high = 1_700_000;
    const endTimeSec = Math.floor((expiry + chartMs) / 1000);
    const profile = vi.spyOn(await import("../services/certificationEngine"), "syncCallerEligibility");
    const chart = vi.spyOn(await import("../services/marketChart"), "getPnlMarketCapCandles").mockResolvedValue({
      startTimeSec: expiry / 1000 - 86400, endTimeSec,
      candles: [{ timeSec: endTimeSec, high, low: 500_000, open: 600_000, close: 700_000 }],
    });
    const image = vi.spyOn(await import("../services/pnlCard"), "generatePnlCardImage")
      .mockRejectedValue(new Error("offline test"));
    vi.mocked(scanSolanaTokenLive).mockResolvedValue({
      ...scan, fetchedAt: new Date(expiry + scanMs).toISOString(),
    });
    query.mockImplementation(async sql => {
      if (sql.includes('from "calls"')) return { rows: [[
        1, 1, scan.mint, 0.001, 1_000_000, 0.001, false, 1, 1_000_000, calledAt,
        guildId, "alice", "Alice", user.id, "https://example.com/avatar.png",
      ]] };
      if (sql.includes('from "callers"')) return { rows: [[1]] };
      return { rows: sql.startsWith("insert") ? [[1]] : [] };
    });
    try {
      vi.setSystemTime(expiry + chartMs);
      profile.mockClear();
      const result = await executeDiscordCommand("/pnl " + scan.mint, {
        guildId, discordUserId: user.id, username: user.username, displayName: user.displayName,
      });
      expect(result.data?.peakMarketCapUsd).toBe(high); // display remains lifetime
      const updates = query.mock.calls.filter(([sql]) => sql.startsWith('update "calls"'));
      expect(updates).toHaveLength(0);
      expect(profile).not.toHaveBeenCalled();
      expect(query.mock.calls.some(([sql]) => sql.startsWith('insert into "token_scans"'))).toBe(true);
    } finally {
      vi.useRealTimers();
      profile.mockRestore();
      chart.mockRestore();
      image.mockRestore();
    }
  });
});

// These rendering and accounting fixtures supply a new quote per invocation.
// Exercise the real ingress policy and shared reads in scannyAccess.postgres.test.
vi.mock("../services/scannyAccess", async load => ({
  ...await load<typeof import("../services/scannyAccess")>(), admit: vi.fn(),
  withProviderBudget: (_scope: unknown, _lane: string, load: () => Promise<unknown>) => load(),
}));
vi.mock("../services/scanReadCache", () => ({
  sharedRead: (_key: string, load: () => Promise<unknown>) => load(),
}));
