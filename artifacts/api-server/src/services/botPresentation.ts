export const SCANNY_PRODUCT_NAME = "Scanny";
export const SCANNY_HELP_TITLE = "Scanny Commands";
export const SCANNY_HELP_DESCRIPTION =
  "Live Solana scanning and caller analytics.";

export const CALL_PREVIEW_TEXT = "Preview only. Only the original sender can submit. The entry is set at submission.";
export const CALL_CONFIRMED_TEXT = "Call submitted. Refresh updates the display only.";

export const BOT_COLORS = {
  scan: 0x4d86c6,
  help: 0x06b6d4,
  treasury: 0x8b5cf6,
  statusCertified: 0x10b981,
  statusEligible: 0xf59e0b,
  statusDefault: 0x64748b,
  pnlPositive: 0x22c55e,
  pnlNegative: 0xef4444,
} as const;

export const SCAN_ACTION_LABELS = {
  copyCa: "Copy CA",
  close: "Close",
  refresh: "Refresh",
  addThesis: "Add thesis",
  pnlCard: "PnL card",
  shareOnX: "Share on X",
} as const;

export const SCAN_CARD_ACTIONS = [
  { id: "copyCa", emoji: "📋", label: SCAN_ACTION_LABELS.copyCa },
  { id: "refresh", emoji: "♻️", label: SCAN_ACTION_LABELS.refresh },
  { id: "addThesis", emoji: "📝", label: SCAN_ACTION_LABELS.addThesis },
  { id: "pnlCard", emoji: "📈", label: SCAN_ACTION_LABELS.pnlCard },
  { id: "close", emoji: "✖️", label: SCAN_ACTION_LABELS.close },
] as const;

export type ScanCardActionId = (typeof SCAN_CARD_ACTIONS)[number]["id"];

export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface HelpSection {
  name: string;
  lines: string[];
}

export interface HelpEmbedField {
  name: string;
  value: string;
  inline: false;
}

export type ScanExternalLinkId =
  | "chart"
  | "pump"
  | "birdeye"
  | "photon"
  | "rugcheck"
  | "solscan"
  | "website"
  | "twitter"
  | "telegram";

export interface ScanExternalLink {
  id: ScanExternalLinkId;
  label: string;
  emoji: string;
  url: string;
}

export interface ScanLinkSource {
  chart: string;
  pumpfun: string;
  rugcheck: string;
  solscan: string;
  birdeye?: string;
  photon?: string;
  website?: string;
  twitter?: string;
  telegram?: string;
}

export function formatRiskLabel(
  level: RiskLevel,
  score: number | null | undefined = null,
): string {
  const label = level.toUpperCase();
  return score === null || score === undefined || !Number.isFinite(score)
    ? label
    : `${label} · Score ${score}`;
}

export function formatMultiplier(value: number): string {
  return `${value.toFixed(2)}x`;
}

export function pnlEmbedColor(multiplier: number): number {
  return multiplier >= 1 ? BOT_COLORS.pnlPositive : BOT_COLORS.pnlNegative;
}

export function statusEmbedColor(certificationStatus: string): number {
  if (certificationStatus === "certified") return BOT_COLORS.statusCertified;
  if (certificationStatus === "eligible") return BOT_COLORS.statusEligible;
  return BOT_COLORS.statusDefault;
}

export function buildHelpSections(discord = false): HelpSection[] {
  return [
    {
      name: "Scanning",
      lines: [
        "`/scan <mint>` or paste a Solana address for a preview.",
        "Only the sender can press Submit to record a call at the current entry.",
        "Wait 120 seconds between calls across groups and verified linked accounts. Refresh never submits.",
        ...(discord ? ["`/display` — Choose scan fields for your DMs or a server you own"] : []),
      ],
    },
    {
      name: "Caller tools",
      lines: [
        "📝 Add thesis on a call — Submit or update your coin thesis",
        "`/pnl [mint]` — Live coin PnL; mint lookups use the first caller's entry and attribution",
        "`/conditions [solana]` — Cached chain market snapshot, with dated public metrics",
        "`/status` — Check caller status; a hit requires a verified 1.5x market-cap peak within 24 hours",
        "`/callstatus` — See your last 10 calls, win rate and monetization eligibility",
        "`/wallet [address]` — Privately set or check your payout wallet",
        ...(discord ? [] : [
          "`/positions` — View your linked wallet in a private chat",
          "`/link CODE` — Connect a group with a code from Dashboard → Communities",
        ]),
      ],
    },
    {
      name: "Treasury",
      lines: ["`/treasury` — Open treasury on Solscan"],
    },
    {
      name: "Help",
      lines: [
        ...(discord ? [] : ["`/start` — Open the command list in a private chat"]),
        "`/help` or `/commands` — Show this complete command list",
      ],
    },
  ];
}

export function buildHelpEmbedFields(): HelpEmbedField[] {
  return buildHelpSections(true).map((section) => ({
    name: section.name,
    value: section.lines.join("\n"),
    inline: false,
  }));
}

export function buildScanExternalLinks(
  links: ScanLinkSource,
): ScanExternalLink[] {
  return [
    {
      id: "chart",
      label: "Chart",
      emoji: "📈",
      url: links.chart,
    },
    {
      id: "pump",
      label: "Pump.fun",
      emoji: "🧪",
      url: links.pumpfun,
    },
    {
      id: "rugcheck",
      label: "RugCheck",
      emoji: "🛡",
      url: links.rugcheck,
    },
    {
      id: "solscan",
      label: "Solscan",
      emoji: "🔎",
      url: links.solscan,
    },
    ...(links.birdeye
      ? [{ id: "birdeye" as const, label: "Birdeye", emoji: "🪶", url: links.birdeye }]
      : []),
    ...(links.photon
      ? [{ id: "photon" as const, label: "Photon", emoji: "⚡", url: links.photon }]
      : []),
    ...(links.website
      ? [{ id: "website" as const, label: "Website", emoji: "🌐", url: links.website }]
      : []),
    ...(links.twitter
      ? [{ id: "twitter" as const, label: "X", emoji: "🐦", url: links.twitter }]
      : []),
    ...(links.telegram
      ? [{ id: "telegram" as const, label: "Telegram", emoji: "✈️", url: links.telegram }]
      : []),
  ];
}

export function buildScanHeading(name: string, symbol: string): string {
  return `🆕 💊 **${name.toUpperCase()} - $${symbol.toUpperCase()}**`;
}

export function buildCallerStatusTitle(
  displayName: string,
  username: string,
): string {
  return `Caller Status — ${displayName} (@${username})`;
}

export function buildCallerStatusDescription(
  certificationStatus: string,
): string {
  return `Status: **${certificationStatus.toUpperCase()}**`;
}

export function buildPnlTitle(
  symbol: string,
  peakMultiplier: number,
  peakLabel: string,
): string {
  return `${symbol} — ${formatMultiplier(peakMultiplier)} ${peakLabel.toLowerCase()}`;
}

export function buildPnlDescription(input: {
  trackingLabel: string;
  entryMarketCapLabel: string;
  trackedAge: string;
  firstCallerUsername?: string | null;
}): string {
  const attribution = input.firstCallerUsername
    ? `by @${input.firstCallerUsername}`
    : "caller details unavailable";
  return `${input.trackingLabel} at **${input.entryMarketCapLabel} MC** · **${input.trackedAge} ago** ${attribution}`;
}
