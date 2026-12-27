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
  onWalletSignIn: () => void;
  onBackToSite: () => void;
  busy: boolean;
  isLoading: boolean;
  error: string | null;
  sessionError: boolean;
  theme: Theme;
  onToggleTheme: () => void;
}

export default function LoginPage({
  onWalletSignIn,
  onBackToSite,
  busy,
  isLoading,
  error,
  sessionError,
  theme,
  onToggleTheme,
}: LoginPageProps) {
  const [paused, setPaused] = useState(false);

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
          <div className="sign-in-mascot" aria-hidden="true">
            <img src="/images/scanny-shades-phone.webp" width="760" height="695" alt="" />
            <svg viewBox="0 0 400 400" fill="none" stroke="currentColor" strokeWidth="3" strokeLinejoin="round">
              <path fill="hsl(var(--guide-cyan))" d="M46 83Q50 112 72 115Q50 118 46 147Q42 118 20 115Q42 112 46 83Z" />
              <path fill="hsl(var(--guide-orange))" d="M351 258Q355 296 384 300Q355 304 351 342Q347 304 318 300Q347 296 351 258Z" />
              <path strokeWidth="6" strokeLinecap="round" d="M329 107L352 85M340 122L373 115M312 96L320 65" />
            </svg>
          </div>

          <section className="login-card">
            <h1 id="login-title">Scanny dashboard</h1>
            <p className="note">Sign in to see your positions and manage your communities.</p>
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
                disabled={busy || isLoading}
                aria-busy={busy || isLoading}
                data-testid="button-site-wallet-login"
              >
                <Wallet aria-hidden="true" />
                {busy ? "Verifying wallet…" : "Continue with Solana wallet"}
              </button>
            </div>
            <div className="login-telegram">
              <a className="invite invite-telegram login-btn" href={TELEGRAM_BOT_URL}
                target="_blank" rel="noopener noreferrer" data-testid="login-telegram">
                <TelegramIcon /> Telegram commands <ArrowUpRight aria-hidden="true" />
              </a>
              <p className="note">
                <span>Sign in with Solana in your wallet browser.</span>
                <span>For your account, choose <strong>Positions → Link Telegram</strong>.</span>
                <span>For a group, choose <strong>Communities → Connect Telegram</strong>.</span>
              </p>
            </div>
          </section>
        </main>
        <footer className="document-footer"><DocumentLinks /></footer>
      </div>
    </>
  );
}
