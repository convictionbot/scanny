import { Router, type IRouter } from "express";
import { adminAuthRateLimit } from "../lib/rateLimits";
import {
  COMMUNITY_FEATURES,
  canManageDiscordCommunity,
  dashboardPrincipal,
  getCommunityFeatures,
  getCommunityTradingAnalytics,
  withManagedCommunity,
  normalizeCommunityFeatures,
  issueTelegramLinkCode,
  listTelegramCommunityLinks,
  removeTelegramCommunityLink,
  saveCommunityFeatures,
  type AnalyticsRange,
  type CommunityFeature,
} from "../services/communityDashboard";
import {
  getAdminSessionFromLocals,
  requireAdminWallet,
  requireSameOrigin,
} from "../services/adminWalletAuth";
import { discordFeedGateway, getInstalledGuilds } from "../services/discordBot";
import { getFeedSettings, saveFeedSettings, monetizedFeedEnabled } from "../services/monetizedFeed";
import { discordId } from "../services/monetizedFeedPolicy";
import { getTelegramBotStatus } from "../services/telegramBot";

const router: IRouter = Router();
router.use("/dashboard", requireAdminWallet);
function routeParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

router.get("/dashboard/communities", async (_req, res, next): Promise<void> => {
  try {
    const session = getAdminSessionFromLocals(res);
    if (!session) { res.status(401).json({ error: "Sign in to view communities" }); return; }
    const installed = getInstalledGuilds();
    const guilds = installed.filter((guild) => canManageDiscordCommunity(session, guild));
    const principal = dashboardPrincipal(session);
    const telegramLinks = await listTelegramCommunityLinks(session);
    const communities = await Promise.all([
      ...guilds.map(async (guild) => ({
        id: guild.id,
        communityId: guild.id,
        platform: "discord" as const,
        name: guild.name,
        iconUrl: guild.iconUrl,
        memberCount: guild.memberCount,
        linked: true,
        canManageFeed: guild.ownerId === session.discordUserId,
        features: await getCommunityFeatures("discord", guild.id),
      })),
      ...telegramLinks.map((link) => ({
        id: link.chatId,
        communityId: link.chatId,
        platform: "telegram" as const,
        name: link.title,
        iconUrl: null,
        memberCount: null,
        chatType: link.chatType,
        linked: true,
        features: normalizeCommunityFeatures(link.features),
      })),
    ]);
    const { connected, botTag } = getTelegramBotStatus();
    res.json({ communities, telegramBot: { connected, botTag }, canLinkTelegram: Boolean(principal) });
  } catch (error) { next(error); }
});

// A feed shared outside the source server must have explicit consent from its actual owner.
const feedPath = "/dashboard/communities/discord/:communityId/feed";
router.get(feedPath, adminAuthRateLimit, async (req, res): Promise<void> => {
  try {
    const ownerId = getAdminSessionFromLocals(res)?.discordUserId;
    const guildId = routeParam(req.params["communityId"]);
    if (!discordId(ownerId) || !discordId(guildId)) { res.status(403).json({ error: "Only the installed Discord server owner may manage its feed" }); return; }
    const allowed = await discordFeedGateway.ownedChannels(guildId, ownerId);
    if (!allowed) { res.status(403).json({ error: "Only the installed Discord server owner may manage its feed" }); return; }
    res.json({ ...await getFeedSettings(guildId, ownerId), channels: allowed.channels, available: monetizedFeedEnabled() });
  } catch { res.status(503).json({ error: "Feed settings are temporarily unavailable" }); }
});
router.put(feedPath, requireSameOrigin, adminAuthRateLimit, async (req, res): Promise<void> => {
  try {
    const ownerId = getAdminSessionFromLocals(res)?.discordUserId;
    const guildId = routeParam(req.params["communityId"]);
    if (!discordId(ownerId) || !discordId(guildId)) { res.status(403).json({ error: "Only the installed Discord server owner may manage its feed" }); return; }
    const allowed = await discordFeedGateway.ownedChannels(guildId, ownerId);
    if (!allowed) { res.status(403).json({ error: "Only the installed Discord server owner may manage its feed" }); return; }
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length ||
        Object.keys(body).some(key => key !== "sharePublicCalls" && key !== "receiveChannelId")) {
      res.status(400).json({ error: "Supply at least one feed preference" }); return;
    }
    const patch: { sharePublicCalls?: boolean; receiveChannelId?: string | null } = {};
    if (Object.hasOwn(body, "sharePublicCalls")) {
      if (typeof body.sharePublicCalls !== "boolean") {
        res.status(400).json({ error: "Sharing consent must be true or false" }); return;
      }
      patch.sharePublicCalls = body.sharePublicCalls;
    }
    // A stale or inaccessible saved destination must never prevent revoking
    // independent public sharing. Validate only an explicitly submitted receive choice.
    if (Object.hasOwn(body, "receiveChannelId")) {
      if (!(body.receiveChannelId === null ||
          (discordId(body.receiveChannelId) && allowed.channels.some(channel => channel.id === body.receiveChannelId)))) {
        res.status(400).json({ error: "Choose an eligible channel in this server or turn reception off" }); return;
      }
      patch.receiveChannelId = body.receiveChannelId;
    }
    const saved = await saveFeedSettings(guildId, ownerId, patch);
    if (!saved) { res.status(409).json({ error: "Feed destination capacity is currently full" }); return; }
    res.json({ ...saved, channels: allowed.channels, available: monetizedFeedEnabled() });
  } catch { res.status(503).json({ error: "Feed settings are temporarily unavailable" }); }
});

