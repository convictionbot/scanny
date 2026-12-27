import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  LoaderCircle,
  RefreshCw,
  Server,
  Shield,
  Unlink,
} from "lucide-react";
import DiscordFeedSettings from "./DiscordFeedSettings";
import type { CommunityFeatureKey, DashboardCommunity } from "./types";

type Props = { onManageServers?: () => void };
type LinkCode = { command: string; expiresAt: string; botTag: string | null };
type TelegramBot = { connected: boolean; botTag: string | null };
type Filter = "all" | "discord" | "telegram";

const FEATURES: Array<{
  key: CommunityFeatureKey;
  label: string;
  description: string;
}> = [
  { key: "scan", label: "Token scans", description: "/scan and /dp requests" },
  {
    key: "autoScan",
    label: "Pasted-address scans",
    description: "Preview pasted Solana addresses without recording calls",
  },
  {
    key: "pnl",
    label: "PnL cards",
    description: "/pnl and scan-card PnL actions",
  },
  {
    key: "callerStatus",
    label: "Caller status",
    description: "/status profile and performance",
  },
];

function keyOf(community: DashboardCommunity) {
  return `${community.platform}:${community.communityId}`;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", ...init });
  const payload = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok)
    throw new Error(
      payload.error ?? `Request failed (HTTP ${response.status}).`,
    );
  return payload;
}

