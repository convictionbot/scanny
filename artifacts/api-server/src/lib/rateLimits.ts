import { rateLimit } from "express-rate-limit";
import { getAdminActor, getAdminSessionFromLocals } from "../services/adminWalletAuth";

const sharedOptions = {
  standardHeaders: "draft-7" as const,
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
};

/** Protects wallet challenge/verify and OAuth routes against brute-force and replay floods. */
export const adminAuthRateLimit = rateLimit({
  ...sharedOptions,
  windowMs: 15 * 60_000,
  limit: 60,
});

/** Apply after requireAdminWallet. Manual sync uses the signed identity, independently of login and shared IPs. */
export const positionRefreshRateLimit = rateLimit({
  ...sharedOptions,
  windowMs: 60_000,
  limit: 10,
  keyGenerator: (_req, res) => getAdminActor(getAdminSessionFromLocals(res)) ?? "anonymous",
  message: { error: "Too many position refreshes. Please retry in a minute." },
});

/** Protects CPU-intensive PNG/GIF/WebP share card routes against rendering DoS. */
export const shareCardRateLimit = rateLimit({
  ...sharedOptions,
  windowMs: 60_000,
  limit: 120,
});

/** Protects SPA static fallback filesystem access against request floods. */
export const staticDashboardRateLimit = rateLimit({
  ...sharedOptions,
  windowMs: 60_000,
  limit: 300,
});
