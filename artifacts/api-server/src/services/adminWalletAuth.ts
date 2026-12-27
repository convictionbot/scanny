import {
  createHmac,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifyEd25519,
} from "node:crypto";
import { isValidTelegramUserId } from "./telegramPositionCommands";
import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from "express";

export const ADMIN_SESSION_COOKIE = "scanny_admin_session";
export const ADMIN_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const PUBLIC_DASHBOARD_ORIGIN = "https://scanny.cash";
const ADMIN_SESSION_TTL_MS = 60 * 60 * 1000;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/**
 * team   - accepted Discord application-team members only: full admin.
 * owner  - Discord server owners whose server has the bot installed: manage
 *          their installs (which servers the bot is in, future feature flags).
 * viewer - every wallet sign-in, and Discord users without a privileged role.
 */
export type AdminRole = "team" | "owner" | "viewer";

export interface AdminSession {
  walletAddress: string | null;
  discordUserId: string | null;
  discordUsername: string | null;
  telegramUserId?: string | null;
  telegramUsername?: string | null;
  role: AdminRole;
  /** Discord guilds owned at sign-in, including candidates for installation. */
  guildIds: string[];
  /** Installed Discord guilds the session user belonged to at sign-in. */
  memberGuildIds: string[];
  expiresAt: number;
}

export interface AdminSessionInput {
  walletAddress?: string | null;
  discordUserId?: string | null;
  discordUsername?: string | null;
  telegramUserId?: string | null;
  telegramUsername?: string | null;
  role?: AdminRole;
  guildIds?: string[];
  memberGuildIds?: string[];
}

export interface AdminChallenge {
  nonce: string;
  message: string;
  expiresAt: Date;
}

