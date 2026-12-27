import { admit, withProviderBudget, AccessError, scannyAccess, restricted } from "./scannyAccess";
import { sharedRead } from "./scanReadCache";
import { discordHelpMessage, readDiscordCommandMenu, syncDiscordCommandMenu } from "./discordCommandMenu";
import { createDiscordGuildCommandQueue, syncDiscordGuildCommandMenu } from "./discordGuildCommandMenu";
import { invalidEntry } from "./entryReview";
import {
  ActionRowBuilder,
  ApplicationIntegrationType,
  InteractionContextType,
  ButtonBuilder,
  ButtonStyle,
  Client,
  ComponentType,
  Partials,
  GatewayIntentBits,
  EmbedBuilder,
  escapeMarkdown,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  MessageFlags,
  REST,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { SCAN_FIELDS, isScanFieldList } from "../../../../shared/scanDisplay.mjs";
import { db } from "@workspace/db";
import { isCommunityFeatureEnabled, type CommunityFeature } from "./communityDashboard";
import { createDiscordFeedGateway, isPublicFeedSourceChannel } from "./discordMonetizedFeedGateway";
import { CALLFEED_COMMAND, handleCallFeedCommand } from "./discordCallFeedCommand";
import { enqueueMonetizedFeed, getFeedSettings, saveFeedSettings, monetizedFeedEnabled } from "./monetizedFeed";
import { postMonetizedCallWebhook } from "./monetizationWebhook";
import { checkCallPreview, createCallPreview, getPreviewFeature, submitCall } from "./callSubmission";
import { createCardShareRedirectUrl } from "./cardShareLinks";
import {
  callerGroupProfilesTable,
  callersTable,
  callsTable,
  tokenScansTable,
} from "@workspace/db/schema";
import { and, asc, desc, eq, gte, lte, sql } from "drizzle-orm";
import {
  getOrCreateCallerGroupProfile,
  type GroupCaller,
} from "./callerGroupService";
import {
  extractSolanaAddresses,
  formatCompactUsd,
  formatPct,
  isValidSolanaAddress,
  scanSolanaTokenLive,
  type LiveTokenAnalytics,
  type ScannerEmbedPayload,
} from "./solanaScanner";
import { syncCallerEligibility, scoredCallFields } from "./certificationEngine";
import {
  TICKET_COMMAND_NAME,
  TICKET_PANEL_COMMAND,
  TICKET_PANEL_COMMAND_NAME,
  handleSupportTicketButton,
  handleTicketCommand,
  handleTicketPanelCommand,
  isSupportTicketChannel,
  syncTicketCommands,
} from "./supportTickets";
import { LIVE_ATH_REFRESH_WINDOW_MS } from "./callOutcomeTracker";
import { loadRewardStanding } from "./rewardStanding";
import {
  CALL_STATUS_RECENT_LIMIT,
  buildCallStatusEmbed,
  summarizeCallStatus,
} from "./callStatus";
import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import { generatePnlCardImage, type PnlCardData } from "./pnlCard";
import { cardFileExtension } from "./chromeCardBase";
import {
  getPeakMarketCapWithinInterval,
  getPnlMarketCapCandles,
} from "./marketChart";
import {
  getCallThesisForUser,
  listLatestCallThesesForCoin,
  updateCallThesisPublicMessage,
  upsertCallThesis,
} from "./callThesisService";
import {
  buildScanCardContainer,
  SCAN_CARD_FLAGS,
  withThesesOnContainer,
  type ScanCardThesis,
} from "./scanCard";
import {
  buildCanonicalScanCard,
  buildScanCardThesisBlocks,
  renderScanCardDiscordEmbed,
  type CanonicalScanCard,
  type ScanInitialSnapshot,
} from "./scanCardModel";
import {
  getScanDisplayFields,
  getScanDisplayPreference,
  resetScanDisplayPreference,
  saveScanDisplayPreference,
} from "./scanDisplay";
import { FEE_COLLECTION_SOLSCAN_URL } from "./treasuryConstants";
import { getAttributedTelegramAvatarDataUri } from "./telegramAvatar";
import {
  createPnlCardPreviewUrl,
  createXIntentUrl,
  formatPnlShareText,
} from "./earningsCardShare";
import {
  BOT_COLORS,
  SCANNY_HELP_DESCRIPTION,
  SCANNY_HELP_TITLE,
  SCAN_ACTION_LABELS,
  buildCallerStatusDescription,
  buildCallerStatusTitle,
  buildHelpEmbedFields,
  buildPnlDescription,
  buildPnlTitle,
  buildScanHeading,
  formatMultiplier,
  pnlEmbedColor,
  statusEmbedColor,
} from "./botPresentation";

import { conditionsChain, getMarketConditions, marketConditionsEmbed } from "./marketConditions";

export interface BotCommandContext {
  /** Stable platform event ID. Anonymous channel messages can only be viewed. */
  sourceEventId?: string;
  channelDelivery?: string;
  receivedAt?: Date;
  discordUserId: string;
  username: string;
  displayName?: string;
  avatarUrl?: string;
  callerAvatarDataUri?: string;
  channelId?: string;
  guildId?: string;
  ephemeral?: boolean;
  /** Trusted visibility from the Discord Submit interaction only. */
  publicFeedSource?: boolean;
}

export function communityFeatureForCommand(command: string): CommunityFeature | null {
  switch (command.toLowerCase().replace(/^[/!]/, "")) {
    case "scan":
    case "dp": return "scan";
    case "pnl": return "pnl";
    case "status":
    case "callstatus": return "callerStatus";
    default: return null;
  }
}

export function disabledCommunityFeatureMessage(feature: CommunityFeature): string {
  if (feature === "pnl") return "PnL cards are disabled in this community.";
  if (feature === "callerStatus") return "Caller status is disabled in this community.";
  return "Scanning is disabled in this community.";
}

export interface BotCommandResult {
  command: string;
  content?: string;
  ephemeral?: boolean;
  embed?: ScannerEmbedPayload;
  scan?: LiveTokenAnalytics;
  scanCard?: CanonicalScanCard;
  imageAttachment?: { fileName: string; data: Buffer };
  xShareUrl?: string;
  data?: Record<string, unknown>;
}

export function createPnlShareActionRow(
  shareUrl?: string,
): ActionRowBuilder<ButtonBuilder> | undefined {
  if (!shareUrl) return undefined;
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel(SCAN_ACTION_LABELS.shareOnX)
      .setStyle(ButtonStyle.Link)
      .setURL(shareUrl),
  );
}

let activeDiscordClient: Client | null = null;
export const discordFeedGateway = createDiscordFeedGateway(() => activeDiscordClient);

async function fetchDiscordAvatarUrl(
  discordUserId: string,
): Promise<string | null> {
  if (!activeDiscordClient || discordUserId.startsWith("telegram:")) return null;
  try {
    const user =
      activeDiscordClient.users.cache.get(discordUserId) ??
      (await activeDiscordClient.users.fetch(discordUserId));
    return user.displayAvatarURL({ size: 64 });
  } catch {
    return null;
  }
}

async function fetchDiscordUserProfile(
  discordUserId: string,
): Promise<{ username: string; displayName: string; avatarUrl: string } | null> {
  if (!activeDiscordClient || discordUserId.startsWith("telegram:")) return null;
  try {
    const user =
      activeDiscordClient.users.cache.get(discordUserId) ??
      (await activeDiscordClient.users.fetch(discordUserId));
    return {
      username: user.username,
      displayName: user.displayName,
      avatarUrl: user.displayAvatarURL({ size: 64 }),
    };
  } catch {
    return null;
  }
}

function buildDiscordScanHeading(scan: LiveTokenAnalytics): string {
  return buildScanHeading(scan.name, scan.symbol);
}

export function isPrivateSlashCommand(commandName: string): boolean {
  return commandName === "wallet" || commandName === "callstatus" || commandName === "display";
}

export function maskPayoutWalletAddress(address: string): string {
  if (address.length <= 8) return `${address.slice(0, 2)}…`;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

export function parsePrivateWalletReply(content: string): string | null {
  const input = content.trim();
  const commandMatch = /^\/wallet(?:\s+(.+))?$/i.exec(input);
  const address = commandMatch ? commandMatch[1]?.trim() : input;
  return address && isValidSolanaAddress(address) ? address : null;
}

export function calculateCallPnl(
  entryPriceUsd: number,
  currentPriceUsd: number,
  previousAthMultiplier: number,
): { currentMultiplier: number; athMultiplier: number; netReturnPct: number } | null {
  if (
    !Number.isFinite(entryPriceUsd) ||
    !Number.isFinite(currentPriceUsd) ||
    !Number.isFinite(previousAthMultiplier) ||
    entryPriceUsd <= 0 ||
    currentPriceUsd <= 0 ||
    previousAthMultiplier <= 0
  ) {
    return null;
  }

  const currentMultiplier = currentPriceUsd / entryPriceUsd;
  return {
    currentMultiplier,
    athMultiplier: Math.max(previousAthMultiplier, currentMultiplier),
    netReturnPct: (currentMultiplier - 1) * 100,
  };
}

export function formatCallAge(durationMs: number): string {
  const totalMinutes = Math.floor(Math.max(0, durationMs) / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (!days && !hours) parts.push(`${minutes}m`);
  return parts.join(", ");
}

export function formatCopyCaReply(mint: string): string {
  return mint;
}

const scanGuildIdExpr = sql<string | null>`coalesce(${tokenScansTable.guildId}, ${tokenScansTable.rawSnapshot}->'_botContext'->>'guildId', ${tokenScansTable.rawSnapshot}->'_botAttribution'->>'guildId')`;

function resolveGroupId(ctx: Pick<BotCommandContext, "guildId">): string {
  return ctx.guildId || "default-guild";
}

function isPrivateGroupId(guildId: string): boolean {
  return (
    guildId.startsWith("discord-dm:") ||
    guildId.startsWith("telegram-private")
  );
}

function scanFieldsForAudience(ctx: BotCommandContext) {
  // Telegram shares the scan and call pipeline but keeps its default card.
  if (ctx.discordUserId.startsWith("telegram:")) return undefined;
  const scope = ctx.guildId && !ctx.ephemeral && !isPrivateGroupId(ctx.guildId)
    ? `guild:${ctx.guildId}`
    : `discord:${ctx.discordUserId}`;
  return getScanDisplayFields(scope);
}

async function getOrCreateCaller(ctx: BotCommandContext): Promise<GroupCaller> {
  const guildId = resolveGroupId(ctx);
  const existing = await db
    .select()
    .from(callersTable)
    .where(eq(callersTable.discordUserId, ctx.discordUserId))
    .limit(1);
  let identity = existing[0];
  if (!identity) {
    const [created] = await db
      .insert(callersTable)
      .values({
        discordUserId: ctx.discordUserId,
        username: ctx.username,
        displayName: ctx.displayName || ctx.username,
        avatarUrl: ctx.avatarUrl ?? null,
        guildId,
        certificationStatus: "unqualified",
      })
      .onConflictDoNothing({ target: callersTable.discordUserId })
      .returning();
    identity = created ?? (await db.select().from(callersTable)
      .where(eq(callersTable.discordUserId, ctx.discordUserId)).limit(1))[0];
    if (!identity) throw new Error("Caller registration failed");
  } else {
    const nextDisplayName = ctx.displayName || ctx.username;
    const nextAvatarUrl = ctx.avatarUrl ?? identity.avatarUrl;
    if (
      identity.username !== ctx.username ||
      identity.displayName !== nextDisplayName ||
      identity.avatarUrl !== nextAvatarUrl
    ) {
      const [updated] = await db
        .update(callersTable)
        .set({
          username: ctx.username,
          displayName: nextDisplayName,
          avatarUrl: nextAvatarUrl,
          updatedAt: new Date(),
        })
        .where(eq(callersTable.id, identity.id))
        .returning();
      if (updated) identity = updated;
    }
  }

  // Legacy aliases could be created from a typed wallet. They cannot grant
  // access to another platform identity's private standing or payout settings.
  return getOrCreateCallerGroupProfile(identity, guildId);
}

async function saveTokenScanSnapshot(
  scan: LiveTokenAnalytics,
  ctx: BotCommandContext,
  source: "chat-ca" | "scan" | "refresh" | "pnl",
  writer: Pick<typeof db, "insert"> = db,
  entryCallId?: number,
  scannedAt?: Date,
): Promise<number> {
  const guildId = resolveGroupId(ctx);
  // Keep group prices for peak calculations without making a card viewer a scanner.
  const observation = source === "refresh" || source === "pnl";
  const botContext = observation
    ? { guildId, observation: source }
    : {
        guildId,
        discordUserId: ctx.discordUserId,
        username: ctx.username,
        displayName: ctx.displayName,
        avatarUrl: ctx.avatarUrl ?? null,
      };
  const botAttribution = source === "chat-ca"
    ? {
        kind: "chat-ca",
        guildId,
        username: ctx.username,
        displayName: ctx.displayName || ctx.username,
        avatarUrl: ctx.avatarUrl ?? null,
      }
    : undefined;
  const [savedScan] = await writer.insert(tokenScansTable).values({
    scannedAt,
    mint: scan.mint,
    symbol: scan.symbol,
    name: scan.name,
    pairAddress: scan.pairAddress,
    dexId: scan.dexId,
    priceUsd: scan.priceUsd,
    marketCapUsd: scan.marketCapUsd,
    fdvUsd: scan.fdvUsd,
    liquidityUsd: scan.liquidityUsd,
    volume5mUsd: scan.volume5mUsd,
    volume1hUsd: scan.volume1hUsd,
    volume6hUsd: scan.volume6hUsd,
    volume24hUsd: scan.volume24hUsd,
    priceChange5m: scan.priceChange5m,
    priceChange1h: scan.priceChange1h,
    priceChange6h: scan.priceChange6h,
    priceChange24h: scan.priceChange24h,
    buys24h: scan.buys24h,
    sells24h: scan.sells24h,
    top10HolderPct: scan.top10HolderPct,
    riskScore: scan.riskScore,
    riskLevel: scan.riskLevel,
    riskFlags: scan.riskFlags,
    mintAuthorityRevoked: scan.mintAuthorityRevoked,
    freezeAuthorityRevoked: scan.freezeAuthorityRevoked,
    lpBurnedPct: scan.lpBurnedPct,
    isPumpFun: scan.isPumpFun,
    pairCreatedAt: scan.pairCreatedAt ? new Date(scan.pairCreatedAt) : null,
    rawSnapshot: {
      ...(scan as unknown as Record<string, unknown>),
      _botContext: { ...botContext, entryCallId },
      ...(botAttribution ? { _botAttribution: botAttribution } : {}),
    },
    guildId,
    scannedByDiscordId: observation ? null : ctx.discordUserId,
    channelId: ctx.channelId ?? "#scanner",
  }).returning({ id: tokenScansTable.id });
  return savedScan!.id;
}

export async function getPersonalScanTracking(
  discordUserId: string,
  mint: string,
  guildId?: string,
) {
  const filters = and(
    eq(tokenScansTable.scannedByDiscordId, discordUserId),
    eq(tokenScansTable.mint, mint),
    guildId ? sql`${scanGuildIdExpr} = ${guildId}` : undefined,
  );
  const [entryScan] = await db
    .select()
    .from(tokenScansTable)
    .where(filters)
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!entryScan || entryScan.priceUsd <= 0) return null;

  const [peakScan] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
    })
    .from(tokenScansTable)
    .where(filters)
    .orderBy(desc(tokenScansTable.priceUsd))
    .limit(1);
  const [peakMarketCapScan] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
    })
    .from(tokenScansTable)
    .where(filters)
    .orderBy(desc(tokenScansTable.marketCapUsd))
    .limit(1);
  if (!peakScan || !peakMarketCapScan) return null;
  return {
    entryScan,
    peakScan,
    peakMarketCapScan,
    bestMultiplier: Math.max(1, peakScan.priceUsd / entryScan.priceUsd),
  };
}