export default function CommunitySettings({ onManageServers }: Props) {
  const [communities, setCommunities] = useState<DashboardCommunity[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [loading, setLoading] = useState(true);
  const [canLinkTelegram, setCanLinkTelegram] = useState<boolean | null>(null);
  const [telegramBot, setTelegramBot] = useState<TelegramBot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState("");
  const [linkCode, setLinkCode] = useState<LinkCode | null>(null);
  const [copied, setCopied] = useState(false);

  async function load() {
    setLoading(true);
    setTelegramBot(null);
    try {
      const payload = await api<{
        communities: DashboardCommunity[];
        canLinkTelegram: boolean;
        telegramBot?: TelegramBot;
      }>("/api/dashboard/communities");
      setCommunities(payload.communities ?? []);
      setCanLinkTelegram(payload.canLinkTelegram ?? null);
      setTelegramBot(payload.telegramBot ?? null);
      setError(null);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not load community settings.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function toggleFeature(
    community: DashboardCommunity,
    feature: CommunityFeatureKey,
  ) {
    const id = keyOf(community);
    const nextValue = !community.features[feature];
    setBusyKey(`${id}:${feature}`);
    setError(null);
    setCommunities((current) =>
      current.map((entry) =>
        keyOf(entry) === id
          ? { ...entry, features: { ...entry.features, [feature]: nextValue } }
          : entry,
      ),
    );
    try {
      const path = `/api/dashboard/communities/${community.platform}/${encodeURIComponent(community.communityId)}/features`;
      const result = await api<{ features: DashboardCommunity["features"] }>(
        path,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ features: { [feature]: nextValue } }),
        },
      );
      setCommunities((current) =>
        current.map((entry) =>
          keyOf(entry) === id ? { ...entry, features: result.features } : entry,
        ),
      );
    } catch (requestError) {
      setCommunities((current) =>
        current.map((entry) =>
          keyOf(entry) === id
            ? {
                ...entry,
                features: { ...entry.features, [feature]: !nextValue },
              }
            : entry,
        ),
      );
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not save that feature setting.",
      );
    } finally {
      setBusyKey("");
    }
  }

  async function createLinkCode() {
    setBusyKey("link-code");
    setError(null);
    try {
      setLinkCode(
        await api<LinkCode>("/api/dashboard/telegram/link-code", {
          method: "POST",
        }),
      );
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not create a Telegram link code.",
      );
    } finally {
      setBusyKey("");
    }
  }

  async function copyCommand() {
    if (!linkCode) return;
    try {
      await navigator.clipboard.writeText(linkCode.command);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Clipboard access is unavailable in this browser.");
    }
  }

  async function unlink(community: DashboardCommunity) {
    setBusyKey(`unlink:${keyOf(community)}`);
    setError(null);
    try {
      await api(
        `/api/dashboard/telegram/${encodeURIComponent(community.communityId)}`,
        { method: "DELETE" },
      );
      setCommunities((current) =>
        current.filter((entry) => keyOf(entry) !== keyOf(community)),
      );
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "Could not unlink Telegram.",
      );
    } finally {
      setBusyKey("");
    }
  }

  const visible = communities.filter(
    (community) => filter === "all" || community.platform === filter,
  );
  const botName = typeof telegramBot?.botTag === "string"
    ? telegramBot.botTag.match(/^@?([a-z][a-z0-9_]{1,28}bot)$/i)?.[1]
    : undefined;
  const botStatus = loading
    ? "Checking Telegram bot…"
    : telegramBot?.connected === false
      ? "Telegram bot offline"
      : telegramBot?.connected === true && botName
        ? `@${botName} · Online`
        : "Telegram bot status unavailable";
  return (
    <section className="mt-6 space-y-5" data-testid="community-settings">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="scanny-display text-3xl font-bold tracking-tight text-scanny-text sm:text-4xl">
            Communities
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-scanny-muted">
            Control which Scanny features run in each connected server, group,
            or channel.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            className="scanny-btn min-h-11"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          {onManageServers && (
            <button className="scanny-btn min-h-11" onClick={onManageServers}>
              <Server className="h-4 w-4" />
              Add to Discord
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-scanny-rose/30 bg-scanny-rose/10 px-4 py-3 text-sm text-scanny-rose"
        >
          {error}
        </div>
      )}

      {canLinkTelegram !== false && (
        <section className="scanny-panel rounded-2xl p-5 sm:p-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-scanny-cyan/20 bg-scanny-cyan/10 text-scanny-cyan">
                <Link2 className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h2 className="scanny-display text-lg font-semibold text-scanny-text">
                  Connect Telegram
                </h2>
                <p role="status" className="mt-1 break-all text-sm text-scanny-cyan">
                  {botStatus}
                </p>
                <p className="mt-1 max-w-2xl text-sm leading-6 text-scanny-muted">
                  Add Scanny to your group or channel first. Generate a one-time code, then post{" "}
                  <span className="font-mono text-scanny-text">/link CODE</span>{" "}
                  in the target group or channel as an admin. Codes expire after
                  ten minutes.
                </p>
              </div>
            </div>
            {canLinkTelegram && (
              <div className="flex shrink-0 flex-col gap-2">
                {telegramBot?.connected === true && botName && (
                  <a
                    className="scanny-btn scanny-btn-primary min-h-11"
                    href={`https://t.me/${botName}?startgroup=true`}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="link-telegram-community"
                  >
                    <ExternalLink className="h-4 w-4" />
                    Add to Telegram
                  </a>
                )}
                <button
                  className="scanny-btn min-h-11"
                  onClick={() => void createLinkCode()}
                  disabled={busyKey === "link-code"}
                >
                  {busyKey === "link-code" ? (
                    <LoaderCircle className="h-4 w-4 animate-spin" />
                  ) : (
                    <Link2 className="h-4 w-4" />
                  )}
                  Generate link code
                </button>
              </div>
            )}
          </div>
          {linkCode && (
            <div className="mt-5 flex flex-col gap-3 rounded-xl border border-scanny-accent/25 bg-scanny-accent/5 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="scanny-label">One-time command</p>
                <code className="mt-2 block break-all font-mono text-sm text-scanny-accent">
                  {linkCode.command}
                </code>
                <p className="mt-2 text-xs text-scanny-faint">
                  Expires{" "}
                  {new Date(linkCode.expiresAt).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  . Keep the code private until it is posted in the right
                  community.
                </p>
              </div>
              <button
                className="scanny-btn min-h-11 shrink-0"
                onClick={() => void copyCommand()}
              >
                {copied ? (
                  <Check className="h-4 w-4 text-scanny-accent" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
                {copied ? "Copied" : "Copy command"}
              </button>
            </div>
          )}
        </section>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-scanny-border pb-3">
        <div>
          <h2 className="scanny-display text-lg font-semibold text-scanny-text">
            Connected communities
          </h2>
          <p className="mt-1 text-xs text-scanny-muted">
            New feature settings start enabled to preserve existing behavior.
          </p>
        </div>
        {onManageServers && (
          <div className="flex rounded-xl border border-scanny-border bg-scanny-surface-muted p-1">
            {(["all", "discord", "telegram"] as const).map((value) => (
              <button
                key={value}
                onClick={() => setFilter(value)}
                className={`min-h-9 rounded-lg px-3 text-xs font-medium capitalize transition ${filter === value ? "bg-scanny-accent/15 text-scanny-accent" : "text-scanny-muted hover:text-scanny-text"}`}
              >
                {value === "all" ? "All" : value}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <div className="scanny-panel rounded-2xl p-7 text-sm text-scanny-muted">
          Loading connected communities…
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-scanny-border p-8 text-center">
          <Shield className="mx-auto h-5 w-5 text-scanny-faint" />
          <h3 className="scanny-display mt-3 text-lg font-semibold text-scanny-text">
            {communities.length
              ? "Nothing in this filter"
              : "No communities connected yet"}
          </h3>
          <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-scanny-muted">
            {communities.length
              ? "Choose another platform filter."
              : onManageServers
                ? "Install Scanny in one of your Discord servers, or link a Telegram group or channel above."
                : "Link a Telegram group or channel above."}
          </p>
          {!communities.length && onManageServers && (
            <button
              className="scanny-btn scanny-btn-primary mt-4 min-h-11"
              onClick={onManageServers}
            >
              Open server setup
              <Server className="h-4 w-4" />
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map((community) => (
            <article
              key={keyOf(community)}
              className="scanny-panel overflow-hidden rounded-2xl"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-scanny-border px-5 py-4 sm:px-6">
                <div className="flex min-w-0 items-center gap-3">
                  {community.iconUrl ? (
                    <img
                      src={community.iconUrl}
                      alt=""
                      className="h-10 w-10 rounded-xl object-cover"
                    />
                  ) : (
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-scanny-border bg-scanny-surface-muted font-mono text-xs uppercase text-scanny-muted">
                      {community.platform === "discord" ? "D" : "T"}
                    </div>
                  )}
                  <div className="min-w-0">
                    <h3 className="truncate font-semibold text-scanny-text">
                      {community.name}
                    </h3>
                    <p className="mt-1 font-mono text-[11px] uppercase tracking-wider text-scanny-faint">
                      {community.platform}
                      {community.chatType ? ` · ${community.chatType}` : ""}
                      {community.memberCount
                        ? ` · ${community.memberCount.toLocaleString()} members`
                        : ""}
                    </p>
                  </div>
                </div>
                {community.platform === "telegram" && (
                  <button
                    className="scanny-btn min-h-10 px-3 text-xs text-scanny-rose hover:border-scanny-rose/40"
                    onClick={() => void unlink(community)}
                    disabled={busyKey === `unlink:${keyOf(community)}`}
                  >
                    {busyKey === `unlink:${keyOf(community)}` ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Unlink className="h-3.5 w-3.5" />
                    )}
                    Unlink
                  </button>
                )}
              </div>
              <div className="divide-y divide-scanny-border/70">
                {FEATURES.map((feature) => {
                  const checked = community.features[feature.key];
                  const isBusy =
                    busyKey === `${keyOf(community)}:${feature.key}`;
                  return (
                    <div
                      key={feature.key}
                      className="flex min-h-[68px] items-center justify-between gap-4 px-5 py-3 sm:px-6"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-scanny-text">
                          {feature.label}
                        </p>
                        <p className="mt-1 text-xs text-scanny-faint">
                          {feature.description}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={checked}
                        aria-label={`${feature.label} for ${community.name}`}
                        onClick={() =>
                          void toggleFeature(community, feature.key)
                        }
                        disabled={Boolean(busyKey)}
                        className={`relative flex h-11 w-[60px] shrink-0 items-center rounded-full border p-1 transition ${checked ? "border-scanny-accent/40 bg-scanny-accent/15" : "border-scanny-border bg-scanny-surface-muted"}`}
                      >
                        <span
                          className={`flex h-8 w-8 items-center justify-center rounded-full transition ${checked ? "translate-x-[16px] bg-scanny-accent text-scanny-bg" : "translate-x-0 bg-scanny-surface-raised text-scanny-faint"}`}
                        >
                          {isBusy ? (
                            <LoaderCircle className="h-4 w-4 animate-spin" />
                          ) : checked ? (
                            <Check className="h-4 w-4" />
                          ) : null}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
              {community.platform === "discord" && community.canManageFeed && <DiscordFeedSettings guildId={community.communityId} />}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
