import { randomInt, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../services/manualPayoutCardNotifications", () => ({
  sendManualPayoutCard: vi.fn(() => { throw new Error("No outbound delivery in recipient tests"); }),
}));

const url = process.env["SCANNY_TEST_DATABASE_URL"];
const wallet = "3eSdHG44thnPEP7QETrxKDLpMbecvTA2HVeXFJJiAd2Q";
const otherWallet = "11111111111111111111111111111111";

describe.skipIf(!url)("verified reward destinations (PostgreSQL)", () => {
  let pg: typeof import("@workspace/db");
  let service: typeof import("../services/treasuryPaymentWatcher");
  let groups: typeof import("../services/callerGroupService");
  const discord = String(randomInt(1_000_000_000, 9_000_000_000));
  const telegram = "telegram:" + discord;
  const dm = "discord-dm:" + discord;
  const guild = randomUUID();

  beforeAll(async () => {
    const target = new URL(url!);
    if (target.hostname !== "127.0.0.1" || target.search || target.hash) throw Error("Expected disposable local PostgreSQL");
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("REWARD_PAYOUT_WALLET_ADDRESS", "");
    vi.stubGlobal("fetch", () => { throw Error("No network during recipient resolution"); });
    pg = await import("@workspace/db");
    groups = await import("../services/callerGroupService");
    service = await import("../services/treasuryPaymentWatcher");
  });

  afterAll(async () => {
    if (pg) {
      await pg.db.delete(pg.userWalletLinksTable).where(eq(pg.userWalletLinksTable.providerUserId, discord));
      await pg.db.delete(pg.callersTable).where(inArray(pg.callersTable.discordUserId, [discord, telegram]));
      await pg.pool.end();
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("prefers a certified group after DM setup and never infers ownership from /wallet", async () => {
    const [caller, other] = await pg.db.insert(pg.callersTable).values([
      { discordUserId: discord, guildId: dm, username: "fixture", displayName: "Fixture", payoutWallet: wallet },
      { discordUserId: telegram, guildId: "telegram:" + guild, username: "other", displayName: "Other",
        payoutWallet: wallet, certificationStatus: "certified" },
    ]).returning();
    await groups.getOrCreateCallerGroupProfile(caller!, dm);
    const profile = await groups.getOrCreateCallerGroupProfile(caller!, guild);
    expect(profile.payoutWallet).toBe(wallet);
    await pg.db.update(pg.callerGroupProfilesTable).set({ certificationStatus: "certified" })
      .where(eq(pg.callerGroupProfilesTable.id, profile.id));
    const resolve = async (id: number) => (await service.rewardRecipient(id)).wallet;
    expect(await resolve(caller!.id)).toBeNull();
    await pg.db.insert(pg.userWalletLinksTable).values({
      provider: "discord", providerUserId: discord, walletAddress: wallet,
    });
    expect(await resolve(caller!.id)).toBe(wallet);
    expect(await resolve(other!.id)).toBeNull();

    // Changing a single group's setting must not silently replace a conflicting address.
    await pg.db.update(pg.callerGroupProfilesTable).set({ payoutWallet: otherWallet })
      .where(eq(pg.callerGroupProfilesTable.id, profile.id));
    expect((await groups.getOrCreateCallerGroupProfile(caller!, guild)).payoutWallet).toBe(otherWallet);
    expect(await resolve(caller!.id)).toBeNull();
    await pg.db.update(pg.callerGroupProfilesTable).set({ payoutWallet: wallet })
      .where(eq(pg.callerGroupProfilesTable.id, profile.id));
    expect(await resolve(caller!.id)).toBe(wallet);

    await pg.db.insert(pg.userWalletLinksTable).values({
      provider: "telegram", providerUserId: discord, walletAddress: wallet,
    });
    expect(await resolve(caller!.id)).toBeNull();
    expect(await resolve(other!.id)).toBeNull();
    await pg.db.delete(pg.userWalletLinksTable).where(and(
      eq(pg.userWalletLinksTable.provider, "discord"),
      eq(pg.userWalletLinksTable.providerUserId, discord),
    ));
    expect(await resolve(caller!.id)).toBeNull();
    expect(await resolve(other!.id)).toBe(wallet);
  });
});
