import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, RefreshCw } from "lucide-react";

export interface VaultMeterData {
  walletAddress: string;
  solscanUrl: string;
  goalUsd: number;
  totalUsd: number;
  remainingUsd: number;
  progressPct: number;
  reached: boolean;
  solBalance: number;
  solPriceUsd: number;
  solUsd: number;
  stableUsd: number;
  updatedAt: string;
  stale: boolean;
}

const POLL_MS = 30_000;

function formatMoney(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value);
}

function formatTick(value: number): string {
  if (value === 0) return "$0";
  if (value >= 1000) {
    const k = value / 1000;
    return `$${Number.isInteger(k) ? k : k.toFixed(1)}K`;
  }
  return `$${Math.round(value)}`;
}

function shortAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export default function VaultMeter({ variant = "landing" }: { variant?: "landing" | "dashboard" }) {
  const headingId = useId();
  const { data, isFetching: refreshing, isError, refetch } = useQuery({
    queryKey: ["vault-meter"],
    refetchInterval: POLL_MS,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }): Promise<VaultMeterData> => {
      const response = await fetch("/api/vault/meter", { cache: "no-store", signal });
      if (!response.ok) throw new Error("Vault unavailable.");
      const snapshot: VaultMeterData = await response.json();
      if (!snapshot?.walletAddress || !snapshot.solscanUrl || !Number.isFinite(Date.parse(snapshot.updatedAt)) ||
          ![snapshot.totalUsd, snapshot.goalUsd, snapshot.remainingUsd, snapshot.progressPct,
            snapshot.solBalance, snapshot.solUsd, snapshot.stableUsd].every(Number.isFinite)) {
        throw new Error("Incomplete vault snapshot.");
      }
      return snapshot;
    },
  });
  const cached = !!data && (isError || data.stale);
  const status = cached ? (
    <span>
      {isError ? "Refresh failed. " : ""}Cached balance from{" "}
      <time dateTime={data.updatedAt}>{new Date(data.updatedAt).toLocaleString()}</time>
    </span>
  ) : !data ? (
    <span>{isError ? "Vault balance unavailable." : "Checking vault balance…"}</span>
  ) : null;
  const action = cached || isError ? "Retry" : "Refresh";
  const total = data ? formatMoney(data.totalUsd) : "—";
  const goalUsd = data?.goalUsd ?? 10_000;
  const totalUsd = data?.totalUsd ?? 0;
  const remainingUsd = data?.remainingUsd ?? goalUsd;
  const progressPct = data?.progressPct ?? 0;
  const reached = !cached && data?.reached;

  if (variant === "dashboard") {
    return (
      <section
        className="scanny-panel mt-3 rounded-2xl p-4 sm:p-5"
        aria-labelledby={headingId}
        data-testid="vault-meter"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 id={headingId} className="scanny-label text-scanny-accent">
                Vault meter {data && `· ${formatMoney(goalUsd)} target`}
              </h2>
              {reached && (
                <span className="rounded-full border border-scanny-accent/40 bg-scanny-accent/15 px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-scanny-accent">
                  Goal reached
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-baseline gap-2">
              <span className="scanny-display scanny-num text-2xl font-bold text-scanny-text">
                {total}
              </span>
              <span className="font-mono text-xs text-scanny-muted">
                {data && `/ ${formatMoney(goalUsd)} (${progressPct.toFixed(1)}%)`}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs text-scanny-muted">
            {data && (
              <a
                href={data.solscanUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[11px] text-scanny-cyan hover:underline"
              >
                {shortAddress(data.walletAddress)}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={() => void refetch()}
              disabled={refreshing}
              className="scanny-btn min-h-8 px-2.5 text-[11px]"
              aria-label={`${action} vault balance`}
            >
              <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
              {action}
            </button>
          </div>
        </div>

        <progress
          className={`vault-progress vault-progress-dashboard mt-3 ${reached ? "is-full" : ""}`}
          aria-labelledby={headingId}
          max={goalUsd}
          value={data ? Math.min(totalUsd, goalUsd) : undefined}
        />

        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-scanny-muted"
          aria-live="polite"
        >
          {status ?? (data && (
            <>
              <span className="font-mono">
                {data.solBalance.toFixed(3)} SOL ({formatMoney(data.solUsd)})
                {data.stableUsd > 0 ? ` + ${formatMoney(data.stableUsd)} stables` : ""}
              </span>
              <span>
                {reached
                  ? "Vault target hit!"
                  : `${formatMoney(remainingUsd)} left to hit ${formatMoney(goalUsd)}`}
              </span>
            </>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section
      className={`vault-card ${reached ? "vault-card-reached" : ""}`}
      aria-labelledby={headingId}
      data-testid="vault-meter"
    >
      <div className="vault-top">
        <div>
          <div className="vault-kicker">
            {!status && <span className="vault-dot" aria-hidden="true" />}
            {cached ? "CACHED VAULT METER" : !data ? "VAULT METER" : reached ? "VAULT FULL" : "LIVE VAULT METER"}
          </div>
          <h2 id={headingId} className="vault-title">
            {!data ? "Vault balance" : cached ? `Vault target · ${formatMoney(goalUsd)}` : reached
              ? `${formatMoney(goalUsd)} goal reached!`
              : `Filling the vault to ${formatMoney(goalUsd)}`}
          </h2>
        </div>

        <div className="vault-amounts">
          <div className="vault-current" data-testid="vault-meter-total">
            {total}
          </div>
          <div className="vault-goal">
            {data && `of ${formatMoney(goalUsd)} (${progressPct.toFixed(1)}%)`}
          </div>
        </div>
      </div>

      {data && <div className="vault-bar-wrap">
        <progress
          className={`vault-progress ${reached ? "is-full" : ""}`}
          aria-labelledby={headingId}
          max={goalUsd}
          value={data ? Math.min(totalUsd, goalUsd) : undefined}
          data-testid="vault-meter-progress"
        />
        <div className="vault-ticks" aria-hidden="true">
          <span>{formatTick(0)}</span>
          <span>{formatTick(goalUsd * 0.25)}</span>
          <span>{formatTick(goalUsd * 0.5)}</span>
          <span>{formatTick(goalUsd * 0.75)}</span>
          <span>{formatTick(goalUsd)}</span>
        </div>
      </div>}

      <div className="vault-meta" aria-live="polite">
        <div className="vault-status">
          {status ?? (data && (
            <span>
              {reached
                ? `Target hit (${formatMoney(totalUsd)} in vault).`
                : `${formatMoney(remainingUsd)} to go · ${data.solBalance.toFixed(2)} SOL${
                    data.stableUsd > 0 ? ` + ${formatMoney(data.stableUsd)} USDC/USDT` : ""
                  }`}
            </span>
          ))}
        </div>

        <div className="vault-links">
          {data && (
            <a
              className="vault-address"
              href={data.solscanUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={`View ${data.walletAddress} on Solscan`}
            >
              Vault: {shortAddress(data.walletAddress)}
              <ExternalLink size={14} aria-hidden="true" />
            </a>
          )}
          <button
            type="button"
            className="vault-refresh"
            onClick={() => void refetch()}
            disabled={refreshing}
            aria-label={`${action} vault meter`}
          >
            <RefreshCw size={14} className={refreshing ? "animate-spin" : ""} aria-hidden="true" />
            {action}
          </button>
        </div>
      </div>
    </section>
  );
}
