import type { CommunityTradingAnalytics } from "./types";

export default function ActivityBars({ data }: { data: CommunityTradingAnalytics["daily"] }) {
  const points = data.slice(-14);
  const maxCalls = Math.max(1, ...points.map(point => point.calls));
  if (!points.length) {
    return (
      <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-scanny-border text-sm text-scanny-faint">
        No call history in this range
      </div>
    );
  }
  return (
    <ol className="activity-bars" aria-label="Calls by day">
      {points.map(point => {
        const label = `${point.day}: ${point.calls} calls, ${point.positiveCalls} reached 1.5×`;
        return (
          <li key={point.day} title={label}>
            <span className="sr-only">{label}</span>
            <span className="activity-bar" aria-hidden="true"
              style={{ height: `${point.calls ? Math.max(8, (point.calls / maxCalls) * 100) : 3}%` }} />
            <time dateTime={point.day} aria-hidden="true">{point.day.slice(5)}</time>
          </li>
        );
      })}
    </ol>
  );
}