async function getFirstPnlCallForMint(mint: string, guildId: string) {
  const [firstCall] = await db
    .select({
      id: callsTable.id,
      callerId: callsTable.callerId,
      mint: callsTable.mint,
      entryPriceUsd: callsTable.entryPriceUsd,
      entryMarketCapUsd: callsTable.entryMarketCapUsd,
      athPriceUsd: callsTable.athPriceUsd,
      invalidEntry: invalidEntry.as("invalid_entry"),
      athMultiplier: callsTable.athMultiplier,
      athMarketCapUsd: callsTable.athMarketCapUsd,
      calledAt: callsTable.calledAt,
      guildId: callsTable.guildId,
      username: callersTable.username,
      displayName: callersTable.displayName,
      discordUserId: callersTable.discordUserId,
      callerAvatarUrl: callersTable.avatarUrl,
    })
    .from(callsTable)
    .innerJoin(callersTable, eq(callsTable.callerId, callersTable.id))
    .where(and(eq(callsTable.mint, mint), eq(callsTable.guildId, guildId)))
    .orderBy(asc(callsTable.calledAt), asc(callsTable.id))
    .limit(1);
  if (!firstCall) return null;

  const [callerScan] = await db
    .select({
      avatarUrl: sql<string | null>`${tokenScansTable.rawSnapshot}->'_botContext'->>'avatarUrl'`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, mint),
        eq(tokenScansTable.scannedByDiscordId, firstCall.discordUserId),
        lte(tokenScansTable.scannedAt, firstCall.calledAt),
        sql`${scanGuildIdExpr} = ${guildId}`,
      ),
    )
    .orderBy(desc(tokenScansTable.scannedAt), desc(tokenScansTable.id))
    .limit(1);

  return {
    ...firstCall,
    avatarUrl:
      callerScan?.avatarUrl ??
      firstCall.callerAvatarUrl ??
      (await fetchDiscordAvatarUrl(firstCall.discordUserId)),
  };
}

async function getFirstPnlChatCaForMint(mint: string, guildId: string) {
  const [firstChatCa] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
      scannedAt: tokenScansTable.scannedAt,
      scannedByDiscordId: tokenScansTable.scannedByDiscordId,
      username: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username', ${tokenScansTable.rawSnapshot}->'_botContext'->>'username')`,
      displayName: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'displayName', ${tokenScansTable.rawSnapshot}->'_botContext'->>'displayName', ${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username')`,
      avatarUrl: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'avatarUrl', ${tokenScansTable.rawSnapshot}->'_botContext'->>'avatarUrl')`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        sql`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'kind' = 'chat-ca'`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!firstChatCa || firstChatCa.priceUsd <= 0) return null;

  const historyFilter = and(
    eq(tokenScansTable.mint, mint),
    sql`${scanGuildIdExpr} = ${guildId}`,
    gte(tokenScansTable.scannedAt, firstChatCa.scannedAt),
  );
  const [peakScan, peakMarketCapScan] = await Promise.all([
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.priceUsd))
      .limit(1)
      .then((rows) => rows[0]),
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.marketCapUsd))
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  if (!peakScan || !peakMarketCapScan) return null;

  let username = firstChatCa.username;
  let displayName = firstChatCa.displayName;
  let avatarUrl = firstChatCa.avatarUrl;
  if (
    firstChatCa.scannedByDiscordId &&
    (!username || !displayName || !avatarUrl)
  ) {
    const [savedCaller] = await db
      .select({
        username: callersTable.username,
        displayName: callersTable.displayName,
        avatarUrl: callersTable.avatarUrl,
      })
      .from(callersTable)
      .where(eq(callersTable.discordUserId, firstChatCa.scannedByDiscordId))
      .limit(1);
    username ??= savedCaller?.username ?? null;
    displayName ??= savedCaller?.displayName ?? null;
    avatarUrl ??= savedCaller?.avatarUrl ?? null;
  }
  if (
    firstChatCa.scannedByDiscordId &&
    (!username || !displayName || !avatarUrl)
  ) {
    const discordProfile = await fetchDiscordUserProfile(
      firstChatCa.scannedByDiscordId,
    );
    username ??= discordProfile?.username ?? null;
    displayName ??= discordProfile?.displayName ?? null;
    avatarUrl ??= discordProfile?.avatarUrl ?? null;
  }

  const caller = username
    ? {
        username,
        displayName: displayName ?? username,
        discordUserId: firstChatCa.scannedByDiscordId,
        avatarUrl,
      }
    : null;

  return {
    caller,
    occurredAt: firstChatCa.scannedAt,
    tracking: {
      entryScan: {
        priceUsd: firstChatCa.priceUsd,
        marketCapUsd: firstChatCa.marketCapUsd,
        scannedAt: firstChatCa.scannedAt,
      },
      peakScan,
      peakMarketCapScan,
      bestMultiplier: Math.max(1, peakScan.priceUsd / firstChatCa.priceUsd),
    },
  };
}

async function getFirstPnlScanForMint(mint: string, guildId: string) {
  const [firstScan] = await db
    .select({
      priceUsd: tokenScansTable.priceUsd,
      marketCapUsd: tokenScansTable.marketCapUsd,
      scannedAt: tokenScansTable.scannedAt,
      scannedByDiscordId: tokenScansTable.scannedByDiscordId,
      username: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username', ${tokenScansTable.rawSnapshot}->'_botContext'->>'username')`,
      displayName: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botContext'->>'displayName', ${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username')`,
      avatarUrl: sql<string | null>`coalesce(${tokenScansTable.rawSnapshot}->'_botAttribution'->>'avatarUrl', ${tokenScansTable.rawSnapshot}->'_botContext'->>'avatarUrl')`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        sql`${tokenScansTable.rawSnapshot} #>> '{_botContext,observation}' is null`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!firstScan || firstScan.priceUsd <= 0) return null;

  const historyFilter = and(
    eq(tokenScansTable.mint, mint),
    sql`${scanGuildIdExpr} = ${guildId}`,
    gte(tokenScansTable.scannedAt, firstScan.scannedAt),
  );
  const [peakScan, peakMarketCapScan] = await Promise.all([
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.priceUsd))
      .limit(1)
      .then((rows) => rows[0]),
    db
      .select({
        priceUsd: tokenScansTable.priceUsd,
        marketCapUsd: tokenScansTable.marketCapUsd,
      })
      .from(tokenScansTable)
      .where(historyFilter)
      .orderBy(desc(tokenScansTable.marketCapUsd))
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  if (!peakScan || !peakMarketCapScan) return null;

  let username = firstScan.username;
  let displayName = firstScan.displayName;
  let avatarUrl = firstScan.avatarUrl;
  if (
    firstScan.scannedByDiscordId &&
    (!username || !displayName || !avatarUrl)
  ) {
    const [savedCaller] = await db
      .select({
        username: callersTable.username,
        displayName: callersTable.displayName,
        avatarUrl: callersTable.avatarUrl,
      })
      .from(callersTable)
      .where(eq(callersTable.discordUserId, firstScan.scannedByDiscordId))
      .limit(1);
    username ??= savedCaller?.username ?? null;
    displayName ??= savedCaller?.displayName ?? null;
    avatarUrl ??= savedCaller?.avatarUrl ?? null;
  }
  if (firstScan.scannedByDiscordId && (!username || !displayName || !avatarUrl)) {
    const discordProfile = await fetchDiscordUserProfile(
      firstScan.scannedByDiscordId,
    );
    username ??= discordProfile?.username ?? null;
    displayName ??= discordProfile?.displayName ?? null;
    avatarUrl ??= discordProfile?.avatarUrl ?? null;
  }

  return {
    caller: username
      ? {
          username,
          displayName: displayName ?? username,
          discordUserId: firstScan.scannedByDiscordId,
          avatarUrl,
        }
      : null,
    tracking: {
      entryScan: {
        priceUsd: firstScan.priceUsd,
        marketCapUsd: firstScan.marketCapUsd,
        scannedAt: firstScan.scannedAt,
      },
      peakScan,
      peakMarketCapScan,
      bestMultiplier: Math.max(1, peakScan.priceUsd / firstScan.priceUsd),
    },
  };
}

interface CallPerformanceLine {
  username: string;
  avatarUrl?: string | null;
  entryMarketCapUsd: number;
  callAge: string;
  currentMultiplier: number;
  peakMultiplier: number;
  occurredAt: Date;
}

