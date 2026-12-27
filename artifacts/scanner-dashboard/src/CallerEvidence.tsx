import type { AdminCallerDetailsResponsePayoutWalletStatus } from "@workspace/api-client-react";
import CopyAddressButton from "./CopyAddressButton";

type ReviewCounts = {
  legacyReviewCount?: number;
  unverifiedCallsCount?: number;
  totalCallsCount?: number;
  meetsAllAutomatedCriteria?: boolean;
};

export function countedPct(value: number | null | undefined, count: number | undefined): string {
  return count && value != null && Number.isFinite(value) ? `${value.toFixed(1)}%` : "—";
}

export function countedPeak(value: number | null | undefined, count: number | undefined): string {
  return count && value != null && Number.isFinite(value) ? `${value.toFixed(2)}×` : "—";
}

export function EvidenceReviewNotice({
  evaluation, certified = false, compact = false, scopeLabel,
}: { evaluation?: ReviewCounts; certified?: boolean; compact?: boolean; scopeLabel?: string }) {
  if (!evaluation) return null;
  const { legacyReviewCount, unverifiedCallsCount, totalCallsCount, meetsAllAutomatedCriteria } = evaluation;
  const legacy = legacyReviewCount ?? 0;
  const unverified = unverifiedCallsCount ?? 0;
  if (compact && !legacy && !unverified) return null;
  const hasCounts = legacyReviewCount !== undefined && unverifiedCallsCount !== undefined;
  return (
    <div data-testid="caller-evidence" className="space-y-1 text-xs text-scanny-muted">
      {scopeLabel && (legacy > 0 || unverified > 0) && <p className="font-semibold">{scopeLabel}</p>}
      {!compact && totalCallsCount === 0 && <p>No completed, verified results yet. A dash means no counted outcome, not a loss.</p>}
      {legacy > 0 && <p>{legacy} older calls awaiting evidence review.</p>}
      {unverified > 0 && <p>{unverified} unverified calls excluded from the rate.</p>}
      {!compact && legacy > 0 && unverified > 0 && <p>These review categories can overlap; do not add them.</p>}
      {!compact && !hasCounts && <p>Some evidence-review counts are unavailable.</p>}
      {!compact && certified && legacy > 0 && !meetsAllAutomatedCriteria && (
        <p className="rounded-lg border border-scanny-amber/40 bg-scanny-amber/10 p-3 text-scanny-text">
          Prior certification retained. Current verified evidence does not yet meet the automatic gate; older calls remain available for review.
        </p>
      )}
    </div>
  );
}

const walletLabels: Record<AdminCallerDetailsResponsePayoutWalletStatus, string> = {
  missing: "No payout address requested",
  unverified: "Requested address not verified",
  mismatch: "Requested and verified addresses conflict",
  verified: "Requested address matches verified identity",
  unavailable: "Wallet verification status unavailable",
};

export function PayoutWalletEvidence({
  address, status,
}: { address: string | null; status?: AdminCallerDetailsResponsePayoutWalletStatus }) {
  const state = status ?? "unavailable";
  const verified = state === "verified" && !!address;
  return (
    <div className="space-y-2 text-xs" data-testid="payout-wallet-evidence">
      <p className={verified ? "font-semibold text-scanny-positive" : "font-semibold text-scanny-amber"}>
        {verified ? walletLabels.verified : walletLabels[state === "verified" ? "unavailable" : state]}
      </p>
      {address && <code className="block break-all text-scanny-muted" data-testid="text-caller-payout-wallet">{address}</code>}
      {verified ? (
        <CopyAddressButton address={address} label="Copy verified requested address" buttonText="Copy verified address" dataTestId="button-copy-payout-wallet" />
      ) : (
        <p className="max-w-sm text-scanny-muted">
          {state === "unavailable" || state === "verified"
            ? "Refresh to check current verification. Do not use this address for payment while proof is unavailable."
            : "Before any payout, the caller must sign in as the same platform identity, link the wallet in Positions, and request that same address with /wallet in a private chat."}
        </p>
      )}
      <p className="text-scanny-muted">Wallet ownership alone is not payout eligibility or payment approval.</p>
    </div>
  );
}
