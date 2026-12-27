import { CALL_WINDOW_MS, hasCompleteWindow, HIT_THRESHOLD_MULTIPLIER, positive } from "./priorCallEvidence";
import { invalidEntry } from "./entryReview";
import { db } from "@workspace/db";
import {
  callerGroupProfilesTable,
  callersTable,
  callsTable,
  certificationAuditLogTable,
  type Call,
} from "@workspace/db/schema";
import { and, desc, eq, sql, getTableColumns } from "drizzle-orm";
import {
  getGroupCallerByProfileId,
  combineCallerAndProfile,
  type GroupCaller,
} from "./callerGroupService";

export { CALL_WINDOW_MS };

export const CERTIFICATION_RULES = {
  MIN_QUALIFYING_CALLS: 10,
  MIN_HIT_RATE_PCT: 60,
  MIN_NET_POSITIVE_MULTIPLIER: HIT_THRESHOLD_MULTIPLIER,
} as const;

export function canApproveCertificationException(status: string): boolean {
  return ["unqualified", "eligible", "revoked"].includes(status);
}

// The mutable calls row may contain an old price high, inferred cap or
// lifetime chart. Official reads are projections from verified observations.
// Aliased SQL works both for a single table and joins with caller profiles.
const verifiedCheckpoint = sql`
  s.call_id = "calls"."id" and s.mint = "calls"."mint"
  and s.quote_quality = 'verified' and s.market_cap_basis = 'market_cap'
  and s.source in ('jupiter','geckoterminal') and s.pair_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
  and s.price_usd > 0 and s.price_usd < 'Infinity'::float8
  and s.liquidity_usd > 0 and s.liquidity_usd < 'Infinity'::float8
  and s.return_multiple > 0 and s.return_multiple < 'Infinity'::float8
  and s.market_cap_usd > 0 and s.market_cap_usd < 'Infinity'::float8
  and s.captured_at >= s.target_at and s.pair_dead = false
  and s.target_at > "calls"."called_at"
  and s.captured_at <= "calls"."called_at" + interval '24 hours'
  and s.captured_at <= (now() at time zone 'UTC')`;

export const verifiedPeakCap = sql<number>`greatest("calls"."entry_market_cap_usd",
  (select max(s.market_cap_usd) from call_outcome_snapshots s where ${verifiedCheckpoint}),
  (select max(p.market_cap_usd) from call_peak_observations p
    where p.call_id = "calls"."id" and p.quote_quality = 'verified'
      and p.market_cap_basis = 'market_cap' and p.source in ('jupiter','geckoterminal')
      and p.pair_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'
      and p.price_usd > 0 and p.price_usd < 'Infinity'::float8
      and p.market_cap_usd > 0 and p.market_cap_usd < 'Infinity'::float8
      and p.observed_at > "calls"."called_at"
      and p.observed_at <= "calls"."called_at" + interval '24 hours'
      and p.observed_at <= (now() at time zone 'UTC'))
)`;

export const scoredCallFields = {
  ...getTableColumns(callsTable),
  athMarketCapUsd: verifiedPeakCap.as("ath_market_cap_usd"),
  athMultiplier: sql<number>`coalesce(${verifiedPeakCap} / nullif("calls"."entry_market_cap_usd", 0), 0)`.as("ath_multiplier"),
  legacyCall: sql<boolean>`not exists (select 1 from call_previews p where p.call_id = "calls"."id")`.as("legacy_call"),
  invalidEntry: invalidEntry.as("invalid_entry"),
  hasPricedCheckpoint: sql<boolean>`exists (
    select 1 from call_outcome_snapshots s where ${verifiedCheckpoint}
  )`.as("has_priced_checkpoint"),
};

export interface CallMetricInput {
  legacyCall?: boolean;
  invalidEntry?: boolean;
  entryPriceUsd?: number;
  calledAt?: Date;
  hasPricedCheckpoint?: boolean;
  id?: number;
  netReturnPct: number;
  currentMultiplier: number;
  athMultiplier: number;
  entryMarketCapUsd?: number | null;
  athMarketCapUsd?: number | null;
}

