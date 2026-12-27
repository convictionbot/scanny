import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gte, gt, isNull, lte, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  callsTable,
  callersTable,
  communityFeatureSettingsTable,
  telegramCommunityLinkChallengesTable,
  telegramCommunityLinksTable,
} from "@workspace/db/schema";
import { canManageInstalledGuild, type AdminSession } from "./adminWalletAuth";

export const COMMUNITY_FEATURES = ["scan", "autoScan", "pnl", "callerStatus"] as const;
export type CommunityFeature = (typeof COMMUNITY_FEATURES)[number];
export type CommunityFeatureFlags = Record<CommunityFeature, boolean>;
export type CommunityPlatform = "discord" | "telegram";
export type AnalyticsRange = "7d" | "30d" | "all";

export const DEFAULT_COMMUNITY_FEATURES: CommunityFeatureFlags = {
  scan: true,
  autoScan: true,
  pnl: true,
  callerStatus: true,
};

export function normalizeCommunityFeatures(value: unknown): CommunityFeatureFlags {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    scan: typeof record.scan === "boolean" ? record.scan : true,
    autoScan: typeof record.autoScan === "boolean" ? record.autoScan : true,
    pnl: typeof record.pnl === "boolean" ? record.pnl : true,
    callerStatus: typeof record.callerStatus === "boolean" ? record.callerStatus : true,
  };
}

export function dashboardPrincipal(session: AdminSession | null | undefined): string | null {
  if (!session) return null;
  if (session.discordUserId) return `discord:${session.discordUserId}`;
  if (session.walletAddress) return `wallet:${session.walletAddress}`;
  return null;
}

export const canManageDiscordCommunity = canManageInstalledGuild;

export function canManageTelegramCommunity(
  session: AdminSession,
  ownerPrincipal: string,
): boolean {
  return (session.role === "team" && !!session.discordUserId) || dashboardPrincipal(session) === ownerPrincipal;
}

export function hashTelegramLinkCode(code: string): string {
  return createHash("sha256").update(code.trim().toUpperCase()).digest("hex");
}

export async function getCommunityFeatures(
  platform: CommunityPlatform,
  communityId: string,
): Promise<CommunityFeatureFlags> {
  const [row] = await db
    .select({ features: communityFeatureSettingsTable.features })
    .from(communityFeatureSettingsTable)
    .where(and(
      eq(communityFeatureSettingsTable.platform, platform),
      eq(communityFeatureSettingsTable.communityId, communityId),
    ))
    .limit(1);
  return normalizeCommunityFeatures(row?.features);
}

export async function isCommunityFeatureEnabled(
  communityId: string | undefined,
  feature: CommunityFeature,
): Promise<boolean> {
  if (!communityId || communityId.startsWith("discord-dm:") || communityId.startsWith("telegram-private:")) return true;
  const platform: CommunityPlatform = communityId.startsWith("telegram:") ? "telegram" : "discord";
  try {
    return (await getCommunityFeatures(platform, communityId))[feature];
  } catch (error) {
    // A missing table during rollout implies no settings yet. Do not re-enable
    // a community's disabled commands on a transient failure reading its row.
    const cause = error instanceof Error ? error.cause : undefined;
    return [error, cause].some(e => e && typeof e === "object" && "code" in e && e.code === "42P01");
  }
}

type CommunityDb = Pick<typeof db, "select" | "insert">;

export async function withManagedCommunity<T>(
  session: AdminSession, platform: CommunityPlatform, id: string,
  installed: readonly { id: string; ownerId: string | null }[],
  run: (communityId: string, conn: CommunityDb) => Promise<T>,
): Promise<T | null> {
  if (platform === "discord") {
    const guild = installed.find(item => item.id === id);
    return guild && canManageInstalledGuild(session, guild) ? run(guild.id, db) : null;
  }
  // Hold the ownership claim until the scoped read/write completes. An unlink
  // followed by another principal claiming the chat cannot race authorization.
  return db.transaction(async tx => {
    const [link] = await tx.select().from(telegramCommunityLinksTable)
      .where(eq(telegramCommunityLinksTable.chatId, id)).limit(1).for("share");
    return link && canManageTelegramCommunity(session, link.ownerPrincipal) ? run(link.communityId, tx) : null;
  });
}

