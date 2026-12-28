import { decideWalletChange, pendingWalletChanges } from "../services/walletChanges";
import { scannyAccess, restricted } from "../services/scannyAccess";
import { Router, type ErrorRequestHandler, type IRouter, type Response } from "express";
import { adminAuthRateLimit, positionRefreshRateLimit } from "../lib/rateLimits";
import {
  getAdminSessionFromLocals,
  getTrustedAdminOrigin,
  isValidSolanaPublicKey,
  requireAdminRole,
  requireAdminWallet,
  requireSameOrigin,
} from "../services/adminWalletAuth";
import {
  hasVerifiedSocialLink,
  createDiscordWalletLinkChallenge,
  createTelegramPositionLinkCode,
  getUserPositionSnapshot,
  getWalletForSession,
  refreshUserWalletPositions,
  verifyDiscordWalletLink,
} from "../services/userPositionMonitor";
import { logger } from "../lib/logger";
import { getTelegramBotStatus } from "../services/telegramBot";

const router: IRouter = Router();

function requireDiscordLinkSession(res: Response) {
  const session = getAdminSessionFromLocals(res);
  if (!session) {
    res.status(401).json({ error: "Sign in with Discord before linking a wallet." });
    return null;
  }
  if (!session.discordUserId) {
    res.status(400).json({ error: "Discord sign-in is required to link a wallet to a social account." });
    return null;
  }
  return session;
}

function isSignatureBytes(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === 64 &&
    value.every(
      (byte) =>
        typeof byte === "number" &&
        Number.isInteger(byte) &&
        byte >= 0 &&
        byte <= 255,
    )
  );
}

// Header identity only. A signed address identifies the wallet even before
// social linking. Position history continues to require both proofs below.
router.get("/user/positions/identity", requireAdminWallet, async (_req, res, next): Promise<void> => {
  try {
    res.setHeader("Cache-Control", "private, no-store");
    const session = getAdminSessionFromLocals(res);
    if (!session) {
      res.status(401).json({ error: "Sign in to view your wallet." });
      return;
    }
    res.json({
      discordUserId: session.discordUserId ?? null,
      telegramUserId: session.telegramUserId ?? null,
      walletAddress: session.walletAddress ?? await getWalletForSession(session),
    });
  } catch (error) {
    next(error);
  }
});

router.get("/user/positions", requireAdminWallet, async (_req, res, next): Promise<void> => {
  try {
    const session = getAdminSessionFromLocals(res);
    if (!session) {
      res.status(401).json({ error: "Sign in to view your positions." });
      return;
    }
    const walletAddress = await getWalletForSession(session);
    if (!walletAddress) {
      res.status(409).json({
        error: session.discordUserId ? "Connect a Solana wallet to this Discord account to view positions." : session.telegramUserId ? "Sign in with your Solana wallet and link this Telegram account in Positions first." : "Link Telegram to this signed wallet to view positions.",
        linkRequired: true,
      });
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await getUserPositionSnapshot(walletAddress));
  } catch (error) {
    next(error);
  }
});

