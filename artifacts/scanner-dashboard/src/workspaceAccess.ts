import type { AdminSessionResponse } from "@workspace/api-client-react";

type Identity = Pick<
  AdminSessionResponse,
  "authenticated" | "role" | "discordUserId" | "walletAddress"
>;

function isWalletViewer(session?: Identity) {
  return (
    session?.authenticated === true &&
    !session.discordUserId &&
    session.role === "viewer" &&
    !!session.walletAddress
  );
}

// Presentation policy only; every API operation must authorize its own scope.
export function workspaceAccess(session?: Identity) {
  const discord =
    session?.authenticated === true &&
    !!session.discordUserId &&
    !session.walletAddress;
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
    workspaceAccess(session).discord ||
    (isWalletViewer(session) && connectedWallet === session?.walletAddress)
  );
}

export const signedOutSession: AdminSessionResponse = {
  authenticated: false,
  walletAddress: null,
  role: null,
  discordUserId: null,
  discordUsername: null,
  guildIds: [],
  memberGuildIds: [],
};
