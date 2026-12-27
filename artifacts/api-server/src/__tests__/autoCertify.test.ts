import { insertObservedCalls } from "./callEvidenceFixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  callsTable,
  callOutcomeSnapshotsTable,
  certificationAuditLogTable,
} from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { getOrCreateCallerGroupProfile } from "../services/callerGroupService";

const notifyMock = vi.hoisted(() =>
  vi.fn(async () => ({
    status: "skipped" as const,
    platform: "unknown" as const,
    message: "mocked",
  })),
);

vi.mock("../services/certificationNotifications", () => ({
  notifyCallerMonetized: notifyMock,
}));

import * as groupService from "../services/callerGroupService";
import { getFullLeaderboard, syncCallerEligibility, approveCallerCertification, revokeCallerCertification } from "../services/certificationEngine";

function qualifyingCalls(callerId: number, guildId: string) {
  return Array.from({ length: 10 }, (_, index) => ({
    callerId,
    guildId,
    mint: `AutoCertMint${index}11111111111111111111111111`,
    symbol: `AC${index}`,
    name: `Auto Cert Coin ${index}`,
    channelId: "channel-1",
    entryPriceUsd: 1,
    entryMarketCapUsd: 10_000,
    currentPriceUsd: index < 6 ? 1.2 : 0.8,
    currentMarketCapUsd: index < 6 ? 12_000 : 8_000,
    athPriceUsd: index < 6 ? 1.5 : 1.49,
    athMarketCapUsd: index < 6 ? 15_000 : 14_900,
    currentMultiplier: index < 6 ? 1.2 : 0.8,
    athMultiplier: index < 6 ? 1.5 : 1.49,
    netReturnPct: index < 6 ? 20 : -20,
    isFirstCall: true,
    triggeredVaultBuy: false,
  }));
}

