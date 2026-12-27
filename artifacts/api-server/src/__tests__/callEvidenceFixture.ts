import { db } from "@workspace/db";
import { callsTable, callOutcomeSnapshotsTable } from "@workspace/db/schema";

// A mutable high alone must never qualify a caller. Simulate a complete
// observation window and a liquid checkpoint that witnessed each peak.
export async function insertObservedCalls(rows: (typeof callsTable.$inferInsert)[]) {
  const calls = await db.insert(callsTable).values(rows.map(row => ({
    ...row, calledAt: new Date(Date.now() - 25 * 3_600_000),
  }))).returning();
  await db.insert(callOutcomeSnapshotsTable).values(calls.map(call => ({
    callId: call.id, mint: call.mint, horizon: "1h",
    targetAt: new Date(+call.calledAt + 3_600_000),
    capturedAt: new Date(+call.calledAt + 3_600_000), captureLagSec: 0,
    source: "geckoterminal", pairAddress: "P".repeat(32),
    marketCapBasis: "market_cap", quoteQuality: "verified",
    marketCapUsd: call.athMarketCapUsd, priceUsd: call.athPriceUsd,
    returnMultiple: call.athPriceUsd / call.entryPriceUsd, liquidityUsd: 10_000,
  })));
}
