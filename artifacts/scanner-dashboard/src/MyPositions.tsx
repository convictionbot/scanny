import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import {
  ArrowUpRight,
  Check,
  ExternalLink,
  RefreshCw,
  Wallet,
} from "lucide-react";
import {
  getGetUserWalletIdentityQueryKey,
  useCreateTelegramPositionLinkCode,
  useCreateUserWalletLinkChallenge,
  useGetAdminUserPositions,
  useGetUserPositions,
  useRefreshUserPositions,
  useVerifyUserWalletLink,
} from "@workspace/api-client-react";
import type { UserPositionView } from "./types";

function formatUsd(value: number | null): string {
  return value === null || !Number.isFinite(value)
    ? "—"
    : value.toLocaleString(undefined, {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      });
}

function formatTokens(value: number): string {
  return value.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

function formatTime(value: string | null): string {
  if (!value) return "Not synced yet";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? "Not synced yet"
    : parsed.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function getErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object" || !("status" in error)) return null;
  const status = Number((error as { status?: unknown }).status);
  return Number.isInteger(status) ? status : null;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === "object" && "error" in data) {
      const message = (data as { error?: unknown }).error;
      if (typeof message === "string") return message;
    }
  }
  return error instanceof Error ? error.message : fallback;
}

function looksLikeSolanaAddress(value: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value.trim());
}

