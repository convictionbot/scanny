import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { db } from "@workspace/db";
import { getCallerPayoutWalletStatus, platformIdentity, walletEvidenceStatus } from "../services/callerWalletEvidence";

vi.mock("@workspace/db", () => ({ db: { select: vi.fn() } }));

const requested = "RequestedWallet";
const other = "DifferentWallet";
const base = { id: 8, callerId: 2, discordUserId: "12345", payoutWallet: requested };
const good = { requestedWallet: requested, accountWallet: requested, linkedWallet: requested };

describe("read-only payout wallet evidence", () => {
  beforeEach(() => vi.resetAllMocks());

  it("classifies missing, no proof, mismatch, exact match and unavailable separately", () => {
    expect(walletEvidenceStatus(null, { requestedWallet: null, accountWallet: null, linkedWallet: requested })).toBe("missing");
    expect(walletEvidenceStatus(requested, { ...good, linkedWallet: null })).toBe("unverified");
    expect(walletEvidenceStatus(requested, { ...good, linkedWallet: other })).toBe("mismatch");
    expect(walletEvidenceStatus(requested, { ...good, accountWallet: other })).toBe("mismatch");
    expect(walletEvidenceStatus(requested, { ...good, accountWallet: null })).toBe("verified");
    expect(walletEvidenceStatus(requested, good)).toBe("verified");
    expect(walletEvidenceStatus(requested, undefined)).toBe("unavailable");
    expect(walletEvidenceStatus(requested, { ...good, requestedWallet: other })).toBe("unavailable");
    expect(walletEvidenceStatus(other, { ...good, requestedWallet: requested })).toBe("unavailable");
  });

  it("accepts only numeric Discord and namespaced Telegram identities", () => {
    expect(platformIdentity("12345")).toEqual({ provider: "discord", id: "12345" });
    expect(platformIdentity("telegram:12345")).toEqual({ provider: "telegram", id: "12345" });
    for (const identity of ["wallet:12345", "telegram:0", "telegram:012", "0", "001", "alice", "telegram:alice"]) {
      expect(platformIdentity(identity)).toBeNull();
    }
  });

  it.each([["12345", "discord"], ["telegram:12345", "telegram"]] as const)(
    "matches %s only to its exact %s provider row and requested address",
    async (discordUserId, provider) => {
      const rows = [{ accountWallet: requested, profileWallet: null, linkedWallet: requested }];
      const limit = vi.fn().mockResolvedValue(rows);
      const where = vi.fn((_condition: unknown) => ({ limit }));
      const leftJoin = vi.fn((_table: unknown, _on: unknown) => ({ where }));
      const innerJoin = vi.fn(() => ({ leftJoin }));
      const from = vi.fn(() => ({ innerJoin }));
      vi.mocked(db.select).mockReturnValue({ from } as never);

      await expect(getCallerPayoutWalletStatus({ ...base, discordUserId })).resolves.toBe("verified");
      const dialect = new PgDialect();
      const link = dialect.sqlToQuery(leftJoin.mock.calls[0]![1] as never);
      expect(link.params).toEqual([provider, "12345"]);
      const profile = dialect.sqlToQuery(where.mock.calls[0]![0] as never);
      expect(profile.params).toEqual([base.id, base.callerId, discordUserId]);
      expect(limit).toHaveBeenCalledWith(1);
      // A different provider holding the same address was not joined.
      limit.mockResolvedValueOnce([{ ...rows[0], linkedWallet: null }]);
      await expect(getCallerPayoutWalletStatus({ ...base, discordUserId })).resolves.toBe("unverified");
      // If the address changed during the read, never return stale proof.
      limit.mockResolvedValueOnce([{ ...rows[0], profileWallet: other }]);
      await expect(getCallerPayoutWalletStatus({ ...base, discordUserId })).resolves.toBe("unavailable");
      limit.mockRejectedValueOnce(Error("offline"));
      await expect(getCallerPayoutWalletStatus({ ...base, discordUserId })).resolves.toBe("unavailable");
    },
  );

  it("never queries wallet-only or malformed identities for caller proof", async () => {
    await expect(getCallerPayoutWalletStatus({ ...base, discordUserId: "wallet:12345" })).resolves.toBe("unverified");
    await expect(getCallerPayoutWalletStatus({ ...base, discordUserId: "wallet:12345", payoutWallet: null })).resolves.toBe("missing");
    expect(db.select).not.toHaveBeenCalled();
  });
});
