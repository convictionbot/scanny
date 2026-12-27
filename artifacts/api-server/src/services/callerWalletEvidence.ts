import { and, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callersTable, callerGroupProfilesTable, userWalletLinksTable,
} from "@workspace/db/schema";
import { requestedPayoutWallet, type GroupCaller } from "./callerGroupService";

// UI evidence only. This is not a candidate-selection or payment authorization
// decision; settlement and exact ledger/wallet approval remain separate.
export type PayoutWalletStatus =
  | "missing" | "unverified" | "mismatch" | "verified" | "unavailable";

export type WalletEvidence = {
  requestedWallet: string | null;
  accountWallet: string | null;
  linkedWallet: string | null;
};

export function platformIdentity(id: string): { provider: "discord" | "telegram"; id: string } | null {
  if (/^[1-9][0-9]*$/.test(id)) return { provider: "discord", id };
  const telegram = /^telegram:([1-9][0-9]*)$/.exec(id);
  return telegram ? { provider: "telegram", id: telegram[1]! } : null;
}

export function walletEvidenceStatus(
  displayedRequest: string | null,
  evidence: WalletEvidence | undefined,
): PayoutWalletStatus {
  // The caller detail can change concurrently. Never advertise a proof for
  // an address other than the one displayed with this response.
  if (!evidence || displayedRequest !== evidence.requestedWallet) return "unavailable";
  if (!displayedRequest) return "missing";
  if (!evidence.linkedWallet) return "unverified";
  if (displayedRequest !== evidence.linkedWallet ||
      (evidence.accountWallet !== null && evidence.accountWallet !== evidence.linkedWallet)) {
    return "mismatch";
  }
  return "verified";
}

export async function getCallerPayoutWalletStatus(
  caller: Pick<GroupCaller, "id" | "callerId" | "discordUserId" | "payoutWallet">,
): Promise<PayoutWalletStatus> {
  const identity = platformIdentity(caller.discordUserId);
  if (!identity) return caller.payoutWallet ? "unverified" : "missing";
  try {
    const [row] = await db.select({
      accountWallet: callersTable.payoutWallet,
      profileWallet: callerGroupProfilesTable.payoutWallet,
      linkedWallet: userWalletLinksTable.walletAddress,
    }).from(callerGroupProfilesTable)
      .innerJoin(callersTable, eq(callerGroupProfilesTable.callerId, callersTable.id))
      .leftJoin(userWalletLinksTable, and(
        eq(userWalletLinksTable.provider, identity.provider),
        eq(userWalletLinksTable.providerUserId, identity.id),
      ))
      .where(and(
        eq(callerGroupProfilesTable.id, caller.id),
        eq(callersTable.id, caller.callerId),
        eq(callersTable.discordUserId, caller.discordUserId),
      )).limit(1);

    return walletEvidenceStatus(caller.payoutWallet, row && {
      requestedWallet: requestedPayoutWallet(
        { payoutWallet: row.accountWallet }, { payoutWallet: row.profileWallet },
      ),
      accountWallet: row.accountWallet,
      linkedWallet: row.linkedWallet,
    });
  } catch {
    return "unavailable";
  }
}
