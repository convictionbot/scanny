import { useState } from "react";
import { ArrowLeft, Moon, Sun, Wallet } from "lucide-react";
import { DiscordIcon, TelegramIcon, TELEGRAM_BOT_URL } from "./LandingPage";
import DocumentLinks from "./DocumentLinks";
import "./lander.css";

export interface LoginPageProps {
  onWalletSignIn: () => void;
  onBackToSite: () => void;
  busy: boolean;
  isLoading: boolean;
  error: string | null;
  sessionError: boolean;
}

const FACE = "/images/scanny-shades-phone.webp";

export default function LoginPage({
  onWalletSignIn,
  onBackToSite,
  busy,
  isLoading,
  error,
  sessionError,
}: LoginPageProps) {
  const [theme, setTheme] = useState<"light" | "dark">("light");

  return (
    <div
      className="guide-shell login-shell"
      data-theme={theme}
      data-testid="site-access-gate"
    >
      <div className="login-wrap">
        <div className="login-top">
          <a
            href="/"
            className="guide-pill"
            onClick={(event) => {
              event.preventDefault();
              onBackToSite();
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Scanny
          </a>
          <button
            type="button"
            className="guide-icon-btn"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            title={theme === "dark" ? "Light mode" : "Dark mode"}
          >
            {theme === "dark" ? (
              <Sun size={16} aria-hidden="true" />
            ) : (
              <Moon size={16} aria-hidden="true" />
            )}
          </button>
        </div>

        <main className="login-card" aria-labelledby="login-title">
          <img
            src={FACE}
            width="84"
            height="84"
            alt=""
            className="login-avatar"
          />
          <h1 id="login-title" className="login-title">
            Scanny dashboard
          </h1>
          <p className="login-subtitle">
            Sign in with Discord or a Solana wallet to see your positions and manage your communities.
          </p>

          {(error || sessionError) && (
            <div className="guide-auth-alert login-alert" role="alert">
              {error ?? "Could not check dashboard session status. Try signing in again."}
            </div>
          )}

          <div className="login-actions">
            <a className="invite invite-discord login-btn" href="/api/admin/auth/discord">
              <DiscordIcon /> Continue with Discord
            </a>
            <button
              type="button"
              className="invite invite-plain login-btn"
              onClick={onWalletSignIn}
              disabled={busy || isLoading}
              data-testid="button-site-wallet-login"
            >
              <Wallet size={20} aria-hidden="true" />
              {busy ? "Verifying wallet…" : "Continue with Solana wallet"}
            </button>
          </div>
          <div className="login-telegram">
            <a className="invite invite-telegram login-btn" href={TELEGRAM_BOT_URL}
              target="_blank" rel="noopener noreferrer" data-testid="login-telegram">
              <TelegramIcon /> Telegram commands
            </a>
            <p className="login-subtitle">
              To link Telegram, sign in with Solana in your wallet browser.
              Choose <strong>Positions → Link Telegram</strong> for your account
              or <strong>Communities → Connect Telegram</strong> for a group.
            </p>
          </div>
        </main>
        <footer className="document-footer"><DocumentLinks /></footer>
      </div>
    </div>
  );
}