export function createAdminChallenge(
  walletAddress: string,
  origin: string,
  now = Date.now(),
): AdminChallenge {
  const nonce = randomBytes(24).toString("base64url");
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ADMIN_CHALLENGE_TTL_MS);
  const message = [
    "Scanny Admin Sign-In",
    `Domain: ${new URL(origin).host}`,
    `Wallet: ${walletAddress}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join("\n");

  return { nonce, message, expiresAt };
}

export function isValidSolanaPublicKey(address: string): boolean {
  if (typeof address !== "string" || address.length < 32 || address.length > 44) return false;
  const decoded = decodeBase58(address);
  return decoded !== null && decoded.length === 32;
}

export function isAdminWalletAllowed(address: string): boolean {
  if (!isValidSolanaPublicKey(address)) return false;
  if (isVaultOnlyMode()) return address === process.env["VAULT_WALLET_ADDRESS"];
  const allowlist = (process.env["ADMIN_WALLET_ALLOWLIST"] ?? "")
    .split(/[,\n]/)
    .map((value) => value.trim())
    .filter(Boolean);
  return allowlist.includes(address);
}

export function isVaultOnlyMode(): boolean {
  return process.env["ADMIN_VAULT_ONLY"] === "true";
}

// One public identity boundary for all roles. Old environment entries must
// not enable another callback, and an explicit allowlist may still deny access.
export function isPublicDashboardOrigin(origin: string | null | undefined): boolean {
  if (origin !== PUBLIC_DASHBOARD_ORIGIN) return false;
  const configured = process.env["ADMIN_ALLOWED_ORIGINS"];
  return configured ? configured.split(",").some(item => item.trim() === origin)
    : !isVaultOnlyMode();
}

export function requiresVaultWallet(origin: string | null): boolean {
  return isVaultOnlyMode() && !isPublicDashboardOrigin(origin);
}

function allowedIdentity(input: AdminSessionInput, origin: string | null) {
  // Login methods prove separate principals. A linked wallet lives in the DB,
  // never in a Discord session (including cookies from previous releases).
  const principals = [input.discordUserId, input.walletAddress, input.telegramUserId].filter(Boolean);
  if (principals.length !== 1) return false;
  if (input.telegramUserId) {
    return isValidTelegramUserId(input.telegramUserId) && isPublicDashboardOrigin(origin);
  }
  if (input.discordUserId) {
    if (isPublicDashboardOrigin(origin)) return true;
    return !isVaultOnlyMode();
  }
  return !!input.walletAddress && isValidSolanaPublicKey(input.walletAddress) &&
    (!requiresVaultWallet(origin) || isVaultWallet(input.walletAddress));
}

export function isVaultWallet(address: string): boolean {
  return isVaultOnlyMode() && isValidSolanaPublicKey(address) &&
    address === process.env["VAULT_WALLET_ADDRESS"];
}

/** The role a wallet gets just for proving its key. */
export function roleForWallet(_address: string | null | undefined): AdminRole {
  return "viewer";
}

export function verifyAdminWalletSignature(
  walletAddress: string,
  message: string,
  signature: number[],
): boolean {
  if (!isValidSolanaPublicKey(walletAddress)) return false;
  if (
    !Array.isArray(signature) ||
    signature.length !== 64 ||
    signature.some(
      (byte) => !Number.isInteger(byte) || byte < 0 || byte > 255,
    )
  ) {
    return false;
  }

  try {
    const publicKeyBytes = decodeBase58(walletAddress);
    if (!publicKeyBytes || publicKeyBytes.length !== 32) return false;
    const publicKey = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, publicKeyBytes]),
      format: "der",
      type: "spki",
    });
    return verifyEd25519(
      null,
      Buffer.from(message, "utf8"),
      publicKey,
      Buffer.from(signature),
    );
  } catch {
    return false;
  }
}

/**
 * Create a signed session token. Pass a wallet string for the wallet sign-in
 * path (always a viewer) or a server-resolved Discord session object
 * for Discord sign-in (which carries team/owner identity and no wallet).
 */
export function createAdminSessionToken(
  session: string | AdminSessionInput,
  now = Date.now(),
  origin: string | null = null,
): string | null {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) return null;
  const input: AdminSessionInput =
    typeof session === "string" ? { walletAddress: session } : session;
  if (!allowedIdentity(input, origin) || (origin && !isAllowedDashboardOrigin(origin))) return null;
  const payload = Buffer.from(
    JSON.stringify({
      v: input.telegramUserId ? 4 : 3,
      origin,
      walletAddress: input.walletAddress ?? null,
      discordUserId: input.discordUserId ?? null,
      discordUsername: input.discordUsername ?? null,
      ...(input.telegramUserId ? { telegramUserId: input.telegramUserId, telegramUsername: input.telegramUsername ?? null } : {}),
      role: input.discordUserId ? input.role ?? "viewer" : "viewer",
      guildIds: input.discordUserId ? input.guildIds ?? [] : [],
      memberGuildIds: input.discordUserId ? input.memberGuildIds ?? [] : [],
      expiresAt: now + ADMIN_SESSION_TTL_MS,
    }),
  ).toString("base64url");
  const signature = signSessionPayload(payload, secret);
  return `${payload}.${signature}`;
}

export function getAdminSessionFromToken(
  token: string | undefined,
  now = Date.now(),
  requestOrigin?: string | null,
): AdminSession | null {
  if (!token) return null;
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) return null;

  const [payload, providedSignature, extra] = token.split(".");
  if (!payload || !providedSignature || extra !== undefined) return null;

  const expected = Buffer.from(signSessionPayload(payload, secret));
  const provided = Buffer.from(providedSignature);
  if (
    expected.length !== provided.length ||
    !timingSafeEqual(expected, provided)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as {
      v?: unknown;
      origin?: unknown;
      walletAddress?: unknown;
      discordUserId?: unknown;
      discordUsername?: unknown;
      telegramUserId?: unknown;
      telegramUsername?: unknown;
      role?: unknown;
      guildIds?: unknown;
      memberGuildIds?: unknown;
      expiresAt?: unknown;
    };
    if (typeof parsed.expiresAt !== "number" || parsed.expiresAt <= now) {
      return null;
    }
    const walletAddress =
      typeof parsed.walletAddress === "string" ? parsed.walletAddress : null;
    if (walletAddress && !isValidSolanaPublicKey(walletAddress)) return null;
    const discordUserId =
      typeof parsed.discordUserId === "string" ? parsed.discordUserId : null;
    const discordUsername =
      typeof parsed.discordUsername === "string" ? parsed.discordUsername : null;
    const telegramUserId = typeof parsed.telegramUserId === "string" ? parsed.telegramUserId : null;
    const telegramUsername = typeof parsed.telegramUsername === "string" ? parsed.telegramUsername : null;
    if (telegramUserId && (parsed.v !== 4 || !isValidTelegramUserId(telegramUserId))) return null;
    if (parsed.v === 4 && (!telegramUserId || discordUserId || walletAddress)) return null;
    const storedRole: AdminRole =
      parsed.role === "team" || parsed.role === "owner" || parsed.role === "viewer"
        ? parsed.role
        : "viewer";
    if (!walletAddress && !discordUserId && !telegramUserId) return null;
    // Older Discord cookies considered guild administrators owners (and, for
    // apps without a team, the app owner a team member). Resolve them afresh.
    if (discordUserId && parsed.v !== 3) return null;
    const role: AdminRole = discordUserId ? storedRole : "viewer";
    const origin = (parsed.v === 3 || parsed.v === 4) && typeof parsed.origin === "string" ? parsed.origin : null;
    if (process.env["NODE_ENV"] === "production" && !isPublicDashboardOrigin(origin)) return null;
    if (origin && (!isAllowedDashboardOrigin(origin) || (requestOrigin !== undefined && requestOrigin !== origin))) return null;
    if (!allowedIdentity({ walletAddress, discordUserId, telegramUserId, role }, origin)) return null;
    const stringList = (value: unknown): string[] =>
      Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : [];
    return {
      walletAddress,
      discordUserId,
      discordUsername,
      ...(telegramUserId ? { telegramUserId, telegramUsername } : {}),
      role,
      guildIds: discordUserId ? stringList(parsed.guildIds) : [],
      memberGuildIds: discordUserId ? stringList(parsed.memberGuildIds) : [],
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

export function getAdminWalletFromToken(
  token: string | undefined,
  now = Date.now(),
): string | null {
  return getAdminSessionFromToken(token, now)?.walletAddress ?? null;
}

export function getAdminSessionFromRequest(req: Request): AdminSession | null {
  const token = getCookie(req, ADMIN_SESSION_COOKIE);
  return getAdminSessionFromToken(token, Date.now(), getRequestOrigin(req));
}

export function getAdminWalletFromRequest(req: Request): string | null {
  return getAdminSessionFromRequest(req)?.walletAddress ?? null;
}

/** The actor label recorded in audit trails for the current session. */
export function getAdminActor(
  session: AdminSession | null | undefined,
): string | null {
  if (!session) return null;
  if (session.walletAddress) return session.walletAddress;
  if (session.discordUserId) {
    return `discord:${session.discordUserId}`;
  }
  if (session.telegramUserId) return `telegram:${session.telegramUserId}`;
  return null;
}

export function setAdminSessionCookie(
  res: Response,
  req: Request,
  session: string | AdminSessionInput,
): boolean {
  const origin = getRequestOrigin(req);
  if (!origin) return false;
  const token = createAdminSessionToken(session, Date.now(), origin);
  if (!token) return false;
  res.cookie(ADMIN_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: "strict",
    maxAge: ADMIN_SESSION_TTL_MS,
    path: "/",
  });
  return true;
}

export function clearAdminSessionCookie(res: Response, req: Request): void {
  res.clearCookie(ADMIN_SESSION_COOKIE, {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: "strict",
    path: "/",
  });
}

function isSecureRequest(req: Request): boolean {
  const forwardedProto = req
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  return (
    (forwardedProto || req.protocol).toLowerCase() === "https" ||
    process.env["NODE_ENV"] === "production"
  );
}

/** Any signed-in session (viewer, owner or team). */
export const requireAdminWallet: RequestHandler = (
  req,
  res,
  next: NextFunction,
) => {
  res.setHeader("Cache-Control", "private, no-store");
  const session = getAdminSessionFromRequest(req);
  if (!session) {
    res.status(401).json({ error: "Admin wallet authentication required" });
    return;
  }
  res.locals.adminSession = session;
  if (session.walletAddress) res.locals.adminWalletAddress = session.walletAddress;
  next();
};

const DATASET_READ_PATHS = new Set([
  "/admin/trading/dataset", "/admin/trading/exit-quotes",
  "/admin/trading/reward-positions", "/admin/trading/desk-context",
]);

/** Machine-only read access; check scope even for authenticated browser requests. */
export function hasTradingDatasetBearer(req: Request): boolean {
  return req.method === "GET" && DATASET_READ_PATHS.has(req.path) &&
    matchesMachineToken(req, process.env["TRADING_DATASET_EXPORT_TOKEN"]);
}

export function hasRewardRecipientBearer(req: Request): boolean {
  return req.method === "GET" && req.path === "/admin/trading/reward-recipient" &&
    matchesMachineToken(req, process.env["REWARD_RECIPIENT_TOKEN"]);
}

function matchesMachineToken(req: Request, configured: string | undefined): boolean {
  const candidate = /^Bearer ([!-~]{32,256})$/.exec(req.get("authorization") ?? "")?.[1];
  if (!configured || configured.length < 32 || !candidate) return false;
  const expected = Buffer.from(configured);
  const actual = Buffer.from(candidate);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** A signed-in session with one of the given roles. */
export function requireAdminRole(...roles: AdminRole[]): RequestHandler {
  return (req, res, next) => {
    requireAdminWallet(req, res, () => {
      const session = res.locals.adminSession as AdminSession | undefined;
      if (!session || !roles.includes(session.role)) {
        res.status(403).json({ error: "Admin access required" });
        return;
      }
      next();
    });
  };
}

export const requireSameOrigin: RequestHandler = (req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store");
  if (!getTrustedAdminOrigin(req)) {
    res.status(403).json({ error: "Request origin is not allowed" });
    return;
  }
  next();
};

export function getTrustedAdminOrigin(req: Request): string | null {
  const origin = getRequestOrigin(req);
  return origin && req.get("origin") === origin && isAllowedDashboardOrigin(origin) ? origin : null;
}

export function isAllowedDashboardOrigin(origin: string): boolean {
  if (origin === PUBLIC_DASHBOARD_ORIGIN) return isPublicDashboardOrigin(origin);
  if (process.env["NODE_ENV"] === "production") return false;
  const allowed = process.env["ADMIN_ALLOWED_ORIGINS"];
  if (allowed && !allowed.split(",").some(item => item.trim() === origin)) return false;
  try { return isLoopbackHost(new URL(origin).hostname); } catch { return false; }
}

/** Host-only cookies and both OAuth legs must use the actual requested host,
 * not the proxy's primary alias. Reject malformed authorities, not just URLs. */
export function getRequestOrigin(req: Request): string | null {
  const host = req.get("host")?.toLowerCase();
  const proto = req.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() || req.protocol;
  if (!host || !/^(?:[a-z0-9.-]+|\[::1\])(?::[0-9]{1,5})?$/.test(host) ||
      (proto !== "https" && proto !== "http")) return null;
  try {
    const url = new URL(`${proto}://${host}`);
    return proto === "https" || isLoopbackHost(url.hostname) ? url.origin : null;
  } catch { return null; }
}