type CallPeakInput = Pick<
  CallMetricInput,
  "athMultiplier" | "entryMarketCapUsd" | "athMarketCapUsd"
>;

/** No price, generic ATH or FDV fallback. */
export function callPeakMultiplier(call: CallPeakInput): number {
  const entryMarketCapUsd = call.entryMarketCapUsd;
  const athMarketCapUsd = call.athMarketCapUsd;
  return positive(entryMarketCapUsd) && positive(athMarketCapUsd)
    ? athMarketCapUsd / entryMarketCapUsd
    : Number.NaN;
}

export function isNetPositiveCall(call: CallPeakInput): boolean {
  const peakMultiplier = callPeakMultiplier(call);

  return (
    Number.isFinite(peakMultiplier) &&
    peakMultiplier >= CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER
  );
}

export function isUnverifiedCall(call: CallMetricInput, nowMs: number, windowMs = CALL_WINDOW_MS) {
  if (call.invalidEntry || !positive(callPeakMultiplier(call))) return true;
  if (call.legacyCall && !call.hasPricedCheckpoint && !isNetPositiveCall(call)) return true;
  if (call.calledAt && !(+call.calledAt <= nowMs)) return true;
  if (call.entryPriceUsd !== undefined &&
      (!Number.isFinite(call.entryPriceUsd) || call.entryPriceUsd <= 0)) return true;
  return call.hasPricedCheckpoint === false && call.calledAt !== undefined &&
    nowMs - call.calledAt.getTime() >= windowMs && !isNetPositiveCall(call);
}

export function isResolvedCall(call: CallMetricInput, nowMs: number) {
  return !isUnverifiedCall(call, nowMs) && (isNetPositiveCall(call) ||
    (call.hasPricedCheckpoint !== false && (!call.calledAt || hasCompleteWindow(call.calledAt, nowMs))));
}

// A verified peak can be displayed immediately. Both sides of the aggregate
// hit rate must have the same opportunity to finish their observation window.
export function isCountedCall(call: CallMetricInput, nowMs: number) {
  return (!call.calledAt || hasCompleteWindow(call.calledAt, nowMs)) && isResolvedCall(call, nowMs);
}

export interface CallerCertificationEvaluation {
  legacyReviewCount?: number;
  unverifiedCallsCount?: number;
  totalCallsCount: number;
  positiveCallsCount: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  meetsCallCount: boolean;
  meetsHitRate: boolean;
  meetsAllAutomatedCriteria: boolean;
  failureReasons: string[];
}

export function evaluateCallerCertification(
  history: CallMetricInput[],
  nowMs = Date.now(),
): CallerCertificationEvaluation {
  const calls = history.filter(call => isCountedCall(call, nowMs));
  const totalCallsCount = calls.length;
  const positiveCallsCount = calls.filter(isNetPositiveCall).length;

  const hitRatePct =
    totalCallsCount > 0
      ? Number(((positiveCallsCount / totalCallsCount) * 100).toFixed(2))
      : 0;

  const aggregateReturnPct = Number(
    calls.reduce((acc, c) => acc + c.netReturnPct, 0).toFixed(2),
  );

  const avgReturnPct =
    totalCallsCount > 0
      ? Number((aggregateReturnPct / totalCallsCount).toFixed(2))
      : 0;

  const avgMultiplier =
    totalCallsCount > 0
      ? Number(
          (
            calls.reduce((acc, c) => acc + c.currentMultiplier, 0) /
            totalCallsCount
          ).toFixed(2),
        )
      : 0;

  const avgAthMultiplier =
    totalCallsCount > 0
      ? Number(
          (
            calls.reduce((acc, c) => acc + callPeakMultiplier(c), 0) /
            totalCallsCount
          ).toFixed(2),
        )
      : 0;

  const bestAthMultiplier =
    totalCallsCount > 0
      ? Number(Math.max(...calls.map(callPeakMultiplier)).toFixed(2))
      : 0;

  const meetsCallCount =
    totalCallsCount >= CERTIFICATION_RULES.MIN_QUALIFYING_CALLS;
  const meetsHitRate = totalCallsCount > 0 && positiveCallsCount * 100 >= totalCallsCount * CERTIFICATION_RULES.MIN_HIT_RATE_PCT;

  const failureReasons: string[] = [];
  if (!meetsCallCount) {
    failureReasons.push(
      `Needs at least ${CERTIFICATION_RULES.MIN_QUALIFYING_CALLS} total calls (has ${totalCallsCount})`,
    );
  }
  if (!meetsHitRate) {
    failureReasons.push(
      `Needs >=${CERTIFICATION_RULES.MIN_HIT_RATE_PCT}% net-positive hit rate; each call must reach >=${CERTIFICATION_RULES.MIN_NET_POSITIVE_MULTIPLIER}x market-cap peak (has ${hitRatePct}%)`,
    );
  }

  return {
    legacyReviewCount: history.filter(call => call.legacyCall && !isResolvedCall(call, nowMs)).length,
    unverifiedCallsCount: history.filter(call => isUnverifiedCall(call, nowMs)).length,
    totalCallsCount,
    positiveCallsCount,
    hitRatePct,
    aggregateReturnPct,
    avgReturnPct,
    avgMultiplier,
    avgAthMultiplier,
    bestAthMultiplier,
    meetsCallCount,
    meetsHitRate,
    meetsAllAutomatedCriteria: meetsCallCount && meetsHitRate,
    failureReasons,
  };
}

