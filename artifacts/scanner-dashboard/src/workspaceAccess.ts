import type { AdminSessionResponse } from "@workspace/api-client-react";

type Identity = Pick<
  AdminSessionResponse,
  "authenticated" | "role" | "discordUserId" | "walletAddress" | "telegramUserId"
>;

function isWalletViewer(session?: Identity) {
  return (
    session?.authenticated === true &&
    !session.discordUserId &&
    !session.telegramUserId &&
    session.role === "viewer" &&
    !!session.walletAddress
  );
}

function isTelegramViewer(session?: Identity) {
  return session?.authenticated === true && session.role === "viewer" &&
    !!session.telegramUserId && !session.discordUserId && !session.walletAddress;
}

// Presentation policy only; every API operation must authorize its own scope.
export function workspaceAccess(session?: Identity) {
  const discord =
    session?.authenticated === true &&
    !!session.discordUserId &&
    !session.walletAddress && !session.telegramUserId;
  const isTeam = discord && session.role === "team";
  const managesServers = discord && (isTeam || session.role === "owner");
  // Telegram links belong to a signed-in account, independent of Discord ownership.
  const canAccessCommunities = discord || isWalletViewer(session);
  return { discord, isTeam, managesServers, canAccessCommunities };
}

export function canOpenWorkspace(
  session: Identity | undefined,
  connectedWallet: string | null,
) {
  return (
    workspaceAccess(session).discord || isTelegramViewer(session) ||
    (isWalletViewer(session) && connectedWallet === session?.walletAddress)
  );
}

export const signedOutSession: AdminSessionResponse = {
  authenticated: false,
  walletAddress: null,
  role: null,
  discordUserId: null,
  discordUsername: null,
  telegramUserId: null,
  telegramUsername: null,
  guildIds: [],
  memberGuildIds: [],
};

// Linked identity responses may race a session change in another tab.
// Only an explicit null from this account means the wallet is unlinked.
export function ownWallet(
  session: Identity,
  linked?: Pick<Identity, "discordUserId" | "telegramUserId" | "walletAddress">,
) {
  if (!session.authenticated) return undefined;
  if (isWalletViewer(session)) return session.walletAddress;
  if (!linked || (!workspaceAccess(session).discord && !isTelegramViewer(session)) ||
      linked.discordUserId !== session.discordUserId || linked.telegramUserId !== session.telegramUserId)
    return undefined;
  return linked.walletAddress;
}