async function getFirstCallPerformanceForMintInGuild(
  scan: LiveTokenAnalytics,
  guildId: string,
  ctx: BotCommandContext,
): Promise<CallPerformanceLine | null> {
  const [call] = await db
    .select(scoredCallFields)
    .from(callsTable)
    .where(
      and(
        eq(callsTable.mint, scan.mint),
        eq(callsTable.guildId, guildId),
      ),
    )
    .orderBy(asc(callsTable.calledAt), asc(callsTable.id))
    .limit(1);
  if (!call || call.invalidEntry) return null;

  const [peakScan] = await db
    .select({
      marketCapUsd: tokenScansTable.marketCapUsd,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        gte(tokenScansTable.scannedAt, call.calledAt),
      ),
    )
    .orderBy(desc(tokenScansTable.marketCapUsd))
    .limit(1);
  const [caller] = await db
    .select({
      id: callersTable.id,
      username: callersTable.username,
      discordUserId: callersTable.discordUserId,
    })
    .from(callersTable)
    .where(eq(callersTable.id, call.callerId));
  if (!caller || call.entryMarketCapUsd <= 0) return null;

  const [callerScan] = await db
    .select({ rawSnapshot: tokenScansTable.rawSnapshot })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        eq(tokenScansTable.scannedByDiscordId, caller.discordUserId),
        lte(tokenScansTable.scannedAt, call.calledAt),
        sql`${tokenScansTable.rawSnapshot}->'_botContext'->>'guildId' = ${guildId}`,
      ),
    )
    .orderBy(desc(tokenScansTable.scannedAt))
    .limit(1);
  const botContext = callerScan?.rawSnapshot?._botContext;
  const savedAvatarUrl =
    botContext && typeof botContext === "object" && "avatarUrl" in botContext
      ? botContext.avatarUrl
      : null;
  const avatarUrl =
    typeof savedAvatarUrl === "string"
      ? savedAvatarUrl
      : caller.discordUserId === ctx.discordUserId
        ? ctx.avatarUrl ?? (await fetchDiscordAvatarUrl(caller.discordUserId))
        : await fetchDiscordAvatarUrl(caller.discordUserId);
  const observedPeakMultiplier =
    peakScan
      ? peakScan.marketCapUsd / call.entryMarketCapUsd
      : 1;
  const currentMultiplier = scan.marketCapUsd / call.entryMarketCapUsd;
  const storedPeakMultiplier =
    call.athMarketCapUsd / call.entryMarketCapUsd;
  return {
    username: caller.username,
    avatarUrl,
    entryMarketCapUsd: call.entryMarketCapUsd,
    callAge: formatCallAge(Date.now() - call.calledAt.getTime()),
    currentMultiplier,
    peakMultiplier: Math.max(
      1,
      currentMultiplier,
      observedPeakMultiplier,
      storedPeakMultiplier,
    ),
    occurredAt: call.calledAt,
  };
}

async function getFirstChatCaPerformanceForMintInGuild(
  scan: LiveTokenAnalytics,
  guildId: string,
  ctx: BotCommandContext,
): Promise<CallPerformanceLine | null> {
  const [firstChatCa] = await db
    .select({
      marketCapUsd: tokenScansTable.marketCapUsd,
      scannedAt: tokenScansTable.scannedAt,
      scannedByDiscordId: tokenScansTable.scannedByDiscordId,
      username: sql<string | null>`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'username'`,
      avatarUrl: sql<string | null>`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'avatarUrl'`,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${tokenScansTable.rawSnapshot}->'_botAttribution'->>'kind' = 'chat-ca'`,
        sql`${scanGuildIdExpr} = ${guildId}`,
        sql`${tokenScansTable.rawSnapshot} #>> '{_botContext,observation}' is null`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  if (!firstChatCa?.username || firstChatCa.marketCapUsd <= 0) return null;

  const [peakScan] = await db
    .select({ marketCapUsd: tokenScansTable.marketCapUsd })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        gte(tokenScansTable.scannedAt, firstChatCa.scannedAt),
      ),
    )
    .orderBy(desc(tokenScansTable.marketCapUsd))
    .limit(1);
  const currentMultiplier =
    scan.marketCapUsd / firstChatCa.marketCapUsd;
  const observedPeakMultiplier = peakScan
    ? peakScan.marketCapUsd / firstChatCa.marketCapUsd
    : currentMultiplier;
  const avatarUrl =
    firstChatCa.avatarUrl ??
    (firstChatCa.scannedByDiscordId === ctx.discordUserId
      ? ctx.avatarUrl
      : undefined) ??
    (firstChatCa.scannedByDiscordId
      ? await fetchDiscordAvatarUrl(firstChatCa.scannedByDiscordId)
      : undefined);
  return {
    username: firstChatCa.username,
    avatarUrl,
    entryMarketCapUsd: firstChatCa.marketCapUsd,
    callAge: formatCallAge(Date.now() - firstChatCa.scannedAt.getTime()),
    currentMultiplier,
    peakMultiplier: Math.max(currentMultiplier, observedPeakMultiplier),
    occurredAt: firstChatCa.scannedAt,
  };
}

async function getFirstCallerPerformanceForMintInGuild(
  scan: LiveTokenAnalytics,
  guildId: string,
  ctx: BotCommandContext,
): Promise<CallPerformanceLine | null> {
  const [firstCall, firstChatCa] = await Promise.all([
    getFirstCallPerformanceForMintInGuild(scan, guildId, ctx),
    getFirstChatCaPerformanceForMintInGuild(scan, guildId, ctx),
  ]);
  if (!firstCall) return firstChatCa;
  if (!firstChatCa) return firstCall;
  return firstCall.occurredAt <= firstChatCa.occurredAt
    ? firstCall
    : firstChatCa;
}

async function loadLiveScan(mint: string, guildId: string, scope: Awaited<ReturnType<typeof admit>>) {
  const scan = await sharedRead("card:" + mint, () =>
    withProviderBudget(scope, "read", () => scanSolanaTokenLive(mint, { includeWebacyDetails: true })), scope);
  const [initialScan] = await db
    .select({
      fdvUsd: tokenScansTable.fdvUsd,
      scannedAt: tokenScansTable.scannedAt,
    })
    .from(tokenScansTable)
    .where(
      and(
        eq(tokenScansTable.mint, scan.mint),
        sql`${scanGuildIdExpr} = ${guildId}`,
        sql`${tokenScansTable.rawSnapshot} #>> '{_botContext,observation}' is null`,
      ),
    )
    .orderBy(asc(tokenScansTable.scannedAt), asc(tokenScansTable.id))
    .limit(1);
  return { scan, initialScan };
}

async function buildLiveScanCard(
  scan: LiveTokenAnalytics,
  ctx: BotCommandContext,
  initialScan?: ScanInitialSnapshot,
) {
  const [firstCallPerformance, fields] = await Promise.all([
    getFirstCallerPerformanceForMintInGuild(scan, resolveGroupId(ctx), ctx),
    scanFieldsForAudience(ctx),
  ]);

  return buildCanonicalScanCard(
    scan,
    {
      firstCallPerformance: firstCallPerformance ?? undefined,
    },
    initialScan,
    fields,
  );
}

// Viewing an existing card must never create a call or trigger trading signals.
export async function refreshLiveScanCard(mint: string, ctx: BotCommandContext, previewId?: number) {
  const guildId = resolveGroupId(ctx);
  const feature = previewId === undefined ? "scan" : await getPreviewFeature({
    previewId, guildId, channelId: ctx.channelId ?? "", mint,
  });
  if (!feature) throw new Error("Preview no longer available");
  if (!await isCommunityFeatureEnabled(guildId, feature)) {
    throw new Error(disabledCommunityFeatureMessage(feature));
  }
  const scope = await admit(ctx, mint, "refresh");
  const { scan, initialScan } = await loadLiveScan(mint, guildId, scope);
  await saveTokenScanSnapshot(scan, ctx, "refresh");
  return { scan, scanCard: await buildLiveScanCard(scan, ctx, initialScan) };
}

export async function previewLiveScan(params: {
  mint: string;
  ctx: BotCommandContext;
  chatCaAttribution?: boolean;
}) {
  const { ctx } = params;
  const guildId = resolveGroupId(ctx);
  const receivedAt = ctx.receivedAt ?? new Date();
  const scope = await admit(ctx, params.mint, "scan");
  const { scan: live, initialScan } = await loadLiveScan(params.mint, guildId, scope);
  const preview = ctx.sourceEventId && ctx.channelId
    ? await createCallPreview({
        sourceEventId: ctx.sourceEventId, senderId: ctx.discordUserId,
        channelId: ctx.channelId, guildId, receivedAt, scan: live,
        chatCaAttribution: params.chatCaAttribution,
      })
    : undefined;
  const scan = preview?.scan ?? live;
  const scanCard = await buildLiveScanCard(scan, ctx, initialScan);
  return { scan, scanCard, embed: renderScanCardDiscordEmbed(scanCard), previewId: preview?.id };
}

export async function confirmScan(
  previewId: number, ctx: BotCommandContext, messageId: string,
) {
  const guildId = resolveGroupId(ctx);
  if (!ctx.channelId || !Number.isSafeInteger(previewId) || previewId <= 0)
    return { status: "missing" as const };
  const result = await submitCall({
    previewId, receivedAt: ctx.receivedAt, senderId: ctx.discordUserId, guildId, channelId: ctx.channelId, messageId,
    getCaller: () => getOrCreateCaller(ctx),
    loadScan: async mint => {
      const scope = await admit(ctx, mint, "submit");
      return withProviderBudget(scope, "submit", () =>
        scanSolanaTokenLive(mint, { includeWebacyDetails: true, freshEntry: true }));
    },
    saveSnapshot: (scan, tx, callId, pasted, submittedAt) =>
      saveTokenScanSnapshot(scan, ctx, pasted ? "chat-ca" : "scan", tx, callId, submittedAt),
  });
  if (result.status === "submitted" && result.caller) {
    const { call, scan, caller } = result;
    // A notification failure cannot undo an already committed confirmation.
    try {
      const synced = await syncCallerEligibility(caller.id);
      if (synced.caller.certificationStatus === "certified") {
        void postMonetizedCallWebhook({
          callId: call.id, isFirstCall: call.isFirstCall, guildId, channelId: call.channelId,
          caller: synced.caller, evaluation: synced.evaluation, scan,
        }, { warn: message => logger.warn(message) });
        if (ctx.publicFeedSource === true && ctx.ephemeral === false) {
          try {
            await enqueueMonetizedFeed({ callId: call.id, calledAt: call.calledAt, guildId, channelId: call.channelId,
              ephemeral: ctx.ephemeral, publicChannel: ctx.publicFeedSource, certified: true, scan });
          } catch { logger.warn("Could not enqueue public certified-call feed"); }
        }
      }
    } catch (err) {
      logger.warn({ err, callId: call.id }, "Could not sync caller status after submission");
    }
  }
  return result;
}

export function submissionMessage(result: Awaited<ReturnType<typeof confirmScan>>): string {
  switch (result.status) {
    case "submitted": return "Call submitted at the current entry. Wait 120 seconds before your next call.";
    case "cooldown": return `Wait ${result.remainingSeconds}s before submitting another call. Nothing was queued.`;
    case "duplicate": return "This call has already been submitted.";
    case "forbidden": return "Only the original sender can submit this preview.";
    case "disabled": return disabledCommunityFeatureMessage(result.feature);
    default: return "This preview is unavailable. Scan again for a new preview.";
  }
}

