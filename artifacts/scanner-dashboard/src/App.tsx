import { peakText, topVerifiedCall, verifiedPeak } from "./callOutcomes";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Clock3,
  Flame,
  RefreshCw,
  Server,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  Users,
  Wallet,
  Zap,
} from "lucide-react";
import { useGetAdminWalletSession } from "@workspace/api-client-react";
import CallerPerformancePanel from "./CallerPerformancePanel";
import AdminPanel from "./AdminPanel";
import ScanDisplayPanel from "./ScanDisplayPanel";
import GuildsPanel from "./GuildsPanel";
import CopyAddressButton from "./CopyAddressButton";
import LiveDesk from "./LiveDesk";
import CommunityDashboard from "./CommunityDashboard";
import CommunitySettings from "./CommunitySettings";
import TradingAnalytics from "./TradingAnalytics";
import DashboardSummary from "./DashboardSummary";
import { workspaceAccess } from "./workspaceAccess";
import { TELEGRAM_BOT_URL } from "./LandingPage";
import MyPositions from "./MyPositions";
import VaultMeter from "./VaultMeter";
import DocumentLinks from "./DocumentLinks";
import type {
  CalloutFeedEntry,
  LeaderboardEntry,
  OverviewResponse,
} from "./types";

type TabId = "workspace" | "communities" | "trading" | "positions" | "performance" | "desk" | "feed" | "leaderboard" | "admin" | "guilds" | "cards";
type Timeframe = "7d" | "30d" | "all";
type SortBy = "hitRate" | "aggregateReturn" | "avgAth" | "calls";

function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `$${(value / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(value / 1_000).toFixed(2)}K`;
  if (abs >= 1) return `$${value.toFixed(2)}`;
  return `$${value.toPrecision(3)}`;
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unknown time"
    : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function timeAgo(value: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    certified: "border-scanny-accent/30 bg-scanny-accent/10 text-scanny-accent",
    eligible: "border-scanny-amber/30 bg-scanny-amber/10 text-scanny-amber",
    unqualified: "border-scanny-border bg-scanny-surface-muted text-scanny-muted",
    revoked: "border-scanny-rose/30 bg-scanny-rose/10 text-scanny-rose",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${
        styles[status] ?? styles.unqualified
      }`}
    >
      {status === "certified" && <ShieldCheck className="h-3 w-3" />}
      {status}
    </span>
  );
}

function StatTile({
  label,
  value,
  hint,
  icon: Icon,
  tone = "mint",
}: {
  label: string;
  value: string | number;
  hint: string;
  icon: typeof Activity;
  tone?: "mint" | "cyan" | "amber";
}) {
  const toneClass = {
    mint: "text-scanny-accent border-scanny-accent/20 bg-scanny-accent/10",
    cyan: "text-scanny-cyan border-scanny-cyan/20 bg-scanny-cyan/10",
    amber: "text-scanny-amber border-scanny-amber/20 bg-scanny-amber/10",
  }[tone];
  return (
    <div className="scanny-panel group relative overflow-hidden rounded-2xl p-4 transition hover:border-scanny-border-strong sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="scanny-label">{label}</p>
        <span className={`flex h-8 w-8 items-center justify-center rounded-lg border ${toneClass}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="scanny-display scanny-num mt-3 text-2xl font-bold text-white sm:text-3xl">
        {value}
      </p>
      <p className="mt-1.5 text-xs text-scanny-faint">{hint}</p>
    </div>
  );
}