export async function saveCommunityFeatures(
  platform: CommunityPlatform, communityId: string, updates: Partial<CommunityFeatureFlags>,
  updatedBy: string, conn: CommunityDb = db,
): Promise<CommunityFeatureFlags> {
  const [row] = await conn.insert(communityFeatureSettingsTable)
    .values({ platform, communityId, features: { ...DEFAULT_COMMUNITY_FEATURES, ...updates }, updatedBy })
    .onConflictDoUpdate({
      target: [communityFeatureSettingsTable.platform, communityFeatureSettingsTable.communityId],
      set: { features: sql`${communityFeatureSettingsTable.features} || ${JSON.stringify(updates)}::jsonb`,
        updatedBy, updatedAt: new Date() },
    }).returning({ features: communityFeatureSettingsTable.features });
  return normalizeCommunityFeatures(row!.features);
}

export async function listTelegramCommunityLinks(session: AdminSession) {
  const links = telegramCommunityLinksTable;
  const settings = communityFeatureSettingsTable;
  const principal = dashboardPrincipal(session);
  if (!principal) return [];
  return db.select({ chatId: links.chatId, title: links.title, chatType: links.chatType,
    features: settings.features }).from(links)
    .leftJoin(settings, and(eq(settings.platform, "telegram"), eq(settings.communityId, links.communityId)))
    .where(session.role === "team" && session.discordUserId ? undefined : eq(links.ownerPrincipal, principal))
    .orderBy(desc(links.linkedAt));
}

export async function issueTelegramLinkCode(ownerPrincipal: string, now = Date.now()) {
  const code = randomBytes(8).toString("hex").toUpperCase();
  const expiresAt = new Date(now + 10 * 60_000);
  await db.delete(telegramCommunityLinkChallengesTable)
    .where(lte(telegramCommunityLinkChallengesTable.expiresAt, new Date(now)));
  await db.insert(telegramCommunityLinkChallengesTable).values({
    codeHash: hashTelegramLinkCode(code),
    ownerPrincipal,
    expiresAt,
  });
  return { code, expiresAt: expiresAt.toISOString() };
}

export type TelegramLinkClaimResult =
  | { ok: true; communityId: string; title: string }
  | { ok: false; reason: "invalid_or_expired" | "already_linked" };

export async function claimTelegramCommunityLink(input: {
  code: string;
  chatId: string;
  title: string;
  chatType: string;
  now?: Date;
}): Promise<TelegramLinkClaimResult> {
  const now = input.now ?? new Date();
  if (!["group", "supergroup", "channel"].includes(input.chatType) || !/^-[1-9]\d{0,18}$/.test(input.chatId)) {
    return { ok: false, reason: "invalid_or_expired" };
  }
  return db.transaction(async tx => {
    const challenges = telegramCommunityLinkChallengesTable;
    const [challenge] = await tx.update(challenges).set({ consumedAt: now })
      .where(and(eq(challenges.codeHash, hashTelegramLinkCode(input.code)),
        gt(challenges.expiresAt, now), isNull(challenges.consumedAt)))
      .returning({ ownerPrincipal: challenges.ownerPrincipal });
    if (!challenge) return { ok: false, reason: "invalid_or_expired" } as const;
    const communityId = `telegram:${input.chatId}`;
    const links = telegramCommunityLinksTable;
    const [linked] = await tx.insert(links).values({
      chatId: input.chatId, communityId, title: input.title, chatType: input.chatType,
      ownerPrincipal: challenge.ownerPrincipal, linkedAt: now,
    }).onConflictDoNothing().returning({ id: links.chatId });
    // Both chatId and communityId are unique. An unqualified DO NOTHING
    // handles either index winning a concurrent insert; never reassign owner.
    if (!linked) {
      const [ours] = await tx.update(links).set({ title: input.title, chatType: input.chatType, linkedAt: now })
        .where(and(eq(links.chatId, input.chatId), eq(links.ownerPrincipal, challenge.ownerPrincipal)))
        .returning({ id: links.chatId });
      if (!ours) return { ok: false, reason: "already_linked" } as const;
    }
    return { ok: true, communityId, title: input.title } as const;
  });
}

