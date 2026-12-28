import { scannyAccess } from "./scannyAccess";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  telegramPositionLinkChallengesTable,
  userWalletLinkChallengesTable,
  userWalletLinksTable,
  userWalletTradesTable,
  userWalletWatcherStateTable,
} from "@workspace/db/schema";
import {
  computeWalletPositions,
  fetchNewSignaturesForWallet,
  getSolPriceUsd,
  parseWalletSwaps,
  rpc,
  type RpcSwapTransaction,
  type WalletPositionSummary,
} from "./tradingWalletWatcher";
import { fetchQuotes } from "./openPositionMonitor";
import { isValidTelegramUserId } from "./telegramPositionCommands";
import {
  isValidSolanaPublicKey,
  verifyAdminWalletSignature,
  type AdminSession,
} from "./adminWalletAuth";

const USER_LINK_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const TELEGRAM_LINK_TTL_MS = 10 * 60 * 1000;

export interface UserPositionView extends WalletPositionSummary {
  currentPriceUsd: number | null;
  currentValueUsd: number | null;
  unrealizedPnlUsd: number | null;
  liquidityUsd: number | null;
}

export interface UserPositionSnapshot {
  walletAddress: string;
  positions: UserPositionView[];
  lastSyncedAt: string | null;
}

export interface UserPositionRefresh extends UserPositionSnapshot {
  recordedTrades: number;
}

/** A wallet-only session may enroll via Telegram but cannot read positions
 * until at least one Discord or Telegram identity has proved this wallet. */
export async function hasVerifiedSocialLink(walletAddress: string): Promise<boolean> {
  const [link] = await db.select({ id: userWalletLinksTable.id }).from(userWalletLinksTable)
    .where(and(eq(userWalletLinksTable.walletAddress, walletAddress),
      inArray(userWalletLinksTable.provider, ["discord", "telegram"]))).limit(1);
  return Boolean(link);
}

export async function getWalletForSession(
  session: AdminSession,
): Promise<string | null> {
  if (session.walletAddress) {
    if (!isValidSolanaPublicKey(session.walletAddress)) return null;
    return await hasVerifiedSocialLink(session.walletAddress) ? session.walletAddress : null;
  }
  if (session.telegramUserId) return getWalletForTelegramUser(session.telegramUserId);
  if (!session.discordUserId) return null;
  const [link] = await db
    .select({ walletAddress: userWalletLinksTable.walletAddress })
    .from(userWalletLinksTable)
    .where(
      and(
        eq(userWalletLinksTable.provider, "discord"),
        eq(userWalletLinksTable.providerUserId, session.discordUserId),
      ),
    )
    .limit(1);
  return link && isValidSolanaPublicKey(link.walletAddress)
    ? link.walletAddress
    : null;
}

export async function createDiscordWalletLinkChallenge(input: {
  session: AdminSession;
  walletAddress: string;
  origin: string;
}): Promise<{ nonce: string; message: string; expiresAt: Date } | null> {
  const { session, walletAddress } = input;
  if (!session.discordUserId || !isValidSolanaPublicKey(walletAddress)) return null;
  let origin: URL;
  try {
    origin = new URL(input.origin);
  } catch {
    return null;
  }
  if (origin.protocol !== "https:" && origin.hostname !== "127.0.0.1" && origin.hostname !== "localhost") {
    return null;
  }

  const now = new Date();
  await db
    .delete(userWalletLinkChallengesTable)
    .where(lt(userWalletLinkChallengesTable.expiresAt, now));
  const nonce = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + USER_LINK_CHALLENGE_TTL_MS);
  const message = [
    "Scanny Position Wallet Link",
    `Domain: ${origin.host}`,
    `Discord User: ${session.discordUserId}`,
    `Wallet: ${walletAddress}`,
    `Nonce: ${nonce}`,
    `Issued At: ${now.toISOString()}`,
    `Expiration Time: ${expiresAt.toISOString()}`,
  ].join("\n");
  await db.insert(userWalletLinkChallengesTable).values({
    nonce,
    walletAddress,
    discordUserId: session.discordUserId,
    discordUsername: session.discordUsername,
    message,
    origin: origin.origin,
    expiresAt,
  }).onConflictDoUpdate({
    target: userWalletLinkChallengesTable.discordUserId,
    targetWhere: sql`consumed_at is null`,
    set: { nonce, walletAddress, discordUsername: session.discordUsername, message, origin: origin.origin, expiresAt, createdAt: now },
  });
  return { nonce, message, expiresAt };
}

