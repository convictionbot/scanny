import { createHash } from "node:crypto";
import { escapeMarkdown } from "discord.js";

export const FEED_MAX_DESTINATIONS = 100;
export const FEED_MAX_PENDING = 5_000;
export const FEED_EVENT_TTL_MS = 5 * 60_000;
export const FEED_MAX_ATTEMPTS = 3;
export const FEED_LEASE_MS = 60_000;

export const discordId = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9]\d{16,19}$/.test(value);
const mintAddress = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);

export function isDiscordPublicFeedSource(input: { guildId: string; channelId: string; ephemeral?: boolean; publicChannel?: boolean }) {
  return discordId(input.guildId) && discordId(input.channelId) &&
    input.ephemeral === false && input.publicChannel === true;
}

function scrubLabel(value: unknown, limit: number) {
  return String(typeof value === "string" ? value : "Unknown")
    .replace(/https?:\/\/[^\s]+/gi, "[link]")
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, "[address]")
    .replace(/\b\d{17,20}\b/g, "[id]")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/@/g, "＠").replace(/</g, "‹").replace(/>/g, "›")
    .slice(0, limit) || "Unknown";
}
const finiteNonnegative = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export type PublicFeedQuote = {
  mint: string; name: string; symbol: string;
  priceUsd: number; marketCapUsd: number | null; marketCapBasis: "market_cap" | "fdv" | "unknown";
  liquidityUsd: number | null; volume5mUsd: number | null; volume24hUsd: number | null;
  top10HolderPct: number | null; riskScore: number | null;
  riskLevel: "low" | "medium" | "high" | "critical" | "unknown";
  mintAuthorityRevoked: boolean | null; freezeAuthorityRevoked: boolean | null;
};

/** Copy only public token facts, never a team payload, free-text thesis,
 * raw provider flags, private identity, wallet, source or strategy fields. */
export function projectPublicFeedQuote(scan: Partial<Record<keyof PublicFeedQuote, unknown>>): PublicFeedQuote | null {
  if (!mintAddress(scan.mint) || typeof scan.priceUsd !== "number" || !Number.isFinite(scan.priceUsd) || scan.priceUsd <= 0) return null;
  const risk = String(scan.riskLevel);
  const riskLevel = risk === "low" || risk === "medium" || risk === "high" || risk === "critical" ? risk : "unknown";
  return {
    mint: scan.mint, name: scrubLabel(scan.name, 120), symbol: scrubLabel(scan.symbol, 40),
    priceUsd: scan.priceUsd, marketCapUsd: finiteNonnegative(scan.marketCapUsd),
    marketCapBasis: scan.marketCapBasis === "market_cap" || scan.marketCapBasis === "fdv" ? scan.marketCapBasis : "unknown",
    liquidityUsd: finiteNonnegative(scan.liquidityUsd), volume5mUsd: finiteNonnegative(scan.volume5mUsd),
    volume24hUsd: finiteNonnegative(scan.volume24hUsd), top10HolderPct: finiteNonnegative(scan.top10HolderPct),
    riskScore: finiteNonnegative(scan.riskScore), riskLevel,
    mintAuthorityRevoked: typeof scan.mintAuthorityRevoked === "boolean" ? scan.mintAuthorityRevoked : null,
    freezeAuthorityRevoked: typeof scan.freezeAuthorityRevoked === "boolean" ? scan.freezeAuthorityRevoked : null,
  };
}

function compactUsd(value: number | null) {
  if (value === null || !Number.isFinite(value) || value < 0) return "N/A";
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (!value) return "$0";
  return `$${value.toPrecision(3)}`;
}
const authority = (revoked: boolean | null) => revoked === true ? "Revoked" : revoked === false ? "Not revoked" : "Unknown";

/** Public visual sibling of the private monetized call card, constructed from
 * the safe token projection only. All URLs are derived from a validated mint. */
export function publicFeedMessage(stored: PublicFeedQuote, calledAt: Date, nonce: string) {
  const quote = projectPublicFeedQuote(stored);
  if (!quote || !Number.isFinite(+calledAt)) throw new Error("Invalid feed quote");
  const mint = quote.mint;
  const links = [
    `[Axiom](https://axiom.trade/meme/${mint})`,
    `[Photon](https://photon-sol.tinyastro.io/en/lp/${mint})`,
    `[Trojan](https://trojan.com/terminal?token=${mint})`,
    `[GMGN](https://gmgn.ai/sol/token/${mint})`,
    `[GeckoTerminal](https://www.geckoterminal.com/solana/tokens/${mint})`,
    `[Solscan](https://solscan.io/token/${mint})`,
    `[RugCheck](https://rugcheck.xyz/tokens/${mint})`,
  ].join(" · ");
  const label = quote.marketCapBasis === "market_cap" ? "Entry Cap" : quote.marketCapBasis === "fdv" ? "Entry FDV" : "Entry Valuation (basis unknown)";
  return {
    nonce, enforce_nonce: true,
    allowed_mentions: { parse: [], users: [], roles: [], replied_user: false },
    embeds: [{
      title: `Monetized Pick · $${escapeMarkdown(quote.symbol).slice(0, 40)} (${escapeMarkdown(quote.name).slice(0, 120)})`,
      url: `https://www.geckoterminal.com/solana/tokens/${mint}`,
      description: `Confirmed certified call · token data only, not a trade recommendation\n\`${mint}\``,
      color: quote.riskLevel === "critical" || quote.riskLevel === "high" ? 0xf59e0b : 0x00e5ff,
      fields: [
        { name: "Entry Price", value: compactUsd(quote.priceUsd), inline: true },
        { name: label, value: compactUsd(quote.marketCapUsd), inline: true },
        { name: "Liquidity", value: compactUsd(quote.liquidityUsd), inline: true },
        { name: "Vol (5m / 24h)", value: `${compactUsd(quote.volume5mUsd)} / ${compactUsd(quote.volume24hUsd)}`, inline: true },
        { name: "Risk", value: quote.riskLevel.toUpperCase() + (quote.riskScore === null ? "" : ` (${quote.riskScore})`), inline: true },
        { name: "Top 10 Holders", value: quote.top10HolderPct === null ? "N/A" : `${quote.top10HolderPct.toFixed(1)}%`, inline: true },
        { name: "Token authorities", value: `Mint: ${authority(quote.mintAuthorityRevoked)} · Freeze: ${authority(quote.freezeAuthorityRevoked)}`, inline: false },
        { name: "Links", value: links, inline: false },
      ],
      footer: { text: "Scanny · Certified-call feed" },
      timestamp: calledAt.toISOString(),
    }],
  };
}
export type PublicFeedMessage = ReturnType<typeof publicFeedMessage>;

export function feedNonce(callId: number, guildId: string, channelId: string) {
  return createHash("sha256").update(`scanny:public-feed:${callId}:${guildId}:${channelId}`).digest("hex").slice(0, 24);
}