export async function executeDiscordCommand(
  rawInput: string,
  ctx: BotCommandContext,
): Promise<BotCommandResult> {
  const trimmed = rawInput.trim();
  const parts = trimmed.split(/\s+/);
  const rawCmd = (parts[0] ?? "").toLowerCase();
  const arg1 = parts[1];

  // Auto-scan pasted Solana addresses in server channels.
  if (!rawCmd.startsWith("/") && !rawCmd.startsWith("!")) {
    const addresses = extractSolanaAddresses(trimmed);
    if (addresses.length > 0) {
      if (!await isCommunityFeatureEnabled(ctx.guildId, "autoScan")) {
        return { command: "auto_scan", content: "Automatic address scans are disabled in this community." };
      }
      const result = await previewLiveScan({
        mint: addresses[0]!,
        ctx,
        chatCaAttribution: true,
      });
      return {
        command: "auto_scan",
        content: buildDiscordScanHeading(result.scan),
        scan: result.scan,
        scanCard: result.scanCard,
        embed: result.embed,
        data: { previewId: result.previewId },
      };
    }
  }

  const cmd = rawCmd.replace(/^[/!]/, "");
  const feature = communityFeatureForCommand(cmd);
  if (feature && !await isCommunityFeatureEnabled(ctx.guildId, feature)) {
    return { command: cmd, content: disabledCommunityFeatureMessage(feature) };
  }

  if (cmd === "conditions") {
    const chain = conditionsChain(arg1);
    if (!chain || parts.length > 2) return { command: cmd, content: "Usage: `/conditions [solana]`. Solana is the only supported chain for now." };
    const scope = await admit(ctx, `conditions:${chain}`, "conditions");
    const snapshot = await getMarketConditions(chain, fetch, load => withProviderBudget(scope, "read", load));
    return { command: cmd, embed: marketConditionsEmbed(snapshot) };
  }

  if (cmd === "scan" || cmd === "dp") {
    if (!arg1 || !isValidSolanaAddress(arg1)) {
      return {
        command: cmd,
        content: `Usage: \`/${cmd} <solana_mint_address>\` (e.g. \`/${cmd} DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263\`)`,
      };
    }
    const result = await previewLiveScan({
      mint: arg1,
      ctx,
    });
    return {
      command: cmd === "dp" ? "scan" : cmd,
      content: buildDiscordScanHeading(result.scan),
      scan: result.scan,
      scanCard: result.scanCard,
      embed: result.embed,
      data: { previewId: result.previewId },
    };
  }

  if (cmd === "pnl") {
    const guildId = resolveGroupId(ctx);
    if (arg1 && !isValidSolanaAddress(arg1)) {
      return {
        command: "pnl",
        content: "Usage: `/pnl [solana_mint_address]` — leave the mint blank to check your latest tracked coin.",
      };
    }

    let selectedMint = arg1;
    if (!selectedMint) {
      const caller = await getOrCreateCaller(ctx);
      const [[latestCall], [latestScan]] = await Promise.all([
        db
          .select({ mint: callsTable.mint, calledAt: callsTable.calledAt })
          .from(callsTable)
          .where(
            and(
              eq(callsTable.callerId, caller.callerId),
              eq(callsTable.guildId, guildId),
            ),
          )
          .orderBy(desc(callsTable.calledAt))
          .limit(1),
        db
          .select({ mint: tokenScansTable.mint, scannedAt: tokenScansTable.scannedAt })
          .from(tokenScansTable)
          .where(
            and(
              eq(tokenScansTable.scannedByDiscordId, ctx.discordUserId),
              sql`${scanGuildIdExpr} = ${guildId}`,
            ),
          )
          .orderBy(desc(tokenScansTable.scannedAt))
          .limit(1),
      ]);

      if (!latestCall && !latestScan) {
        return {
          command: "pnl",
          content: "You have no scanned coins or calls in this group yet. Use `/scan <mint>` to start tracking one.",
        };
      }
      selectedMint =
        latestScan &&
        (!latestCall || latestScan.scannedAt > latestCall.calledAt)
          ? latestScan.mint
          : latestCall!.mint;
    }

    const scope = await admit(ctx, selectedMint, "pnl");
    const [firstCall, firstChatCa, firstScan] = await Promise.all([
      getFirstPnlCallForMint(selectedMint, guildId),
      getFirstPnlChatCaForMint(selectedMint, guildId),
      getFirstPnlScanForMint(selectedMint, guildId),
    ]);
    if (firstCall?.invalidEntry) {
      return {
        command: "pnl",
        content: "Unverified entry. The original scan has no valid starting price for this call, so its return is excluded.",
        data: { mint: selectedMint, refreshed: false, unverified: true },
      };
    }
    const chatCaWasFirst =
      firstChatCa !== null &&
      (!firstCall || firstChatCa.occurredAt < firstCall.calledAt);
    const call = chatCaWasFirst ? null : firstCall;
    const firstCaller = chatCaWasFirst
      ? firstChatCa?.caller ?? firstScan?.caller ?? null
      : firstCall ?? firstScan?.caller ?? null;
    const scanTracking = call
      ? null
      : firstChatCa?.tracking ??
        firstScan?.tracking ??
        (await getPersonalScanTracking(ctx.discordUserId, selectedMint, guildId));
    if (!call && !scanTracking) {
      return {
        command: "pnl",
        content: `No scan or call is saved for that mint in this group. Use \`/scan ${selectedMint}\` first.`,
      };
    }

    let scan: LiveTokenAnalytics;
    try {
      scan = await sharedRead("pnl:" + selectedMint, () =>
        withProviderBudget(scope, "read", () => scanSolanaTokenLive(selectedMint)), scope);
    } catch {
      return {
        command: "pnl",
        content: "I couldn't refresh the live price, so I didn't show a PnL estimate. Try again shortly.",
        data: { mint: selectedMint, refreshed: false },
      };
    }

    const entryPriceUsd = call?.entryPriceUsd ?? scanTracking!.entryScan.priceUsd;
    const entryMarketCapUsd =
      call?.entryMarketCapUsd ?? scanTracking!.entryScan.marketCapUsd;
    const trackedAt = call?.calledAt ?? scanTracking!.entryScan.scannedAt;
    const previousBestMultiplier =
      call?.athMultiplier ?? scanTracking!.bestMultiplier;
    const previousPeakMarketCapUsd =
      call?.athMarketCapUsd ?? scanTracking!.peakMarketCapScan.marketCapUsd;
    const pnl = calculateCallPnl(
      entryPriceUsd,
      scan.priceUsd,
      previousBestMultiplier,
    );
    if (!pnl) {
      return {
        command: "pnl",
        content: "A valid entry and current price are required to calculate this coin's PnL.",
        data: { mint: selectedMint, refreshed: false },
      };
    }

    const [marketCapHistory, observedPeakMarketCapRows] = await Promise.all([
      withProviderBudget(scope, "chart", () => getPnlMarketCapCandles(
        selectedMint,
        trackedAt.toISOString(),
        scan.bondingCurvePool,
      )).catch(error => {
        if (error instanceof AccessError) return null;
        throw error;
      }),
      call
        ? db
            .select({ marketCapUsd: tokenScansTable.marketCapUsd })
            .from(tokenScansTable)
            .where(
              and(
                eq(tokenScansTable.mint, selectedMint),
                sql`${scanGuildIdExpr} = ${guildId}`,
                gte(tokenScansTable.scannedAt, trackedAt),
              ),
            )
            .orderBy(desc(tokenScansTable.marketCapUsd))
            .limit(1)
        : Promise.resolve([]),
    ]);
    const historicalPeakMarketCapUsd = marketCapHistory
      ? getPeakMarketCapWithinInterval(
          marketCapHistory.candles,
          Math.floor(trackedAt.getTime() / 1000),
          marketCapHistory.endTimeSec,
        )
      : null;
    const peakLabel =
      historicalPeakMarketCapUsd === null ? "Tracked peak" : "Peak";

    const observedPeakMarketCapUsd =
      observedPeakMarketCapRows[0]?.marketCapUsd ?? 0;
    const peakMarketCapUsd = Math.max(
      previousPeakMarketCapUsd,
      observedPeakMarketCapUsd,
      historicalPeakMarketCapUsd ?? 0,
      scan.marketCapUsd,
    );
    const currentMarketCapMultiplier =
      entryMarketCapUsd > 0
        ? scan.marketCapUsd / entryMarketCapUsd
        : pnl.currentMultiplier;
    const peakMarketCapMultiplier =
      entryMarketCapUsd > 0
        ? Math.max(currentMarketCapMultiplier, peakMarketCapUsd / entryMarketCapUsd)
        : pnl.athMultiplier;
    const marketCapReturnPct = (currentMarketCapMultiplier - 1) * 100;
    // A display request is only an observation. The tracker independently
    // checks timing, pool and valuation provenance before crediting a hit.
    await saveTokenScanSnapshot(scan, ctx, "pnl");

    const trackedAge = formatCallAge(Date.now() - trackedAt.getTime());
    const trackingLabel = call ? "Called" : "First scanned";
    const returnColor = pnlEmbedColor(currentMarketCapMultiplier);
    const callerAvatarUrl =
      firstCaller?.avatarUrl ??
      (firstCaller?.discordUserId === ctx.discordUserId
        ? ctx.avatarUrl
        : undefined);
    const callerAvatarDataUri =
      firstCaller?.discordUserId === ctx.discordUserId
        ? ctx.callerAvatarDataUri
        : undefined;
    const attributedTelegramAvatar =
      await getAttributedTelegramAvatarDataUri(
        firstCaller?.discordUserId,
      );
    const cardCaller = firstCaller
      ? `${firstCaller.displayName || firstCaller.username} (@${firstCaller.username})`
      : "Unknown caller";
    const pnlCardData: PnlCardData = {
      tokenName: scan.name,
      tokenSymbol: scan.symbol,
      tokenMint: scan.mint,
      tokenImageUrl: scan.imageUrl,
      tokenFallbackImageUrl: scan.fallbackImageUrl,
      peakMultiplier: peakMarketCapMultiplier.toFixed(2),
      entryMarketCap: formatCompactUsd(entryMarketCapUsd),
      currentMarketCap: formatCompactUsd(scan.marketCapUsd),
      peakMarketCap: formatCompactUsd(peakMarketCapUsd),
      peakLabel,
      trackingLabel,
      callAge: trackedAge,
      caller: cardCaller,
      referralCode: firstCaller?.username ?? "scanny",
      callerAvatarUrl,
      callerAvatarDataUri: attributedTelegramAvatar ?? callerAvatarDataUri,
    };
    let imageAttachment: BotCommandResult["imageAttachment"];
    try {
      const cardData = await generatePnlCardImage(pnlCardData, {
        format: "png",
      });
      imageAttachment = {
        fileName: `pnl-card.${cardFileExtension(cardData)}`,
        data: cardData,
      };
    } catch (err) {
      logger.warn({ err, mint: selectedMint }, "PnL card image generation failed");
    }
    let previewUrl: string | null = null;
    if (imageAttachment) {
      try {
        previewUrl = createPnlCardPreviewUrl(pnlCardData);
      } catch (err) {
        logger.warn({ err, mint: selectedMint }, "PnL card preview link could not be created");
      }
    }
    let xShareUrl: string | undefined;
    if (imageAttachment) {
      try {
        xShareUrl = await createCardShareRedirectUrl(createXIntentUrl(
          formatPnlShareText({
            symbol: scan.symbol,
            action: call || chatCaWasFirst ? "called" : "scanned",
            entryMarketCap: formatCompactUsd(entryMarketCapUsd),
            currentMarketCap: formatCompactUsd(scan.marketCapUsd),
            currentMultiplier: currentMarketCapMultiplier,
            returnPct: formatPct(marketCapReturnPct),
          }),
          previewUrl ?? undefined,
        ), "pnl");
      } catch (err) {
        logger.warn({ err, mint: selectedMint }, "PnL share button could not be created");
      }
    }
    return {
      command: "pnl",
      content: imageAttachment
        ? historicalPeakMarketCapUsd === null
          ? "Historical market-cap data was unavailable; this card shows the bot-tracked peak."
          : undefined
        : `📈 **${scan.symbol} PnL** — ${formatMultiplier(peakMarketCapMultiplier)} ${peakLabel.toLowerCase()}`,
      scan,
      ...(imageAttachment ? { imageAttachment } : {}),
      ...(xShareUrl ? { xShareUrl } : {}),
      embed: {
        title: buildPnlTitle(scan.symbol, peakMarketCapMultiplier, peakLabel),
        url: scan.links.chart,
        description: buildPnlDescription({
          trackingLabel,
          entryMarketCapLabel: formatCompactUsd(entryMarketCapUsd),
          trackedAge,
          firstCallerUsername: firstCaller?.username,
        }),
        color: returnColor,
        thumbnailUrl: scan.imageUrl ?? undefined,
        fields: [
          {
            name: "Current return",
            value: `**${formatMultiplier(currentMarketCapMultiplier)}** · **${formatPct(marketCapReturnPct)}**`,
            inline: true,
          },
          {
            name: "Market cap",
            value: `${formatCompactUsd(entryMarketCapUsd)} → **${formatCompactUsd(scan.marketCapUsd)}**`,
            inline: true,
          },
          {
            name: `${peakLabel} multiple`,
            value: `**${formatMultiplier(peakMarketCapMultiplier)}**`,
            inline: true,
          },
          {
            name: `${peakLabel} market cap`,
            value: formatCompactUsd(peakMarketCapUsd),
            inline: true,
          },
          {
            name: "Mint",
            value: `\`${selectedMint}\``,
            inline: false,
          },
        ],
        footerText: `Live market cap refreshed ${new Date(scan.fetchedAt).toLocaleString()} · Market-cap change only; not realized profit`,
        timestamp: scan.fetchedAt,
      },
      data: {
        ...(call ? { callId: call.id } : {}),
        source: call ? "call" : "scan",
        firstCallerUsername: firstCaller?.username ?? null,
        mint: selectedMint,
        currentMultiplier: currentMarketCapMultiplier,
        athMultiplier: peakMarketCapMultiplier,
        entryMarketCapUsd,
        currentMarketCapUsd: scan.marketCapUsd,
        peakMarketCapUsd,
        peakSource:
          historicalPeakMarketCapUsd === null
            ? "bot-tracked"
            : "historical-market-cap-chart",
        netReturnPct: marketCapReturnPct,
        priceCurrentMultiplier: pnl.currentMultiplier,
        priceReturnPct: pnl.netReturnPct,
        refreshed: true,
      },
    };
  }

  if (cmd === "wallet") {
    const guildId = resolveGroupId(ctx);
    if (arg1 && !isValidSolanaAddress(arg1)) {
      return {
        command: "wallet",
        ephemeral: true,
        content: "That is not a valid Solana address. The wallet was not changed.",
        data: { updated: false },
      };
    }

    const caller = await getOrCreateCaller(ctx);
    if (arg1) {
      const now = new Date();
      const acrossGroups = isPrivateGroupId(guildId);
      await db.transaction(async tx => {
        if (acrossGroups) {
          await tx.update(callersTable)
            .set({ payoutWallet: arg1, updatedAt: now })
            .where(eq(callersTable.id, caller.callerId));
        }
        // A DM replaces stale registrations for this platform identity only.
        // A command in a group changes only that group's profile.
        await tx.update(callerGroupProfilesTable)
          .set({ payoutWallet: arg1, updatedAt: now })
          .where(acrossGroups
            ? eq(callerGroupProfilesTable.callerId, caller.callerId)
            : eq(callerGroupProfilesTable.id, caller.id));
      });
      const maskedWallet = maskPayoutWalletAddress(arg1);
      return {
        command: "wallet",
        ephemeral: true,
        content: `Payout address saved as \`${maskedWallet}\`. ${acrossGroups ? "Updated all your groups on this platform." : "Updated this group only."} Verify the same wallet in your dashboard before payout. Accounts remain separate.`,
        data: { updated: true, maskedWallet, linked: false },
      };
    }

    const maskedWallet = caller.payoutWallet
      ? maskPayoutWalletAddress(caller.payoutWallet)
      : null;
    return {
      command: "wallet",
      ephemeral: true,
      content: maskedWallet
        ? `Your payout wallet is \`${maskedWallet}\`. Use \`/wallet address:<Solana address>\` to change it.`
        : "No payout wallet is set. Use `/wallet address:<Solana address>` to add one.",
      data: { configured: Boolean(maskedWallet), maskedWallet },
    };
  }

  if (cmd === "status") {
    let caller = await getOrCreateCaller(ctx);
    if (!caller) {
      return {
        command: "status",
        content: "Caller status is unavailable right now.",
      };
    }

    const { caller: refreshedCaller, evaluation: evalRes } =
      await syncCallerEligibility(caller.id);
    caller = refreshedCaller;

    return {
      command: "status",
      embed: {
        title: buildCallerStatusTitle(caller.displayName, caller.username),
        url: "",
        description: buildCallerStatusDescription(caller.certificationStatus),
        color: statusEmbedColor(caller.certificationStatus),
        fields: [
          {
            name: "Verified calls",
            value: `**${evalRes.totalCallsCount} / 10**`,
            inline: true,
          },
          {
            name: "Hit Rate",
            value: evalRes.totalCallsCount ? `**${evalRes.hitRatePct}%**` : "Awaiting verified results",
            inline: true,
          },
          {
            name: "24h market-cap hits",
            value: `**${evalRes.positiveCallsCount} / ${evalRes.totalCallsCount}** (≥1.5x market-cap peak)`,
            inline: true,
          },
        ],
        footerText: [
          evalRes.totalCallsCount
            ? `Best verified peak: ${formatMultiplier(evalRes.bestAthMultiplier)} • Average: ${formatMultiplier(evalRes.avgAthMultiplier)}`
            : "Hits and misses count after the full 24 hours.",
          evalRes.legacyReviewCount ? `Older calls awaiting evidence review: ${evalRes.legacyReviewCount}` : "",
        ].filter(Boolean).join(" · "),
        timestamp: new Date().toISOString(),
      },
      data: { caller, evaluation: evalRes },
    };
  }

  if (cmd === "callstatus") {
    const { caller, evaluation } = await syncCallerEligibility(
      (await getOrCreateCaller(ctx)).id,
    );
    const recentCalls = await db
      .select(scoredCallFields)
      .from(callsTable)
      .where(
        and(
          eq(callsTable.callerId, caller.callerId),
          eq(callsTable.guildId, caller.guildId),
        ),
      )
      .orderBy(desc(callsTable.calledAt), desc(callsTable.id))
      .limit(CALL_STATUS_RECENT_LIMIT);
    const summary = summarizeCallStatus({
      standing: caller.certificationStatus === "certified" ? await loadRewardStanding(caller.callerId) : null,
      certificationStatus: caller.certificationStatus,
      evaluation,
      recentCalls,
      liveTrackingWindowMs: LIVE_ATH_REFRESH_WINDOW_MS,
    });

    return {
      command: "callstatus",
      ephemeral: true,
      embed: buildCallStatusEmbed({
        displayName: caller.displayName,
        username: caller.username,
        certificationStatus: caller.certificationStatus,
        summary,
      }),
      data: { caller, evaluation, summary },
    };
  }

  if (cmd === "treasury") {
    return {
      command: "treasury",
      embed: {
        title: "Open treasury on Solscan",
        url: FEE_COLLECTION_SOLSCAN_URL,
        description: "",
        color: BOT_COLORS.treasury,
        fields: [],
        footerText: "",
        timestamp: "",
      },
    };
  }

  return {
    command: cmd === "commands" ? "commands" : "help",
    embed: {
      title: SCANNY_HELP_TITLE,
      url: "",
      description: SCANNY_HELP_DESCRIPTION,
      color: BOT_COLORS.help,
      fields: buildHelpEmbedFields(),
      footerText: "",
      timestamp: new Date().toISOString(),
    },
  };
}

