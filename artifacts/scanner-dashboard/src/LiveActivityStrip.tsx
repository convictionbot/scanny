import { useEffect, useState } from "react";
import { Activity, ArrowUpRight, Clock3, RefreshCw } from "lucide-react";
import CallerProfileLink from "./CallerProfileLink";
import type { CalloutFeedEntry } from "./types";

import { activityIsStale, snapshotAge } from "./liveActivitySnapshot";

export default function LiveActivityStrip({ callouts, updatedAt, refreshing, error, onRefresh, onFeed, onAdmin }: {
  callouts: CalloutFeedEntry[];
  updatedAt: Date | null;
  refreshing: boolean;
  error: boolean;
  onRefresh: () => void;
  onFeed: () => void;
  onAdmin: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const age = snapshotAge(updatedAt?.getTime() ?? null, now);
  const stale = activityIsStale(age, error);
  const state = stale ? (updatedAt ? "Stale snapshot" : "Unavailable") : refreshing ? "Refreshing" : age === null ? "Connecting" : `Checked ${age}s ago`;
  return <section className="scanny-panel mb-4 overflow-hidden rounded-2xl" aria-label="Live caller activity">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-scanny-border px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <Activity className="h-4 w-4 shrink-0 text-scanny-cyan" />
        <h2 className="scanny-display font-bold text-scanny-text">Live activity</h2>
        <span className={`ml-1 flex items-center gap-1.5 text-xs ${stale ? "text-scanny-amber" : "text-scanny-muted"}`} data-testid="activity-freshness">
          {!stale && age !== null && <span className="scanny-live-dot" aria-hidden="true" />}
          {state}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="scanny-btn min-h-9 px-3 text-xs" onClick={onFeed}>See callouts <ArrowUpRight className="h-3 w-3" /></button>
        <button className="scanny-btn min-h-9 px-3 text-xs" onClick={onAdmin}>Review callers</button>
        <button className="scanny-btn min-h-9 px-3 text-xs" onClick={onRefresh} disabled={refreshing} aria-label="Refresh live activity"><RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} /></button>
      </div>
    </div>
    {callouts.length ? <div className="grid grid-cols-1 divide-y divide-scanny-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
      {callouts.slice(0, 3).map(call => <article key={call.id} className="scanny-fade-in min-w-0 px-4 py-3" data-testid={`activity-call-${call.id}`}>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-semibold text-scanny-text">${"$"}{call.symbol}</span>
          <time className="flex shrink-0 items-center gap-1 text-xs text-scanny-muted" dateTime={call.calledAt}><Clock3 className="h-3 w-3" />{new Date(call.calledAt).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})}</time>
        </div>
        <div className="mt-1 text-xs text-scanny-muted">{call.caller ? <CallerProfileLink profileId={call.caller.profileId}>{call.caller.displayName || call.caller.username}</CallerProfileLink> : "Caller unavailable"}</div>
      </article>)}
    </div> : <p className="px-4 py-3 text-xs text-scanny-muted">{error ? "Couldn't load the feed. Retry to check for callouts." : updatedAt ? "No recorded callouts in the latest snapshot." : "Waiting for the first successful feed response."}</p>}
    <p className="border-t border-scanny-border px-4 py-2 text-[11px] text-scanny-muted">Latest recorded callouts · checks every 30 seconds · not a streaming trade or payout feed{stale ? " · last known data" : ""}</p>
  </section>;
}
