import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNotNull, isNull, lte } from "drizzle-orm";
import { db } from "@workspace/db";
import { telegramLoginChallengesTable as challenges } from "@workspace/db/schema";
import { isPublicDashboardOrigin } from "./adminWalletAuth";
import { isValidTelegramUserId } from "./telegramPositionCommands";

export const TELEGRAM_LOGIN_TTL_MS = 5 * 60_000;
export const TELEGRAM_LOGIN_COOKIE = "__Host-scanny_tg_login";
const hex = (length: number) => randomBytes(length).toString("hex");
const digest = (purpose: string, value: string) =>
  createHash("sha256").update(purpose + ":" + value).digest("hex");
const startValid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{48}$/.test(value);
const browserValid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const proofValid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);

export function parseTelegramLoginStartCode(text: string): string | null {
  // Keep this separate from pos_ and /link: a sign-in never claims a wallet.
  return /^\/start(?:@[a-z0-9_]+)?\s+login_([a-f0-9]{48})\s*$/i.exec(text.trim())?.[1]?.toLowerCase() ?? null;
}

export async function issueTelegramLogin(origin: string, previousBrowser?: string, now = new Date()) {
  if (!isPublicDashboardOrigin(origin)) return null;
  await db.delete(challenges).where(lte(challenges.expiresAt, now));
  // Starting over revokes the previous browser challenge, even if Telegram already approved it.
  if (browserValid(previousBrowser)) {
    await db.delete(challenges).where(eq(challenges.browserHash, digest("browser", previousBrowser)));
  }
  const start = hex(24);
  const browser = hex(32);
  const expiresAt = new Date(now.getTime() + TELEGRAM_LOGIN_TTL_MS);
  await db.insert(challenges).values({
    startHash: digest("start", start), browserHash: digest("browser", browser), origin, expiresAt,
  });
  return { start, browser, expiresAt };
}

/** Called only by the authenticated Bot API polling loop after validating a private DM. */
export async function approveTelegramLogin(input: {
  start: string; telegramUserId: string; telegramUsername?: string | null;
}, now = new Date()): Promise<string | null> {
  if (!startValid(input.start) || !isValidTelegramUserId(input.telegramUserId)) return null;
  const proof = hex(12).toUpperCase();
  // Only the first private sender can claim this start token. Even that sender
  // must copy the second secret back to the original browser.
  const [approved] = await db.update(challenges).set({
    telegramUserId: input.telegramUserId,
    telegramUsername: typeof input.telegramUsername === "string" && /^[a-zA-Z0-9_]{1,32}$/.test(input.telegramUsername)
      ? input.telegramUsername : null,
    proofHash: digest("proof", proof),
  }).where(and(eq(challenges.startHash, digest("start", input.start)),
    gt(challenges.expiresAt, now), isNull(challenges.consumedAt), isNull(challenges.telegramUserId),
    isNull(challenges.proofHash)))
    .returning({ startHash: challenges.startHash });
  return approved ? proof : null;
}

export async function consumeTelegramLogin(input: {
  browser?: string; proof: unknown; origin: string;
}, now = new Date()): Promise<{ telegramUserId: string; telegramUsername: string | null } | null> {
  if (!browserValid(input.browser) || !proofValid(input.proof) || !isPublicDashboardOrigin(input.origin)) return null;
  // One UPDATE is the atomic gate: concurrent verification cannot issue two sessions.
  const [claim] = await db.update(challenges).set({ consumedAt: now }).where(and(
    eq(challenges.browserHash, digest("browser", input.browser)),
    eq(challenges.proofHash, digest("proof", input.proof.toUpperCase())),
    eq(challenges.origin, input.origin),
    gt(challenges.expiresAt, now), isNull(challenges.consumedAt), isNotNull(challenges.telegramUserId),
  )).returning({ telegramUserId: challenges.telegramUserId, telegramUsername: challenges.telegramUsername });
  return claim?.telegramUserId && isValidTelegramUserId(claim.telegramUserId)
    ? { telegramUserId: claim.telegramUserId, telegramUsername: claim.telegramUsername } : null;
}
