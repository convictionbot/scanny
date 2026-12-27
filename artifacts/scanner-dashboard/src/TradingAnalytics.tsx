import {
  Activity,
  ArrowUpRight,
  BarChart3,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import { communityKey, useCommunityAnalytics } from "./useCommunityAnalytics";

function usd(value: number) {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function Metric({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note: string;
}) {
  return (
    <div className="scanny-panel rounded-xl p-4">
      <p className="scanny-label">{label}</p>
      <p className="scanny-num scanny-display mt-3 text-2xl font-bold text-white">
        {value}
      </p>
      <p className="mt-1.5 text-xs text-scanny-faint">{note}</p>
    </div>
  );
}

export default function TradingAnalytics({ account }: { account: string }) {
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
  const daily = data?.daily.slice(-14) ?? [];
  const maxCalls = Math.max(1, ...daily.map((point) => point.calls));
  return (
    <section className="mt-6 space-y-5" data-testid="trading-analytics">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="scanny-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
            Call performance
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-scanny-muted">
            Market-cap outcomes for the selected community. These figures do not show realized profit.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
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
          <button
            className="scanny-btn min-h-11 px-3"
            onClick={() => void refresh()}
            disabled={refreshing}
            aria-label="Refresh analytics"
          >
            <RefreshCw
              className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
            />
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
        <div className="scanny-panel rounded-2xl p-8 text-sm text-scanny-muted">
          Loading call outcomes…
        </div>
      ) : !communities.length ? (
        <div className="scanny-panel rounded-2xl p-8 text-center">
          <BarChart3 className="mx-auto h-6 w-6 text-scanny-faint" />
          <h2 className="scanny-display mt-3 text-xl font-semibold text-white">
            No community data yet
          </h2>
          <p className="mt-2 text-sm text-scanny-muted">
            Connect a Discord server or Telegram community first.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-scanny-border pb-3">
            <div>
              <p className="scanny-label">Community</p>
              <h2 className="scanny-display mt-1 text-xl font-semibold text-white">
                {selected?.name}
              </h2>
            </div>
            <div className="flex rounded-xl border border-scanny-border bg-scanny-surface-muted p-1">
              {(["7d", "30d", "all"] as const).map((value) => (
                <button
                  key={value}
                  className={`min-h-9 rounded-lg px-3 font-mono text-[11px] uppercase tracking-wider transition ${range === value ? "bg-scanny-accent/15 text-scanny-accent" : "text-scanny-muted hover:text-white"}`}
                  onClick={() => setRange(value)}
                >
                  {value === "all" ? "All time" : value}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Metric
              label="Counted calls"
              value={data ? String(data.summary.calls) : "—"}
              note={range === "all" ? "All recorded time" : `Last ${range}`}
            />
            <Metric
              label="Hit rate"
              value={
                data?.summary.calls
                  ? `${data.summary.hitRatePct.toFixed(1)}%`
                  : "—"
              }
              note={`${data?.summary.positiveCalls ?? "—"} hits within 24 hours`}
            />
            <Metric
              label="Average peak"
              value={
                data?.summary.calls
                  ? `${data.summary.averageAth.toFixed(2)}×`
                  : "—"
              }
              note="24-hour market-cap multiple"
            />
            <Metric
              label="Best peak"
              value={
                data?.summary.calls
                  ? `${data.summary.bestAth.toFixed(2)}×`
                  : "—"
              }
              note="Highest 24-hour market-cap multiple"
            />
          </div>

          <div className="grid gap-4 xl:grid-cols-[1.2fr_0.8fr]">
            <section className="scanny-panel rounded-2xl p-5 sm:p-6">
              <div className="flex items-start justify-between">
                <div>
                  <h2 className="scanny-display text-lg font-semibold text-white">
                    Calls over time
                  </h2>
                  <p className="mt-1 text-xs text-scanny-muted">
                    Daily volume · last 14 active days
                  </p>
                </div>
                <Activity className="h-4 w-4 text-scanny-cyan" />
              </div>
              {daily.length ? (
                <div className="mt-6 flex h-44 items-end gap-2 border-b border-scanny-border px-1 pb-2">
                  {daily.map((point) => (
                    <div
                      key={point.day}
                      className="flex h-full min-w-0 flex-1 flex-col justify-end gap-1"
                      title={`${point.day}: ${point.calls} calls, ${point.positiveCalls} hits`}
                    >
                      <div className="flex h-full items-end">
                        <span
                          className="w-full rounded-t-sm bg-gradient-to-t from-scanny-accent/30 to-scanny-cyan"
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
              ) : (
                <div className="mt-6 flex h-44 items-center justify-center rounded-xl border border-dashed border-scanny-border text-sm text-scanny-faint">
                  No call history in this range
                </div>
              )}
            </section>
            <section className="scanny-panel flex flex-col justify-between rounded-2xl p-5 sm:p-6">
              <div>
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-scanny-accent" />
                  <h2 className="scanny-display text-lg font-semibold text-white">
                    Outcome definition
                  </h2>
                </div>
                <p className="mt-4 text-sm leading-6 text-scanny-muted">
                  A hit requires a verified market-cap peak of at least 1.5×
                  the submission entry within 24 hours. Pending and unverified calls are
                  excluded from the hit rate. Peaks do not establish a fill price.
                </p>
              </div>
              <div className="mt-6 border-t border-scanny-border pt-4">
                <p className="scanny-label">Average scanner move</p>
                <p
                  className={`scanny-num scanny-display mt-2 text-3xl font-bold ${(data?.summary.averageReturnPct ?? 0) >= 0 ? "text-scanny-accent" : "text-scanny-rose"}`}
                >
                  {data?.summary.calls
                    ? `${data.summary.averageReturnPct > 0 ? "+" : ""}${data.summary.averageReturnPct.toFixed(1)}%`
                    : "—"}
                </p>
              </div>
            </section>
          </div>

          <section className="scanny-panel overflow-hidden rounded-2xl">
            <div className="flex items-end justify-between gap-3 border-b border-scanny-border px-5 py-4 sm:px-6">
              <div>
                <h2 className="scanny-display text-lg font-semibold text-white">
                  Recent calls
                </h2>
                <p className="mt-1 text-xs text-scanny-muted">
                  Latest Scanny records for {selected?.name}.
                </p>
              </div>
              <ArrowUpRight className="h-4 w-4 text-scanny-faint" />
            </div>
            {data?.recent.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead className="bg-scanny-surface-muted/60">
                    <tr>
                      {[
                        "Token",
                        "Caller",
                        "Entry cap",
                        "Current",
                        "Peak",
                        "Scanner move",
                        "Called",
                      ].map((heading) => (
                        <th
                          key={heading}
                          className="scanny-label px-4 py-3 font-medium"
                        >
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-scanny-border/60">
                    {data.recent.map((call) => (
                      <tr
                        key={call.id}
                        className="transition hover:bg-scanny-surface-raised/40"
                      >
                        <td className="px-4 py-3">
                          <span className="font-semibold text-white">
                            ${call.symbol}
                          </span>
                          <span className="ml-2 font-mono text-[10px] text-scanny-faint">
                            {call.mint.slice(0, 6)}…{call.mint.slice(-4)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-scanny-muted">
                          {call.callerName ??
                            (call.callerUsername
                              ? `@${call.callerUsername}`
                              : "Unknown")}
                        </td>
                        <td className="scanny-num px-4 py-3 font-mono text-scanny-text">
                          {usd(call.entryMarketCapUsd)}
                        </td>
                        <td className="scanny-num px-4 py-3 font-mono text-scanny-text">
                          {usd(call.currentMarketCapUsd)}
                        </td>
                        <td className="scanny-num px-4 py-3 font-mono font-semibold text-scanny-cyan">
                          {call.athMultiplier.toFixed(2)}×
                        </td>
                        <td
                          className={`scanny-num px-4 py-3 font-mono ${call.netReturnPct >= 0 ? "text-scanny-accent" : "text-scanny-rose"}`}
                        >
                          {call.netReturnPct > 0 ? "+" : ""}
                          {call.netReturnPct.toFixed(1)}%
                        </td>
                        <td className="px-4 py-3 text-scanny-faint">
                          {new Date(call.calledAt).toLocaleString([], {
                            dateStyle: "medium",
                            timeStyle: "short",
                          })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="p-8 text-center text-sm text-scanny-faint">
                No tracked calls in this range.
              </p>
            )}
          </section>
        </>
      )}
    </section>
  );
}
