import { randomInt, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env["SCANNY_TEST_DATABASE_URL"];
const requested = "FixtureRequested";
const other = "FixtureOther";

describe.skipIf(!url)("same-platform wallet evidence (PostgreSQL)", () => {
  let pg: typeof import("@workspace/db");
  let status: typeof import("../services/callerWalletEvidence").getCallerPayoutWalletStatus;
  let getCaller: typeof import("../services/callerGroupService").getGroupCallerByProfileId;

  beforeAll(async () => {
    const target = new URL(url!);
    if (target.hostname !== "127.0.0.1" || target.pathname !== "/scanny_ci" || target.username !== "scanny_ci" || target.search) {
      throw Error("Expected disposable local scanny_ci PostgreSQL");
    }
    vi.stubEnv("DATABASE_URL", url);
    vi.stubGlobal("fetch", () => { throw Error("No external requests in wallet evidence tests"); });
    pg = await import("@workspace/db");
    ({ getCallerPayoutWalletStatus: status } = await import("../services/callerWalletEvidence"));
    ({ getGroupCallerByProfileId: getCaller } = await import("../services/callerGroupService"));
  });

  afterAll(async () => {
    if (pg) await pg.pool.end();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("does not use another platform or wallet-only link, and reports conflicting or superseded requests", async () => {
    const numeric = String(randomInt(1_000_000_000, 9_000_000_000));
    const guildId = randomUUID();
    const { db, callersTable: callers, callerGroupProfilesTable: profiles, userWalletLinksTable: links } = pg;
    const ids = [numeric, "telegram:" + numeric];
    try {
      const people = await db.insert(callers).values(ids.map(discordUserId => ({
        discordUserId, username: "fixture", displayName: "Fixture", guildId, payoutWallet: requested,
      }))).returning();
      const groups = await db.insert(profiles).values(people.map(person => ({
        callerId: person.id, guildId, payoutWallet: requested,
      }))).returning();
      const discord = (await getCaller(groups[0]!.id))!;
      const telegram = (await getCaller(groups[1]!.id))!;
      await db.insert(links).values([
        { provider: "telegram", providerUserId: numeric, walletAddress: requested },
        { provider: "wallet", providerUserId: requested + numeric, walletAddress: requested },
      ]);
      expect(await status(discord)).toBe("unverified");
      expect(await status(telegram)).toBe("verified");

      await db.insert(links).values({ provider: "discord", providerUserId: numeric, walletAddress: other });
      expect(await status(discord)).toBe("mismatch");
      await db.update(links).set({ walletAddress: requested })
        .where(eq(links.providerUserId, numeric));
      expect(await status(discord)).toBe("verified");

      // A group-level request can be stale relative to the account default.
      await db.update(callers).set({ payoutWallet: other }).where(eq(callers.id, discord.callerId));
      expect(await status(discord)).toBe("mismatch");
      await db.update(profiles).set({ payoutWallet: other }).where(eq(profiles.id, discord.id));
      // An old caller detail cannot show proof for its previous address.
      expect(await status(discord)).toBe("unavailable");
      expect(await status((await getCaller(discord.id))!)).toBe("mismatch");
    } finally {
      await db.delete(links).where(inArray(links.providerUserId, [numeric, requested + numeric]));
      await db.delete(callers).where(inArray(callers.discordUserId, ids));
    }
  });
});