router.post(
  "/user/positions/refresh",
  requireSameOrigin,
  requireAdminWallet,
  positionRefreshRateLimit,
  async (_req, res, next): Promise<void> => {
    try {
      const session = getAdminSessionFromLocals(res);
      if (!session) {
        res.status(401).json({ error: "Sign in to refresh your positions." });
        return;
      }
      const walletAddress = await getWalletForSession(session);
      if (!walletAddress) {
        res.status(409).json({
          error: session.discordUserId ? "Connect a Solana wallet to this Discord account to view positions." : session.telegramUserId ? "Sign in with your Solana wallet and link this Telegram account in Positions first." : "Link Telegram to this signed wallet to view positions.",
          linkRequired: true,
        });
        return;
      }
      res.setHeader("Cache-Control", "private, no-store");
      if ((await scannyAccess({ verifiedWallet: walletAddress })).banned) {
        res.status(403).json({ error: restricted });
        return;
      }
      res.json(await refreshUserWalletPositions(walletAddress));
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  "/user/positions/wallet-link/challenge",
  requireSameOrigin,
  adminAuthRateLimit,
  requireAdminWallet,
  async (req, res, next): Promise<void> => {
    try {
      const session = requireDiscordLinkSession(res);
      if (!session) return;
      const walletAddress = req.body?.walletAddress;
      if (typeof walletAddress !== "string" || !isValidSolanaPublicKey(walletAddress)) {
        res.status(400).json({ error: "A valid Solana wallet address is required." });
        return;
      }
      const origin = getTrustedAdminOrigin(req);
      if (!origin) {
        res.status(403).json({ error: "Request origin is not allowed." });
        return;
      }
      const challenge = await createDiscordWalletLinkChallenge({ session, walletAddress, origin });
      if (!challenge) {
        res.status(400).json({ error: "Could not create a wallet-link challenge." });
        return;
      }
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ ...challenge, expiresAt: challenge.expiresAt.toISOString() });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  "/user/positions/wallet-link/verify",
  requireSameOrigin,
  adminAuthRateLimit,
  requireAdminWallet,
  async (req, res, next): Promise<void> => {
    try {
      const session = requireDiscordLinkSession(res);
      if (!session) return;
      const { walletAddress, nonce, signature } = req.body ?? {};
      if (
        typeof walletAddress !== "string" ||
        !isValidSolanaPublicKey(walletAddress) ||
        typeof nonce !== "string" ||
        !/^[A-Za-z0-9_-]{20,64}$/.test(nonce) ||
        !isSignatureBytes(signature)
      ) {
        res.status(400).json({ error: "Invalid wallet-link verification request." });
        return;
      }
      const origin = getTrustedAdminOrigin(req);
      if (!origin) {
        res.status(403).json({ error: "Request origin is not allowed." });
        return;
      }
      const linked = await verifyDiscordWalletLink({
        session,
        walletAddress,
        nonce,
        signature,
        origin,
      });
      if (!linked) {
        res.status(401).json({ error: "Wallet signature is invalid, expired, or already used." });
        return;
      }
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ linked: linked === true, walletAddress });
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  "/user/positions/telegram-link-code",
  requireSameOrigin,
  adminAuthRateLimit,
  requireAdminWallet,
  async (_req, res, next): Promise<void> => {
    try {
      const session = getAdminSessionFromLocals(res);
      if (!session) {
        res.status(401).json({ error: "Sign in before linking Telegram." });
        return;
      }
      const result = await createTelegramPositionLinkCode(
        session,
        getTelegramBotStatus().botTag,
      );
      if (!result) {
        res.status(409).json({ error: "Link a Solana wallet before connecting Telegram." });
        return;
      }
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ ...result, expiresAt: result.expiresAt.toISOString() });
    } catch (error) {
      next(error);
    }
  },
);

const changesPath = "/admin/wallet-changes";
router.get(changesPath, requireAdminRole("team"), async (_req, res, next) => {
  try {
    res.json(await pendingWalletChanges());
  } catch (error) { next(error); }
});
router.post(changesPath, requireSameOrigin, requireAdminRole("team"), adminAuthRateLimit, async (req, res, next) => {
  try {
    const actor = getAdminSessionFromLocals(res)?.discordUserId;
    if (!actor) { res.status(403).end(); return; }
    const { id, decision, reason } = req.body ?? {};
    if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647 ||
        (decision !== "approve" && decision !== "reject") ||
        typeof reason !== "string" || reason.trim().length < 3 || reason.trim().length > 500) {
      res.status(400).json({ error: "Choose a request, decision and reason." });
      return;
    }
    if (!await decideWalletChange(id, actor, decision, reason.trim())) {
      res.status(409).json({ error: "Request unavailable or self-approval blocked." });
      return;
    }
    res.json({ id, decision });
  } catch (error) { next(error); }
});

router.get(
  "/admin/user-positions/:walletAddress",
  requireAdminRole("team"),
  async (req, res, next): Promise<void> => {
    try {
      const session = getAdminSessionFromLocals(res);
      if (!session?.discordUserId || session.role !== "team" || session.walletAddress) {
        res.status(403).json({ error: "Discord development-team access is required." });
        return;
      }
      const walletAddress = String(req.params["walletAddress"] ?? "");
      if (!isValidSolanaPublicKey(walletAddress)) {
        res.status(400).json({ error: "A valid Solana wallet address is required." });
        return;
      }
      if (!await hasVerifiedSocialLink(walletAddress)) {
        res.status(404).json({ error: "No linked user wallet was found." });
        return;
      }
      res.setHeader("Cache-Control", "private, no-store");
      res.json(await getUserPositionSnapshot(walletAddress));
    } catch (error) {
      next(error);
    }
  },
);

// Drizzle and RPC errors can carry bound parameters, challenge messages,
// signatures or private transaction details. Never serialize or log them.
const handlePositionFailure: ErrorRequestHandler = (_error, _req, res, next) => {
  if (res.headersSent) { next(new Error("Position request failed")); return; }
  logger.warn("Position request failed");
  res.setHeader("Cache-Control", "private, no-store");
  res.status(503).json({ error: "Positions are temporarily unavailable. Try again shortly." });
};
router.use([changesPath, "/user/positions", "/admin/user-positions"], handlePositionFailure);

export default router;