function PositionTable({ positions }: { positions: UserPositionView[] }) {
  if (!positions.length) {
    return (
      <div className="rounded-xl border border-dashed border-scanny-border px-5 py-10 text-center">
        <Wallet
          className="mx-auto h-5 w-5 text-scanny-faint"
          aria-hidden="true"
        />
        <p className="mt-3 text-sm font-semibold text-scanny-text">
          No positions found
        </p>
        <p className="mt-1 text-xs text-scanny-muted">
          Refresh to scan recent finalized swaps for this wallet.
        </p>
      </div>
    );
  }

  return (
    <div className="scanny-panel overflow-x-auto rounded-2xl">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="border-b border-scanny-border bg-scanny-surface-muted/60">
          <tr>
            {[
              "Token",
              "State",
              "Remaining",
              "Value",
              "Realized PnL",
              "Unrealized PnL",
              "Last trade",
            ].map((heading) => (
              <th key={heading} className="scanny-label px-4 py-3 font-medium">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-scanny-border/60">
          {positions.map((position) => (
            <tr
              key={`${position.mint}:${position.firstBuyAt}`}
              className="transition hover:bg-scanny-surface-raised/40"
            >
              <td className="px-4 py-3">
                <div className="font-mono font-semibold text-scanny-text">
                  {position.mint.slice(0, 5)}…{position.mint.slice(-5)}
                </div>
                <div className="mt-1 text-[11px] text-scanny-faint">
                  {position.numBuys} buys · {position.numSells} sells
                </div>
              </td>
              <td className="px-4 py-3">
                <span
                  className={`rounded-full border px-2 py-1 font-mono text-[11px] uppercase tracking-wider ${position.status === "open" ? "border-scanny-accent/30 bg-scanny-accent/10 text-scanny-accent" : "border-scanny-border bg-scanny-surface-muted text-scanny-muted"}`}
                >
                  {position.status}
                </span>
              </td>
              <td className="scanny-num px-4 py-3 font-mono text-scanny-text">
                {position.status === "open"
                  ? formatTokens(position.remainingTokens)
                  : "—"}
              </td>
              <td className="scanny-num px-4 py-3 font-mono text-scanny-text">
                {position.status === "open"
                  ? formatUsd(position.currentValueUsd)
                  : "—"}
              </td>
              <td
                className={`scanny-num px-4 py-3 font-mono ${position.realizedPnlUsd === null ? "text-scanny-muted" : position.realizedPnlUsd >= 0 ? "text-scanny-positive" : "text-scanny-rose"}`}
              >
                {formatUsd(position.realizedPnlUsd)}
              </td>
              <td
                className={`scanny-num px-4 py-3 font-mono ${position.unrealizedPnlUsd === null ? "text-scanny-muted" : position.unrealizedPnlUsd >= 0 ? "text-scanny-positive" : "text-scanny-rose"}`}
              >
                {position.status === "open"
                  ? formatUsd(position.unrealizedPnlUsd)
                  : "—"}
              </td>
              <td className="px-4 py-3 text-scanny-muted">
                {formatTime(position.lastTradeAt)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function MyPositions({
  discordUserId,
  signedWallet,
  account,
  isTeam,
  hasDiscordSession,
  hasTelegramSession,
}: {
  discordUserId?: string | null;
  signedWallet?: string | null;
  account: string;
  isTeam: boolean;
  hasDiscordSession: boolean;
  hasTelegramSession?: boolean;
}) {
  const queryClient = useQueryClient();
  const positions = useGetUserPositions({
    query: { queryKey: ["self-positions", account], retry: false, gcTime: 0 },
  });
  const refresh = useRefreshUserPositions();
  const linkChallenge = useCreateUserWalletLinkChallenge();
  const verifyLink = useVerifyUserWalletLink();
  const telegramLink = useCreateTelegramPositionLinkCode();
  const [supportInput, setSupportInput] = useState("");
  const [supportWallet, setSupportWallet] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [telegramDeepLink, setTelegramDeepLink] = useState<string | null>(null);
  const supportPositions = useGetAdminUserPositions(supportWallet, {
    query: {
      queryKey: ["support-positions", account, supportWallet],
      enabled: isTeam && !!supportWallet,
      retry: false,
      gcTime: 0,
    },
  });

  const linkRequired = getErrorStatus(positions.error) === 409;
  const snapshot = positions.isError ? undefined : positions.data;
  const linkedWallet = snapshot?.walletAddress ?? null;
  const isBusy = signing || linkChallenge.isPending || verifyLink.isPending;

  async function connectDiscordWallet() {
    if (isBusy) return;
    setSigning(true);
    setActionError(null);
    setFeedback(null);
    try {
      const provider = window.phantom?.solana ?? window.solana;
      if (!provider)
        throw new Error("Unlock a compatible Solana wallet, then retry.");
      if (typeof provider.signMessage !== "function") {
        throw new Error("This wallet does not support message signing.");
      }
      const connection = await provider.connect();
      const address =
        connection.publicKey?.toString() ?? provider.publicKey?.toString();
      if (!address) throw new Error("The wallet did not provide an address.");
      if (linkedWallet) {
        if (address === linkedWallet) throw new Error("Select a different address in your wallet app, then try again.");
        if (!window.confirm([
          "Change the wallet linked to your Discord account?",
          "Current wallet: " + linkedWallet,
          "New wallet: " + address,
          "Your positions will reflect the new wallet. Telegram links and payout requests stay unchanged.",
        ].join("\n\n"))) return;
      }
      const challenge = await linkChallenge.mutateAsync({
        data: { walletAddress: address },
      });
      if (!discordUserId || !challenge.message.split("\n").includes("Discord User: " + discordUserId)
          || provider.publicKey?.toString() !== address) {
        throw new Error("The account or wallet changed. Reload and check both before signing.");
      }
      const signed = await provider.signMessage(
        new TextEncoder().encode(challenge.message),
        "utf8",
      );
      if (provider.publicKey?.toString() !== address) {
        throw new Error("The connected wallet changed before verification.");
      }
      await verifyLink.mutateAsync({
        data: {
          walletAddress: address,
          nonce: challenge.nonce,
          signature: Array.from(signed.signature),
        },
      });
      if (linkedWallet) {
        // Drop cached positions, community data and any old Telegram link.
        window.location.reload();
        return;
      }
      void queryClient.invalidateQueries({ queryKey: getGetUserWalletIdentityQueryKey() });
      await positions.refetch();
      setFeedback("Wallet linked to your Discord account.");
    } catch (error) {
      setActionError(getErrorMessage(error, "Wallet link failed."));
    } finally {
      setSigning(false);
    }
  }

  async function refreshPositions() {
    setActionError(null);
    setFeedback(null);
    try {
      const result = await refresh.mutateAsync();
      await positions.refetch();
      setFeedback(
        `${result.recordedTrades} new swap${result.recordedTrades === 1 ? "" : "s"} recorded.`,
      );
    } catch (error) {
      setActionError(getErrorMessage(error, "Could not refresh positions."));
    }
  }

  async function connectTelegram() {
    setActionError(null);
    setFeedback(null);
    try {
      const result = await telegramLink.mutateAsync();
      if (!result.deepLink) {
        throw new Error(
          "Telegram linking is unavailable while the bot is offline.",
        );
      }
      setTelegramDeepLink(result.deepLink);
    } catch (error) {
      setActionError(
        getErrorMessage(error, "Could not create a Telegram link."),
      );
    }
  }

  function openSupportLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isTeam && looksLikeSolanaAddress(supportInput))
      setSupportWallet(supportInput.trim());
  }

  return (
    <section className="mt-5 space-y-4" data-testid="user-positions">
      <div className="scanny-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
        <div>
          <p className="scanny-label text-scanny-cyan">Solana · read only</p>
          <h1 className="scanny-display mt-2 text-2xl font-bold text-scanny-text">
            Positions
          </h1>
          <p className="mt-1 text-sm text-scanny-muted">
            Finalized wallet swaps, open balances, and latest public-market
            quotes.
          </p>
          {(signedWallet || linkedWallet) && (
            <div className="mt-3 text-sm text-scanny-text">
              <strong>{signedWallet ? "Signed-in wallet" : "Linked wallet"}</strong>
              <code className="mt-1 block break-all text-scanny-cyan">{signedWallet || linkedWallet}</code>
            </div>
          )}
          <div className="mt-3 max-w-xl rounded-xl border border-scanny-border bg-scanny-surface-muted p-3 text-xs text-scanny-muted">
            <p className="font-semibold text-scanny-text">Payout wallet verification</p>
            <p className="mt-1">
              {linkedWallet
                ? "This wallet is available for your positions. "
                : signedWallet
                  ? (linkRequired ? "Link this wallet to Telegram below to see positions. " : "You signed in with this wallet. ")
                : hasTelegramSession
                  ? "First, sign in with the Solana wallet you control and use Positions → Link Telegram with this same Telegram account. "
                  : "Start by linking the wallet you control. "}
              {hasTelegramSession
                ? "Use the same Telegram identity you called with. "
                : "Use the same platform identity you called with; link Telegram here if needed. "}
              Then request that exact verified address with <code>/wallet</code> in a private Scanny chat, even if you registered an older address.
              Linking or requesting a wallet does not approve payment.{" "}
              <a className="text-scanny-cyan underline" href="/rules.html#support">Wallet help</a>
            </p>
          </div>
          {snapshot && (
            <p className="mt-1 text-[11px] text-scanny-faint">
              Last synced {formatTime(snapshot.lastSyncedAt)}
            </p>
          )}
        </div>
        {linkedWallet && (
          <button
            type="button"
            onClick={() => void refreshPositions()}
            disabled={isBusy || refresh.isPending}
            className="scanny-btn scanny-btn-primary min-h-10"
          >
            <RefreshCw
              className={`h-4 w-4 ${refresh.isPending ? "animate-spin" : ""}`}
            />
            Refresh positions
          </button>
        )}
      </div>

      {(linkedWallet || linkRequired) && hasDiscordSession && (
        <div className="scanny-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
          <div>
            <h2 className="scanny-display text-base font-semibold text-scanny-text">
              {linkedWallet ? "Change your Solana wallet" : "Connect your Solana wallet"}
            </h2>
            <p className="mt-1 max-w-2xl text-sm text-scanny-muted">
              {linkedWallet
                ? "Select the new address in your wallet app, then confirm and sign. This changes only your Discord link. Check your payout request separately with /wallet."
                : "Sign a one-time message to link the wallet that owns your positions. No transaction is sent."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void connectDiscordWallet()}
            disabled={isBusy || refresh.isPending || telegramLink.isPending}
            className="scanny-btn scanny-btn-primary min-h-10"
          >
            <Wallet className="h-4 w-4" />
            {isBusy ? "Verifying…" : linkedWallet ? "Change wallet" : "Link wallet"}
          </button>
        </div>
      )}

      {positions.isLoading && (
        <div className="scanny-panel rounded-2xl p-8 text-sm text-scanny-muted">
          Loading your positions…
        </div>
      )}
      {positions.isError && !linkRequired && (
        <div
          role="alert"
          className="rounded-xl border border-scanny-rose/30 bg-scanny-rose/10 px-4 py-3 text-sm text-scanny-rose"
        >
          {getErrorMessage(positions.error, "Could not load positions.")}
        </div>
      )}
      {snapshot && <PositionTable positions={snapshot.positions} />}

      {linkedWallet && (hasTelegramSession || signedWallet) && (
        <div className="scanny-panel rounded-2xl p-5">
          <h2 className="font-semibold text-scanny-text">Change wallet</h2>
          <p className="mt-1 text-sm text-scanny-muted">
            Choose Switch account above. Select the new wallet in your wallet app and sign in with Solana.
            {hasTelegramSession && " Then go to Positions → Link Telegram and open the link with this same Telegram account to replace its wallet."}
          </p>
        </div>
      )}
      {linkRequired && hasTelegramSession && (
        <div className="scanny-panel rounded-2xl p-5">
          <h2 className="scanny-display text-base font-semibold text-scanny-text">Connect your Solana wallet</h2>
          <p className="mt-1 text-sm text-scanny-muted">Sign out and sign in with your Solana wallet, then use Positions → Link Telegram and complete the link in this same Telegram account. Sign in with Telegram again to view the verified positions. No wallet is linked just by signing in.</p>
        </div>
      )}
      {!hasTelegramSession && (linkedWallet || (linkRequired && !hasDiscordSession)) && (
        <div className="scanny-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-5">
          <div>
            <h2 className="scanny-display text-base font-semibold text-scanny-text">
              Telegram
            </h2>
            <p className="mt-1 text-sm text-scanny-muted">
              {linkRequired
                ? "Link your signed wallet to Telegram to unlock your positions."
                : "Use /positions in Telegram for a private snapshot."}{" "}
              Open the link in a private chat with Scanny to finish linking.
            </p>
            {telegramDeepLink && (
              <a
                href={telegramDeepLink}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-scanny-cyan hover:underline"
              >
                Open Telegram <ArrowUpRight className="h-3 w-3" />
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={() => void connectTelegram()}
            disabled={isBusy || telegramLink.isPending}
            className="scanny-btn min-h-10"
          >
            <ExternalLink className="h-4 w-4" />
            {telegramLink.isPending
              ? "Preparing…"
              : telegramDeepLink
                ? "Get a new link"
                : "Link Telegram"}
          </button>
          {telegramDeepLink && (
            <span className="inline-flex items-center gap-2 text-xs text-scanny-accent">
              <Check className="h-4 w-4" />
              Link ready
            </span>
          )}
        </div>
      )}

      {linkRequired && !hasDiscordSession && !hasTelegramSession && (
        <button
          type="button"
          className="scanny-btn"
          disabled={positions.isFetching}
          onClick={() => void positions.refetch()}
        >
          Check Telegram link
        </button>
      )}
      {(feedback || actionError) && (
        <div
          role={actionError ? "alert" : "status"}
          className={`rounded-xl border px-4 py-3 text-sm ${actionError ? "border-scanny-rose/30 bg-scanny-rose/10 text-scanny-rose" : "border-scanny-accent/30 bg-scanny-accent/10 text-scanny-accent"}`}
        >
          {actionError ?? feedback}
        </div>
      )}

      {isTeam && (
        <section
          className="scanny-panel space-y-4 rounded-2xl p-5"
          aria-labelledby="position-support-title"
        >
          <div>
            <h2
              id="position-support-title"
              className="scanny-display text-base font-semibold text-scanny-text"
            >
              Team support lookup
            </h2>
            <p className="mt-1 text-sm text-scanny-muted">
              Discord development-team members can inspect a linked user's
              positions. Server owners cannot.
            </p>
          </div>
          <form onSubmit={openSupportLookup} className="flex flex-wrap gap-2">
            <label className="sr-only" htmlFor="support-wallet-address">
              Linked wallet address
            </label>
            <input
              id="support-wallet-address"
              value={supportInput}
              onChange={(event) => setSupportInput(event.target.value)}
              placeholder="Solana wallet address"
              className="min-h-10 min-w-0 flex-1 rounded-xl border border-scanny-border bg-scanny-surface-muted px-3 font-mono text-xs text-scanny-text"
            />
            <button
              type="submit"
              disabled={!looksLikeSolanaAddress(supportInput)}
              className="scanny-btn min-h-10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              View linked positions
            </button>
          </form>
          {supportWallet && supportPositions.isLoading && (
            <p className="text-xs text-scanny-muted">
              Loading support snapshot…
            </p>
          )}
          {supportWallet && supportPositions.isError && (
            <p role="alert" className="text-xs text-scanny-rose">
              {getErrorMessage(
                supportPositions.error,
                "No linked wallet was found.",
              )}
            </p>
          )}
          {!supportPositions.isError && supportPositions.data && (
            <div className="space-y-2">
              <p className="break-all font-mono text-[11px] text-scanny-faint">
                {supportPositions.data.walletAddress} · synced{" "}
                {formatTime(supportPositions.data.lastSyncedAt)}
              </p>
              <PositionTable positions={supportPositions.data.positions} />
            </div>
          )}
        </section>
      )}
    </section>
  );
}