function CalloutCard({ callout }: { callout: CalloutFeedEntry }) {
  const isPositive = (callout.netReturnPct ?? 0) >= 0;
  const peak = verifiedPeak(callout);
  return (
    <article className="scanny-panel scanny-fade-in group relative overflow-hidden rounded-2xl p-4 transition hover:border-scanny-border-strong sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="scanny-display text-xl font-bold tracking-tight text-white">
              ${callout.symbol}
            </h3>
            <span className="max-w-[240px] truncate text-xs text-scanny-muted">
              {callout.name}
            </span>
            {callout.caller && <StatusBadge status={callout.caller.certificationStatus} />}
          </div>
          <p className="mt-1.5 text-xs text-scanny-muted">
            {callout.caller
              ? `${callout.caller.displayName} · @${callout.caller.username}`
              : "Caller unavailable"}
            <span className="mx-2 text-scanny-border-strong">·</span>
            <span className="text-scanny-faint" title={formatTime(callout.calledAt)}>
              {timeAgo(callout.calledAt)}
            </span>
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-right">
            <p className="scanny-label">24h peak</p>
            <p className="scanny-num font-mono text-lg font-bold text-scanny-cyan">
              {peakText(callout)}
            </p>
          </div>
        </div>
      </div>

      {peak !== null && (
        <div className="scanny-meter mt-3">
          <span style={{ width: `${Math.min(100, peak * 20)}%` }} />
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: "Entry cap", value: formatUsd(callout.entryMarketCapUsd), cls: "text-scanny-text" },
          { label: "Current cap", value: formatUsd(callout.currentMarketCapUsd), cls: "text-scanny-text" },
          { label: "Current move", value: `${callout.currentMultiplier.toFixed(2)}×`, cls: "text-scanny-cyan" },
        ].map((cell) => (
          <div
            key={cell.label}
            className="rounded-xl border border-scanny-border/70 bg-scanny-surface-muted/70 p-3"
          >
            <p className="scanny-label">{cell.label}</p>
            <p className={`scanny-num mt-1 font-mono text-sm ${cell.cls}`}>{cell.value}</p>
          </div>
        ))}
        <div className="rounded-xl border border-scanny-border/70 bg-scanny-surface-muted/70 p-3">
          <p className="scanny-label">Scanner move</p>
          <p
            className={`scanny-num mt-1 font-mono text-sm ${
              isPositive ? "text-scanny-accent" : "text-scanny-rose"
            }`}
          >
            {callout.netReturnPct === null
              ? "—"
              : `${isPositive ? "+" : ""}${callout.netReturnPct.toFixed(1)}%`}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate font-mono text-[10px] text-scanny-faint">{callout.mint}</p>
          <CopyAddressButton
            address={callout.mint}
            label="Copy contract address"
            buttonText="Copy CA"
          />
        </div>
        <a
          href={`https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(callout.mint)}`}
          target="_blank"
          rel="noreferrer"
          className="scanny-btn min-h-9 px-3 text-[11px]"
        >
          View token <ArrowUpRight className="h-3 w-3" />
        </a>
      </div>
    </article>
  );
}