function toDiscordJsEmbed(
  payload: ScannerEmbedPayload,
  imageAttachment?: BotCommandResult["imageAttachment"],
): EmbedBuilder {
  const builder = new EmbedBuilder()
    .setColor(payload.color);

  if (payload.description) {
    builder.setDescription(payload.description);
  }
  if (payload.title) {
    builder.setTitle(payload.title);
    if (payload.url) builder.setURL(payload.url);
  }
  if (payload.thumbnailUrl) {
    builder.setThumbnail(payload.thumbnailUrl);
  }
  if (imageAttachment) {
    builder.setImage(`attachment://${imageAttachment.fileName}`);
  }
  if (payload.footerText) {
    builder.setFooter({
      text: payload.footerText,
      ...(payload.footerIconUrl ? { iconURL: payload.footerIconUrl } : {}),
    });
  }
  if (payload.timestamp) {
    builder.setTimestamp(new Date(payload.timestamp));
  }
  for (const field of payload.fields) {
    builder.addFields({
      name: field.name,
      value: field.value,
      inline: field.inline ?? false,
    });
  }
  return builder;
}

export function createDiscordScanActionRows(
  scan: LiveTokenAnalytics,
  callId?: number,
  previewId?: number,
): ActionRowBuilder<ButtonBuilder>[] {
  const actionRow = new ActionRowBuilder<ButtonBuilder>();
  actionRow.addComponents(
    new ButtonBuilder()
      .setCustomId(`scan:close:${scan.mint}`)
      .setLabel(SCAN_ACTION_LABELS.close)
      .setEmoji("✖️")
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`scan:refresh:${scan.mint}`)
      .setLabel(SCAN_ACTION_LABELS.refresh)
      .setEmoji("♻️")
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(
        callId === undefined
          ? `scan:thesis:${scan.mint}`
          : `call:thesis:${callId}`,
      )
      .setLabel(SCAN_ACTION_LABELS.addThesis)
      .setEmoji("📝")
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`scan:pnl:${scan.mint}`)
      .setLabel(SCAN_ACTION_LABELS.pnlCard)
      .setEmoji("📈")
      .setStyle(ButtonStyle.Secondary),
  );

  if (previewId && !callId) {
    actionRow.addComponents(new ButtonBuilder().setCustomId(`scan:submit:${previewId}`)
      .setLabel("Submit").setStyle(ButtonStyle.Primary));
  }
  return [actionRow];
}

function standardCommand() {
  // Support server installs and personal installs in bot DMs. A private
  // channel with other people is not a private conversation with the bot.
  return new SlashCommandBuilder()
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall)
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM);
}

export const SLASH_COMMANDS = [
  standardCommand()
    .setName("display")
    .setDescription("Choose scan fields for your DMs or a server you own")
    .addStringOption((opt) =>
      opt.setName("scope").setDescription("Whose scan cards to edit").addChoices(
        { name: "My DMs", value: "me" },
        { name: "This server (owner only)", value: "server" },
      ),
    ),
  standardCommand()
    .setName("scan")
    .setDescription("Preview a token. Only you can submit it as a call.")
    .addStringOption((opt) =>
      opt.setName("mint").setDescription("Solana token mint address").setRequired(true),
    ),
  standardCommand()
    .setName("pnl")
    .setDescription("Show live coin PnL attributed to the first caller")
    .addStringOption((opt) =>
      opt
        .setName("mint")
        .setDescription("Solana mint address (optional)")
        .setRequired(false),
    ),
  standardCommand()
    .setName("conditions")
    .setDescription("Show a cached public market snapshot for a chain")
    .addStringOption(opt => opt.setName("chain").setDescription("Chain (default Solana)")
      .addChoices({ name: "Solana", value: "solana" })),
  standardCommand()
    .setName("status")
    .setDescription("Check caller status; hits require a 1.5x peak"),
  standardCommand()
    .setName("callstatus")
    .setDescription("Privately see your last 10 calls, win rate and monetization eligibility"),
  standardCommand()
    .setName("wallet")
    .setDescription("Privately set or check your payout wallet")
    .addStringOption((opt) =>
      opt.setName("address").setDescription("Solana wallet address"),
    ),
  standardCommand()
    .setName("treasury")
    .setDescription("Open treasury on Solscan"),
  standardCommand()
    .setName("help")
    .setDescription("Show all available bot commands"),
  standardCommand()
    .setName("commands")
    .setDescription("List all available bot commands"),
  TICKET_PANEL_COMMAND,
];

let botStatus: {
  connected: boolean;
  mode: "live_discord" | "offline";
  botTag: string | null;
  guildCount: number;
  lastError: string | null;
} = {
  connected: false,
  mode: "offline",
  botTag: null,
  guildCount: 0,
  lastError: null,
};

export interface InstalledDiscordGuild {
  id: string;
  name: string;
  ownerId: string | null;
  iconUrl: string | null;
  memberCount: number | null;
}

let installedGuilds: InstalledDiscordGuild[] = [];

/** Discord servers the bot is currently installed in (kept in sync with the gateway). */
export function getInstalledGuilds(): InstalledDiscordGuild[] {
  return installedGuilds;
}

/** Remove the bot from a server (the owner's uninstall action). */
export async function leaveDiscordGuild(guildId: string): Promise<boolean> {
  if (!activeDiscordClient?.isReady()) {
    throw new Error("Discord bot is not connected.");
  }
  const token = process.env["DISCORD_BOT_TOKEN"];
  if (!token) throw new Error("Discord bot token is not configured.");
  const response = await fetch(
    `https://discord.com/api/v10/guilds/${encodeURIComponent(guildId)}/members/@me`,
    {
      method: "DELETE",
      headers: { authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`Discord refused the uninstall (HTTP ${response.status}).`);
  }
  await refreshInstalledGuilds(activeDiscordClient).catch(() => undefined);
  return true;
}

/** The invite link that installs the bot into one specific server. */
export function discordInstallUrl(guildId: string): string {
  const clientId = process.env["DISCORD_CLIENT_ID"];
  if (!clientId) throw new Error("DISCORD_CLIENT_ID is not configured.");
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "bot applications.commands");
  url.searchParams.set("permissions", "117760");
  url.searchParams.set("guild_id", guildId);
  url.searchParams.set("disable_guild_select", "true");
  return url.toString();
}

async function refreshInstalledGuilds(client: Client): Promise<void> {
  const guilds: InstalledDiscordGuild[] = [];
  for (const guild of client.guilds.cache.values()) {
    guilds.push({
      id: guild.id,
      name: guild.name,
      ownerId: guild.ownerId ?? null,
      iconUrl: guild.iconURL({ size: 64 }),
      memberCount: guild.memberCount ?? null,
    });
  }
  installedGuilds = guilds.sort((a, b) => a.name.localeCompare(b.name));
  botStatus = { ...botStatus, guildCount: installedGuilds.length };
}