/** The OAuth owner claim and the installed bot's view must name the same owner. */
export function canManageInstalledGuild(session: AdminSession, guild: { id: string; ownerId: string | null }): boolean {
  return !!session.discordUserId && (session.role === "team" || (session.role === "owner" &&
    session.guildIds.includes(guild.id) && guild.ownerId === session.discordUserId));
}

export function getAdminWalletFromLocals(res: Response): string | null {
  const walletAddress = res.locals.adminWalletAddress;
  return typeof walletAddress === "string" ? walletAddress : null;
}

export function getAdminSessionFromLocals(res: Response): AdminSession | null {
  const session = res.locals.adminSession;
  return session && typeof session === "object"
    ? (session as AdminSession)
    : null;
}

function signSessionPayload(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function getCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function decodeBase58(value: string): Buffer | null {
  if (!value || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return null;
  let integer = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit < 0) return null;
    integer = integer * 58n + BigInt(digit);
  }

  const bytes: number[] = [];
  while (integer > 0n) {
    bytes.unshift(Number(integer & 0xffn));
    integer >>= 8n;
  }

  const leadingZeroBytes = value.match(/^1+/)?.[0].length ?? 0;
  return Buffer.from([...Array(leadingZeroBytes).fill(0), ...bytes]);
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}
