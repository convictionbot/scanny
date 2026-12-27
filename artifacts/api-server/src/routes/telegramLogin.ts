import { Router, type IRouter } from "express";
import { adminAuthRateLimit } from "../lib/rateLimits";
import {
  getAdminSessionFromRequest, getCookie, getTrustedAdminOrigin,
  isPublicDashboardOrigin, requireSameOrigin, setAdminSessionCookie,
} from "../services/adminWalletAuth";
import { getTelegramBotStatus } from "../services/telegramBot";
import { consumeTelegramLogin, issueTelegramLogin, TELEGRAM_LOGIN_COOKIE, TELEGRAM_LOGIN_TTL_MS } from "../services/telegramLogin";

const router: IRouter = Router();
const cookie = { httpOnly: true, secure: true, sameSite: "strict" as const, path: "/" };
function configured() {
  return (process.env["SESSION_SECRET"]?.length ?? 0) >= 32;
}

router.post("/admin/auth/telegram/challenge", adminAuthRateLimit, requireSameOrigin, async (req, res, next) => {
  try {
    const origin = getTrustedAdminOrigin(req);
    if (!origin || !isPublicDashboardOrigin(origin)) { res.status(403).json({ error: "Request origin is not allowed." }); return; }
    if (getAdminSessionFromRequest(req)) { res.status(409).json({ error: "Sign out before starting a new sign-in." }); return; }
    const bot = getTelegramBotStatus();
    const username = bot.botTag?.replace(/^@/, "");
    if (!configured() || !bot.connected || !username || !/^[a-z][a-z0-9_]{1,28}bot$/i.test(username)) {
      res.status(503).json({ error: "Telegram sign-in is temporarily unavailable." }); return;
    }
    const challenge = await issueTelegramLogin(origin, getCookie(req, TELEGRAM_LOGIN_COOKIE));
    if (!challenge) { res.status(403).end(); return; }
    res.cookie(TELEGRAM_LOGIN_COOKIE, challenge.browser, { ...cookie, maxAge: TELEGRAM_LOGIN_TTL_MS });
    res.json({ deepLink: `https://t.me/${username}?start=login_${challenge.start}`, expiresAt: challenge.expiresAt.toISOString() });
  } catch {
    // Authentication values must not enter SQL error logs or traces.
    res.status(503).json({ error: "Telegram sign-in is temporarily unavailable." });
  }
});

router.post("/admin/auth/telegram/verify", adminAuthRateLimit, requireSameOrigin, async (req, res) => {
  try {
    const origin = getTrustedAdminOrigin(req);
    if (!origin || !isPublicDashboardOrigin(origin)) { res.status(403).json({ error: "Request origin is not allowed." }); return; }
    if (!configured()) { res.status(503).json({ error: "Telegram sign-in is temporarily unavailable." }); return; }
    if (getAdminSessionFromRequest(req)) { res.status(409).json({ error: "Sign out before completing a new sign-in." }); return; }
    const identity = await consumeTelegramLogin({ browser: getCookie(req, TELEGRAM_LOGIN_COOKIE), proof: req.body?.proof, origin });
    if (!identity) { res.status(401).json({ error: "Invalid or expired sign-in code. Try again or request a new link." }); return; }
    if (!setAdminSessionCookie(res, req, { ...identity, role: "viewer" })) {
      res.status(503).json({ error: "Sign-in failed. Request a new link." }); return;
    }
    res.clearCookie(TELEGRAM_LOGIN_COOKIE, cookie);
    res.json({ authenticated: true });
  } catch {
    res.status(503).json({ error: "Telegram sign-in is temporarily unavailable." });
  }
});

export default router;