export interface LeaderboardEntry {
  rank: number;
  caller: GroupCaller;
  totalCalls: number;
  allTimeCalls: number;
  hitRatePct: number;
  aggregateReturnPct: number;
  avgMultiplier: number;
  avgAthMultiplier: number;
  bestAthMultiplier: number;
  certification: CallerCertificationEvaluation;
}

export function buildLeaderboard(
  callersWithCalls: Array<{ caller: GroupCaller; calls: Call[] }>,
  options: {
    timeframe?: "7d" | "30d" | "all";
    sortBy?: "hitRate" | "aggregateReturn" | "avgAth" | "calls";
    certifiedOnly?: boolean;
    now?: Date;
  } = {},
): LeaderboardEntry[] {
  const now = options.now ?? new Date();
  const timeframe = options.timeframe ?? "all";
  const sortBy = options.sortBy ?? "hitRate";

  const cutoffMs =
    timeframe === "7d"
      ? now.getTime() - 7 * 24 * 60 * 60 * 1000
      : timeframe === "30d"
        ? now.getTime() - 30 * 24 * 60 * 60 * 1000
        : 0;

  const positiveCallsByCaller = new Map<number, number>();
  const entries: LeaderboardEntry[] = callersWithCalls
    .filter(
      ({ caller }) =>
        !options.certifiedOnly || caller.certificationStatus === "certified",
    )
    .map(({ caller, calls }) => {
      const certification = evaluateCallerCertification(calls, now.getTime());
      const scopedCalls = calls.filter((c) =>
        c.calledAt.getTime() >= cutoffMs && isCountedCall(c, now.getTime()));

      const totalCalls = scopedCalls.length;
      const positive = scopedCalls.filter(isNetPositiveCall).length;
      positiveCallsByCaller.set(caller.id, positive);
      const hitRatePct =
        totalCalls > 0
          ? Number(((positive / totalCalls) * 100).toFixed(2))
          : 0;
      const aggregateReturnPct = Number(
        scopedCalls.reduce((acc, c) => acc + c.netReturnPct, 0).toFixed(2),
      );
      const avgMultiplier =
        totalCalls > 0
          ? Number(
              (
                scopedCalls.reduce((acc, c) => acc + c.currentMultiplier, 0) /
                totalCalls
              ).toFixed(2),
            )
          : 0;
      const avgAthMultiplier =
        totalCalls > 0
          ? Number(
              (
                scopedCalls.reduce((acc, c) => acc + callPeakMultiplier(c), 0) /
                totalCalls
              ).toFixed(2),
            )
          : 0;
      const bestAthMultiplier =
        totalCalls > 0
          ? Number(
              Math.max(...scopedCalls.map(callPeakMultiplier)).toFixed(2),
            )
          : 0;

      return {
        rank: 0,
        caller,
        totalCalls,
        allTimeCalls: certification.totalCallsCount,
        hitRatePct,
        aggregateReturnPct,
        avgMultiplier,
        avgAthMultiplier,
        bestAthMultiplier,
        certification,
      };
    });

  entries.sort((a, b) => {
    if (sortBy === "aggregateReturn") {
      return b.aggregateReturnPct - a.aggregateReturnPct || b.hitRatePct - a.hitRatePct;
    }
    if (sortBy === "avgAth") {
      return b.avgAthMultiplier - a.avgAthMultiplier || b.hitRatePct - a.hitRatePct;
    }
    if (sortBy === "calls") {
      return b.totalCalls - a.totalCalls || b.hitRatePct - a.hitRatePct;
    }
    const hitRateOrder =
      (positiveCallsByCaller.get(b.caller.id) ?? 0) * a.totalCalls -
      (positiveCallsByCaller.get(a.caller.id) ?? 0) * b.totalCalls;
    return (
      hitRateOrder ||
      b.totalCalls - a.totalCalls ||
      b.aggregateReturnPct - a.aggregateReturnPct
    );
  });

  return entries.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
}

