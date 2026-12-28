import { useState } from "react";
import { ArrowLeft, ArrowUpRight, Wallet } from "lucide-react";
import { DiscordIcon, TelegramIcon, TELEGRAM_BOT_URL } from "./LandingPage";
import { MotionToggle, SiteBrand, ThemeToggle, type Theme } from "./SiteChrome";
import { rememberDiscordTab } from "./siteRoutes";
import DocumentLinks from "./DocumentLinks";
import GlimmeringBillsStage from "./GlimmeringBillsStage";
import "./lander.css";
import "./login.css";

export interface LoginPageProps {
  switching?: boolean;
  onWalletSignIn: () => void;
  onTelegramSignedIn: () => Promise<void>;
  onBackToSite: () => void;
  busy: boolean;
  isLoading: boolean;
  error: string | null;
  sessionError: boolean;
  theme: Theme;
  onToggleTheme: () => void;
}

export default function LoginPage({
  switching,
  onWalletSignIn,
  onTelegramSignedIn,
  onBackToSite,
  busy,
  isLoading,
  error,
  sessionError,
  theme,
  onToggleTheme,
}: LoginPageProps) {
  const [paused, setPaused] = useState(false);
  const [telegramLink, setTelegramLink] = useState<string | null>(null);
  const [telegramProof, setTelegramProof] = useState("");
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramError, setTelegramError] = useState<string | null>(null);

  async function telegramRequest(path: "challenge" | "verify", proof?: string) {
    const response = await fetch(`/api/admin/auth/telegram/${path}`, {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(proof === undefined ? {} : { proof }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Telegram sign-in failed.");
    return data;
  }

  async function startTelegram() {
    if (telegramBusy) return;
    setTelegramBusy(true); setTelegramError(null); setTelegramProof(""); setTelegramLink(null);
    try {
      const challenge = await telegramRequest("challenge");
      if (typeof challenge.deepLink !== "string" ||
        !/^https:\/\/t\.me\/[a-z][a-z0-9_]{1,28}bot\?start=login_[a-f0-9]{48}$/i.test(challenge.deepLink))
        throw new Error("Scanny could not create a valid Telegram sign-in link.");
      setTelegramLink(challenge.deepLink);
    } catch (error) {
      setTelegramError(error instanceof Error ? error.message : "Could not start Telegram sign-in.");
    } finally { setTelegramBusy(false); }
  }

  async function finishTelegram() {
    if (telegramBusy || !/^[a-f0-9]{24}$/i.test(telegramProof.trim())) return;
    setTelegramBusy(true); setTelegramError(null);
    try {
      await telegramRequest("verify", telegramProof.trim());
      setTelegramProof(""); setTelegramLink(null);
      await onTelegramSignedIn();
    } catch (error) {
      setTelegramError(error instanceof Error ? error.message : "Could not complete Telegram sign-in.");
    } finally { setTelegramBusy(false); }
  }

  return (
    <>
      <GlimmeringBillsStage theme={theme} paused={paused} className="guide-bills-stage" />
      <div className="guide sign-in">
        <header className="guide-header">
          <SiteBrand onClick={onBackToSite} />
          <div className="guide-controls">
            <a
              href="/"
              className="guide-pill sign-in-back"
              aria-label="Back to Scanny"
              onClick={(event) => {
                event.preventDefault();
                onBackToSite();
              }}
            >
              <ArrowLeft aria-hidden="true" />
              <span>Back to Scanny</span>
            </a>
            <MotionToggle paused={paused} onToggleMotion={() => setPaused(prev => !prev)} />
            <ThemeToggle theme={theme} onToggleTheme={onToggleTheme} />
          </div>
        </header>

        <main className="sign-in-main" aria-labelledby="login-title">
          <section className="login-card">
            <h1 id="login-title">Scanny dashboard</h1>
            <p className="note">{switching
              ? "Choose another account. To switch wallets, select the new address in your wallet app before signing in. For Telegram, open Positions and choose Link Telegram after signing in with the new wallet."
              : "Sign in to view your workspace and verified positions."}</p>
            {(error || sessionError) && (
              <div className="guide-auth-alert login-alert" role="alert">
                {error ?? "Could not check dashboard session status. Try signing in again."}
              </div>
            )}
            <div className="login-actions">
              <a className="invite invite-discord" href="/api/admin/auth/discord" onClick={rememberDiscordTab}>
                <DiscordIcon /> Continue with Discord
              </a>
              <button
                type="button"
                className="invite invite-plain"
                onClick={onWalletSignIn}
                disabled={busy || isLoading || telegramBusy}
                aria-busy={busy || isLoading}
                data-testid="button-site-wallet-login"
              >
                <Wallet aria-hidden="true" />
                {busy ? "Verifying wallet…" : "Continue with Solana wallet"}
              </button>
              <button
                type="button" className="invite invite-telegram login-btn"
                disabled={busy || isLoading || telegramBusy}
                onClick={() => void startTelegram()} data-testid="telegram-sign-in"
              >
                <TelegramIcon /> {telegramBusy && !telegramLink ? "Preparing…" : telegramLink ? "New Telegram sign-in link" : "Continue with Telegram"}
              </button>
            </div>
            {telegramError && <p role="alert" className="guide-auth-alert login-alert">{telegramError}</p>}
            {telegramLink && (
              <form className="login-telegram-proof" onSubmit={event => { event.preventDefault(); void finishTelegram(); }}>
                <a href={telegramLink} target="_blank" rel="noopener noreferrer" className="invite invite-plain">
                  Open private Scanny chat <ArrowUpRight aria-hidden="true" />
                </a>
                <p className="note">Press Start in Telegram and copy the one-time code back to this tab within five minutes. Never share it.</p>
                <label htmlFor="telegram-proof">Telegram sign-in code</label>
                <input id="telegram-proof" value={telegramProof} onChange={event => setTelegramProof(event.target.value)}
                  autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={24}
                  placeholder="Paste the 24-character code" data-testid="telegram-proof" required />
                <button type="submit" className="invite invite-plain"
                  disabled={telegramBusy || !/^[a-f0-9]{24}$/i.test(telegramProof.trim())}>Verify code</button>
              </form>
            )}
            <div className="login-telegram">
              <a className="login-telegram-commands" href={TELEGRAM_BOT_URL}
                target="_blank" rel="noopener noreferrer" data-testid="login-telegram">
                <TelegramIcon /> Telegram commands <ArrowUpRight aria-hidden="true" />
              </a>
              <p className="note">
                <span>Sign in with Solana in your wallet browser to link your wallet to Telegram.</span>
                <span>For your account, choose <strong>Positions → Link Telegram</strong>.</span>
                <span>To manage a group, use Discord or Solana sign-in and choose <strong>Communities → Connect Telegram</strong>.</span>
              </p>
            </div>
          </section>
        </main>
        <footer className="document-footer"><DocumentLinks /></footer>
      </div>
    </>
  );
}
