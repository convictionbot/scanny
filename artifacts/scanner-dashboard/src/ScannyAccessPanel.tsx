import { useEffect, useRef, useState } from "react";
import { Ban, RotateCw, ShieldCheck } from "lucide-react";
import { moderationRequest, readScannyAccess, scannyAccessUrl, validModerationReason, type ScannyAccessState } from "./scannyAccess";

export default function ScannyAccessPanel({ profileId, displayName, username }: {
  profileId: number; displayName: string; username: string;
}) {
  const [status, setStatus] = useState<ScannyAccessState | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const current = useRef<AbortController | null>(null);
  const url = scannyAccessUrl(profileId);

  async function refresh() {
    if (!url || current.current) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true); setError(null); setConfirming(false); setReason(""); setFeedback(null);
    try {
      const next = await readScannyAccess(url, controller.signal);
      if (current.current === controller && !controller.signal.aborted) setStatus(next);
    } catch (caught) {
      if (current.current === controller && !controller.signal.aborted) {
        setStatus(null);
        setError(caught instanceof Error ? caught.message : "Access status unavailable.");
      }
    } finally {
      if (current.current === controller) { current.current = null; setBusy(false); }
    }
  }

  // The parent keys this component by the exact loaded group profile. Abort old
  // readbacks on profile/account changes and never apply them to a new profile.
  useEffect(() => {
    if (url) void refresh();
    else { setBusy(false); setError("Invalid profile."); }
    return () => { current.current?.abort(); current.current = null; };
  }, [url]);

  async function submit() {
    if (!url || !status || !confirming || error || busy || current.current) return;
    const request = moderationRequest(status, reason);
    if (!request) return;
    const controller = new AbortController();
    current.current = controller;
    setBusy(true); setError(null); setFeedback(null);
    let accepted = false;
    try {
      await readScannyAccess(url, controller.signal, request);
      accepted = true;
      if (controller.signal.aborted || current.current !== controller) return;
      const verified = await readScannyAccess(url, controller.signal);
      if (controller.signal.aborted || current.current !== controller) return;
      setStatus(verified);
      setConfirming(false); setReason("");
      const matches = verified.banned === (request.action === "ban");
      setFeedback(matches ? (verified.banned ? "Scanny access is restricted. Status confirmed." : "Scanny access restored. Status confirmed.") :
        "The current state differs from the requested change. Another change may have occurred; review the status.");
    } catch (caught) {
      if (controller.signal.aborted || current.current !== controller) return;
      setStatus(null); setConfirming(false); setReason("");
      setError((accepted ? "The write returned, but its readback failed. " : "The change was not confirmed. ") +
        (caught instanceof Error ? caught.message : "Refresh to check access before trying again."));
    } finally {
      if (current.current === controller) { current.current = null; setBusy(false); }
    }
  }

  const actionLabel = status?.banned ? "Unban from Scanny" : "Ban from Scanny";
  return <section className="scanny-panel rounded-2xl p-4 sm:p-5" data-testid="scanny-access-panel" aria-busy={busy}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="scanny-label">Account moderation · Team only</p>
        <h3 className="scanny-display mt-1 text-lg font-semibold text-scanny-text">Scanny access</h3>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-scanny-muted">Account-wide across communities and currently verified linked accounts. Does not change certification, earned rewards or payout eligibility.</p>
      </div>
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold ${status && !error ? status.banned ? "border-scanny-rose/30 text-scanny-rose" : "border-scanny-accent/30 text-scanny-accent" : "border-scanny-border text-scanny-muted"}`} data-testid="scanny-access-status" role="status">
        {busy ? "Checking…" : error || !status ? "Unavailable" : status.banned ? <><Ban className="h-3.5 w-3.5" />Restricted</> : <><ShieldCheck className="h-3.5 w-3.5" />Not banned</>}
      </span>
    </div>
    {status && !error && status.updatedAt && <div className="mt-3 rounded-lg border border-scanny-border p-3 text-xs text-scanny-muted">
      <p>Last decision · <time dateTime={status.updatedAt}>{new Date(status.updatedAt).toLocaleString()}</time></p>
      {status.reason && <p className="mt-1 break-words">Private audit reason: {status.reason}</p>}
    </div>}
    {error && <p className="mt-3 text-xs text-scanny-amber" role="alert">{error}</p>}
    {feedback && <p className="mt-3 text-xs text-scanny-muted" role="status">{feedback}</p>}
    {!confirming ? <div className="mt-4 flex flex-wrap gap-2">
      <button type="button" data-testid="button-scanny-access-action" disabled={busy || !status || !!error}
        onClick={() => { setConfirming(true); setReason(""); setFeedback(null); }}
        className={`scanny-btn min-h-11 ${status?.banned ? "text-scanny-accent" : "border-scanny-rose/40 text-scanny-rose"} disabled:cursor-not-allowed disabled:opacity-50`}>
        {status?.banned ? <ShieldCheck className="h-4 w-4" /> : <Ban className="h-4 w-4" />}{!status ? "Scanny access action" : actionLabel}
      </button>
      <button type="button" className="scanny-btn min-h-11" onClick={() => void refresh()} disabled={busy}><RotateCw className="h-4 w-4" />Refresh status</button>
    </div> : status && <div className="mt-4 rounded-xl border border-scanny-amber/40 bg-scanny-amber/10 p-4">
      <h4 className="font-semibold text-scanny-text">{actionLabel} for {displayName} (@{username})?</h4>
      <p className="mt-1 text-xs leading-5 text-scanny-muted">{status.banned ?
        "Restores restricted access for this platform account and its currently verified linked identities across all communities." :
        "Restricts new live scans, refreshes, P&L quotes and submissions for this platform account and its currently verified linked identities across all communities. Help, appeals, account history and earned rewards remain available."}</p>
      <label htmlFor="scanny-access-reason" className="mt-3 block text-xs font-semibold text-scanny-text">Private audit reason (3–500 characters)</label>
      <textarea id="scanny-access-reason" data-testid="input-scanny-access-reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={500}
        disabled={busy} rows={3} className="mt-1 w-full rounded-xl border border-scanny-border bg-scanny-surface-muted p-3 text-sm text-scanny-text" />
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={`scanny-btn min-h-11 ${status.banned ? "text-scanny-accent" : "border-scanny-rose/40 text-scanny-rose"} disabled:opacity-50`}
          disabled={busy || !validModerationReason(reason)} onClick={() => void submit()} data-testid="button-confirm-scanny-access">{busy ? "Verifying…" : `Confirm ${actionLabel.toLowerCase()}`}</button>
        <button type="button" className="scanny-btn min-h-11" disabled={busy} onClick={() => { setConfirming(false); setReason(""); }}>Cancel</button>
      </div>
    </div>}
  </section>;
}