export function getDiscordBotStatus() {
  return botStatus;
}

export async function sendDiscordMonetizationWelcome(
  discordUserId: string,
  image?: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  if (!activeDiscordClient?.isReady()) {
    throw new Error("Discord bot is not connected.");
  }
  const user = await activeDiscordClient.users.fetch(discordUserId);
  await user.send({
    content:
      `🎉 Congratulations <@${discordUserId}>, you've been monetized!\n\nTo save your payout address, send \`/wallet <Solana address>\` in this private chat. The bot will confirm with a masked address. Verify ownership in your dashboard. Never share your seed phrase or private key. Payouts are sent manually after admin confirmation.`,
    allowedMentions: { users: [discordUserId], parse: [] },
  });
  if (!image) return { messageSent: true, cardSent: false };
  try {
    await user.send({
      files: [
        new AttachmentBuilder(image, {
          name: `scanny-monetized.${cardFileExtension(image)}`,
        }),
      ],
    });
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

export async function sendDiscordMonetizationAnnouncement(
  guildId: string,
  channelId: string,
  discordUserId: string,
  image?: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  if (!activeDiscordClient?.isReady()) {
    throw new Error("Discord bot is not connected.");
  }
  const guild = await activeDiscordClient.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("send" in channel)) {
    throw new Error("The caller's original call channel cannot receive messages.");
  }
  await channel.send({
    content: `🎉 Congratulations <@${discordUserId}>, you've been monetized!`,
    allowedMentions: { users: [discordUserId], parse: [] },
  });
  if (!image) return { messageSent: true, cardSent: false };
  try {
    await channel.send({
      files: [
        new AttachmentBuilder(image, {
          name: `scanny-monetized.${cardFileExtension(image)}`,
        }),
      ],
    });
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

export async function sendDiscordManualPayoutCard(
  discordUserId: string,
  image: Buffer,
  message: string,
  shareUrl: string | undefined,
  isPublic: boolean,
  guildId?: string,
  channelId?: string,
): Promise<void> {
  if (!activeDiscordClient?.isReady()) {
    throw new Error("Discord bot is not connected.");
  }
  const attachment = new AttachmentBuilder(image, {
    name: `scanny-payment-card.${cardFileExtension(image)}`,
  });
  const shareButton = shareUrl
    ? new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setLabel(SCAN_ACTION_LABELS.shareOnX)
          .setStyle(ButtonStyle.Link)
          .setURL(shareUrl),
      )
    : undefined;

  if (!isPublic) {
    const user = await activeDiscordClient.users.fetch(discordUserId);
    await user.send({
      content: message,
      allowedMentions: { users: [discordUserId], parse: [] },
      files: [attachment],
      ...(shareButton ? { components: [shareButton] } : {}),
    });
    return;
  }

  if (!guildId || !channelId) {
    throw new Error("The caller's original call channel is unavailable.");
  }
  const guild = await activeDiscordClient.guilds.fetch(guildId);
  const channel = await guild.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("send" in channel)) {
    throw new Error("The caller's original call channel cannot receive messages.");
  }
  await channel.send({
    content: message,
    files: [attachment],
    allowedMentions: { users: [discordUserId], parse: [] },
    ...(shareButton ? { components: [shareButton] } : {}),
  });
}

export async function startDiscordBotIfConfigured(): Promise<void> {
  const token = process.env["DISCORD_BOT_TOKEN"];
  if (!token) {
    activeDiscordClient = null;
    botStatus = {
      connected: false,
      mode: "offline",
      botTag: null,
      guildCount: 0,
      lastError: null,
    };
    logger.info("DISCORD_BOT_TOKEN not set; Discord bot is offline.");
    return;
  }

  try {
    const client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
      partials: [Partials.Channel],
    });
    activeDiscordClient = client;

    const rest = new REST({ version: "10" }).setToken(token);
    const definitions = SLASH_COMMANDS.map(command => command.toJSON());
    const guildDefinitions = [...definitions, CALLFEED_COMMAND.toJSON()];
    let commandIds = new Map<string, string>();
    const guildCommandIds = new Map<string, ReadonlyMap<string, string>>();
    let guildSyncReady = false;
    const guildCommandQueue = createDiscordGuildCommandQueue({
      isInstalled: guildId => client.isReady() && client.guilds.cache.has(guildId),
      sync: async guildId => {
        if (!client.isReady()) return;
        const { ids, ...result } = await syncDiscordGuildCommandMenu(rest, client.user.id, guildId, guildDefinitions);
        if (!client.guilds.cache.has(guildId)) return;
        guildCommandIds.set(guildId, ids);
        const evidence = { guildId, ...result,
          verifiedIds: Array.from(ids, ([name, id]) => ({ name, id })) };
        if (result.missing.length || result.mismatched.length) {
          logger.warn(evidence, "Discord guild command registry verification incomplete");
        } else {
          logger.info(evidence, "Verified Discord guild command registry");
        }
      },
      onError: (guildId, error) => {
        guildCommandIds.delete(guildId);
        const status = (error as { status?: unknown } | null)?.status;
        logger.warn({ guildId, status: typeof status === "number" ? status : undefined },
          "Could not reconcile Discord guild command registry");
      },
    });
    let checking = false;
    let lastCheck: number | undefined;
    async function checkCommands(applicationId: string, startup: boolean) {
      // Early guild events must never preempt the startup write.
      if (!startup && (lastCheck === undefined || checking || Date.now() - lastCheck < 60_000)) return;
      checking = true;
      lastCheck = Date.now();
      try {
        const check = startup ? syncDiscordCommandMenu : readDiscordCommandMenu;
        const { ids, ...menu } = await check(rest, applicationId, definitions);
        commandIds = ids;
        if (menu.missing.length || menu.mismatched.length) {
          logger.warn(menu, "Discord slash command verification incomplete");
          recordOperationSignal("discord", false, "Discord slash command verification incomplete.");
        } else {
          logger.info(menu, "Verified Discord slash commands");
        }
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        logger.error({ status: typeof status === "number" ? status : undefined }, "Could not verify Discord slash commands");
        recordOperationSignal("discord", false, "Discord slash command sync failed.");
      } finally {
        checking = false;
      }
    }

    client.once("ready", async (readyClient) => {
      botStatus = {
        connected: true,
        mode: "live_discord",
        botTag: readyClient.user.tag,
        guildCount: readyClient.guilds.cache.size,
        lastError: null,
      };
      await refreshInstalledGuilds(client).catch((err) =>
        logger.warn({ err }, "Could not list installed Discord servers"),
      );
      recordOperationSignal("discord", true);
      logger.info(
        { botTag: readyClient.user.tag, guilds: readyClient.guilds.cache.size },
        "Discord bot connected",
      );

      await checkCommands(readyClient.user.id, true);

      // /ticket is per server: only where a ticket category exists.
      const ticketGuilds = await syncTicketCommands(
        readyClient.guilds.cache.values(),
      ).catch((err) => {
        logger.warn({ err }, "Could not register /ticket commands");
        return [];
      });
      if (ticketGuilds.length > 0) {
        logger.info(
          { guilds: ticketGuilds.length },
          "Registered /ticket in servers with support tickets",
        );
      }
      guildSyncReady = true;
      void guildCommandQueue.enqueue(readyClient.guilds.cache.keys());
    });
    client.on("shardDisconnect", () => {
      botStatus = {
        ...botStatus,
        connected: false,
        mode: "offline",
        lastError: "Discord connection was interrupted.",
      };
      recordOperationSignal("discord", false, "Discord connection was interrupted.");
    });
    client.on("guildUpdate", (before, after) => {
      if (before.ownerId !== after.ownerId) void refreshInstalledGuilds(client).catch(err =>
        logger.warn({ err }, "Could not refresh Discord server ownership"));
    });
    client.on("guildCreate", guild => {
      logger.info({ guilds: client.guilds.cache.size }, "Discord server joined");
      if (client.isReady()) void checkCommands(client.user.id, false);
      if (guildSyncReady) void guildCommandQueue.enqueue([guild.id]);
      void refreshInstalledGuilds(client).catch((err) =>
        logger.warn({ err }, "Could not refresh installed Discord servers"),
      );
    });
    client.on("guildDelete", guild => {
      guildCommandQueue.forget(guild.id);
      guildCommandIds.delete(guild.id);
      void refreshInstalledGuilds(client).catch((err) =>
        logger.warn({ err }, "Could not refresh installed Discord servers"),
      );
    });
    client.on("shardResume", () => {
      botStatus = {
        ...botStatus,
        connected: true,
        mode: "live_discord",
        lastError: null,
      };
      recordOperationSignal("discord", true);
      if (guildSyncReady) void guildCommandQueue.enqueue(client.guilds.cache.keys());
    });

    client.on("interactionCreate", async (interaction) => {
      const receivedAt = new Date();
      try {
        if (interaction.isChatInputCommand()) {
          await handleSlashInteraction(interaction, receivedAt);
        } else if (
          (interaction.isStringSelectMenu() || interaction.isButton()) &&
          interaction.customId.startsWith("display:")
        ) {
          await handleDisplayChange(interaction);
        } else if (interaction.isButton()) {
          if (await handleSupportTicketButton(interaction)) return;
          await handleScanButton(interaction, receivedAt);
        } else if (interaction.isModalSubmit()) {
          await handleThesisModalSubmit(interaction);
        }
      } catch (error) {
        // A duplicate or expired interaction during a rolling deploy must not
        // terminate the scanner. Never log request bodies or interaction tokens.
        const code = (error as { code?: unknown })?.code;
        logger.warn({ code: typeof code === "number" ? code : undefined }, "Discord interaction failed");
      }
    });

    client.on("messageCreate", async (message) => {
      const receivedAt = new Date();
      if (message.author.bot) return;
      const input = message.content.trim();
      const dm = message.channel.isDMBased();
      const mention = /^<@!?(\d+)>(?:\s+[!/]?(?:help|commands))?$/i.exec(input);
      if ((mention && mention[1] === client.user?.id) || (dm && /^[!/]?(?:help|commands|start)$/i.test(input))) {
        // A plain response needs no embed permissions. Never treat help as a
        // token scan, and do not repeat the incoming text or ping the sender.
        // Server mentions must target verified local IDs, not a global
        // command that a particular member's picker may not expose.
        const content = discordHelpMessage(message.guildId
          ? guildCommandIds.get(message.guildId) ?? new Map()
          : commandIds);
        try {
          await message.reply({ content, allowedMentions: { parse: [], repliedUser: false } });
        } catch {
          logger.warn("Could not send Discord command list");
        }
        return;
      }
      if (dm) {
        const requestsWallet = /^\/wallet(?:\s|$)/i.test(input);
        if (requestsWallet) {
          const walletAddress = parsePrivateWalletReply(input);
          if (!walletAddress) {
            await message.reply(
              "Send `/wallet <Solana address>` with a valid Solana payout wallet address. Never send a seed phrase or private key.",
            );
            return;
          }

          try {
            const result = await executeDiscordCommand(`/wallet ${walletAddress}`, {
              discordUserId: message.author.id,
              username: message.author.username,
              displayName: message.author.displayName,
              avatarUrl: message.author.displayAvatarURL({ size: 64 }),
              channelId: message.channelId,
              guildId: `discord-dm:${message.author.id}`,
            });
            await message.reply({
              content: result.content ?? "Payout wallet updated.",
              allowedMentions: { parse: [] },
            });
          } catch {
            await message.reply(
              "I couldn't save that payout wallet. Check the address and try again.",
            );
          }
          return;
        }
      }
      // A wallet or mint pasted while asking for help is not a call.
      if (isSupportTicketChannel(message.channel)) return;
      const addresses = extractSolanaAddresses(message.content);
      if (addresses.length === 0) return;

      try {
        const res = await executeDiscordCommand(addresses[0]!, {
          receivedAt,
          sourceEventId: message.id && `discord:message:${message.id}`,
          discordUserId: message.author.id,
          username: message.author.username,
          displayName: message.author.displayName,
          avatarUrl: message.author.displayAvatarURL({ size: 64 }),
          channelId: message.channelId,
          guildId: message.guildId ?? `discord-dm:${message.author.id}`,
        });
        if (res.embed && res.scan) {
          await message.reply(await buildScanCardMessage({
            payload: res.embed, scan: res.scan, guildId: message.guildId ?? undefined,
            previewId: typeof res.data?.previewId === "number" ? res.data.previewId : undefined,
          }));
        }
      } catch (err) {
        logger.warn({ err }, "Auto-CA scan failed");
      }
    });

    await client.login(token);
  } catch (err) {
    botStatus = {
      connected: false,
      mode: "offline",
      botTag: null,
      guildCount: 0,
      lastError: "Discord connection could not be established.",
    };
    recordOperationSignal("discord", false, "Discord connection could not be established.");
    logger.error({ err }, "Discord bot failed to connect and is offline.");
  }
}