describe("syncCallerEligibility auto-certify", () => {
  let callerId = 0;
  let profileId = 0;
  const guildId = "auto-cert-guild";

  beforeEach(async () => {
    notifyMock.mockClear();
    const unique = `auto_cert_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    const [caller] = await db
      .insert(callersTable)
      .values({
        discordUserId: unique,
        username: unique,
        displayName: "Auto Cert Test",
      })
      .returning();
    callerId = caller!.id;
    const profile = await getOrCreateCallerGroupProfile(caller!, guildId);
    profileId = profile.id;
    await insertObservedCalls(qualifyingCalls(callerId, guildId));
  });

  afterEach(async () => {
    await db
      .delete(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    await db.delete(callsTable).where(eq(callsTable.callerId, callerId));
    await db
      .delete(callerGroupProfilesTable)
      .where(eq(callerGroupProfilesTable.callerId, callerId));
    await db.delete(callersTable).where(eq(callersTable.id, callerId));
  });

  it("promotes unqualified callers that meet the gate to certified and notifies", async () => {
    const result = await syncCallerEligibility(profileId);

    expect(result.caller.certificationStatus).toBe("certified");
    expect(result.caller.certifiedBy).toBe("system:auto-certify");
    expect(result.evaluation.meetsAllAutomatedCriteria).toBe(true);
    expect(result.autoCertified).toBe(true);

    const [persisted] = await db
      .select()
      .from(callerGroupProfilesTable)
      .where(eq(callerGroupProfilesTable.id, profileId));
    expect(persisted?.certificationStatus).toBe("certified");
    expect(persisted?.certifiedBy).toBe("system:auto-certify");

    const audits = await db
      .select()
      .from(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor: "system:auto-certify",
      previousStatus: "unqualified",
      newStatus: "certified",
    });

    expect(notifyMock).toHaveBeenCalledOnce();
    expect(notifyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: profileId,
        certificationStatus: "certified",
        certifiedBy: "system:auto-certify",
      }),
      { trigger: "auto_certify", evaluation: expect.objectContaining({
        totalCallsCount: 10, positiveCallsCount: 6, hitRatePct: 60, unverifiedCallsCount: 0,
      }) },
    );
  });

  it("promotes eligible callers that still meet the gate to certified", async () => {
    await db
      .update(callerGroupProfilesTable)
      .set({ certificationStatus: "eligible", updatedAt: new Date() })
      .where(eq(callerGroupProfilesTable.id, profileId));

    const result = await syncCallerEligibility(profileId);

    expect(result.autoCertified).toBe(true);
    expect(result.caller.certificationStatus).toBe("certified");
    const [audit] = await db
      .select()
      .from(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    expect(audit?.previousStatus).toBe("eligible");
    expect(audit?.actor).toBe("system:auto-certify");
    expect(notifyMock).toHaveBeenCalledOnce();
  });

  it("reads rankings without changing status or creating profiles for historical calls", async () => {
    const missingGuild = guildId + "-legacy-" + callerId;
    await db.insert(callsTable).values(qualifyingCalls(callerId, missingGuild)[0]!);
    const entries = await getFullLeaderboard({ guildId });
    const entry = entries.find(row => row.caller.id === profileId);
    expect(entry?.certification.meetsAllAutomatedCriteria).toBe(true);
    expect(entry?.caller.certificationStatus).toBe("unqualified");
    expect(await getFullLeaderboard({ guildId: missingGuild })).toEqual([]);
    const profiles = await db.select().from(callerGroupProfilesTable)
      .where(eq(callerGroupProfilesTable.callerId, callerId));
    expect(profiles).toHaveLength(1);
    expect(profiles[0]?.certificationStatus).toBe("unqualified");
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it.each(["eligibility", "approval", "revocation"])(
    "rejects a stale %s write after another admin changed status", async operation => {
      const stale = (await groupService.getGroupCallerByProfileId(profileId))!;
      const current = operation === "revocation" ? "certified" : "revoked";
      await db.update(callerGroupProfilesTable).set({ certificationStatus: current })
        .where(eq(callerGroupProfilesTable.id, profileId));
      // Simulate a second admin committing immediately after our initial read.
      const read = vi.spyOn(groupService, "getGroupCallerByProfileId").mockResolvedValueOnce({
        ...stale, certificationStatus: operation === "eligibility" ? "unqualified" : "eligible",
      });
      try {
        const change = operation === "eligibility" ? syncCallerEligibility(profileId, { autoCertify: false })
          : operation === "approval" ? approveCallerCertification(profileId, "staff")
            : revokeCallerCertification(profileId, "staff");
        await expect(change).rejects.toThrow(/certification changed/);
        expect((await groupService.getGroupCallerByProfileId(profileId))?.certificationStatus).toBe(current);
        expect(await db.select().from(certificationAuditLogTable)
          .where(eq(certificationAuditLogTable.callerId, callerId))).toEqual([]);
        expect(notifyMock).not.toHaveBeenCalled();
      } finally {
        read.mockRestore();
      }
    },
  );

  it("keeps unsupported historical calls for review without demoting a profile", async () => {
    await db.update(callerGroupProfilesTable).set({ certificationStatus: "eligible" })
      .where(eq(callerGroupProfilesTable.id, profileId));
    const [legacy] = await db.select().from(callsTable).where(eq(callsTable.callerId, callerId)).limit(1);
    await db.update(callOutcomeSnapshotsTable).set({ quoteQuality: null })
      .where(eq(callOutcomeSnapshotsTable.callId, legacy!.id));
    const result = await syncCallerEligibility(profileId);
    expect(result.evaluation).toMatchObject({ legacyReviewCount: 1, totalCallsCount: 9, meetsCallCount: false });
    expect(result.caller.certificationStatus).toBe("eligible");
    expect(notifyMock).not.toHaveBeenCalled();
    expect(await db.select().from(callsTable).where(eq(callsTable.id, legacy!.id))).toEqual([legacy]);
  });

  it("never auto-certifies revoked callers even when they meet the gate", async () => {
    await db
      .update(callerGroupProfilesTable)
      .set({
        certificationStatus: "revoked",
        certificationNotes: "revoked for test",
        updatedAt: new Date(),
      })
      .where(eq(callerGroupProfilesTable.id, profileId));

    const result = await syncCallerEligibility(profileId);

    expect(result.autoCertified).toBe(false);
    expect(result.caller.certificationStatus).toBe("revoked");
    expect(result.evaluation.meetsAllAutomatedCriteria).toBe(true);

    const audits = await db
      .select()
      .from(certificationAuditLogTable)
      .where(eq(certificationAuditLogTable.callerId, callerId));
    expect(audits).toHaveLength(0);
    expect(notifyMock).not.toHaveBeenCalled();
  });
});