export async function syncCallerEligibility(
  groupProfileId: number,
  options: { autoCertify?: boolean } = {},
): Promise<{
  caller: GroupCaller;
  evaluation: CallerCertificationEvaluation;
  autoCertified: boolean;
}> {
  const autoCertify = options.autoCertify !== false;
  const caller = await getGroupCallerByProfileId(groupProfileId);
  if (!caller) throw new Error(`Caller group profile ${groupProfileId} not found`);

  const calls = await db
    .select(scoredCallFields)
    .from(callsTable)
    .where(
      and(
        eq(callsTable.callerId, caller.callerId),
        eq(callsTable.guildId, caller.guildId),
      ),
    );

  const evaluation = evaluateCallerCertification(calls);

  // An existing standing must not be demoted solely because pre-migration
  // evidence needs review. A new verified history can still qualify.
  if (evaluation.legacyReviewCount && !evaluation.meetsAllAutomatedCriteria) {
    return { caller, evaluation, autoCertified: false };
  }

  // Never auto-certify revoked callers — only admin approve/exception may revive them.
  if (
    autoCertify &&
    (caller.certificationStatus === "unqualified" ||
      caller.certificationStatus === "eligible") &&
    evaluation.meetsAllAutomatedCriteria
  ) {
    const previousStatus = caller.certificationStatus;
    const certifiedAt = new Date();
    const reason =
      "Automatically certified after clearing the 10-call / 60% / 1.5x gate";
    const [updated] = await db
      .update(callerGroupProfilesTable)
      .set({
        certificationStatus: "certified",
        certifiedAt,
        certifiedBy: "system:auto-certify",
        certificationNotes: reason,
        updatedAt: certifiedAt,
      })
      .where(
        and(
          eq(callerGroupProfilesTable.id, groupProfileId),
          eq(
            callerGroupProfilesTable.certificationStatus,
            previousStatus,
          ),
        ),
      )
      .returning();

    if (!updated) {
      const current = await getGroupCallerByProfileId(groupProfileId);
      if (current?.certificationStatus === "certified") {
        return { caller: current, evaluation, autoCertified: false };
      }
      throw new Error("Caller certification changed before auto-certify completed.");
    }

    await db.insert(certificationAuditLogTable).values({
      callerId: caller.callerId,
      guildId: caller.guildId,
      previousStatus,
      newStatus: "certified",
      actor: "system:auto-certify",
      reason,
      metricsSnapshot: evaluation as unknown as Record<string, unknown>,
    });

    const certifiedCaller = (await getGroupCallerByProfileId(groupProfileId))!;
    // Same delivery path as manual certify in routes/scanner.ts.
    // Dynamic import avoids a static cycle with discordBot/telegramBot.
    const { notifyCallerMonetized } = await import(
      "./certificationNotifications"
    );
    await notifyCallerMonetized(certifiedCaller, {
      evaluation,
      trigger: "auto_certify",
    });

    return { caller: certifiedCaller, evaluation, autoCertified: true };
  }

  const nextStatus = !autoCertify && caller.certificationStatus === "unqualified" && evaluation.meetsAllAutomatedCriteria
    ? "eligible"
    : caller.certificationStatus === "eligible" && !evaluation.meetsAllAutomatedCriteria
      ? "unqualified" : null;
  if (nextStatus) {
    const [updated] = await db
      .update(callerGroupProfilesTable)
      .set({ certificationStatus: nextStatus, updatedAt: new Date() })
      .where(and(
        eq(callerGroupProfilesTable.id, groupProfileId),
        eq(callerGroupProfilesTable.certificationStatus, caller.certificationStatus),
      ))
      .returning();
    // Do not let a stale eligibility check overwrite a concurrent admin
    // action, or let an approval continue using a newly revoked status.
    if (!updated) throw new Error("Caller certification changed during eligibility review. Refresh and retry.");
    return {
      caller: { ...caller, certificationStatus: updated.certificationStatus, updatedAt: updated.updatedAt },
      evaluation,
      autoCertified: false,
    };
  }

  return { caller, evaluation, autoCertified: false };
}

