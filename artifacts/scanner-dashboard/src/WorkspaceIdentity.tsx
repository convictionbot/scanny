import {
  type AdminSessionResponse,
  getGetUserWalletIdentityQueryKey,
  useGetUserWalletIdentity,
} from "@workspace/api-client-react";
import CopyAddressButton from "./CopyAddressButton";
import { ownWallet } from "./workspaceAccess";

export default function WorkspaceIdentity({ session, role }: { session: AdminSessionResponse; role: string }) {
  const { discordUserId, telegramUserId, discordUsername, telegramUsername } = session;
  const social = discordUserId || telegramUserId;
  const identity = useGetUserWalletIdentity({
    query: {
      queryKey: [...getGetUserWalletIdentityQueryKey(), discordUserId, telegramUserId],
      enabled: !!social,
      gcTime: 0,
      retry: false,
      refetchInterval: 60_000,
    },
  });
  const wallet = ownWallet(session, identity.isError ? undefined : identity.data);
  const username = (discordUserId ? discordUsername : telegramUsername)?.trim().replace(/^@/, "");
  const platform = discordUserId ? "Discord" : telegramUserId ? "Telegram" : "Solana";
  const name = username ? "@" + username : social ? "ID …" + social.slice(-6) : null;
  return (
    <div className="workspace-identity" data-testid="workspace-identity">
      <div data-testid="text-site-session-role">
        Signed in {name && <>as <bdi>{name}</bdi> </>}· {platform} · {role}
      </div>
      <div className="flex items-center gap-2">
        <a href="#positions" className="font-semibold text-scanny-cyan hover:underline">
          {wallet ? (
            <code title={wallet}>{wallet.slice(0, 6)}…{wallet.slice(-6)}</code>
          ) : wallet === null ? "Link your wallet" : identity.isLoading ? "Checking wallet…" : "Wallet unavailable"}
        </a>
        {wallet && <CopyAddressButton key={wallet} address={wallet} compact label="Copy my wallet address" />}
      </div>
    </div>
  );
}
