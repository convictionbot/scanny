import { randomInt, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env["SCANNY_TEST_DATABASE_URL"];
const original = "3eSdHG44thnPEP7QETrxKDLpMbecvTA2HVeXFJJiAd2Q";
const replacement = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const stale = "11111111111111111111111111111111";

describe.skipIf(!url)("private payout address rotation (PostgreSQL)", () => {
  let pg: typeof import("@workspace/db");
  let command: typeof import("../services/discordBot").executeDiscordCommand;

  beforeAll(async () => {
    const target = new URL(url!);
    if (target.hostname !== "127.0.0.1" || target.search || target.hash) throw Error("Expected disposable local PostgreSQL");
    vi.stubEnv("DATABASE_URL", url);
    vi.stubGlobal("fetch", () => { throw Error("No network in wallet registration tests"); });
    pg = await import("@workspace/db");
    command = (await import("../services/discordBot")).executeDiscordCommand;
  });

  afterAll(async () => {
    if (pg) await pg.pool.end();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(["discord", "telegram"])("updates all and only the %s sender's own registrations", async provider => {
    const id = String(randomInt(1_000_000_000, 9_000_000_000));
    const discord = { discordUserId: id, guildId: "discord-dm:" + id, username: "discord" };
    const telegram = { discordUserId: "telegram:" + id, guildId: "telegram-private:" + id, username: "telegram" };
    const [self, other] = provider === "discord" ? [discord, telegram] as const : [telegram, discord] as const;
    const { db, callersTable: callers, callerGroupProfilesTable: profiles, userWalletLinksTable: links } = pg;
    const group = randomUUID();
    try {
      await command("/wallet " + original, other);
      await command("/wallet " + original, self);
      const [mine] = await db.select().from(callers).where(eq(callers.discordUserId, self.discordUserId));
      const [theirs] = await db.select().from(callers).where(eq(callers.discordUserId, other.discordUserId));
      if (!mine || !theirs) throw Error("Expected both platform identities");
      // A historical alias and an identical typed destination confer no authority.
      await db.update(callers).set({ accountId: theirs.id }).where(eq(callers.id, mine.id));
      await db.insert(links).values({ provider, providerUserId: id, walletAddress: original });
      await db.insert(profiles).values([
        { callerId: mine.id, guildId: group, payoutWallet: stale },
        { callerId: mine.id, guildId: randomUUID(), payoutWallet: original },
        { callerId: theirs.id, guildId: group, payoutWallet: original },
      ]);
      const registrations = async (callerId: number) => (await db.select().from(profiles)
        .where(eq(profiles.callerId, callerId)).orderBy(profiles.id)).map(row => row.payoutWallet);
      const account = async (callerId: number) => (await db.select().from(callers).where(eq(callers.id, callerId)))[0];
      const saved = await command("/wallet " + replacement, self);
      expect(saved).toMatchObject({ ephemeral: true, data: { linked: false, maskedWallet: "DezX…B263" } });
      expect(saved.content).not.toContain(replacement);
      expect(saved.content).toContain("Verify the same wallet");
      expect(await account(mine.id)).toMatchObject({ accountId: theirs.id, payoutWallet: replacement });
      expect(await registrations(mine.id)).toEqual([replacement, replacement, replacement]);
      expect(await account(theirs.id)).toMatchObject({ accountId: null, payoutWallet: original });
      expect(await registrations(theirs.id)).toEqual([original, original]);
      expect(await db.select().from(links).where(eq(links.providerUserId, id))).toMatchObject([{ walletAddress: original }]);

      if (provider === "discord") {
        await command("/wallet " + stale, { ...self, guildId: group });
        expect((await account(mine.id))?.payoutWallet).toBe(replacement);
        expect(await registrations(mine.id)).toEqual([replacement, stale, replacement]);
        expect(await registrations(theirs.id)).toEqual([original, original]);
      }
    } finally {
      await db.delete(links).where(eq(links.providerUserId, id));
      await db.delete(callers).where(inArray(callers.discordUserId, [self.discordUserId, other.discordUserId]));
    }
  });
});