export async function approveCallerCertification(
  groupProfileId: number,
  actor: string,
  reason = "Passed automated certification gate and manual admin review",
): Promise<{
  caller: GroupCaller;
  evaluation: CallerCertificationEvaluation;
  changed: boolean;
}> {
  // Keep admin attribution: sync metrics/eligibility without system auto-certify.
  const { caller, evaluation } = await syncCallerEligibility(groupProfileId, {
    autoCertify: false,
  });

  if (caller.certificationStatus === "certified") {
    return { caller, evaluation, changed: false };
  }

  if (!evaluation.meetsAllAutomatedCriteria) {
    throw new Error(
      `Caller @${caller.username} cannot be certified yet: ${evaluation.failureReasons.join("; ")}`,
    );
  }

  const previousStatus = caller.certificationStatus;
  const [updated] = await db
    .update(callerGroupProfilesTable)
    .set({
      certificationStatus: "certified",
      certifiedAt: new Date(),
      certifiedBy: actor,
      certificationNotes: reason,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(callerGroupProfilesTable.id, groupProfileId),
        eq(callerGroupProfilesTable.certificationStatus, previousStatus),
      ),
    )
    .returning();

  if (!updated) {
    const current = await getGroupCallerByProfileId(groupProfileId);
    if (current?.certificationStatus === "certified") {
      return { caller: current, evaluation, changed: false };
    }
    throw new Error("Caller certification changed before approval completed.");
  }

  await db.insert(certificationAuditLogTable).values({
    callerId: caller.callerId,
    guildId: caller.guildId,
    previousStatus,
    newStatus: "certified",
    actor,
    reason,
    metricsSnapshot: evaluation as unknown as Record<string, unknown>,
  });

  return {
    caller: (await getGroupCallerByProfileId(groupProfileId))!,
    evaluation,
    changed: true,
  };
}