export async function removeTelegramCommunityLink(session: AdminSession, chatId: string): Promise<boolean> {
  const principal = dashboardPrincipal(session);
  if (!principal) return false;
  return db.transaction(async tx => {
    const links = telegramCommunityLinksTable;
    const [link] = await tx.delete(links).where(and(eq(links.chatId, chatId),
      session.role === "team" && session.discordUserId ? undefined : eq(links.ownerPrincipal, principal),
    )).returning({ communityId: links.communityId });
    if (!link) return false;
    await tx.delete(communityFeatureSettingsTable).where(and(eq(communityFeatureSettingsTable.platform, "telegram"),
      eq(communityFeatureSettingsTable.communityId, link.communityId)));
    return true;
  });
}

export async function getCommunityTradingAnalytics(
  communityId: string,
  range: AnalyticsRange,
  conn: CommunityDb = db,
) {
  const since = range === "all" ? null : new Date(Date.now() - (range === "7d" ? 7 : 30) * 86_400_000);
  const conditions = [eq(callsTable.guildId, communityId)];
  if (since) conditions.push(gte(callsTable.calledAt, since));
  const where = and(...conditions);
  const dayBucket = sql`date_trunc('day', ${callsTable.calledAt})`;
  // Telegram authorization may hold a row lock on this transaction. Do not
  // submit concurrent queries to its single PostgreSQL client.
  const [summaryRow] = await conn.select({
    calls: sql<number>`count(*)::int`,
    positiveCalls: sql<number>`count(*) filter (where ${callsTable.athMultiplier} >= 1.5)::int`,
    averageAth: sql<number>`coalesce(avg(${callsTable.athMultiplier}), 0)::float`,
    bestAth: sql<number>`coalesce(max(${callsTable.athMultiplier}), 0)::float`,
    averageReturnPct: sql<number>`coalesce(avg(${callsTable.netReturnPct}), 0)::float`,
  }).from(callsTable).where(where);
  const daily = await conn.select({
    day: sql<string>`to_char(${dayBucket}, 'YYYY-MM-DD')`,
    calls: sql<number>`count(*)::int`,
    positiveCalls: sql<number>`count(*) filter (where ${callsTable.athMultiplier} >= 1.5)::int`,
  }).from(callsTable).where(where).groupBy(dayBucket).orderBy(dayBucket);
  const recent = await conn.select({
    id: callsTable.id,
    mint: callsTable.mint,
    symbol: callsTable.symbol,
    name: callsTable.name,
    calledAt: callsTable.calledAt,
    entryMarketCapUsd: callsTable.entryMarketCapUsd,
    currentMarketCapUsd: callsTable.currentMarketCapUsd,
    athMultiplier: callsTable.athMultiplier,
    currentMultiplier: callsTable.currentMultiplier,
    netReturnPct: callsTable.netReturnPct,
    callerName: callersTable.displayName,
    callerUsername: callersTable.username,
  }).from(callsTable)
    .leftJoin(callersTable, eq(callsTable.callerId, callersTable.id))
    .where(where)
    .orderBy(desc(callsTable.calledAt))
    .limit(30);
  const summary = summaryRow ?? { calls: 0, positiveCalls: 0, averageAth: 0, bestAth: 0, averageReturnPct: 0 };
  const calls = Number(summary.calls ?? 0);
  const positiveCalls = Number(summary.positiveCalls ?? 0);
  return {
    communityId,
    range,
    summary: {
      calls,
      positiveCalls,
      hitRatePct: calls ? positiveCalls / calls * 100 : 0,
      averageAth: Number(summary.averageAth ?? 0),
      bestAth: Number(summary.bestAth ?? 0),
      averageReturnPct: Number(summary.averageReturnPct ?? 0),
    },
    daily,
    recent,
  };
}
