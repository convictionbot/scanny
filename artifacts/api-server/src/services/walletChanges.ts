import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { userWalletLinksTable as links, walletChangeRequests as changes } from "@workspace/db/schema";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const active = () => and(isNull(changes.decision),
  gt(changes.requestedAt, sql`clock_timestamp() - interval '24 hours'`));
const account = (provider: string, subject: string) =>
  and(eq(links.provider, provider), eq(links.providerUserId, subject));

// Called only after the platform and wallet proofs have been checked.
// The unique insert arbitrates concurrent first links. All replacements
// and decisions lock the link before locking any requests for that account.
export async function recordWalletProof(tx: Tx, provider: "discord" | "telegram", subject: string,
  providerUsername: string | null, replacement: string, directProof = true): Promise<boolean | "pending"> {
  const [created] = await tx.insert(links).values({
    provider, providerUserId: subject, providerUsername, walletAddress: replacement,
  }).onConflictDoNothing().returning({ id: links.id });
  if (created) return true;
  const [link] = await tx.select().from(links).where(account(provider, subject)).for("update");
  if (!link) return false;
  if (link.walletAddress === replacement) return true;
  if (!directProof) return false;
  await tx.update(changes).set({ decision: "superseded", decidedAt: sql`clock_timestamp()` })
    .where(and(eq(changes.provider, provider), eq(changes.subject, subject), isNull(changes.decision)));
  await tx.insert(changes).values({ provider, subject, previous: link.walletAddress, replacement });
  return "pending";
}

export function pendingWalletChanges() {
  return db.select({ id: changes.id, provider: changes.provider, subject: changes.subject,
    previous: changes.previous, replacement: changes.replacement, requestedAt: changes.requestedAt })
    .from(changes).where(active()).orderBy(asc(changes.requestedAt), asc(changes.id)).limit(100);
}

export async function decideWalletChange(id: number, actor: string, decision: "approve" | "reject", reason: string) {
  return db.transaction(async tx => {
    const [request] = await tx.select().from(changes).where(eq(changes.id, id));
    if (!request || (request.provider === "discord" && request.subject === actor && decision === "approve")) return false;
    const [link] = await tx.select().from(links).where(account(request.provider, request.subject)).for("update");
    if (!link || link.walletAddress !== request.previous) return false;
    const [claimed] = await tx.update(changes).set({
      actor: "discord:" + actor, decision, reason, decidedAt: sql`clock_timestamp()`,
    }).where(and(eq(changes.id, id), active())).returning({ id: changes.id });
    if (!claimed) return false;
    if (decision === "approve") {
      await tx.update(links).set({ walletAddress: request.replacement, verifiedAt: sql`clock_timestamp()` })
        .where(eq(links.id, link.id));
    }
    return true;
  });
}