export default function App() {
  const session = useGetAdminWalletSession({ query: { retry: false } });
  const role = session.data?.role ?? null;
  const { discord, isTeam, managesServers, canAccessCommunities } = workspaceAccess(session.data);
  const home: TabId = managesServers ? "workspace" : "positions";
  const account = JSON.stringify([session.data?.walletAddress, session.data?.discordUserId, role]);
  const [activeTab, setActiveTab] = useState<TabId>(() => window.location.hash === "#scan-cards" ? "cards" : home);
  function selectTab(tab: TabId) {
    if (tab === "performance" || tab === "cards" || activeTab === "cards") {
      const url = new URL(window.location.href);
      url.hash = tab === "cards" ? "scan-cards" : "";
      window.history.replaceState(window.history.state, "", url);
      window.scrollTo({ top: 0 });
    }
    setActiveTab(tab);
  }
  useEffect(() => {
    function handleHash() {
      if (window.location.hash === "#scan-cards") setActiveTab("cards");
      else setActiveTab(current => current === "cards" ? home : current);
    }
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, [home]);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [callouts, setCallouts] = useState<CalloutFeedEntry[]>([]);
  const [timeframe, setTimeframe] = useState<Timeframe>("all");
  const [sortBy, setSortBy] = useState<SortBy>("hitRate");
  const [certifiedOnly, setCertifiedOnly] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);

  const request = useRef<AbortController | null>(null);
  const loadAll = useCallback(async () => {
    if (!isTeam || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setRefreshing(true);
    try {
      const [overviewResponse, leaderboardResponse, callsResponse] = await Promise.all([
        fetch("/api/overview", { signal }),
        fetch(`/api/callers/leaderboard?timeframe=${timeframe}&sortBy=${sortBy}`, { signal }),
        fetch("/api/calls", { signal }),
      ]);

      if (!overviewResponse.ok || !leaderboardResponse.ok || !callsResponse.ok) {
        throw new Error("Could not load the live caller data.");
      }

      const [overviewData, leaderboardData, callsData] = await Promise.all([
        overviewResponse.json(),
        leaderboardResponse.json(),
        callsResponse.json(),
      ]);
      if (signal.aborted) return;
      if (!overviewData || typeof overviewData !== "object" || Array.isArray(overviewData) ||
          !Array.isArray(leaderboardData?.entries) || !Array.isArray(callsData?.calls)) {
        throw new Error("The caller data response was incomplete.");
      }
      setLoadError(null);
      setOverview(overviewData);
      setLeaderboard(leaderboardData.entries ?? []);
      setCallouts(callsData.calls ?? []);
      setLastUpdatedAt(new Date());
    } catch (error) {
      if (signal.aborted) return;
      setLoadError(
        error instanceof Error ? error.message : "Could not load the live caller data.",
      );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRefreshing(false);
      }
    }
  }, [timeframe, sortBy, isTeam]);

  useEffect(() => {
    if (!isTeam) return;
    void loadAll();
    const timer = window.setInterval(() => void loadAll(), 30_000);
    return () => {
      window.clearInterval(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [isTeam, loadAll]);

  const visibleCallouts = callouts.filter(
    (callout) => !certifiedOnly || callout.caller?.certificationStatus === "certified",
  );

  const topCall = topVerifiedCall(visibleCallouts);

  const tabs: { id: TabId; label: string; icon: typeof Activity }[] = [
    ...(managesServers ? [{ id: "workspace" as const, label: "Dashboard", icon: Activity }] : []),
    { id: "positions", label: "Positions", icon: Wallet },
    ...(canAccessCommunities ? [
      { id: "communities" as const, label: "Communities", icon: Server },
      { id: "trading" as const, label: "Analytics", icon: TrendingUp },
    ] : []),
    ...(isTeam ? [
      { id: "desk" as const, label: "Live desk", icon: Activity },
      { id: "feed" as const, label: "Callout feed", icon: Zap },
      { id: "leaderboard" as const, label: "Leaderboard", icon: Users },
      { id: "performance" as const, label: "Caller P&L", icon: TrendingUp },
      { id: "admin" as const, label: "Caller admin", icon: ShieldCheck },
    ] : []),
    ...(discord ? [{ id: "guilds" as const, label: "Servers", icon: Server }] : []),
    { id: "cards", label: "Scan cards", icon: SlidersHorizontal },
  ];

  const showHero = isTeam && ["desk", "feed", "leaderboard", "admin", "guilds"].includes(activeTab);
  const showSummary = showHero || (isTeam && activeTab === "workspace");
  const compact = activeTab === "cards" || (isTeam && activeTab === "performance");
  const discordOnline = overview?.botStatus?.discord?.connected ?? false;
  const telegramOnline = overview?.botStatus?.telegram?.connected ?? false;

  return (
    <div className="scanny-grain min-h-screen text-scanny-text">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[420px] scanny-grid" />

      <header className="sticky top-0 z-20 border-b border-scanny-border/70 bg-scanny-bg/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <img src="/logo.svg" alt="" width={40} height={40} className="h-10 w-10 rounded-xl" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <img src="/wordmark.svg" alt="Scanny" className="h-6 w-auto" />
              </div>
              <p className={`mt-0.5 text-[11px] text-scanny-muted ${compact ? "hidden sm:block" : ""}`}>
                Solana caller feed · every call, tracked
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a href={TELEGRAM_BOT_URL} target="_blank" rel="noopener noreferrer"
              className="scanny-btn min-h-10" data-testid="dashboard-telegram" aria-label="Open Telegram commands">
              <Send className="h-4 w-4 text-scanny-cyan" aria-hidden="true" />
              Telegram
            </a>
            {isTeam && <>
            <span className="inline-flex items-center gap-2 rounded-full border border-scanny-accent/25 bg-scanny-accent/10 px-3 py-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-scanny-accent">
              {loadError ? (overview ? "Stale" : "Unavailable") : overview ? (
                <><span className="scanny-live-dot" />Live</>
              ) : "Loading"}
            </span>
            <div className={`${compact ? "hidden sm:flex" : "flex"} items-center gap-3 rounded-full border border-scanny-border bg-scanny-surface/70 px-3 py-1.5 text-[11px] text-scanny-muted`}>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    discordOnline ? "bg-scanny-accent" : "bg-scanny-faint"
                  }`}
                />
                Discord
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    telegramOnline ? "bg-scanny-accent" : "bg-scanny-faint"
                  }`}
                />
                TG {overview ? telegramOnline ? "online" : "offline" : "unknown"}
              </span>
            </div>
            {!compact && !(loadError && showSummary) && <button
              onClick={() => void loadAll()}
              disabled={refreshing}
              className="scanny-btn min-h-10"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              Refresh
            </button>}
            </>}
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-7xl px-4 pb-16 pt-6 sm:px-6">
        {showSummary && (
          <div className="mb-4">
            <DashboardSummary
              overview={overview}
              lastUpdatedAt={lastUpdatedAt}
              loading={refreshing}
              error={loadError}
              onRetry={loadAll}
            />
          </div>
        )}
        {showHero && overview && (
        <section className="grid gap-3 lg:grid-cols-[1.35fr_1fr]">
          <div className="scanny-panel scanny-accent-ring relative overflow-hidden rounded-2xl p-5 sm:p-7">
            <div className="flex items-center gap-2">
              <Flame className="h-3.5 w-3.5 text-scanny-amber" />
              <p className="scanny-label text-scanny-amber">Top verified call</p>
            </div>
            {topCall ? (
              <>
                <div className="mt-3 flex flex-wrap items-end gap-x-3 gap-y-1">
                  <h1 className="scanny-display scanny-gradient-text text-4xl font-bold leading-none sm:text-5xl">
                    ${topCall.symbol}
                  </h1>
                  <span className="scanny-num font-mono text-2xl font-bold text-scanny-cyan sm:text-3xl">
                    {topCall.athMultiplier.toFixed(2)}×
                  </span>
                  <span className="text-sm text-scanny-muted">24-hour market-cap peak</span>
                </div>
                <p className="mt-3 max-w-lg text-sm leading-6 text-scanny-muted">
                  <span className="text-scanny-text">
                    {topCall.caller?.displayName ?? "Unknown caller"}
                  </span>{" "}
                  called it at {formatUsd(topCall.entryMarketCapUsd)} market cap{" "}
                  {timeAgo(topCall.calledAt)}. It now sits at{" "}
                  {formatUsd(topCall.currentMarketCapUsd)}.
                </p>
                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <CopyAddressButton
                    address={topCall.mint}
                    label="Copy contract address"
                    buttonText="Copy CA"
                  />
                  <a
                    href={`https://www.geckoterminal.com/solana/tokens/${encodeURIComponent(topCall.mint)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="scanny-btn scanny-btn-primary min-h-10"
                  >
                    Open chart <ArrowUpRight className="h-3.5 w-3.5" />
                  </a>
                </div>
              </>
            ) : (
              <>
                <h1 className="scanny-display mt-3 text-3xl font-bold text-white sm:text-4xl">
                  {callouts.length ? "No verified outcomes in this selection" : "No live calls yet"}
                </h1>
                <p className="mt-2 max-w-md text-sm text-scanny-muted">
                  {callouts.length ? "Tracking and unverified calls stay out of the ranking." : "Press Submit on your Discord or Telegram preview to record a call."}
                </p>
              </>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <StatTile
              label="Recent callouts"
              value={callouts.length}
              hint="Latest tracked events"
              icon={Activity}
              tone="cyan"
            />
            <div className="scanny-panel flex flex-col justify-between rounded-2xl p-4 sm:p-5">
              <div className="flex items-start justify-between gap-3">
                <p className="scanny-label">Last callout</p>
                <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-scanny-cyan/20 bg-scanny-cyan/10 text-scanny-cyan">
                  <Clock3 className="h-4 w-4" />
                </span>
              </div>
              <div>
                <p className="scanny-display text-lg font-bold text-white">
                  {callouts[0] ? timeAgo(callouts[0].calledAt) : "—"}
                </p>
                <p className="mt-1 text-xs text-scanny-faint">
                  {lastUpdatedAt
                    ? `Updated ${lastUpdatedAt.toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}`
                    : "Waiting for data"}
                </p>
              </div>
            </div>
          </div>
        </section>
        )}
        {!compact && activeTab !== "positions" && <VaultMeter variant="dashboard" />}
        {/* Tabs as a segmented rail. */}
        <nav aria-label="Scanny workspace" className={`${compact ? "" : "mt-6"} grid grid-cols-3 gap-1.5 rounded-2xl border border-scanny-border/70 bg-scanny-surface/50 p-1.5 sm:flex sm:flex-wrap`}>
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => selectTab(tab.id)}
                aria-current={selected ? "page" : undefined}
                className={`inline-flex min-h-10 flex-1 flex-col items-center justify-center gap-1 rounded-xl px-1 py-2 text-[11px] font-medium transition sm:flex-row sm:gap-2 sm:px-3 sm:text-[13px] ${
                  selected
                    ? "bg-scanny-accent/15 text-scanny-accent shadow-[inset_0_0_0_1px_var(--scanny-accent-dim)]"
                    : "text-scanny-muted hover:bg-scanny-surface-raised/70 hover:text-scanny-text"
                }`}
              >
                <Icon className="h-4 w-4" />
                {tab.label}
              </button>
            );
          })}
        </nav>

        {managesServers && activeTab === "workspace" && <>
          <CommunityDashboard account={account} onNavigate={selectTab} />
        </>}
        {canAccessCommunities && activeTab === "communities" && (
          <CommunitySettings onManageServers={discord ? () => selectTab("guilds") : undefined} />
        )}
        {canAccessCommunities && activeTab === "trading" && <TradingAnalytics account={account} />}
        {activeTab === "positions" && <MyPositions account={account} isTeam={isTeam} hasDiscordSession={discord} />}
        {isTeam && activeTab === "performance" && <CallerPerformancePanel key={account} />}

        {isTeam && overview && activeTab === "desk" && (
          <LiveDesk
            callouts={callouts}
            certifiedOnly={certifiedOnly}
            onCertifiedOnlyChange={setCertifiedOnly}
            onOpenAdmin={() => setActiveTab("admin")}
            lastUpdatedAt={lastUpdatedAt}
            refreshing={refreshing}
          />
        )}

        {isTeam && overview && activeTab === "feed" && (
          <section className="mt-5 space-y-3">
            <div className="scanny-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
              <div>
                <h2 className="scanny-display text-base font-semibold text-white">
                  Recent caller activity
                </h2>
                <p className="mt-1 text-xs text-scanny-muted">
                  Callouts received through the connected bot channels.
                </p>
              </div>
              <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border border-scanny-border bg-scanny-surface-muted/60 px-3 text-xs text-scanny-muted transition hover:border-scanny-border-strong">
                <input
                  type="checkbox"
                  checked={certifiedOnly}
                  onChange={(event) => setCertifiedOnly(event.target.checked)}
                  className="accent-[var(--scanny-accent)]"
                />
                Certified callers only
              </label>
            </div>
            {visibleCallouts.length ? (
              <div className="grid gap-3 xl:grid-cols-2">
                {visibleCallouts.map((callout) => (
                  <CalloutCard key={callout.id} callout={callout} />
                ))}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-scanny-border p-14 text-center">
                <TrendingUp className="mx-auto h-6 w-6 text-scanny-faint" />
                <h3 className="mt-3 text-sm font-semibold text-scanny-text">
                  {callouts.length
                    ? "No certified caller activity in the latest results"
                    : "No callouts yet"}
                </h3>
                <p className="mt-1 text-xs text-scanny-faint">
                  Submitted calls will appear here as the bots receive them.
                </p>
              </div>
            )}
          </section>
        )}

        {isTeam && overview && activeTab === "leaderboard" && (
          <section className="mt-5 space-y-3">
            <div className="scanny-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-4">
              <div>
                <h2 className="scanny-display text-base font-semibold text-white">
                  Caller performance
                </h2>
                <p className="mt-1 text-xs text-scanny-muted">
                  Hit rate counts calls whose recorded market-cap peak reaches 1.5× the entry
                  market cap within 24 hours. Scanner moves do not show realized profit.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex gap-1 rounded-xl border border-scanny-border bg-scanny-surface-muted/60 p-1">
                  {(["7d", "30d", "all"] as const).map((value) => (
                    <button
                      key={value}
                      onClick={() => setTimeframe(value)}
                      className={`min-h-9 rounded-lg px-3 font-mono text-[11px] font-semibold uppercase tracking-wider transition ${
                        timeframe === value
                          ? "bg-scanny-accent/15 text-scanny-accent"
                          : "text-scanny-muted hover:text-scanny-text"
                      }`}
                    >
                      {value}
                    </button>
                  ))}
                </div>
                <select
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value as SortBy)}
                  className="min-h-10 rounded-xl border border-scanny-border bg-scanny-surface-muted px-3 text-xs text-scanny-text"
                >
                  <option value="hitRate">Sort: Hit rate</option>
                  <option value="calls">Sort: Total calls</option>
                  <option value="aggregateReturn">Sort: Aggregate move</option>
                  <option value="avgAth">Sort: Average peak</option>
                </select>
              </div>
            </div>
            <div className="scanny-panel overflow-x-auto rounded-2xl">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-scanny-border bg-scanny-surface-muted/60">
                  <tr>
                    {[
                      "#",
                      "Caller",
                      "Status",
                      `Calls (${timeframe})`,
                      `Hit rate ≥1.5× (${timeframe})`,
                      "Aggregate move",
                      "Best peak",
                      "",
                    ].map((heading) => (
                      <th key={heading} className="scanny-label px-4 py-3 font-medium">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-scanny-border/60">
                  {leaderboard.map((entry) => (
                    <tr key={entry.caller.id} className="transition hover:bg-scanny-surface-raised/40">
                      <td className="scanny-num px-4 py-3 font-mono font-bold text-scanny-faint">
                        {String(entry.rank).padStart(2, "0")}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-scanny-text">
                          {entry.caller.displayName}
                        </div>
                        <div className="font-mono text-[11px] text-scanny-muted">
                          @{entry.caller.username}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={entry.caller.certificationStatus} />
                      </td>
                      <td className="scanny-num px-4 py-3 font-mono text-scanny-text">
                        {entry.totalCalls}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className="scanny-num w-14 font-mono text-scanny-text">
                            {entry.hitRatePct.toFixed(1)}%
                          </span>
                          <span className="scanny-meter w-20">
                            <span style={{ width: `${Math.min(100, entry.hitRatePct)}%` }} />
                          </span>
                        </div>
                      </td>
                      <td
                        className={`scanny-num px-4 py-3 font-mono ${
                          entry.aggregateReturnPct >= 0 ? "text-scanny-accent" : "text-scanny-rose"
                        }`}
                      >
                        {entry.aggregateReturnPct > 0 ? "+" : ""}
                        {entry.aggregateReturnPct.toFixed(1)}%
                      </td>
                      <td className="scanny-num px-4 py-3 font-mono text-scanny-cyan">
                        {entry.bestAthMultiplier.toFixed(2)}×
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => setActiveTab("admin")}
                          className="scanny-btn min-h-9 px-3 text-[11px]"
                        >
                          Open admin
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!leaderboard.length && (
                <p className="p-10 text-center text-xs text-scanny-faint">
                  No caller activity recorded yet.
                </p>
              )}
            </div>
          </section>
        )}

        {isTeam && activeTab === "admin" && (
          <div className="mt-5">
            <AdminPanel />
          </div>
        )}

        {activeTab === "cards" && (
          <ScanDisplayPanel key={account} account={account} role={role} discord={!!session.data?.discordUserId} />
        )}
        {discord && activeTab === "guilds" && <GuildsPanel role={role} />}
      </main>
      <footer className="document-footer"><DocumentLinks /></footer>
    </div>
  );
}
