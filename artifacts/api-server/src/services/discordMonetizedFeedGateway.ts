import { ChannelType, PermissionFlagsBits, type Client, type Guild, type TextChannel } from "discord.js";
import { discordId, type PublicFeedMessage } from "./monetizedFeedPolicy";
import { isSupportTicketChannel } from "./supportTickets";

export type FeedSendOutcome =
  | { status: "sent"; messageId: string }
  | { status: "retry"; reason: string; retryMs?: number }
  | { status: "failed" | "uncertain"; reason: string };

export type FeedGateway = {
  ownedChannels(guildId: string, ownerId: string): Promise<{ channels: { id: string; name: string }[] } | null>;
  isPublicSource(guildId: string, ownerId: string, channelId: string): Promise<boolean>;
  destination(guildId: string, ownerId: string, channelId: string):
    Promise<{ send: (message: PublicFeedMessage) => Promise<FeedSendOutcome> } | null>;
};

function isGuildText(channel: unknown): channel is TextChannel {
  return !!channel && typeof channel === "object" &&
    "type" in channel && channel.type === ChannelType.GuildText &&
    "guild" in channel && "permissionsFor" in channel &&
    typeof channel.permissionsFor === "function" && !isSupportTicketChannel(channel);
}

/** Explicit public visibility at the Submit interaction, not inferred from
 * a numeric guild ID. Threads, forum posts, DMs and ticket channels are out. */
export function isPublicFeedSourceChannel(channel: unknown): boolean {
  if (!isGuildText(channel)) return false;
  try { return channel.permissionsFor(channel.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel) === true; }
  catch { return false; }
}

function allowsFeedSend(channel: TextChannel, bot: Parameters<TextChannel["permissionsFor"]>[0]) {
  return channel.permissionsFor(bot)?.has([
    PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks,
  ]) === true;
}

function denied(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 403 || status === 404;
}

export function createDiscordFeedGateway(getClient: () => Client | null,
  sendFetch: typeof globalThis.fetch = globalThis.fetch): FeedGateway {
  async function ownedGuild(guildId: string, ownerId: string): Promise<Guild | null> {
    if (!discordId(guildId) || !discordId(ownerId)) return null;
    const client = getClient();
    if (!client?.isReady()) throw new Error("Discord bot unavailable");
    if (!client.guilds.cache.has(guildId)) return null;
    try {
      const guild = await client.guilds.fetch({ guild: guildId, force: true, withCounts: false });
      return guild.id === guildId && guild.ownerId === ownerId ? guild : null;
    } catch (error) {
      if (denied(error)) return null;
      throw error;
    }
  }
  async function channelIn(guild: Guild, channelId: string): Promise<TextChannel | null> {
    if (!discordId(channelId)) return null;
    try {
      const channel = await guild.channels.fetch(channelId, { force: true });
      return isGuildText(channel) && channel.guild.id === guild.id ? channel : null;
    } catch (error) {
      if (denied(error)) return null;
      throw error;
    }
  }

  return {
    async ownedChannels(guildId, ownerId) {
      const guild = await ownedGuild(guildId, ownerId);
      if (!guild) return null;
      const [channels, bot] = await Promise.all([guild.channels.fetch(), guild.members.fetchMe({ force: true })]);
      return { channels: Array.from(channels.values()).flatMap(channel =>
        isGuildText(channel) && channel.guild.id === guild.id && allowsFeedSend(channel, bot)
          ? [{ id: channel.id, name: channel.name }] : [],
      ).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 500) };
    },
    async isPublicSource(guildId, ownerId, channelId) {
      const guild = await ownedGuild(guildId, ownerId);
      const channel = guild && await channelIn(guild, channelId);
      return isPublicFeedSourceChannel(channel);
    },
    async destination(guildId, ownerId, channelId) {
      const guild = await ownedGuild(guildId, ownerId);
      const channel = guild && await channelIn(guild, channelId);
      if (!guild || !channel || !allowsFeedSend(channel, await guild.members.fetchMe({ force: true }))) return null;
      return {
        async send(message): Promise<FeedSendOutcome> {
          const token = process.env.DISCORD_BOT_TOKEN;
          if (!token) return { status: "retry", reason: "bot_unavailable" };
          try {
            // One bounded POST with a deterministic enforced nonce. No
            // webhook URLs, redirects, user credentials or raw errors.
            const res = await sendFetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
              method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
              headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify(message),
            });
            if (res.status === 429) {
              const seconds = Number(res.headers.get("retry-after"));
              return { status: "retry", reason: "rate_limit", retryMs: Number.isFinite(seconds) && seconds > 0 ? Math.min(120_000, seconds * 1000) : 30_000 };
            }
            if (res.status >= 400 && res.status < 500) return { status: "failed", reason: "destination_rejected" };
            if (!res.ok) return { status: "uncertain", reason: "send_unconfirmed" };
            const body = await res.json() as { id?: unknown };
            return discordId(body?.id) ? { status: "sent", messageId: body.id } : { status: "uncertain", reason: "send_unconfirmed" };
          } catch {
            // A timeout/network failure may have reached Discord. Never
            // blindly repeat a possibly accepted message.
            return { status: "uncertain", reason: "send_unconfirmed" };
          }
        },
      };
    },
  };
}