router.put(
  "/dashboard/communities/:platform/:communityId/features",
  requireSameOrigin,
  async (req, res, next): Promise<void> => {
    try {
      const session = getAdminSessionFromLocals(res);
      const platform = routeParam(req.params["platform"]);
      const communityId = routeParam(req.params["communityId"]);
      if (!session || (platform !== "discord" && platform !== "telegram")) {
        res.status(400).json({ error: "Invalid community" }); return;
      }
      const body = req.body as { features?: Record<string, unknown> };
      if (!body?.features || typeof body.features !== "object" || Array.isArray(body.features)) {
        res.status(400).json({ error: "Feature settings are required" }); return;
      }
      const updates: Partial<Record<CommunityFeature, boolean>> = {};
      for (const [key, value] of Object.entries(body.features)) {
        const feature = COMMUNITY_FEATURES.find(name => name === key);
        if (!feature || typeof value !== "boolean") {
          res.status(400).json({ error: "Feature settings contain an unsupported value" }); return;
        }
        updates[feature] = value;
      }
      if (!Object.keys(updates).length) { res.status(400).json({ error: "No feature changes supplied" }); return; }
      const principal = dashboardPrincipal(session);
      if (!principal) { res.status(403).end(); return; }
      const features = await withManagedCommunity(session, platform, communityId, getInstalledGuilds(),
        (id, conn) => saveCommunityFeatures(platform, id, updates, principal, conn));
      if (!features) { res.status(403).json({ error: "You cannot manage this community" }); return; }
      res.json({ communityId, platform, features });
    } catch (error) { next(error); }
  },
);

router.post(
  "/dashboard/telegram/link-code",
  requireSameOrigin,
  adminAuthRateLimit,
  async (_req, res, next): Promise<void> => {
    try {
      const session = getAdminSessionFromLocals(res);
      const principal = dashboardPrincipal(session);
      if (!principal) { res.status(403).json({ error: "A signed-in account is required" }); return; }
      const issued = await issueTelegramLinkCode(principal);
      res.json({ ...issued, command: `/link ${issued.code}`, botTag: getTelegramBotStatus().botTag });
    } catch (error) { next(error); }
  },
);

router.delete(
  "/dashboard/telegram/:chatId",
  requireSameOrigin,
  async (req, res, next): Promise<void> => {
    try {
      const session = getAdminSessionFromLocals(res);
      const chatId = routeParam(req.params["chatId"]);
      if (!session || !await removeTelegramCommunityLink(session, chatId)) {
        res.status(403).json({ error: "You cannot unlink this community" }); return;
      }
      res.json({ ok: true, chatId });
    } catch (error) { next(error); }
  },
);

router.get("/dashboard/trading", async (req, res, next): Promise<void> => {
  try {
    const session = getAdminSessionFromLocals(res);
    const platformValue = req.query["platform"];
    const communityId = typeof req.query["communityId"] === "string" ? req.query["communityId"] : "";
    const rangeValue = req.query["range"];
    if (!session || (platformValue !== "discord" && platformValue !== "telegram") || !communityId) {
      res.status(400).json({ error: "A valid platform and community are required" }); return;
    }
    const range: AnalyticsRange = rangeValue === "7d" || rangeValue === "30d" ? rangeValue : "all";
    const data = await withManagedCommunity(session, platformValue, communityId, getInstalledGuilds(),
      (id, conn) => getCommunityTradingAnalytics(id, range, conn));
    if (!data) { res.status(403).json({ error: "You cannot view this community's trading data" }); return; }
    res.json(data);
  } catch (error) { next(error); }
});

export default router;
