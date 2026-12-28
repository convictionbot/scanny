import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

type Request = {
  id: number;
  provider: "discord" | "telegram";
  subject: string;
  previous: string;
  replacement: string;
  requestedAt: string;
};

const path = "/api/admin/wallet-changes";

export default function WalletChangeReview({ account }: { account: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const queue = useQuery({
    queryKey: ["wallet-change-review", account],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }): Promise<Request[]> => {
      const response = await fetch(path, { cache: "no-store", credentials: "same-origin", signal });
      if (!response.ok) throw Error("Review unavailable");
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) throw Error("Invalid response");
      return rows;
    },
  });

  async function decide(row: Request, decision: "approve" | "reject", reason: string) {
    if (busy || reason.trim().length < 3) return;
    const label = decision === "approve" ? "Approve" : "Reject";
    if (!window.confirm([
      label + " wallet change for " + row.provider + " user " + row.subject + "?",
      "Current: " + row.previous, "Requested: " + row.replacement,
      "This decision will be logged. Payout requests stay unchanged.",
    ].join("\n\n"))) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(path, {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: row.id, decision, reason: reason.trim() }),
      });
      if (response.status === 409) {
        setMessage("This request is no longer available or requires another admin.");
      } else {
        if (!response.ok) throw Error();
        const receipt = await response.json();
        if (receipt.id !== row.id || receipt.decision !== decision) throw Error();
        setMessage("Request #" + row.id + (decision === "approve" ? " approved." : " rejected."));
      }
    } catch {
      setMessage("Could not confirm the decision. Check the queue before retrying.");
    } finally {
      await queue.refetch();
      setBusy(false);
    }
  }

  return (
    <section className="scanny-panel space-y-3 rounded-2xl p-5" aria-label="Wallet change review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-scanny-text">Wallet changes · Admin only</h2>
        <button className="scanny-btn min-h-10" disabled={busy || queue.isFetching} onClick={() => void queue.refetch()}>Refresh requests</button>
      </div>
      <p className="text-sm text-scanny-muted">Confirm the platform ID and both addresses with the account holder. Requests expire after 24 hours. Approval changes the linked wallet only.</p>
      {message && <p role="status">{message}</p>}
      {queue.isError ? <p role="alert">Could not load requests. Check your team access.</p>
        : queue.isLoading ? <p>Loading requests…</p>
        : !queue.data?.length ? <p>No pending wallet changes.</p>
        : queue.data.map(row => <article key={row.id} className="space-y-2 rounded-xl border border-scanny-border p-4 text-sm">
          <strong>#{row.id} · {row.provider} · {row.subject}</strong>
          <p>{new Date(row.requestedAt).toLocaleString()}</p>
          <p>Current <code className="break-all">{row.previous}</code></p>
          <p>Requested <code className="break-all text-scanny-cyan">{row.replacement}</code></p>
          <DecisionForm disabled={busy || queue.isFetching} submit={(choice, reason) => void decide(row, choice, reason)} />
        </article>)}
    </section>
  );
}

function DecisionForm({ disabled, submit }: {
  disabled: boolean;
  submit: (choice: "approve" | "reject", reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const locked = disabled || reason.trim().length < 3;
  return (
    <div className="flex flex-wrap gap-2">
      <input aria-label="Decision reason" className="min-h-10 min-w-0 flex-auto rounded-xl border border-scanny-border bg-scanny-surface-muted px-3"
        placeholder="Reason or support ticket" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} />
      <button type="button" className="scanny-btn min-h-10" disabled={locked} onClick={() => submit("reject", reason)}>Reject</button>
      <button type="button" className="scanny-btn scanny-btn-primary min-h-10" disabled={locked} onClick={() => submit("approve", reason)}>Approve change</button>
    </div>
  );
}