export async function approveOneTimeCertificationException(
  groupProfileId: number,
  actor: string,
  auditReason?: string,
): Promise<{
  caller: GroupCaller;
  evaluation: CallerCertificationEvaluation;
  changed: boolean;
}> {
  const caller = await getGroupCallerByProfileId(groupProfileId);
  if (!caller) {
    throw new Error("Caller profile not found.");
  }
  if (!canApproveCertificationException(caller.certificationStatus)) {
    throw new Error("This caller is already monetized or cannot receive an exception.");
  }

  const calls = await db
    .select(scoredCallFields)
    .from(callsTable)
    .where(
      and(
        eq(callsTable.callerId, caller.callerId),
        eq(callsTable.guildId, caller.guildId),
      ),
    );
  const evaluation = evaluateCallerCertification(calls);
  const approvedAt = new Date();
  const reason = auditReason?.trim() || "One-time monetization exception approved by an admin";

  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(callerGroupProfilesTable)
      .set({
        certificationStatus: "certified",
        certifiedAt: approvedAt,
        certifiedBy: actor,
        certificationNotes: reason,
        updatedAt: approvedAt,
      })
      .where(
        and(
          eq(callerGroupProfilesTable.id, groupProfileId),
          eq(callerGroupProfilesTable.certificationStatus, caller.certificationStatus),
        ),
      )
      .returning();

    if (!updated) {
      throw new Error("This one-time exception is no longer available.");
    }

    await tx.insert(certificationAuditLogTable).values({
      callerId: caller.callerId,
      guildId: caller.guildId,
      previousStatus: caller.certificationStatus,
      newStatus: "certified",
      actor,
      reason,
      metricsSnapshot: {
        ...evaluation,
        exception: "one_time_admin_approval",
      },
    });
  });

  const updatedCaller = await getGroupCallerByProfileId(groupProfileId);
  if (!updatedCaller) {
    throw new Error("Caller profile disappeared after certification.");
  }

  return { caller: updatedCaller, evaluation, changed: true };
}

export async function revokeCallerCertification(
  groupProfileId: number,
  actor: string,
  reason = "Certification revoked by administrator",
): Promise<{ caller: GroupCaller; evaluation: CallerCertificationEvaluation }> {
  // Do not auto-certify right before an admin revoke.
  const { caller, evaluation } = await syncCallerEligibility(groupProfileId, {
    autoCertify: false,
  });
  const previousStatus = caller.certificationStatus;

  const [revoked] = await db
    .update(callerGroupProfilesTable)
    .set({
      certificationStatus: "revoked",
      certificationNotes: reason,
      updatedAt: new Date(),
    })
    .where(and(
      eq(callerGroupProfilesTable.id, groupProfileId),
      eq(callerGroupProfilesTable.certificationStatus, previousStatus),
    ))
    .returning();
  if (!revoked) throw new Error("Caller certification changed before revocation completed.");

  await db.insert(certificationAuditLogTable).values({
    callerId: caller.callerId,
    guildId: caller.guildId,
    previousStatus,
    newStatus: "revoked",
    actor,
    reason,
    metricsSnapshot: evaluation as unknown as Record<string, unknown>,
  });

  return {
    caller: (await getGroupCallerByProfileId(groupProfileId))!,
    evaluation,
  };
}

export async function getFullLeaderboard(options: {
  timeframe?: "7d" | "30d" | "all";
  sortBy?: "hitRate" | "aggregateReturn" | "avgAth" | "calls";
  certifiedOnly?: boolean;
  guildId?: string;
} = {}): Promise<LeaderboardEntry[]> {
  const [allCalls, existingProfiles] = await Promise.all([
    db
      .select(scoredCallFields)
      .from(callsTable)
      .where(options.guildId ? eq(callsTable.guildId, options.guildId) : undefined)
      .orderBy(desc(callsTable.calledAt)),
    db
      .select({ profile: callerGroupProfilesTable, identity: callersTable })
      .from(callerGroupProfilesTable)
      .innerJoin(callersTable, eq(callerGroupProfilesTable.callerId, callersTable.id))
      .where(options.guildId ? eq(callerGroupProfilesTable.guildId, options.guildId) : undefined),
  ]);
  const callsByGroupCaller = new Map<string, Call[]>();
  for (const call of allCalls) {
    const key = `${call.guildId}\u0000${call.callerId}`;
    const arr = callsByGroupCaller.get(key) ?? [];
    arr.push(call);
    callsByGroupCaller.set(key, arr);
  }

  // A ranking refresh is a read. Submission and explicit eligibility checks
  // own profile creation and transitions. Never infer a missing profile ID.
  return buildLeaderboard(existingProfiles.map(({ profile, identity }) => ({
    caller: combineCallerAndProfile(identity, profile),
    calls: callsByGroupCaller.get(`${profile.guildId}\u0000${profile.callerId}`) ?? [],
  })), options);
}
