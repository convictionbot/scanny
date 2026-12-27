import { hkdfSync, randomBytes, subtle } from "node:crypto";
import { PUBLIC_DASHBOARD_ORIGIN } from "./adminWalletAuth";

const DISCORD_API = "https://discord.com/api/v10";
const STATE_TTL_MS = 10 * 60 * 1000;

export interface DiscordUser {
  id: string;
  username: string;
  globalName: string | null;
}

export interface DiscordResolvedIdentity {
  user: DiscordUser;
  role: "team" | "owner" | "viewer";
  /** Guilds Discord reports this user owns (including install candidates). */
  guildIds: string[];
  /** Installed guilds this user is a member of (includes installed owned ones). */
  memberGuildIds: string[];
}

export function isDiscordOAuthConfigured(): boolean {
  return Boolean(
    process.env["DISCORD_CLIENT_ID"] &&
      process.env["DISCORD_CLIENT_SECRET"] &&
      process.env["DISCORD_BOT_TOKEN"],
  );
}

const redirectUri = `${PUBLIC_DASHBOARD_ORIGIN}/api/admin/auth/discord/callback`;

// Derive a per-flow signing key. The browser holds only the random salt,
// while the server secret stays private and the state travels via Discord.
function stateKey(secret: string, browserNonce: string, usage: "sign" | "verify") {
  const raw = hkdfSync("sha256", secret, browserNonce, "scanny:discord-oauth", 32);
  return subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function createOAuthState(origin: string, browserNonce: string, now = Date.now()): Promise<string> {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET is not configured");
  const body = Buffer.from(
    JSON.stringify({ n: randomBytes(16).toString("base64url"), o: origin, e: now + STATE_TTL_MS }),
  ).toString("base64url");
  const key = await stateKey(secret, browserNonce, "sign");
  const signature = await subtle.sign("HMAC", key, Buffer.from(body));
  return `${body}.${Buffer.from(signature).toString("base64url")}`;
}

export async function verifyOAuthState(state: string, origin: string, browserNonce: string, now = Date.now()): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(browserNonce)) return false;
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) return false;
  const [body, sig, extra] = state.split(".");
  if (!body || !sig || sig.length !== 43 || extra !== undefined) return false;
  const signature = Buffer.from(sig, "base64url");
  // Reject alternate encodings accepted by the permissive base64url decoder.
  if (signature.toString("base64url") !== sig) return false;
  const key = await stateKey(secret, browserNonce, "verify");
  if (!await subtle.verify("HMAC", key, signature, Buffer.from(body))) return false;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      o?: unknown;
      e?: unknown;
    };
    return parsed.o === origin && typeof parsed.e === "number" && parsed.e > now;
  } catch {
    return false;
  }
}

export function discordAuthorizeUrl(state: string): string {
  const clientId = process.env["DISCORD_CLIENT_ID"]!;
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "identify guilds");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

interface DiscordTokenResponse {
  access_token?: string;
  token_type?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeDiscordCode(
  code: string,
): Promise<string> {
  const body = new URLSearchParams({
    client_id: process.env["DISCORD_CLIENT_ID"]!,
    client_secret: process.env["DISCORD_CLIENT_SECRET"]!,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
  const response = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json()) as DiscordTokenResponse;
  if (!response.ok || !payload.access_token) {
    throw new Error(
      `Discord token exchange failed: ${payload.error_description ?? payload.error ?? response.status}`,
    );
  }
  return payload.access_token;
}

async function fetchDiscordUser(accessToken: string): Promise<DiscordUser> {
  const response = await fetch(`${DISCORD_API}/users/@me`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Discord user lookup failed: HTTP ${response.status}`);
  const payload = (await response.json()) as {
    id: string;
    username: string;
    global_name?: string | null;
  };
  return {
    id: payload.id,
    username: payload.username,
    globalName: payload.global_name ?? null,
  };
}

interface DiscordGuildMembership {
  id: string;
  name: string;
  owner: boolean;
}

async function fetchUserGuilds(accessToken: string): Promise<DiscordGuildMembership[]> {
  const response = await fetch(`${DISCORD_API}/users/@me/guilds`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return [];
  return (await response.json()) as DiscordGuildMembership[];
}

/** Member user IDs of the Discord application's team (accepted memberships only). */
export async function fetchDiscordTeamMemberIds(): Promise<string[]> {
  const botToken = process.env["DISCORD_BOT_TOKEN"];
  if (!botToken) return [];
  const response = await fetch(`${DISCORD_API}/oauth2/applications/@me`, {
    headers: { authorization: `Bot ${botToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Discord team lookup failed");
  const app = (await response.json()) as {
    id: string;
    team?: { members?: { membership_state: number; user?: { id?: string } }[] };
  };
  if (!app.id || app.id !== process.env["DISCORD_CLIENT_ID"]) throw new Error("Discord application mismatch");
  const ids = new Set<string>();
  for (const member of app.team?.members ?? []) {
    if (member.membership_state === 2 && member.user?.id) ids.add(member.user.id);
  }
  return [...ids];
}

let membership: { appId: string | undefined; expires: number; ids: Promise<string[]> } | undefined;
export async function isCurrentTeamMember(id: string) {
  const appId = process.env["DISCORD_CLIENT_ID"];
  if (!membership || membership.appId !== appId || membership.expires <= Date.now()) {
    membership = { appId, expires: Date.now() + 60_000, ids: fetchDiscordTeamMemberIds().catch(() => []) };
  }
  return (await membership.ids).includes(id);
}

/**
 * Resolve a Discord OAuth identity to a Scanny role.
 * team   - member of the app's Discord team (always full admin)
 * owner  - owns a server the bot is installed in
 * viewer - anyone else who completed Discord sign-in
 */
export async function resolveDiscordIdentity(
  accessToken: string,
): Promise<DiscordResolvedIdentity> {
  const { getInstalledGuilds } = await import("./discordBot");
  const [user, guilds] = await Promise.all([
    fetchDiscordUser(accessToken),
    fetchUserGuilds(accessToken),
  ]);

  const teamMember = await isCurrentTeamMember(user.id);

  const installed = new Set(getInstalledGuilds().map((guild) => guild.id));
  // Invites need all owned guilds, but unrelated memberships add unnecessary
  // identity data (and can push a legitimate cookie over the browser limit).
  const guildIds = guilds.filter(guild => guild.owner === true).map(guild => guild.id);
  const memberGuildIds = guilds.map(guild => guild.id).filter(id => installed.has(id));
  return { user, role: teamMember ? "team" : guildIds.some(id => installed.has(id)) ? "owner" : "viewer",
    guildIds, memberGuildIds };
}
