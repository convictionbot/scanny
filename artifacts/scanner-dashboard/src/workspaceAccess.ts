import type { AdminSessionResponse } from "@workspace/api-client-react";

type Identity = Pick<
  AdminSessionResponse,
  "authenticated" | "role" | "discordUserId" | "walletAddress"
>;

// Presentation policy only; every API operation must authorize its own scope.
export function workspaceAccess(session?: Identity) {
  const discord =
    session?.authenticated === true &&
    !!session.discordUserId &&
    !session.walletAddress;
  const isTeam = discord && session.role === "team";
  const managesServers = discord && (isTeam || session.role === "owner");
  return { discord, isTeam, managesServers };
}

export function canOpenWorkspace(
  session: Identity | undefined,
  connectedWallet: string | null,
) {
  return (
    workspaceAccess(session).discord ||
    (session?.authenticated === true &&
      !session.discordUserId &&
      session.role === "viewer" &&
      !!connectedWallet &&
      connectedWallet === session.walletAddress)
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
