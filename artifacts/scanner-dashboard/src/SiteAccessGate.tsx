import WorkspaceIdentity from "./WorkspaceIdentity";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAdminWalletSessionQueryKey,
  useCreateAdminWalletChallenge,
  useGetAdminWalletSession,
  useLogoutAdminWalletSession,
  useVerifyAdminWalletSignature,
} from "@workspace/api-client-react";
import { LogOut, Send } from "lucide-react";
import GlimmeringBillsStage from "./GlimmeringBillsStage";
import { MotionToggle, SiteBrand, ThemeToggle, useSiteTheme } from "./SiteChrome";
import { canOpenWorkspace, signedOutSession } from "./workspaceAccess";
import LandingPage, { TELEGRAM_BOT_URL } from "./LandingPage";
import LoginPage from "./LoginPage";
import { isWorkspaceRoute, signedInDestination } from "./siteRoutes";

const ROLE_LABEL: Record<string, string> = {
  team: "Scanny team",
  owner: "Server owner",
  viewer: "Viewer",
};

export default function SiteAccessGate({ children }: { children: ReactNode }) {
  const { theme, onToggleTheme } = useSiteTheme();
  const [motionPaused, setMotionPaused] = useState(false);
  const client = useQueryClient();
  const [leaving, setLeaving] = useState<"switch" | "logout" | null>(null);
  const session = useGetAdminWalletSession({
    query: {
      enabled: !leaving,
      retry: false,
      refetchInterval: 15_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: "always",
      staleTime: 0,
    },
  });
  const challenge = useCreateAdminWalletChallenge();
  const verify = useVerifyAdminWalletSignature();
  const logout = useLogoutAdminWalletSession();
  const [connectedWallet, setConnectedWallet] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workspaceRequested, setWorkspaceRequested] = useState(() =>
    isWorkspaceRoute(window.location),
  );
  const generation = useRef(0);

  useEffect(() => {
    const syncRoute = () => {
      setWorkspaceRequested(isWorkspaceRoute(window.location));
    };
    window.addEventListener("popstate", syncRoute);
    window.addEventListener("hashchange", syncRoute);
    return () => {
      window.removeEventListener("popstate", syncRoute);
      window.removeEventListener("hashchange", syncRoute);
    };
  }, []);

  // A wallet session only counts while that wallet is still connected.
  const permitted = !session.isError && canOpenWorkspace(session.data, connectedWallet);

  const clearPrivateCache = useCallback(() => {
    // The public meter is independent of sign-in. Keep its last good snapshot
    // if the guest session resolves during a vault refresh.
    const filters = {
      predicate: (query: { queryKey: readonly unknown[] }) =>
        query.queryKey[0] !== getGetAdminWalletSessionQueryKey()[0] && query.queryKey[0] !== "vault-meter",
    };
    void client.cancelQueries(filters);
    client.removeQueries(filters);
  }, [client]);

  const identity = JSON.stringify([
    session.data?.discordUserId, session.data?.telegramUserId, session.data?.walletAddress, session.data?.role,
    session.data?.guildIds, session.data?.memberGuildIds,
  ]);
  // Unmount the previous account before clearing queries; canceling from a
  // parent effect after the new panels mount can strand their first reads.
  const [preparedIdentity, setPreparedIdentity] = useState(identity);
  useEffect(() => {
    if (preparedIdentity === identity) return;
    clearPrivateCache();
    setPreparedIdentity(identity);
  }, [identity, preparedIdentity, clearPrivateCache]);

  async function signOut(mode: "switch" | "logout" = "logout") {
    generation.current++;
    setLeaving(mode);
    setError(null);
    setConnectedWallet(null);
    await client.cancelQueries({ queryKey: getGetAdminWalletSessionQueryKey() });
    clearPrivateCache();
    client.setQueryData(getGetAdminWalletSessionQueryKey(), signedOutSession);
    try {
      await logout.mutateAsync();
      // Start the next account with a fresh client and no previous profile hash.
      window.location.replace(mode === "switch" ? "/login?switch=1" : "/");
    } catch {
      setError("Could not confirm sign-out. Retry before switching accounts or leaving this device.");
    }
  }

  const authenticatedWallet = session.data?.authenticated ? session.data.walletAddress : null;
  useEffect(() => {
    if (!authenticatedWallet) {
      setConnectedWallet(null);
      return;
    }
    const provider = window.phantom?.solana ?? window.solana;
    if (!provider) return;
    let cancelled = false;
    void provider
      .connect({ onlyIfTrusted: true })
      .then((connection) => {
        const address = connection.publicKey?.toString() ?? provider.publicKey?.toString();
        if (!cancelled && address === authenticatedWallet) setConnectedWallet(address);
      })
      .catch(() => {
        /* A manual connection is required when trust has expired. */
      });
    return () => {
      cancelled = true;
    };
  }, [authenticatedWallet, clearPrivateCache]);

  useEffect(() => {
    const provider = window.phantom?.solana ?? window.solana;
    if (!provider || !connectedWallet) return;
    const lock = () => {
      generation.current++;
      setConnectedWallet(null);
      clearPrivateCache();
      client.setQueryData(getGetAdminWalletSessionQueryKey(), signedOutSession);
      void fetch("/api/admin/auth/logout", { method: "POST", credentials: "same-origin" }).catch(
        () => {},
      );
    };
    const checkAccount = () => {
      if (provider.publicKey?.toString() !== connectedWallet) lock();
    };
    provider.on?.("disconnect", lock);
    provider.on?.("accountChanged", lock);
    const timer = window.setInterval(checkAccount, 1_000);
    return () => {
      window.clearInterval(timer);
      provider.removeListener?.("disconnect", lock);
      provider.removeListener?.("accountChanged", lock);
    };
  }, [connectedWallet, clearPrivateCache, client]);

  // Surface a failed Discord redirect (bad state, exchange failed, …).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const discordError = params.get("discord_error");
    if (discordError) setError(`Discord sign-in failed (${discordError}). Try again.`);
  }, []);

  async function signIn() {
    const attempt = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      const provider = window.phantom?.solana ?? window.solana;
      if (!provider) throw new Error("Install or unlock a compatible Solana wallet, then try again.");
      const connection = await provider.connect();
      const walletAddress = connection.publicKey?.toString() ?? provider.publicKey?.toString();
      if (!walletAddress) throw new Error("The wallet did not provide an address.");
      const issued = await challenge.mutateAsync({ data: { walletAddress } });
      const signed = await provider.signMessage(new TextEncoder().encode(issued.message), "utf8");
      await verify.mutateAsync({
        data: { walletAddress, nonce: issued.nonce, signature: Array.from(signed.signature) },
      });
      const confirmed = await session.refetch();
      if (
        !confirmed.data?.authenticated ||
        confirmed.data.walletAddress !== walletAddress ||
        provider.publicKey?.toString() !== walletAddress
      ) {
        throw new Error("The server could not verify this connected wallet.");
      }
      if (attempt === generation.current) setConnectedWallet(walletAddress);
    } catch (err) {
      if (attempt === generation.current) {
        setConnectedWallet(null);
        setError(err instanceof Error ? err.message : "Wallet verification failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!permitted || !workspaceRequested) return;
    const destination = signedInDestination(window.location);
    if (destination) window.history.replaceState(null, "", destination);
  }, [permitted, workspaceRequested]);

  if (leaving) return (
    <div className="guide-shell" data-theme={theme}>
      <main className="guide-frame py-8">
        <p role={error ? "alert" : "status"}>{error ?? "Signing out…"}</p>
        {error && <button className="guide-pill" onClick={() => void signOut(leaving)}>Retry sign-out</button>}
      </main>
    </div>
  );
  if (!workspaceRequested) return <LandingPage signedIn={permitted} />;
  if (!permitted) {
    return (
      <div className="guide-shell" data-theme={theme} data-testid="site-access-gate">
        <LoginPage
          switching={new URLSearchParams(window.location.search).get("switch") === "1"}
          theme={theme}
          onToggleTheme={onToggleTheme}
          onWalletSignIn={() => void signIn()}
          onTelegramSignedIn={async () => {
            const confirmed = await session.refetch();
            if (!confirmed.data?.authenticated || !confirmed.data.telegramUserId || confirmed.data.role !== "viewer")
              throw new Error("Could not confirm your Telegram sign-in. Try again.");
          }}
          onBackToSite={() => {
            window.history.pushState(null, "", "/");
            setWorkspaceRequested(false);
          }}
          busy={busy}
          isLoading={session.isLoading}
          error={error}
          sessionError={session.isError}
        />
      </div>
    );
  }

  const role = session.data?.role ?? "viewer";
  if (preparedIdentity !== identity) {
    return (
      <div className="guide-shell" data-theme={theme}>
        <p role="status" className="guide-frame py-8">Opening workspace…</p>
      </div>
    );
  }

  return (
    <div className="guide-shell workspace" data-theme={theme}>
      <GlimmeringBillsStage theme={theme} paused={motionPaused} className="guide-bills-stage" />
      <div className="guide-frame">
        <header className="guide-header workspace-header">
          <SiteBrand homeLink />
          <div className="guide-controls">
            <a href="/rules.html" className="guide-pill workspace-rules">Rules</a>
            <a href={TELEGRAM_BOT_URL} target="_blank" rel="noopener noreferrer"
              className="guide-pill workspace-telegram" data-testid="dashboard-telegram" aria-label="Open Telegram commands">
              <Send aria-hidden="true" /> Telegram
            </a>
            <MotionToggle paused={motionPaused} onToggleMotion={() => setMotionPaused(p => !p)} />
            <ThemeToggle theme={theme} onToggleTheme={onToggleTheme} />
          </div>
          <div className="workspace-account">
            {session.data && <WorkspaceIdentity key={identity} session={session.data} role={ROLE_LABEL[role] ?? role} />}
            <div className="flex shrink-0 flex-col items-center gap-1">
              <button type="button" onClick={() => void signOut("switch")} className="min-h-9 text-scanny-cyan hover:underline">
                Switch account
              </button>
              <button type="button" onClick={() => void signOut()} className="guide-pill">
                <LogOut aria-hidden="true" /> Sign out
              </button>
            </div>
          </div>
        </header>
        <Fragment key={identity}>{children}</Fragment>
      </div>
    </div>
  );
}