export async function verifyDiscordWalletLink(input: {
  session: AdminSession;
  walletAddress: string;
  nonce: string;
  signature: number[];
  origin: string;
}): Promise<boolean> {
  const { session, walletAddress, nonce, signature } = input;
  const discordUserId = session.discordUserId;
  if (!discordUserId || !isValidSolanaPublicKey(walletAddress)) return false;
  let origin: URL;
  try {
    origin = new URL(input.origin);
  } catch {
    return false;
  }
  const now = new Date();
  const [challenge] = await db
    .select()
    .from(userWalletLinkChallengesTable)
    .where(
      and(
        eq(userWalletLinkChallengesTable.nonce, nonce),
        eq(userWalletLinkChallengesTable.walletAddress, walletAddress),
        eq(userWalletLinkChallengesTable.discordUserId, discordUserId),
        eq(userWalletLinkChallengesTable.origin, origin.origin),
        isNull(userWalletLinkChallengesTable.consumedAt),
        gt(userWalletLinkChallengesTable.expiresAt, now),
      ),
    )
    .limit(1);
  if (!challenge || !verifyAdminWalletSignature(walletAddress, challenge.message, signature)) {
    return false;
  }
  return db.transaction(async (tx) => {
    const [consumed] = await tx
      .update(userWalletLinkChallengesTable)
      .set({ consumedAt: now })
      .where(
        and(
          eq(userWalletLinkChallengesTable.nonce, nonce),
          eq(userWalletLinkChallengesTable.walletAddress, walletAddress),
          eq(userWalletLinkChallengesTable.discordUserId, discordUserId),
          eq(userWalletLinkChallengesTable.origin, origin.origin),
          isNull(userWalletLinkChallengesTable.consumedAt),
          gt(userWalletLinkChallengesTable.expiresAt, new Date()),
        ),
      )
      .returning({ nonce: userWalletLinkChallengesTable.nonce });
    if (!consumed) return false;
    await tx.insert(userWalletLinksTable).values({
      provider: "discord", providerUserId: discordUserId,
      providerUsername: session.discordUsername, walletAddress,
    }).onConflictDoUpdate({
      target: [userWalletLinksTable.provider, userWalletLinksTable.providerUserId],
      set: { providerUsername: session.discordUsername, walletAddress, verifiedAt: now },
    });
    return true;
  });
}

function hashPositionCode(code: string): string {
  return createHash("sha256").update(code.toUpperCase()).digest("hex");
}

export async function createTelegramPositionLinkCode(
  session: AdminSession,
  botTag: string | null,
): Promise<{ code: string; deepLink: string | null; expiresAt: Date } | null> {
  // Telegram login already proves the Telegram account; never relink another account from it.
  if (session.telegramUserId) return null;
  // A verified wallet session can bootstrap its first Telegram link.
  const walletAddress = session.walletAddress ?? await getWalletForSession(session);
  if (!walletAddress || !isValidSolanaPublicKey(walletAddress)) return null;
  const now = new Date();
  const createdByPrincipal = session.discordUserId
    ? `discord:${session.discordUserId}`
    : `wallet:${walletAddress}`;
  await db
    .delete(telegramPositionLinkChallengesTable)
    .where(lt(telegramPositionLinkChallengesTable.expiresAt, now));
  const code = randomBytes(12).toString("hex").toUpperCase();
  const expiresAt = new Date(now.getTime() + TELEGRAM_LINK_TTL_MS);
  await db.insert(telegramPositionLinkChallengesTable).values({
    codeHash: hashPositionCode(code), walletAddress, createdByPrincipal, expiresAt,
  }).onConflictDoUpdate({
    target: telegramPositionLinkChallengesTable.createdByPrincipal,
    targetWhere: sql`consumed_at is null`,
    set: { codeHash: hashPositionCode(code), walletAddress, expiresAt, createdAt: now },
  });
  const username = botTag?.replace(/^@/, "");
  return {
    code,
    deepLink: username ? `https://t.me/${username}?start=pos_${code}` : null,
    expiresAt,
  };
}

