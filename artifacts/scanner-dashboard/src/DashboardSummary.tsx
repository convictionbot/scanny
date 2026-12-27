import { Award, Clock3, Users } from "lucide-react";
import type { OverviewResponse } from "./types";

export interface DashboardSummaryProps {
  overview: OverviewResponse | null;
  lastUpdatedAt: Date | null;
  loading?: boolean;
  error?: string | null;
  onRetry: () => void;
}

function countText(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat().format(value)
    : "—";
}

function refreshTime(value: Date): string {
  return value.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

export default function DashboardSummary({
  overview,
  lastUpdatedAt,
  loading = false,
  error = null,
  onRetry,
}: DashboardSummaryProps) {
  const warning = error && (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-scanny-amber" role="alert">
      <span>{overview ? "Refresh failed. These caller figures are stale." : "Caller data unavailable."}</span>
      <button type="button" className="scanny-btn" onClick={onRetry} disabled={loading}>
        {loading ? "Retrying…" : "Retry"}
      </button>
    </div>
  );

  if (!overview) {
    return (
      <section className="scanny-panel rounded-2xl p-4" data-testid="dashboard-summary" aria-busy={loading}>
        {warning || <p role="status">Loading caller data…</p>}
      </section>
    );
  }

  return (
    <section
      className="scanny-panel dashboard-summary overflow-hidden rounded-2xl p-4 sm:p-5"
      aria-labelledby="dashboard-summary-title"
      aria-busy={loading}
      data-testid="dashboard-summary"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="scanny-label">
            All time · One profile per caller per community · Stored certification, not payout standing
          </p>
          <h2
            id="dashboard-summary-title"
            className="scanny-display mt-1 text-lg font-bold text-scanny-text"
          >
            Caller summary
          </h2>
        </div>
        <p
          className="inline-flex items-center gap-1.5 text-xs text-scanny-muted"
          role="status"
          data-testid="summary-freshness"
        >
          <Clock3 className="h-3.5 w-3.5" />
          {lastUpdatedAt && <time dateTime={lastUpdatedAt.toISOString()}>Last successful refresh · {refreshTime(lastUpdatedAt)}</time>}
        </p>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 items-center gap-3 rounded-xl border border-scanny-border bg-scanny-surface-muted p-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-scanny-border-strong bg-scanny-violet/20 text-scanny-violet">
            <Award className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-scanny-muted">
              Certified profiles
            </p>
            <p
              className="scanny-num scanny-display mt-0.5 text-2xl font-bold text-scanny-text"
              data-testid="summary-certified"
            >
              {countText(overview.counts?.certifiedCallers)}
            </p>
          </div>
        </div>

        <div className="flex min-w-0 items-center gap-3 rounded-xl border border-scanny-border bg-scanny-surface-muted p-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-scanny-border-strong bg-scanny-cyan/20 text-scanny-cyan">
            <Users className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-scanny-muted">
              Eligible profiles
            </p>
            <p
              className="scanny-num scanny-display mt-0.5 text-2xl font-bold text-scanny-text"
              data-testid="summary-eligible"
            >
              {countText(overview.counts?.eligibleCallers)}
            </p>
          </div>
        </div>
      </div>

      {warning && <div className="mt-3">{warning}</div>}
    </section>
  );
}
