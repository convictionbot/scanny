import { communityKey, useCommunityAnalytics } from "./useCommunityAnalytics";
import {
  Activity,
  ArrowRight,
  BarChart3,
  RefreshCw,
  Server,
  TrendingUp,
} from "lucide-react";
import type { CommunityTradingAnalytics } from "./types";

type Props = {
  account: string;
  onNavigate: (tab: "communities" | "trading") => void;
};

function formatPct(value: number) {
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function ActivityBars({ data }: { data: CommunityTradingAnalytics["daily"] }) {
  const points = data.slice(-14);
  const maxCalls = Math.max(1, ...points.map((point) => point.calls));
  if (!points.length) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-scanny-border text-sm text-scanny-faint">
        No call history in this range
      </div>
    );
  }
  return (
    <div
      className="flex h-40 items-end gap-2 border-b border-scanny-border px-1 pb-2"
      aria-label="Calls by day"
    >
      {points.map((point) => (
        <div
          key={point.day}
          className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1"
          title={`${point.day}: ${point.calls} calls, ${point.positiveCalls} reached 1.5×`}
        >
          <div className="flex h-full items-end">
            <span
              className="w-full rounded-t-sm bg-gradient-to-t from-scanny-accent/35 to-scanny-cyan"
              style={{
                height: `${point.calls ? Math.max(8, (point.calls / maxCalls) * 100) : 3}%`,
              }}
            />
          </div>
          <span className="truncate text-center font-mono text-[9px] text-scanny-faint">
            {point.day.slice(5)}
          </span>
        </div>
      ))}
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="min-w-0 border-l border-scanny-border pl-4 first:border-0 first:pl-0">
      <p className="scanny-label">{label}</p>
      <p className="scanny-num scanny-display mt-2 truncate text-2xl font-bold text-white sm:text-3xl">
        {value}
      </p>
      <p className="mt-1 text-xs text-scanny-faint">{hint}</p>
    </div>
  );
}