export async function claimTelegramPositionLink(input: {
  code: string;
  telegramUserId: string;
  telegramUsername?: string | null;
}): Promise<boolean> {
  if (!/^[A-F0-9]{24}$/i.test(input.code) || !isValidTelegramUserId(input.telegramUserId)) {
    return false;
  }
  const now = new Date();
  return db.transaction(async (transaction) => {
    const [challenge] = await transaction
      .update(telegramPositionLinkChallengesTable)
      .set({ consumedAt: now, telegramUserId: input.telegramUserId })
      .where(
        and(
          eq(telegramPositionLinkChallengesTable.codeHash, hashPositionCode(input.code)),
          isNull(telegramPositionLinkChallengesTable.consumedAt),
          gt(telegramPositionLinkChallengesTable.expiresAt, now),
        ),
      )
      .returning({ walletAddress: telegramPositionLinkChallengesTable.walletAddress,
        createdBy: telegramPositionLinkChallengesTable.createdByPrincipal });
    if (!challenge) return false;
    // A pending Discord-issued link must not grant access to a previous wallet.
    if (challenge.createdBy.startsWith("discord:")) {
      const [current] = await transaction.select({ address: userWalletLinksTable.walletAddress })
        .from(userWalletLinksTable).where(and(eq(userWalletLinksTable.provider, "discord"),
          eq(userWalletLinksTable.providerUserId, challenge.createdBy.slice("discord:".length))))
        .for("share");
      if (current?.address !== challenge.walletAddress) return false;
    }
    await transaction
      .insert(userWalletLinksTable)
      .values({
        provider: "telegram",
        providerUserId: input.telegramUserId,
        providerUsername: input.telegramUsername ?? null,
        walletAddress: challenge.walletAddress,
        verifiedAt: now,
      })
      .onConflictDoUpdate({
        target: [userWalletLinksTable.provider, userWalletLinksTable.providerUserId],
        set: {
          providerUsername: input.telegramUsername ?? null,
          walletAddress: challenge.walletAddress,
          verifiedAt: now,
        },
      });
    return true;
  });
}

export async function getWalletForTelegramUser(
  telegramUserId: string,
): Promise<string | null> {
  const [link] = await db
    .select({ walletAddress: userWalletLinksTable.walletAddress })
    .from(userWalletLinksTable)
    .where(
      and(
        eq(userWalletLinksTable.provider, "telegram"),
        eq(userWalletLinksTable.providerUserId, telegramUserId),
      ),
    )
    .limit(1);
  return link && isValidSolanaPublicKey(link.walletAddress)
    ? link.walletAddress
    : null;
}

