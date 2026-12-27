import { useEffect, useRef } from "react";
import { useGetAdminCallMarketChart, getGetAdminCallMarketChartQueryKey } from "@workspace/api-client-react";
import { LoaderCircle, X } from "lucide-react";

type MarketChartDialogProps = {
  callId: number | null;
  onClose: () => void;
};

const usd = (value: number) =>
  `$${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

export default function MarketChartDialog({
  callId,
  onClose,
}: MarketChartDialogProps) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const chart = useGetAdminCallMarketChart(callId ?? 0, {
    query: {
      enabled: callId !== null,
      queryKey: getGetAdminCallMarketChartQueryKey(callId ?? 0),
      retry: false,
    },
  });

  useEffect(() => {
    if (callId === null) return;
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    closeButton.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      } else if (event.key === "Tab") {
        event.preventDefault();
        closeButton.current?.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      previousFocus?.focus();
    };
  }, [callId, onClose]);

  if (callId === null) return null;

  const candles = chart.data?.chart?.candles ?? [];
  const closes = candles.map((candle) => candle.close);
  const min = closes.length ? Math.min(...closes) : 0;
  const max = closes.length ? Math.max(...closes) : 0;
  const spread = max - min || 1;
  const points = closes
    .map((value, index) => {
      const x = closes.length < 2 ? 50 : (index / (closes.length - 1)) * 100;
      const y = 94 - ((value - min) / spread) * 84;
      return `${x},${y}`;
    })
    .join(" ");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="market-chart-title"
        data-testid="dialog-admin-market-chart"
        className="scanny-panel max-h-[calc(100dvh-2rem)] w-full max-w-3xl overflow-y-auto break-words p-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.18em] text-scanny-accent">
              Call market-cap history
            </p>
            <h2 id="market-chart-title" className="mt-1 text-lg font-semibold text-scanny-text">
              {chart.data
                ? `$${chart.data.call.symbol} · ${chart.data.call.name}`
                : "Loading coin chart"}
            </h2>
            {chart.data && (
              <p className="mt-1 text-xs text-scanny-muted" data-testid="text-market-chart-context">
                Called {new Date(chart.data.call.calledAt).toLocaleString()} by @{chart.data.call.callerUsername}
                {" · "}Entry cap {usd(chart.data.call.entryMarketCapUsd)}
              </p>
            )}
          </div>
          <button
            ref={closeButton}
            type="button"
            aria-label="Close market-cap chart"
            data-testid="button-close-market-chart"
            onClick={onClose}
            className="rounded-lg border border-scanny-border p-2 text-scanny-text hover:bg-scanny-surface-raised"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {chart.isLoading ? (
          <div className="mt-6 flex min-h-64 items-center justify-center gap-2 text-sm text-scanny-cyan" role="status" data-testid="status-market-chart-loading">
            <LoaderCircle className="h-4 w-4 animate-spin" /> Loading market-cap history…
          </div>
        ) : chart.isError ? (
          <div className="mt-6 flex min-h-64 items-center justify-center rounded-xl border border-scanny-amber/40 bg-scanny-amber/10 p-5 text-center text-sm text-scanny-amber" role="alert" data-testid="status-market-chart-error">
            Market-cap history is temporarily unavailable from the data provider.
          </div>
        ) : !candles.length ? (
          <div className="mt-6 flex min-h-64 items-center justify-center rounded-xl border border-dashed border-scanny-border p-5 text-center text-sm text-scanny-muted" role="status" data-testid="status-market-chart-empty">
            No market-cap history is available for this call yet.
          </div>
        ) : (
          <div className="mt-6 rounded-xl border border-scanny-border bg-scanny-surface-muted p-4" data-testid="chart-market-cap">
            <div className="mb-3 flex items-center justify-between text-xs">
              <span className="text-scanny-muted">{candles.length} samples · USD market cap</span>
              <span className="font-mono text-scanny-cyan">{usd(closes[closes.length - 1]!)}</span>
            </div>
            <svg
              viewBox="0 0 100 100"
              role="img"
              aria-label={`Market-cap history for ${chart.data?.call.symbol}`}
              className="h-64 w-full overflow-visible"
              preserveAspectRatio="none"
            >
              <line x1="0" y1="10" x2="100" y2="10" stroke="var(--scanny-border)" strokeWidth="0.6" />
              <line x1="0" y1="52" x2="100" y2="52" stroke="var(--scanny-border)" strokeWidth="0.6" />
              <line x1="0" y1="94" x2="100" y2="94" stroke="var(--scanny-border)" strokeWidth="0.6" />
              <polyline
                points={points}
                fill="none"
                stroke="var(--scanny-accent)"
                strokeWidth="1.4"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <div className="mt-2 flex justify-between font-mono text-[11px] text-scanny-faint">
              <span>{new Date(candles[0]!.timeSec * 1000).toLocaleString()}</span>
              <span>{new Date(candles[candles.length - 1]!.timeSec * 1000).toLocaleString()}</span>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