// Server display rights do not grant dashboard access. A menu can outlive a
// change of ownership, so check Discord again before each write.
async function ownsDisplayServer(
  interaction: ButtonInteraction | StringSelectMenuInteraction | ChatInputCommandInteraction,
): Promise<boolean> {
  const { guildId, guild, client, user } = interaction;
  if (!guildId || guild?.id !== guildId || guild.ownerId !== user.id) return false;
  const current = await client.guilds.fetch({ guild: guildId, force: true, withCounts: false });
  return current.id === guildId && current.ownerId === user.id;
}

function displayMenu(userId: string, fields: string[], guildId: string | null, notice = "") {
  const target = guildId ? `${userId}:guild:${guildId}` : userId;
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`display:fields:${target}`)
    .setPlaceholder(guildId ? "Choose fields for this server" : "Choose fields for DM scans")
    .setMinValues(0)
    .setMaxValues(SCAN_FIELDS.length)
    .setOptions(SCAN_FIELDS.map(({ id, label, group }) => ({
      label,
      value: id,
      description: group,
      default: fields.includes(id),
    })));
  const reset = new ButtonBuilder()
    .setCustomId(`display:reset:${target}`)
    .setLabel("Reset to defaults")
    .setStyle(ButtonStyle.Secondary);
  return {
    content: [
      guildId ? "**This server’s scan cards**" : "**Your DM scan cards**",
      guildId
        ? "Changes save automatically for everyone on new and refreshed scans in this server."
        : "Changes save automatically and only affect your DMs.",
      "Clear all to keep just the token, warnings, risk rating and first caller.",
      `${fields.length} of ${SCAN_FIELDS.length} optional fields selected. ${notice}`.trim(),
    ].join("\n"),
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),
      new ActionRowBuilder<ButtonBuilder>().addComponents(reset),
    ],
  };
}