export default function CommunityDashboard({ account, onNavigate }: Props) {
  const {
    communities,
    selected,
    selectedKey,
    setSelectedKey,
    range,
    setRange,
    data,
    loading,
    refreshing,
    refresh,
    error,
  } = useCommunityAnalytics(account);
  const summary = data?.summary;
  return (
    <section className="mt-6 space-y-5" data-testid="community-dashboard">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="scanny-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Community dashboard
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-scanny-muted">
            See how submitted calls performed. Market moves alone do not show realized profit.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className="scanny-btn min-h-11"
            onClick={() => onNavigate("communities")}
          >
            <Server className="h-4 w-4" />
            Manage communities
          </button>
          <button
            className="scanny-btn scanny-btn-primary min-h-11"
            onClick={() => onNavigate("trading")}
          >
            <BarChart3 className="h-4 w-4" />
            Explore performance
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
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

      {loading ? (
        <div className="scanny-panel rounded-2xl p-8">
          <div className="h-5 w-48 animate-pulse rounded bg-scanny-surface-raised" />
          <div className="mt-5 h-44 animate-pulse rounded-xl bg-scanny-surface-raised/60" />
        </div>
      ) : error && !communities.length ? (
        <button className="scanny-btn" onClick={() => void refresh()}>
          Retry communities
        </button>
      ) : communities.length === 0 ? (
        <div className="scanny-panel rounded-2xl p-8 sm:p-10">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-scanny-accent/25 bg-scanny-accent/10 text-scanny-accent">
            <Server className="h-5 w-5" />
          </div>
          <h2 className="scanny-display mt-5 text-2xl font-semibold text-white">
            Connect your first community
          </h2>
          <p className="mt-2 max-w-xl text-sm leading-6 text-scanny-muted">
            Install Scanny in a Discord server or link a Telegram group/channel
            to start managing features and seeing its tracked call outcomes.
          </p>
          <button
            className="scanny-btn scanny-btn-primary mt-5 min-h-11"
            onClick={() => onNavigate("communities")}
          >
            Set up communities
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : (
        <>
          <div className="scanny-panel scanny-accent-ring overflow-hidden rounded-2xl">
            <div className="flex flex-col gap-4 border-b border-scanny-border p-5 sm:flex-row sm:items-center sm:justify-between sm:px-7">
              <div className="min-w-0">
                <p className="scanny-label">Selected community</p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <h2 className="scanny-display max-w-full truncate text-2xl font-bold text-white">
                    {selected?.name ?? "Choose a community"}
                  </h2>
                  <span className="rounded-md border border-scanny-border bg-scanny-surface-muted px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-scanny-muted">
                    {selected?.platform}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Choose community"
                  className="scanny-select min-h-11 max-w-full"
                  value={selectedKey}
                  onChange={(event) => setSelectedKey(event.target.value)}
                >
                  {communities.map((community) => (
                    <option
                      key={communityKey(community)}
                      value={communityKey(community)}
                    >
                      {community.name} · {community.platform}
                    </option>
                  ))}
                </select>
                <div className="flex rounded-xl border border-scanny-border bg-scanny-surface-muted p-1">
                  {(["7d", "30d", "all"] as const).map((value) => (
                    <button
                      key={value}
                      onClick={() => setRange(value)}
                      className={`min-h-9 rounded-lg px-3 font-mono text-[11px] uppercase tracking-wider transition ${range === value ? "bg-scanny-accent/15 text-scanny-accent" : "text-scanny-muted hover:text-white"}`}
                    >
                      {value === "all" ? "All" : value}
                    </button>
                  ))}
                </div>
                <button
                  aria-label="Refresh community data"
                  className="scanny-btn min-h-11 px-3"
                  onClick={() => void refresh()}
                  disabled={refreshing}
                >
                  <RefreshCw
                    className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
                  />
                </button>
              </div>
            </div>
            <div className="grid gap-6 p-5 sm:grid-cols-2 sm:p-7 lg:grid-cols-4">
              <Stat
                label="Counted calls"
                value={summary ? String(summary.calls) : "—"}
                hint={range === "all" ? "All recorded time" : `Last ${range}`}
              />
              <Stat
                label="Hit rate"
                value={
                  summary && summary.calls
                    ? `${summary.hitRatePct.toFixed(1)}%`
                    : "—"
                }
                hint="1.5× market cap within 24 hours"
              />
              <Stat
                label="Average peak"
                value={
                  summary && summary.calls
                    ? `${summary.averageAth.toFixed(2)}×`
                    : "—"
                }
                hint="24-hour market-cap multiple"
              />
              <Stat
                label="Average move"
                value={
                  summary && summary.calls
                    ? formatPct(summary.averageReturnPct)
                    : "—"
                }
                hint="Latest scanner readings"
              />
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-[1.25fr_0.75fr]">
            <section className="scanny-panel rounded-2xl p-5 sm:p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="scanny-display text-lg font-semibold text-white">
                    Call activity
                  </h2>
                  <p className="mt-1 text-xs text-scanny-muted">
                    Daily counted calls · last 14 active days
                  </p>
                </div>
                <Activity className="h-4 w-4 text-scanny-cyan" />
              </div>
              <div className="mt-6">
                <ActivityBars data={data?.daily ?? []} />
              </div>
            </section>
            <section className="scanny-panel flex flex-col justify-between rounded-2xl p-5 sm:p-6">
              <div>
                <div className="flex items-center gap-2 text-scanny-accent">
                  <TrendingUp className="h-4 w-4" />
                  <h2 className="scanny-display text-lg font-semibold text-white">
                    A quick read
                  </h2>
                </div>
                <p className="mt-4 text-sm leading-6 text-scanny-muted">
                  {summary?.calls
                    ? `${summary.positiveCalls} of ${summary.calls} counted calls reached 1.5× their entry market cap within 24 hours.`
                    : "Your community's Scanny-tracked calls and outcomes will appear here."}
                </p>
              </div>
              <button
                className="mt-6 inline-flex min-h-11 items-center justify-between border-t border-scanny-border pt-4 text-left text-sm font-medium text-scanny-accent hover:text-white"
                onClick={() => onNavigate("trading")}
              >
                Open full performance view
                <ArrowRight className="h-4 w-4" />
              </button>
            </section>
          </div>

          <section className="scanny-panel rounded-2xl p-5 sm:p-6">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="scanny-display text-lg font-semibold text-white">
                  Latest counted calls
                </h2>
                <p className="mt-1 text-xs text-scanny-muted">
                  Pending and unverified calls are excluded.
                </p>
              </div>
              <button
                className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-scanny-accent hover:text-white"
                onClick={() => onNavigate("trading")}
              >
                View all
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
            {data?.recent.length ? (
              <div className="mt-4 divide-y divide-scanny-border/70">
                {data.recent.slice(0, 5).map((call) => (
                  <div
                    key={call.id}
                    className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-white">${call.symbol}</p>
                      <p className="mt-1 truncate font-mono text-[10px] text-scanny-faint">
                        {call.mint}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-right">
                      <span className="text-xs text-scanny-muted">
                        {call.callerName ?? "Unknown caller"}
                      </span>
                      <span className="scanny-num font-mono text-sm font-semibold text-scanny-cyan">
                        {call.athMultiplier.toFixed(2)}× peak
                      </span>
                      <span className="w-20 text-xs text-scanny-faint">
                        {new Date(call.calledAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-5 rounded-xl border border-dashed border-scanny-border p-6 text-center text-sm text-scanny-faint">
                No counted calls in this range yet.
              </p>
            )}
          </section>
        </>
      )}
    </section>
  );
}