async function pollUserWalletOnce(walletAddress: string): Promise<number> {
  const [state] = await db
    .select()
    .from(userWalletWatcherStateTable)
    .where(eq(userWalletWatcherStateTable.walletAddress, walletAddress))
    .limit(1);
  const { signatures, newestSignature } = await fetchNewSignaturesForWallet(
    walletAddress,
    state?.lastSignature ?? null,
    state?.backfillCompleted ?? false,
  );
  let recordedTrades = 0;
  let solPriceUsd: number | null = null;

  for (const signature of signatures) {
    if (signature.err) continue;
    const transaction = await rpc<RpcSwapTransaction | null>("getTransaction", [
      signature.signature,
      {
        encoding: "jsonParsed",
        commitment: "finalized",
        maxSupportedTransactionVersion: 1,
      },
    ]);
    // A missing RPC result can become available on retry. Leave the cursor
    // unchanged and rely on trade deduplication for any earlier inserts.
    if (!transaction) throw new Error("Wallet transaction is not yet available");
    if (transaction.meta?.err) continue;
    if (solPriceUsd === null) solPriceUsd = await getSolPriceUsd();
    const swaps = parseWalletSwaps(transaction, walletAddress, solPriceUsd);
    if (!swaps.length) continue;
    const blockTime = transaction.blockTime
      ? new Date(transaction.blockTime * 1000)
      : signature.blockTime
        ? new Date(signature.blockTime * 1000)
        : new Date();
    const inserted = await db
      .insert(userWalletTradesTable)
      .values(
        swaps.map((swap) => ({
          walletAddress,
          transactionSignature: signature.signature,
          slot: transaction.slot ?? signature.slot ?? null,
          blockTime,
          side: swap.side,
          mint: swap.mint,
          tokenAmount: swap.tokenAmount,
          quoteAsset: swap.quoteAsset,
          quoteAmount: swap.quoteAmount,
          quoteUsd: swap.quoteUsd,
          effectivePriceUsd: swap.effectivePriceUsd,
          feeLamports: swap.feeLamports,
          dexPrograms: swap.dexPrograms,
          rawDeltas: swap.rawDeltas,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: userWalletTradesTable.id });
    recordedTrades += inserted.length;
  }

  const updatedAt = new Date();
  await db
    .insert(userWalletWatcherStateTable)
    .values({
      walletAddress,
      lastSignature: newestSignature,
      backfillCompleted: true,
      updatedAt,
    })
    .onConflictDoUpdate({
      target: userWalletWatcherStateTable.walletAddress,
      set: {
        lastSignature: newestSignature,
        backfillCompleted: true,
        updatedAt,
      },
    });
  return recordedTrades;
}

const refreshesInFlight = new Map<string, Promise<number>>();

export async function refreshUserWalletPositions(
  walletAddress: string,
): Promise<UserPositionRefresh> {
  if (!isValidSolanaPublicKey(walletAddress)) throw new Error("Invalid Solana wallet address");
  let pending = refreshesInFlight.get(walletAddress);
  if (!pending) {
    pending = pollUserWalletOnce(walletAddress);
    refreshesInFlight.set(walletAddress, pending);
  }
  let recordedTrades: number;
  try {
    recordedTrades = await pending;
  } finally {
    if (refreshesInFlight.get(walletAddress) === pending) {
      refreshesInFlight.delete(walletAddress);
    }
  }
  const snapshot = await getUserPositionSnapshot(walletAddress);
  return { ...snapshot, recordedTrades };
}

export async function getUserPositionSnapshot(
  walletAddress: string,
): Promise<UserPositionSnapshot> {
  if (!isValidSolanaPublicKey(walletAddress)) throw new Error("Invalid Solana wallet address");
  const [trades, state] = await Promise.all([
    db
      .select()
      .from(userWalletTradesTable)
      .where(eq(userWalletTradesTable.walletAddress, walletAddress))
      .orderBy(asc(userWalletTradesTable.blockTime), asc(userWalletTradesTable.id)),
    db
      .select({ updatedAt: userWalletWatcherStateTable.updatedAt })
      .from(userWalletWatcherStateTable)
      .where(eq(userWalletWatcherStateTable.walletAddress, walletAddress))
      .limit(1)
      .then((rows) => rows[0]),
  ]);
  const positions = computeWalletPositions(
    trades.map((trade) => ({
      walletAddress: trade.walletAddress,
      mint: trade.mint,
      side: trade.side as "buy" | "sell",
      blockTime: trade.blockTime,
      tokenAmount: trade.tokenAmount,
      quoteAsset: trade.quoteAsset as "SOL" | "USDC" | "USDT",
      quoteAmount: trade.quoteAmount,
      quoteUsd: trade.quoteUsd,
      feeLamports: trade.feeLamports,
      matchedCallId: null,
      matchedScanId: null,
      entryLatencySec: null,
      slippageVsCallPct: null,
      dexPrograms: trade.dexPrograms,
    })),
  );
  const openMints = [...new Set(positions.filter((position) => position.status === "open").map((position) => position.mint))];
  let quotes: Awaited<ReturnType<typeof fetchQuotes>> = new Map();
  if (openMints.length) {
    try {
      if (!(await scannyAccess({ verifiedWallet: walletAddress })).banned) quotes = await fetchQuotes(openMints);
    } catch {
      // On-chain position history remains available when market quote APIs are down.
    }
  }
  return {
    walletAddress,
    lastSyncedAt: state?.updatedAt.toISOString() ?? null,
    positions: positions.map((position) => {
      const quote = quotes.get(position.mint);
      const currentValueUsd =
        position.status === "open" && quote
          ? position.remainingTokens * quote.priceUsd
          : null;
      const remainingCostUsd =
        position.status === "open" && position.avgEntryPriceUsd !== null
          ? position.remainingTokens * position.avgEntryPriceUsd
          : null;
      return {
        ...position,
        currentPriceUsd: quote?.priceUsd ?? null,
        currentValueUsd,
        unrealizedPnlUsd:
          currentValueUsd !== null && remainingCostUsd !== null
            ? currentValueUsd - remainingCostUsd
            : null,
        liquidityUsd: quote?.liquidityUsd ?? null,
      };
    }),
  };
}