async function handleDisplayChange(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
) {
  const userId = interaction.user.id;
  const { message, client, applicationId } = interaction;
  const selecting = interaction.isStringSelectMenu();
  const personalId = selecting ? `display:fields:${userId}` : `display:reset:${userId}`;
  const guildId = interaction.guildId && interaction.customId === `${personalId}:guild:${interaction.guildId}`
    ? interaction.guildId
    : null;
  if (
    applicationId !== client.application.id ||
    message.applicationId !== applicationId ||
    message.author.id !== client.user.id ||
    message.interactionMetadata?.user.id !== userId ||
    (interaction.guildId && !message.flags.has(MessageFlags.Ephemeral)) ||
    (!guildId && interaction.customId !== personalId) ||
    (selecting && !isScanFieldList(interaction.values))
  ) {
    await interaction.reply({
      content: "Open your own settings with /display.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferUpdate();
  try {
    if (guildId && !(await ownsDisplayServer(interaction))) {
      await interaction.editReply({ content: "Only the current server owner can edit these cards.", components: [] });
      return;
    }
    const scope = guildId ? `guild:${guildId}` : `discord:${userId}`;
    const { fields } = selecting
      ? await saveScanDisplayPreference(scope, interaction.values)
      : await resetScanDisplayPreference(scope);
    await interaction.editReply(
      displayMenu(userId, fields, guildId, selecting ? "Saved." : "Defaults restored."),
    );
  } catch {
    await interaction.followUp({
      content: "Could not confirm your settings. Reopen /display to check and try again.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleSlashInteraction(
  interaction: ChatInputCommandInteraction,
  receivedAt: Date,
) {
  const cmd = interaction.commandName;
  if (cmd === "callfeed") {
    await handleCallFeedCommand(interaction, { gateway: discordFeedGateway, getSettings: getFeedSettings,
      saveSettings: saveFeedSettings, available: monetizedFeedEnabled });
    return;
  }
  // A personal installation alone cannot authorize access to server records.
  if (interaction.guildId && interaction.authorizingIntegrationOwners.guildId !== interaction.guildId
      && !["help", "commands", "treasury", "conditions"].includes(cmd)) {
    await interaction.reply({
      content: "Use this command in a direct message with Scanny or in a server where Scanny is installed.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (cmd === TICKET_PANEL_COMMAND_NAME) {
    await handleTicketPanelCommand(interaction);
    return;
  }
  if (cmd === TICKET_COMMAND_NAME) {
    await handleTicketCommand(interaction);
    return;
  }
  if (cmd === "display") {
    if (interaction.applicationId !== interaction.client.application.id) return;
    await interaction.deferReply(interaction.guildId ? { flags: MessageFlags.Ephemeral } : {});
    try {
      const userId = interaction.user.id;
      const server = interaction.options.getString("scope") === "server";
      if (server && !(await ownsDisplayServer(interaction))) {
        await interaction.editReply({ content: "Use this option inside a server you own." });
        return;
      }
      const guildId = server ? interaction.guildId : null;
      const { fields } = await getScanDisplayPreference(guildId ? `guild:${guildId}` : `discord:${userId}`);
      await interaction.editReply(displayMenu(userId, fields, guildId));
    } catch {
      await interaction.editReply({
        content: "Could not load your scan settings. Try /display again shortly.",
      });
    }
    return;
  }
  const ephemeral = isPrivateSlashCommand(cmd);
  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});
  const arg =
    interaction.options.getString("chain") ||
    interaction.options.getString("mint") ||
    interaction.options.getString("timeframe") ||
    interaction.options.getString("username") ||
    interaction.options.getString("address") ||
    "";

  try {
    const res = await executeDiscordCommand(`/${cmd} ${arg}`.trim(), {
      receivedAt,
      sourceEventId: interaction.id && `discord:interaction:${interaction.id}`,
      ephemeral,
      discordUserId: interaction.user.id,
      username: interaction.user.username,
      displayName: interaction.user.displayName,
      avatarUrl: interaction.user.displayAvatarURL({ size: 64 }),
      channelId: interaction.channelId,
      guildId: interaction.guildId ?? `discord-dm:${interaction.user.id}`,
    });

    if (res.command === "pnl" && res.imageAttachment) {
      const shareButton = createPnlShareActionRow(res.xShareUrl);
      await interaction.editReply({
        files: [
          new AttachmentBuilder(res.imageAttachment.data, {
            name: res.imageAttachment.fileName,
          }),
        ],
        ...(shareButton ? { components: [shareButton] } : {}),
      });
    } else if (res.embed && res.scan) {
      await interaction.editReply(await buildScanCardMessage({
        payload: res.embed, scan: res.scan, guildId: interaction.guildId ?? undefined,
        previewId: typeof res.data?.previewId === "number" ? res.data.previewId : undefined,
      }));
    } else if (res.embed) {
      // Embed-only results (/status, /callstatus, /help, /treasury) have no
      // scan card to build, so send the embed itself.
      await interaction.editReply({
        ...(res.content ? { content: res.content } : {}),
        embeds: [toDiscordJsEmbed(res.embed)],
      });
    } else {
      await interaction.editReply({
        content: res.content || `Executed /${cmd}`,
      });
    }
  } catch (err) {
    if (err instanceof AccessError) {
      await interaction.deleteReply().catch(() => undefined);
      await interaction.followUp({ flags: MessageFlags.Ephemeral, content: err.message });
      return;
    }
    await interaction.editReply({
      content: `Error executing /${cmd}: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

// The thesis button identifies this exact call, even if the same mint was called again.
function scanCardId(message: ButtonInteraction["message"], kind: "call" | "preview"): number | undefined {
  for (const component of message.components) {
    const item = component.toJSON();
    const rows = item.type === ComponentType.Container ? item.components : [item];
    for (const row of rows) {
      if (row.type !== ComponentType.ActionRow) continue;
      for (const button of row.components) {
        if (button.type !== ComponentType.Button || !("custom_id" in button)) continue;
        const match = (kind === "call" ? /^call:thesis:([1-9]\d*)$/ : /^scan:submit:([1-9]\d*)$/).exec(button.custom_id);
        if (match && Number.isSafeInteger(Number(match[1]))) return Number(match[1]);
      }
    }
  }
  return undefined;
}

async function handleScanButton(interaction: ButtonInteraction, receivedAt: Date): Promise<void> {
  const [namespace, action, resourceId] =
    interaction.customId.split(":");
  if (namespace === "call" && action === "thesis") {
    const callId = Number(resourceId);
    if (Number.isInteger(callId) && callId > 0) {
      await openCallThesisModal(interaction, callId);
    }
    return;
  }

  if (namespace === "scan" && action === "submit") {
    await interaction.deferUpdate();
    const ctx = {
      receivedAt,
      sourceEventId: `discord:interaction:${interaction.id}`,
      discordUserId: interaction.user.id, username: interaction.user.username,
      displayName: interaction.user.displayName, avatarUrl: interaction.user.displayAvatarURL({ size: 64 }),
      channelId: interaction.channelId, guildId: interaction.guildId ?? `discord-dm:${interaction.user.id}`,
      ephemeral: interaction.message.flags.has(MessageFlags.Ephemeral),
      publicFeedSource: isPublicFeedSourceChannel(interaction.channel),
    };
    try {
      const result = await confirmScan(Number(resourceId), ctx, interaction.message.id);
      await interaction.followUp({ flags: MessageFlags.Ephemeral, content: submissionMessage(result) })
        .catch(() => logger.warn("Discord submission acknowledgement failed"));
      if (result.status === "submitted" || (result.status === "duplicate" && result.scan)) {
        try {
          const payload = renderScanCardDiscordEmbed(await buildLiveScanCard(result.scan, ctx));
          const { components } = await buildScanCardMessage({
            payload, scan: result.scan, callId: result.call.id, guildId: ctx.guildId,
          });
          await interaction.editReply({ components });
        } catch (err) {
          logger.warn({ err, callId: result.call.id }, "Could not update submitted scan card");
        }
      }
    } catch (err) {
      logger.warn({ err }, "Discord submission could not be confirmed");
      await interaction.followUp({ flags: MessageFlags.Ephemeral, content: err instanceof AccessError ? err.message : "Could not confirm submission. Retry this same preview." });
    }
    return;
  }

  const mint = resourceId;
  if (namespace !== "scan" || !mint || !isValidSolanaAddress(mint)) return;
  if (action === "thesis") {
    await openScanThesisModal(interaction, mint);
    return;
  }

  if (action === "dismiss") {
    await interaction.reply({ content: "Closing a card does not remove a call.", flags: MessageFlags.Ephemeral });
    return;
  }

  if (action === "copy") {
    await interaction.reply({
      content: formatCopyCaReply(mint),
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === "close") {
    const previewId = scanCardId(interaction.message, "preview");
    if (previewId !== undefined) {
      const permission = await checkCallPreview({
        previewId, senderId: interaction.user.id, channelId: interaction.channelId,
        guildId: interaction.guildId ?? `discord-dm:${interaction.user.id}`,
      }, "close");
      if (permission.status !== "allowed") {
        await interaction.reply({ content: "Only the sender can close a pending preview.", flags: MessageFlags.Ephemeral });
        return;
      }
    }
    await interaction.deferUpdate();
    await interaction.deleteReply();
    return;
  }

  if (action === "pnl") {
    await interaction.deferReply();
    try {
      const guildId = interaction.guildId ?? `discord-dm:${interaction.user.id}`;
      const res = await executeDiscordCommand(`/pnl ${mint}`, {
        sourceEventId: `discord:interaction:${interaction.id}`,
        discordUserId: interaction.user.id,
        username: interaction.user.username,
        displayName: interaction.user.displayName,
        avatarUrl: interaction.user.displayAvatarURL({ size: 64 }),
        channelId: interaction.channelId,
        guildId,
      });
      if (res.imageAttachment) {
        const shareButton = createPnlShareActionRow(res.xShareUrl);
        const files = [
          new AttachmentBuilder(res.imageAttachment.data, {
            name: res.imageAttachment.fileName,
          }),
        ];
        if (shareButton) {
          await interaction.editReply({ files, components: [shareButton] });
        } else {
          await interaction.editReply({ files });
        }
        return;
      }
      await interaction.editReply({
        content: res.content || `Could not build a PnL card for ${mint}.`,
      });
    } catch (err) {
      if (err instanceof AccessError) {
        await interaction.deleteReply().catch(() => undefined);
        await interaction.followUp({ flags: MessageFlags.Ephemeral, content: err.message });
        return;
      }
      logger.warn({ err, mint }, "Discord scan PnL card failed");
      await interaction.editReply({
        content: "Could not build the PnL card. Try again shortly.",
      });
    }
    return;
  }

  if (action === "refresh") {
    await interaction.deferUpdate();
    try {
      const refreshGuildId =
        interaction.guildId ?? `discord-dm:${interaction.user.id}`;
      const ephemeral = interaction.message.flags.has(MessageFlags.Ephemeral);
      const result = await refreshLiveScanCard(mint, {
        ephemeral,
        sourceEventId: `discord:interaction:${interaction.id}`,
        discordUserId: interaction.user.id,
        username: interaction.user.username,
        displayName: interaction.user.displayName,
        avatarUrl: interaction.user.displayAvatarURL({ size: 64 }),
        channelId: interaction.channelId,
        guildId: refreshGuildId,
      }, scanCardId(interaction.message, "preview"));
      const { components } = await buildScanCardMessage({
        payload: renderScanCardDiscordEmbed(result.scanCard),
        scan: result.scan,
        callId: scanCardId(interaction.message, "call"),
        previewId: scanCardId(interaction.message, "preview"),
        guildId: refreshGuildId,
      });
      // After deferUpdate, edit the original message. Visibility and call.messageId stay intact.
      await interaction.editReply({ components, flags: SCAN_CARD_FLAGS, content: null, embeds: [] });
    } catch (err) {
      logger.warn({ err, mint }, "Discord scan refresh failed");
      await interaction.followUp({
        content: err instanceof AccessError ? err.message : "Could not refresh this scan. Try again shortly.",
        flags: MessageFlags.Ephemeral,
      });
    }
  }
}

async function openCallThesisModal(
  interaction: ButtonInteraction,
  callId: number,
): Promise<void> {
  try {
    const [call] = await db
      .select()
      .from(callsTable)
      .where(
        and(
          eq(callsTable.id, callId),
          eq(
            callsTable.guildId,
            interaction.guildId ?? `discord-dm:${interaction.user.id}`,
          ),
        eq(callsTable.messageId, interaction.message.id),
        ),
      )
      .limit(1);
    if (!call) {
      await interaction.reply({
        content: "That call could not be found in this server.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const submission = await getCallThesisForUser(
      interaction.message.id,
      interaction.user.id,
    );
    const input = new TextInputBuilder()
      .setCustomId("thesis")
      .setLabel("Your coin thesis")
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder("Catalysts, risks, or what would invalidate your thesis")
      .setMinLength(1)
      .setMaxLength(1000)
      .setRequired(true);
    if (submission) input.setValue(submission.thesis);

    const modal = new ModalBuilder()
      .setCustomId(
        `thesis:submit:call:${callId}:${interaction.message.id}`,
      )
      .setTitle(submission ? "Update your thesis" : "Add your thesis")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(input),
      );
    await interaction.showModal(modal);
  } catch (err) {
    logger.warn({ err, callId }, "Could not open call thesis modal");
    await interaction.reply({
      content: "Could not open the thesis form. Try again shortly.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function openScanThesisModal(
  interaction: ButtonInteraction,
  mint: string,
): Promise<void> {
  try {
    if (!interaction.guildId) {
      await interaction.reply({
        content: "Theses can only be submitted from a server scan.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const [scan] = await db
      .select({
        name: tokenScansTable.name,
        symbol: tokenScansTable.symbol,
      })
      .from(tokenScansTable)
      .where(eq(tokenScansTable.mint, mint))
      .orderBy(desc(tokenScansTable.scannedAt))
      .limit(1);
    if (!scan) {
      await interaction.reply({
        content: "I couldn't find the scan for this coin.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const submission = await getCallThesisForUser(
      interaction.message.id,
      interaction.user.id,
    );
    const input = new TextInputBuilder()
      .setCustomId("thesis")
      .setLabel("Your coin thesis")
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder("Catalysts, risks, or what would invalidate your thesis")
      .setMinLength(1)
      .setMaxLength(1000)
      .setRequired(true);
    if (submission) input.setValue(submission.thesis);

    const modal = new ModalBuilder()
      .setCustomId(
        `thesis:submit:scan:${mint}:${interaction.message.id}`,
      )
      .setTitle(submission ? "Update your thesis" : "Add your thesis")
      .addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(input),
      );
    await interaction.showModal(modal);
  } catch (err) {
    logger.warn({ err, mint }, "Could not open scan thesis modal");
    await interaction.reply({
      content: "Could not open the thesis form. Try again shortly.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function handleThesisModalSubmit(
  interaction: ModalSubmitInteraction,
): Promise<void> {
  const [namespace, action, targetType, rawTargetId, parentMessageId] =
    interaction.customId.split(":");
  if (
    namespace !== "thesis" ||
    action !== "submit" ||
    (targetType !== "call" && targetType !== "scan")
  ) {
    return;
  }

  const guildId = interaction.guildId;
  const channelId = interaction.channelId;
  const thesis = interaction.fields.getTextInputValue("thesis").trim();
  if (!guildId || !channelId || !parentMessageId || !thesis) {
    await interaction.reply({
      content: "The scan or thesis text is invalid. Nothing was saved.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    let callId: number | null = null;
    let mint: string;
    let symbol: string;
    let name: string;
    let targetChannelId = channelId;

    if (targetType === "call") {
      callId = Number(rawTargetId);
      if (!Number.isInteger(callId) || callId <= 0) {
        await interaction.reply({
          content: "That call reference is invalid. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const [call] = await db
        .select()
        .from(callsTable)
        .where(
          and(
            eq(callsTable.id, callId),
            eq(callsTable.guildId, guildId),
            eq(callsTable.messageId, parentMessageId),
          ),
        )
        .limit(1);
      if (!call) {
        await interaction.reply({
          content: "That call could not be found in this server. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      mint = call.mint;
      symbol = call.symbol;
      name = call.name;
      targetChannelId = call.channelId;
    } else {
      mint = rawTargetId ?? "";
      if (!isValidSolanaAddress(mint)) {
        await interaction.reply({
          content: "That scan reference is invalid. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      const [scan] = await db
        .select({
          symbol: tokenScansTable.symbol,
          name: tokenScansTable.name,
        })
        .from(tokenScansTable)
        .where(eq(tokenScansTable.mint, mint))
        .orderBy(desc(tokenScansTable.scannedAt))
        .limit(1);
      if (!scan) {
        await interaction.reply({
          content: "I couldn't find the scan for this coin. Nothing was saved.",
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      symbol = scan.symbol;
      name = scan.name;
    }

    if ((await scannyAccess({ sender: interaction.user.id })).banned) {
      await interaction.reply({ content: restricted, flags: MessageFlags.Ephemeral });
      return;
    }
    const saved = await upsertCallThesis({
      callId,
      guildId,
      channelId: targetChannelId,
      parentMessageId,
      mint,
      symbol,
      name,
      discordUserId: interaction.user.id,
      username: interaction.user.username,
      displayName: interaction.user.displayName,
      thesis,
    });
    if (!saved) {
      await interaction.reply({
        content: "That scan could not be found in this server. Nothing was saved.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    let publicMessageId: string;
    try {
      publicMessageId = await postThesisUnderMessage(
        interaction,
        targetChannelId,
        parentMessageId,
        symbol,
        thesis,
        saved.previous?.publicMessageId ?? null,
      );
      await updateCallThesisPublicMessage(saved.submission.id, publicMessageId);
    } catch (err) {
      logger.warn({ err, callId, mint }, "Thesis saved but could not be posted");
      await interaction.reply({
        content: "Your thesis was saved for review, but I couldn't post it under the coin alert.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    try {
      await updateParentMessageThesisEmbed(
        interaction.client,
        targetChannelId,
        parentMessageId,
        guildId,
        mint,
      );
    } catch (err) {
      logger.warn({ err, callId, mint }, "Thesis reply posted but embed update failed");
      await interaction.reply({
        content: "Your thesis is posted under the alert and saved for review, but I couldn't update the embed.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({
      content: "Your thesis is shown on the embed, posted under the alert, and saved for review.",
      flags: MessageFlags.Ephemeral,
    });
  } catch (err) {
    logger.error({ err, rawTargetId }, "Failed to save coin thesis");
    await interaction.reply({
      content: "Could not save your thesis. Try again shortly.",
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function postThesisUnderMessage(
  interaction: ModalSubmitInteraction,
  channelId: string,
  parentMessageId: string,
  symbol: string,
  thesis: string,
  existingPublicMessageId: string | null,
): Promise<string> {
  const channel = await interaction.client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("messages" in channel)) {
    throw new Error("The call channel cannot receive messages.");
  }

  const parentMessage = await channel.messages.fetch(parentMessageId);
  const content = `📝 **${symbol} thesis by ${interaction.user.displayName}**\n${thesis}`;
  if (existingPublicMessageId) {
    try {
      const previousPost = await channel.messages.fetch(existingPublicMessageId);
      const editedPost = await previousPost.edit({
        content,
        allowedMentions: { parse: [] },
      });
      return editedPost.id;
    } catch {
      // Recreate the public reply if the original post was deleted.
    }
  }

  const post = await parentMessage.reply({
    content,
    allowedMentions: { parse: [] },
  });
  return post.id;
}

async function loadThesisBlocks(
  guildId: string | undefined,
  mint: string,
  baseCharacters: number,
): Promise<ScanCardThesis[]> {
  if (!guildId) return [];
  const submissions = await listLatestCallThesesForCoin(guildId, mint);
  return buildScanCardThesisBlocks(submissions, baseCharacters, escapeMarkdown);
}

/** Build the Components V2 scan card: stats, theses and buttons in one box. */
export async function buildScanCardMessage(params: {
  payload: ScannerEmbedPayload;
  scan: LiveTokenAnalytics;
  callId?: number;
  previewId?: number;
  guildId?: string;
  ephemeral?: boolean;
}): Promise<{
  components: [ReturnType<typeof buildScanCardContainer>];
  flags: number;
}> {
  const baseCharacters =
    (params.payload.title?.length ?? 0) +
    (params.payload.description?.length ?? 0) +
    (params.payload.footerText?.length ?? 0) +
    params.payload.fields.reduce(
      (total, field) => total + field.name.length + field.value.length,
      0,
    );
  const theses = await loadThesisBlocks(
    params.guildId,
    params.scan.mint,
    baseCharacters,
  );
  return {
    components: [
      buildScanCardContainer({
        payload: params.payload,
        scan: params.scan,
        callId: params.callId,
        previewId: params.previewId,
        theses,
      }),
    ],
    flags: params.ephemeral
      ? SCAN_CARD_FLAGS | MessageFlags.Ephemeral
      : SCAN_CARD_FLAGS,
  };
}

async function updateParentMessageThesisEmbed(
  client: Client,
  channelId: string,
  parentMessageId: string,
  guildId: string,
  mint: string,
): Promise<void> {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.isTextBased() || !("messages" in channel)) {
    throw new Error("The coin alert channel cannot receive messages.");
  }
  const parentMessage = await channel.messages.fetch(parentMessageId);
  const containerData = parentMessage.components
    .find((component) => component.type === 17)
    ?.toJSON();
  const sourceEmbed = parentMessage.embeds[0];
  if (!containerData && !sourceEmbed) {
    throw new Error("The coin alert has no embed to update.");
  }
  if (containerData) {
    const theses = await loadThesisBlocks(guildId, mint, 0);
    await parentMessage.edit({
      components: [withThesesOnContainer(containerData as never, theses)],
      flags: SCAN_CARD_FLAGS,
    });
    return;
  }
  if (!sourceEmbed) throw new Error("The coin alert has no embed to update.");
  const embed = new EmbedBuilder(sourceEmbed.toJSON());
  const existingFields = (embed.toJSON().fields ?? []).filter(
    (field) => !field.name.startsWith("📝 Thesis ·"),
  );
  embed.setFields([
    ...existingFields,
    ...(await loadThesisBlocks(guildId, mint, 0)).map((block) => ({
      name: block.name,
      value: block.value,
      inline: false,
    })),
  ]);
  await parentMessage.edit({ embeds: [embed] });
}
