import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { marketFixture } from "./marketFixture";

const url = process.env.SCANNY_TEST_DATABASE_URL;
it.skipIf(!url)("retries priced provider and pool diagnostics only until recovery or expiry", async () => {
  expect(new URL(url!).hostname).toBe("127.0.0.1");
  vi.stubEnv("DATABASE_URL", url!);
  const pg = await import("@workspace/db");
  try {
    await pg.db.transaction(async tx => {
      // Bind all tracker reads and writes to this connection's temporary tables.
      vi.doMock("@workspace/db", () => ({ ...pg, db: tx }));
      const { pollCallOutcomesOnce } = await import("../services/callOutcomeTracker");
      await tx.execute(sql`
        create temporary table calls on commit drop as select * from public.calls with no data;
        create temporary table token_scans on commit drop as select * from public.token_scans with no data;
        create temporary table call_previews (call_id integer) on commit drop;
        create temporary table call_peak_observations on commit drop as select * from public.call_peak_observations with no data;
        create temporary table call_outcome_snapshots on commit drop as select * from public.call_outcome_snapshots with no data;
        create unique index on call_outcome_snapshots(call_id, horizon);
        insert into calls(id, caller_id, guild_id, mint, entry_price_usd, entry_market_cap_usd,
          ath_price_usd, ath_market_cap_usd, ath_multiplier, called_at)
        select i, 7, 'guild', repeat('M',32), 1, 100000, 1, 100000, 1,
          timestamp '2026-01-01 00:15:00' - case when i=4 then interval '14 min 30 sec' when i=5 then interval '4 min' else interval '5 min' end
        from generate_series(1,5) i;
        insert into call_previews select id from calls;
        insert into token_scans(id, guild_id, mint, pair_address, scanned_at, price_usd, market_cap_usd, liquidity_usd, raw_snapshot)
        select id, guild_id, mint, repeat(case when id in (1,4) then 'A' else 'B' end,32),
          called_at, entry_price_usd, entry_market_cap_usd, 500,
          jsonb_build_object('marketCapBasis','market_cap','_botContext',jsonb_build_object('entryCallId',id),
            'dataSources',jsonb_build_array(case when id in (2,5) then 'jupiter' else 'geckoterminal' end))
        from calls;
      `);
      const mint = "M".repeat(32);
      const start = Date.parse("2026-01-01T00:15:00Z");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(start);
      let recovered = false;
      let price = 1;
      vi.stubGlobal("fetch", async (url: string) => {
        if (url.includes("api.jup.ag")) return Response.json(recovered
          ? [{ id: mint, usdPrice: price, liquidity: 500, mcap: 100_000, graduatedPool: "B".repeat(32) }] : []);
        return Response.json(marketFixture(mint, price, 500, (recovered ? "A" : "B").repeat(32)));
      });
      const marks = async () => (await tx.execute(sql`
        select call_id, quote_quality, return_multiple from call_outcome_snapshots
        where horizon = '5m' order by call_id
      `)).rows;
      expect((await pollCallOutcomesOnce()).snapshotsRecorded).toBe(4);
      const first = await marks();
      expect(first).toEqual([
        { call_id: 1, quote_quality: "pool_mismatch", return_multiple: 1 },
        { call_id: 2, quote_quality: "source_mismatch", return_multiple: 1 },
        { call_id: 3, quote_quality: "verified", return_multiple: 1 },
        { call_id: 4, quote_quality: "pool_mismatch", return_multiple: 1 },
      ]);
      vi.setSystemTime(start + 10_000);
      price = 1.1;
      expect((await pollCallOutcomesOnce()).snapshotsRecorded).toBe(0);
      expect(await marks()).toEqual(first);
      vi.setSystemTime(start + 60_000);
      recovered = true;
      price = 1.2;
      // One verified Gecko recovery, the fourth call's first 15m quote,
      // and the fifth call's unbound token-level reference. The old Jupiter
      // source-mismatch mark remains untouched rather than being rewritten.
      expect((await pollCallOutcomesOnce()).snapshotsRecorded).toBe(3);
      const fixed = await marks();
      expect(fixed).toEqual([
        { call_id: 1, quote_quality: "verified", return_multiple: 1.2 },
        first[1],
        first[2], first[3],
        { call_id: 5, quote_quality: "unbound_token_quote", return_multiple: 1.2 },
      ]);
      vi.setSystemTime(start + 120_000);
      price = 1.3;
      expect((await pollCallOutcomesOnce()).snapshotsRecorded).toBe(0);
      expect(await marks()).toEqual(fixed);
    });
  } finally {
    vi.doUnmock("@workspace/db");
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await pg.pool.end();
  }
});
