import { AccessError, scannyAccess } from "./scannyAccess";
import { checkCallPreview } from "./callSubmission";
import { syncTelegramCommandMenu, telegramPrivateCommandNames } from "./telegramCommandMenu";
import { logger } from "../lib/logger";
import { recordOperationSignal } from "./operationsHealth";
import { db } from "@workspace/db";
import { callsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { approveTelegramLogin, parseTelegramLoginStartCode } from "./telegramLogin";
import { claimTelegramCommunityLink } from "./communityDashboard";
import {
  isTelegramPositionsCommand,
  parseTelegramPositionStartCode,
} from "./telegramPositionCommands";
import {
  claimTelegramPositionLink,
  getUserPositionSnapshot,
  getWalletForTelegramUser,
} from "./userPositionMonitor";
import {
  confirmScan,
  submissionMessage,
  executeDiscordCommand,
  formatCopyCaReply,
  refreshLiveScanCard,
} from "./discordBot";
import {
  listLatestCallThesesForCoin,
  upsertCallThesis,
} from "./callThesisService";
import {
  extractSolanaAddresses,
  isValidSolanaAddress,
  type LiveTokenAnalytics,
} from "./solanaScanner";
import { normalizeTokenImageUrl } from "./pnlCard";
import { cardFileExtension, isGifBuffer } from "./chromeCardBase";
import {
  SCAN_ACTION_LABELS,
  CALL_PREVIEW_TEXT,
  CALL_CONFIRMED_TEXT,
  SCAN_CARD_ACTIONS,
  SCANNY_HELP_DESCRIPTION,
  SCANNY_HELP_TITLE,
  buildHelpSections,
} from "./botPresentation";
import {
  buildCanonicalScanCard,
  buildScanCardThesisBlocks,
  escapeTelegramScanHtml,
  renderScanCardTelegramHtml,
  withThesesOnTelegramScanHtml,
  type CanonicalScanCard,
  type ScanCardThesis,
  type ScanFirstCallContext,
  type ScanInitialSnapshot,
} from "./scanCardModel";

interface TelegramImageAttachment {
  fileName: string;
  data: Buffer;
}

interface TelegramUser {
  id: number;
  username?: string;
  first_name: string;
  last_name?: string;
  is_bot?: boolean;
}

interface TelegramMessage {
  reply_markup?: TelegramInlineKeyboard;
  text?: string;
  message_id?: number;
  from?: TelegramUser;
  sender_chat?: { id: number; title?: string; username?: string };
  chat: { id: number; type: string; title?: string; username?: string };
}

interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  channel_post?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export function parseTelegramLinkCommand(text: string): string | null {
  return /^\/link(?:@[a-z0-9_]+)?\s+([a-f0-9]{16})\s*$/i.exec(text.trim())?.[1]?.toUpperCase() ?? null;
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result: T;
  description?: string;
  parameters?: { retry_after?: number };
}

class TelegramApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export interface TelegramBotStatus {
  connected: boolean;
  botTag: string | null;
  lastError: string | null;
}

let telegramBotStatus: TelegramBotStatus = {
  connected: false,
  botTag: null,
  lastError: null,
};

export function getTelegramBotStatus(): TelegramBotStatus {
  // A running retry loop is not a healthy connection.
  return { ...telegramBotStatus, connected: telegramBotStatus.connected && !telegramBotStatus.lastError };
}

async function telegramApi<T>(
  token: string,
  method: string,
  body?: Record<string, unknown>,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(35_000),
    });
  } catch (err) {
    recordOperationSignal("telegram", false, "Telegram API request failed.");
    const message = err instanceof Error ? err.message : "Network request failed";
    throw new Error(
      message
        .replaceAll(token, "[redacted]")
        .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]"),
    );
  }

  const payload = (await response.json()) as TelegramApiResponse<T>;
  if (!response.ok || !payload.ok) {
    recordOperationSignal("telegram", false, "Telegram API rejected a request.");
    throw new TelegramApiError(
      `Telegram API ${method} failed: ${payload.description ?? `HTTP ${response.status}`}`,
      response.status || 400,
      payload.parameters?.retry_after,
    );
  }
  recordOperationSignal("telegram", true);
  return payload.result;
}

export function normalizeTelegramCommand(input: string): string {
  return input.replace(
    /^\/([a-z0-9_]+)(?:@[a-z0-9_]+)?/i,
    (_match, command: string) => `/${command}`,
  );
}

export function isGroupPayoutWalletCommand(
  commandName: string | undefined,
  chatType: string,
): boolean {
  return commandName === "/wallet" && chatType !== "private";
}

export function routePrivateTelegramWalletReply(
  input: string,
  _chatType: string,
): string {
  // Never hijack a pasted Solana CA into /wallet — raw CAs must scan tokens in
  // both groups and DMs. Users explicitly send /wallet <address> to set payouts.
  return normalizeTelegramCommand(input.trim());
}

export function formatTelegramResult(result: {
  command?: string;
  content?: string;
  embed?: {
    title: string;
    url: string;
    description: string;
    fields: { name: string; value: string }[];
    footerText: string;
  };
  imageAttachment?: TelegramImageAttachment;
}): string {
  if (result.command === "help" || result.command === "commands") {
    const helpSections = [
      `<b>${escapeTelegramHtml(SCANNY_HELP_TITLE)}</b>`,
      escapeTelegramHtml(SCANNY_HELP_DESCRIPTION),
      ...buildHelpSections().map(
        (section) =>
          `<b>${escapeTelegramHtml(section.name)}</b>\n${section.lines
            .map((line) => discordMarkdownToTelegramHtml(line))
            .join("\n")}`,
      ),
    ];
    const helpText = helpSections.join("\n\n");
    return helpText.length > 3900
      ? `${helpText.slice(0, 3890)}\n\n[Message shortened]`
      : helpText;
  }

  const sections: string[] = [];
  if (result.embed) {
    if (result.embed.title) {
      sections.push(`<b>${escapeTelegramHtml(result.embed.title)}</b>`);
    }
    if (result.embed.description) {
      sections.push(discordMarkdownToTelegramHtml(result.embed.description));
    }
    for (const field of result.embed.fields) {
      sections.push(
        `<b>${escapeTelegramHtml(field.name)}</b>\n${discordMarkdownToTelegramHtml(field.value)}`,
      );
    }
    if (result.embed.url) sections.push(escapeTelegramHtml(result.embed.url));
    if (result.embed.footerText) {
      sections.push(discordMarkdownToTelegramHtml(result.embed.footerText));
    }
  }
  if (result.content) {
    const content = result.command === "wallet"
      ? result.content.replace("/wallet address:", "/wallet ")
      : result.content;
    sections.unshift(discordMarkdownToTelegramHtml(content));
  }

  const htmlText = sections.join("\n\n");
  return htmlText.length > 3900
    ? `${htmlText.slice(0, 3890)}\n\n[Message shortened]`
    : htmlText || "Command completed.";
}

type TelegramInlineButton = {
  text: string;
  url?: string;
  callback_data?: string;
  /** Bot API 7.11+: copies straight to the user's clipboard, no message. */
  copy_text?: { text: string };
};

type TelegramInlineKeyboard = {
  inline_keyboard: Array<Array<TelegramInlineButton>>;
};

export function createPnlShareMarkup(
  shareUrl?: string,
): TelegramInlineKeyboard | undefined {
  if (!shareUrl) return undefined;
  return {
    inline_keyboard: [[{ text: SCAN_ACTION_LABELS.shareOnX, url: shareUrl }]],
  };
}

export interface TelegramScanMessage {
  text: string;
  imageUrl: string | null;
  replyMarkup: TelegramInlineKeyboard;
}

type TelegramScanActions = {
  previewId?: number;
  scanId?: number;
  callId?: number;
};

export interface TelegramScanFormatOptions {
  scanCard?: CanonicalScanCard;
  callContext?: ScanFirstCallContext;
  initialScan?: ScanInitialSnapshot;
  firstCallText?: string;
  theses?: ScanCardThesis[];
  actions?: TelegramScanActions;
}

export function createTelegramScanActionKeyboard(
  scan: LiveTokenAnalytics,
  actions?: TelegramScanActions,
): TelegramInlineKeyboard {
  const previewId = actions?.callId === undefined ? actions?.previewId : undefined;
  const buttons: TelegramInlineButton[] = SCAN_CARD_ACTIONS.map((action) => {
    if (action.id === "copyCa") {
      return {
        text: `${action.emoji} ${action.label}`,
        copy_text: { text: scan.mint },
      };
    }
    const callbackData =
      action.id === "close"
        ? `close:${scan.mint}`
        : action.id === "refresh"
          ? `refresh:${scan.mint}${previewId ? `:${previewId}` : ""}`
          : action.id === "addThesis"
            ? actions?.callId !== undefined && Number.isInteger(actions.callId)
              ? `thesis:c:${actions.callId}`
              : `thesis:m:${scan.mint}`
            : `pnl:${scan.mint}`;
    return {
      text: `${action.emoji} ${action.label}`,
      callback_data: callbackData,
    };
  });

  if (previewId) buttons.unshift({ text: "Submit", callback_data: `submit:${previewId}` });
  return { inline_keyboard: [buttons.slice(0, 3), buttons.slice(3)] };
}

export function formatTelegramScanResult(
  scan: LiveTokenAnalytics,
  firstCallOrOptions?: string | TelegramScanFormatOptions,
  dismissal?: TelegramScanActions,
): TelegramScanMessage {
  const options: TelegramScanFormatOptions =
    typeof firstCallOrOptions === "string" || firstCallOrOptions === undefined
      ? {
          firstCallText: firstCallOrOptions,
          actions: dismissal,
        }
      : {
          ...firstCallOrOptions,
          actions: firstCallOrOptions.actions ?? dismissal,
        };

  const card =
    options.scanCard ??
    buildCanonicalScanCard(scan, options.callContext, options.initialScan);

  const text = renderScanCardTelegramHtml(card, {
    ...(options.firstCallText !== undefined
      ? { footerTextOverride: options.firstCallText }
      : {}),
    theses: options.theses,
  });

  return {
    text: options.actions?.callId ? `${CALL_CONFIRMED_TEXT}\n\n${text}`
      : options.actions?.previewId ? `${CALL_PREVIEW_TEXT}\n\n${text}` : text,
    imageUrl: scan.imageUrl
      ? (normalizeTokenImageUrl(scan.imageUrl)?.href ?? null)
      : null,
    replyMarkup: createTelegramScanActionKeyboard(scan, options.actions),
  };
}

function escapeTelegramHtml(value: string): string {
  return escapeTelegramScanHtml(value);
}

function discordMarkdownToTelegramHtml(value: string): string {
  const escaped = escapeTelegramHtml(value);
  return escaped
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<i>$2</i>");
}

async function telegramSendPhoto(
  token: string,
  chatId: number,
  image: TelegramImageAttachment,
  caption?: string,
  options?: {
    replyToMessageId?: number;
    replyMarkup?: TelegramInlineKeyboard;
  },
): Promise<void> {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (caption) form.append("caption", caption);
  if (caption) form.append("parse_mode", "HTML");
  if (options?.replyToMessageId !== undefined) {
    form.append(
      "reply_parameters",
      JSON.stringify({ message_id: options.replyToMessageId }),
    );
  }
  if (options?.replyMarkup) {
    form.append("reply_markup", JSON.stringify(options.replyMarkup));
  }
  const isGif =
    isGifBuffer(image.data) || image.fileName.toLowerCase().endsWith(".gif");
  const method = isGif ? "sendAnimation" : "sendPhoto";
  const fieldName = isGif ? "animation" : "photo";
  const mimeType = isGif ? "image/gif" : "image/png";
  form.append(
    fieldName,
    new Blob([new Uint8Array(image.data)], { type: mimeType }),
    image.fileName,
  );

  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(35_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Network request failed";
    throw new Error(
      message
        .replaceAll(token, "[redacted]")
        .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]"),
    );
  }

  const payload = (await response.json()) as TelegramApiResponse<unknown>;
  if (!response.ok || !payload.ok) {
    throw new TelegramApiError(
      `Telegram API ${method} failed: ${payload.description ?? `HTTP ${response.status}`}`,
      response.status || 400,
    );
  }
}

export async function deliverTelegramScanResult(
  scanMessage: TelegramScanMessage,
  replyToMessageId: number | undefined,
  sendText: (
    text: string,
    replyMarkup: TelegramInlineKeyboard,
    replyToMessageId: number | undefined,
    linkPreviewUrl?: string,
  ) => Promise<void>,
): Promise<void> {
  if (scanMessage.imageUrl) {
    try {
      await sendText(
        scanMessage.text,
        scanMessage.replyMarkup,
        replyToMessageId,
        scanMessage.imageUrl,
      );
      return;
    } catch {
      // Keep the scan details and controls available without the image preview.
    }
  }

  await sendText(
    scanMessage.text,
    scanMessage.replyMarkup,
    replyToMessageId,
  );
}

export async function sendTelegramMonetizationWelcome(
  telegramUserId: string,
  username: string,
  displayName: string,
  image?: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  const chatId = Number(telegramUserId);
  if (!token) throw new Error("Telegram bot is not configured.");
  if (!Number.isSafeInteger(chatId) || chatId <= 0) {
    throw new Error("Telegram user ID is invalid.");
  }
  const callerTag = /^telegram_\d+$/.test(username) ? displayName : `@${username}`;
  await telegramApi(token, "sendMessage", {
    chat_id: chatId,
    text: `🎉 Congratulations ${callerTag}, you've been monetized!\n\nTo save your payout address, send /wallet <Solana address> in this private chat. The bot will confirm with a masked address. Verify ownership in your dashboard. Never share your seed phrase or private key. Payouts are sent manually after admin confirmation.`,
  });
  if (!image) return { messageSent: true, cardSent: false };
  try {
    await telegramSendPhoto(
      token,
      chatId,
      { fileName: `scanny-monetized.${cardFileExtension(image)}`, data: image },
    );
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

export async function sendTelegramMonetizationAnnouncement(
  groupChatId: string,
  username: string,
  displayName: string,
  image?: Buffer,
): Promise<{ messageSent: boolean; cardSent: boolean }> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  const chatId = Number(groupChatId);
  if (!token) throw new Error("Telegram bot is not configured.");
  if (!Number.isSafeInteger(chatId) || chatId >= 0) {
    throw new Error("Telegram group chat ID is invalid.");
  }
  const callerTag = /^telegram_\d+$/.test(username) ? displayName : `@${username}`;
  await telegramApi(token, "sendMessage", {
    chat_id: chatId,
    text: `🎉 Congratulations ${callerTag}, you've been monetized!`,
  });
  if (!image) return { messageSent: true, cardSent: false };
  try {
    await telegramSendPhoto(
      token,
      chatId,
      { fileName: `scanny-monetized.${cardFileExtension(image)}`, data: image },
    );
    return { messageSent: true, cardSent: true };
  } catch {
    return { messageSent: true, cardSent: false };
  }
}

function getTelegramCommandContext(message: TelegramMessage) {
  const user = message.from;
  const senderId = user?.id ?? message.sender_chat?.id ?? message.chat.id;
  const username = user?.username ?? message.sender_chat?.username ?? message.chat.username ?? `telegram_${senderId}`;
  const displayName = user
    ? [user.first_name, user.last_name].filter(Boolean).join(" ")
    : message.sender_chat?.title ?? message.chat.title ?? username;
  const chatId = String(message.chat.id);
  const isGroup =
    message.chat.type === "group" || message.chat.type === "supergroup";
  const isCommunity = isGroup || message.chat.type === "channel";

  return {
    channelDelivery: message.chat.type === "channel" && message.message_id
      ? `telegram:channel:${chatId}:${message.message_id}` : undefined,
    sourceEventId: message.message_id && user && !message.sender_chat && !user.is_bot &&
      message.chat.type !== "channel" ? `telegram:${chatId}:${message.message_id}` : undefined,
    discordUserId: `telegram:${senderId}`,
    username,
    displayName: displayName || username,
    channelId: `telegram:${chatId}`,
    guildId: isCommunity ? `telegram:${chatId}` : `telegram-private:${senderId}`,
  };
}

function telegramRetryDelay(err: unknown, attempt: number): number | null {
  if (err instanceof TelegramApiError) {
    if (err.statusCode === 429) {
      const seconds = err.retryAfter ?? 3;
      return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 300 ? seconds * 1000 : null;
    }
    if (err.statusCode < 500) return null;
  }
  return 1000 * 2 ** attempt;
}

// Safe for idempotent menu operations only. Never rerun
// an incoming command, submit a call or retry an ambiguous sendMessage.
async function telegramSetup<T>(token: string, method: string, body?: Record<string, unknown>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await telegramApi<T>(token, method, body);
    } catch (err) {
      const delay = telegramRetryDelay(err, attempt);
      if (attempt >= 2 || delay === null) throw err;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

async function registerTelegramCommandMenu(token: string): Promise<void> {
  try {
    const result = await syncTelegramCommandMenu(
      <T>(method: string, body?: Record<string, unknown>) => telegramSetup<T>(token, method, body),
    );
    if (result.failed.length || result.menuButton === "failed") {
      logger.warn(result, "Telegram command menu verification incomplete");
      recordOperationSignal("telegram", false, "Telegram command menu verification incomplete.");
    } else {
      logger.info(result, "Verified Telegram command menus");
    }
  } catch (err) {
    logger.warn({ error: getSafeTelegramError(err, token) }, "Telegram command menu could not be registered");
  }
}

export async function startTelegramBotIfConfigured(): Promise<void> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  if (!token) {
    telegramBotStatus = {
      connected: false,
      botTag: null,
      lastError: null,
    };
    logger.info("TELEGRAM_BOT_TOKEN not set; Telegram bot is disabled.");
    return;
  }

  return connectTelegram(token, 0);
}

async function connectTelegram(token: string, attempt: number): Promise<void> {
  try {
    const me = await telegramApi<TelegramUser>(token, "getMe");
    telegramBotStatus = {
      connected: true,
      botTag: me.username ?? null,
      lastError: null,
    };
    logger.info({ botTag: me.username }, "Telegram bot connected");
    // A slow menu API must not prevent typed commands from reaching the bot.
    void registerTelegramCommandMenu(token);
    void pollTelegramUpdates(token);
  } catch (err) {
    const message = getSafeTelegramError(err, token);
    telegramBotStatus = {
      connected: false,
      botTag: null,
      lastError: "Telegram connection could not be established.",
    };
    recordOperationSignal("telegram", false, "Telegram connection could not be established.");
    // Let the other workers start while Telegram enforces a retry delay.
    const delay = telegramRetryDelay(err, attempt);
    if (delay !== null && attempt < 2) {
      logger.warn({ retryMs: delay }, "Retrying Telegram bot connection");
      setTimeout(() => { void connectTelegram(token, attempt + 1); }, delay).unref();
      return;
    }
    logger.error({ error: message }, "Telegram bot failed to connect");
  }
}

export async function sendTelegramManualPayoutCard(
  rawChatId: string,
  image: Buffer,
  message: string,
  shareUrl: string | undefined,
): Promise<void> {
  const token = process.env["TELEGRAM_BOT_TOKEN"];
  if (!token) throw new Error("Telegram bot is not configured.");
  const chatId = Number(rawChatId.replace(/^telegram:/, ""));
  if (!Number.isSafeInteger(chatId) || chatId === 0) {
    throw new Error("Telegram chat ID is invalid.");
  }
  await telegramSendPhoto(
    token,
    chatId,
    { fileName: `scanny-payment-card.${cardFileExtension(image)}`, data: image },
    message,
    shareUrl
      ? {
          replyMarkup: {
            inline_keyboard: [[{ text: SCAN_ACTION_LABELS.shareOnX, url: shareUrl }]],
          },
        }
      : undefined,
  );
}

function getSafeTelegramError(err: unknown, token: string): string {
  const message = err instanceof Error ? err.message : String(err);
  return message
    .replaceAll(token, "[redacted]")
    .replace(/https:\/\/api\.telegram\.org\/bot[^/\s]+/g, "[Telegram API URL]");
}

const pendingTelegramTheses = new Map<
  string,
  {
    mint: string;
    callId?: number;
    chatId: number;
    userId: number;
    scanMessageId?: number;
    expiresAt: number;
  }
>();

const recentTelegramScanCards = new Map<
  string,
  {
    html: string;
    replyMarkup: TelegramInlineKeyboard;
    imageUrl: string | null;
  }
>();

function telegramScanCardKey(chatId: number, messageId: number): string {
  return `${chatId}:${messageId}`;
}

function rememberTelegramScanCard(
  chatId: number,
  messageId: number | undefined,
  card: {
    html: string;
    replyMarkup: TelegramInlineKeyboard;
    imageUrl: string | null;
  },
): void {
  if (messageId === undefined) return;
  const key = telegramScanCardKey(chatId, messageId);
  recentTelegramScanCards.set(key, card);
  if (recentTelegramScanCards.size > 500) {
    const oldestKey = recentTelegramScanCards.keys().next().value;
    if (oldestKey !== undefined) recentTelegramScanCards.delete(oldestKey);
  }
}

async function loadTelegramThesisBlocks(
  guildId: string | undefined,
  mint: string,
  baseCharacters: number,
): Promise<ScanCardThesis[]> {
  if (!guildId) return [];
  try {
    const submissions = await listLatestCallThesesForCoin(guildId, mint);
    return buildScanCardThesisBlocks(submissions, baseCharacters);
  } catch {
    return [];
  }
}

function pendingThesisKey(chatId: number, userId: number): string {
  return `${chatId}:${userId}`;
}

export async function handleTelegramCallbackQuery(
  token: string,
  callback: TelegramCallbackQuery,
  receivedAt = new Date(),
): Promise<void> {
  if (callback.from.is_bot) return;
  const data = callback.data ?? "";
  if (data.startsWith("dismiss:")) {
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id, text: "Closing a card does not remove a call.",
    });
    return;
  }
  if (data.startsWith("submit:")) {
    const message = callback.message;
    const id = /^submit:([1-9]\d*)$/.exec(data)?.[1];
    if (!message?.message_id || !id || callback.from.is_bot || message.chat.type === "channel") {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id, text: "This preview is unavailable.",
      });
      return;
    }
    const ctx = { ...getTelegramCommandContext({ ...message, from: callback.from }), sourceEventId: `telegram:callback:${callback.id}`, receivedAt };
    let result: Awaited<ReturnType<typeof confirmScan>>;
    try {
      result = await confirmScan(Number(id), ctx, String(message.message_id));
    } catch (err) {
      logger.warn({ error: getSafeTelegramError(err, token) }, "Telegram submission could not be confirmed");
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id, text: err instanceof AccessError ? err.message : "Could not confirm submission. Retry this same preview.",
      });
      return;
    }
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id, text: submissionMessage(result),
    }).catch(err => logger.warn({ error: getSafeTelegramError(err, token) }, "Telegram callback expired"));
    if (result.status === "submitted" || (result.status === "duplicate" && result.scan)) {
      const card = formatTelegramScanResult(result.scan, {
        actions: { callId: result.call.id },
        theses: await loadTelegramThesisBlocks(ctx.guildId, result.scan.mint, 0),
      });
      const text = card.text;
      await telegramApi(token, "editMessageText", {
        chat_id: message.chat.id, message_id: message.message_id,
        text, parse_mode: "HTML", reply_markup: card.replyMarkup,
      });
      rememberTelegramScanCard(message.chat.id, message.message_id, {
        html: text, replyMarkup: card.replyMarkup, imageUrl: card.imageUrl,
      });
    }
    return;
  }
  if (data.startsWith("close:")) {
    const message = callback.message;
    if (!message?.message_id) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not close this scan.",
      });
      return;
    }
    const previewButton = message.reply_markup?.inline_keyboard.flat()
      .find(button => button.callback_data?.startsWith("submit:"));
    if (previewButton) {
      const ctx = getTelegramCommandContext({ ...message, from: callback.from });
      const permission = await checkCallPreview({
        previewId: Number(previewButton.callback_data?.slice(7)),
        senderId: ctx.discordUserId, channelId: ctx.channelId, guildId: ctx.guildId,
      }, "close");
      if (permission.status !== "allowed") {
        await telegramApi(token, "answerCallbackQuery", {
          callback_query_id: callback.id, text: "Only the sender can close a pending preview.",
        });
        return;
      }
    }
    try {
      await telegramApi(token, "deleteMessage", {
        chat_id: message.chat.id,
        message_id: message.message_id,
      });
      recentTelegramScanCards.delete(
        telegramScanCardKey(message.chat.id, message.message_id),
      );
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
      });
    } catch (err) {
      logger.warn(
        { error: getSafeTelegramError(err, token) },
        "Could not delete closed Telegram scan message",
      );
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not delete this message.",
      });
    }
    return;
  }
  if (data.startsWith("copy:")) {
    const mint = data.slice("copy:".length);
    if (!isValidSolanaAddress(mint)) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "That mint is invalid.",
      });
      return;
    }
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: formatCopyCaReply(mint).slice(0, 200),
      show_alert: true,
    });
    if (callback.message?.chat.id) {
      await telegramApi(token, "sendMessage", {
        chat_id: callback.message.chat.id,
        text: `<code>${escapeTelegramHtml(formatCopyCaReply(mint))}</code>`,
        parse_mode: "HTML",
        reply_parameters: callback.message.message_id
          ? { message_id: callback.message.message_id }
          : undefined,
      });
    }
    return;
  }
  if (data.startsWith("pnl:")) {
    const mint = data.slice("pnl:".length);
    if (!mint || !isValidSolanaAddress(mint) || !callback.message) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not build a PnL card for that mint.",
      });
      return;
    }
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "Building PnL card…",
    });
    try {
      const ctx = getTelegramCommandContext({
        ...callback.message,
        from: callback.from,
        text: `/pnl ${mint}`,
      });
      ctx.sourceEventId = `telegram:callback:${callback.id}`;
      const result = await executeDiscordCommand(`/pnl ${mint}`, ctx);
      if (result.imageAttachment) {
        await telegramSendPhoto(
          token,
          callback.message.chat.id,
          result.imageAttachment,
          undefined,
          result.xShareUrl
            ? {
                replyMarkup: {
                  inline_keyboard: [
                    [{ text: SCAN_ACTION_LABELS.shareOnX, url: result.xShareUrl }],
                  ],
                },
              }
            : undefined,
        );
      } else {
        await telegramApi(token, "sendMessage", {
          chat_id: callback.message.chat.id,
          text:
            formatTelegramResult(result) || `Could not build a PnL card for ${mint}.`,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        });
      }
    } catch (err) {
      if (err instanceof AccessError && callback.message.chat.type !== "private") return;
      logger.warn(
        { error: getSafeTelegramError(err, token), mint },
        "Telegram scan PnL card failed",
      );
      await telegramApi(token, "sendMessage", {
        chat_id: callback.message.chat.id,
        text: err instanceof AccessError ? err.message : "Could not build the PnL card. Try again shortly.",
      });
    }
    return;
  }
  if (data.startsWith("refresh:")) {
    const [, mint, rawPreviewId] = data.split(":");
    const previewId = rawPreviewId && /^[1-9]\d{0,9}$/.test(rawPreviewId) ? Number(rawPreviewId) : undefined;
    if (!mint || !isValidSolanaAddress(mint) || !callback.message) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "Could not refresh this scan.",
      });
      return;
    }
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "Refreshing…",
    });
    try {
      const ctx = getTelegramCommandContext({
        ...callback.message,
        from: callback.from,
        text: mint,
      });
      ctx.sourceEventId = `telegram:callback:${callback.id}`;
      const result = await refreshLiveScanCard(mint, ctx, previewId);
      const thesisButton = callback.message.reply_markup?.inline_keyboard.flat()
        .find(button => button.callback_data?.startsWith("thesis:c:"));
      const callId = Number(thesisButton?.callback_data?.slice(9));
      const theses = await loadTelegramThesisBlocks(
        ctx.guildId,
        result.scan.mint,
        0,
      );
      const scanMessage = formatTelegramScanResult(result.scan, {
        scanCard: result.scanCard,
        actions: Number.isSafeInteger(callId) && callId > 0 ? { callId } : { previewId },
        theses,
      });
      await deliverTelegramScanResult(
        scanMessage,
        callback.message.message_id,
        async (text, replyMarkup, replyToMessageId, linkPreviewUrl) => {
          const sent = await telegramApi<TelegramMessage>(token, "sendMessage", {
            chat_id: callback.message!.chat.id,
            text,
            parse_mode: "HTML",
            reply_markup: replyMarkup,
            link_preview_options: linkPreviewUrl
              ? {
                  url: linkPreviewUrl,
                  prefer_small_media: true,
                  show_above_text: true,
                }
              : { is_disabled: true },
            ...(replyToMessageId !== undefined
              ? { reply_parameters: { message_id: replyToMessageId } }
              : {}),
          });
          rememberTelegramScanCard(callback.message!.chat.id, sent.message_id, {
            html: text,
            replyMarkup,
            imageUrl: linkPreviewUrl ?? null,
          });
        },
      );
    } catch (err) {
      if (err instanceof AccessError && callback.message.chat.type !== "private") return;
      logger.warn(
        { error: getSafeTelegramError(err, token), mint },
        "Telegram scan refresh failed",
      );
      await telegramApi(token, "sendMessage", {
        chat_id: callback.message.chat.id,
        text: err instanceof AccessError ? err.message : "Could not refresh this scan. Try again shortly.",
      });
    }
    return;
  }
  if (data.startsWith("thesis:")) {
    const parts = data.split(":");
    const kind = parts[1];
    const value = parts.slice(2).join(":");
    const mint =
      kind === "m" && isValidSolanaAddress(value)
        ? value
        : kind === "c"
          ? undefined
          : undefined;
    const callId =
      kind === "c" && Number.isInteger(Number(value)) ? Number(value) : undefined;
    if ((!mint && callId === undefined) || !callback.message) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "That thesis target is unavailable.",
      });
      return;
    }
    let resolvedMint = mint;
    // Resolve mint from calls table when thesis:c:<id>
    if (!resolvedMint && callId !== undefined) {
      const [call] = await db
        .select({ mint: callsTable.mint })
        .from(callsTable)
        .where(eq(callsTable.id, callId))
        .limit(1);
      resolvedMint = call?.mint;
    }
    if (!resolvedMint || !isValidSolanaAddress(resolvedMint)) {
      await telegramApi(token, "answerCallbackQuery", {
        callback_query_id: callback.id,
        text: "That call could not be found.",
      });
      return;
    }
    pendingTelegramTheses.set(
      pendingThesisKey(callback.message.chat.id, callback.from.id),
      {
        mint: resolvedMint,
        callId,
        chatId: callback.message.chat.id,
        userId: callback.from.id,
        scanMessageId: callback.message.message_id,
        expiresAt: Date.now() + 5 * 60_000,
      },
    );
    await telegramApi(token, "answerCallbackQuery", {
      callback_query_id: callback.id,
      text: "Reply with your thesis.",
    });
    await telegramApi(token, "sendMessage", {
      chat_id: callback.message.chat.id,
      text: `📝 Reply to this message with your thesis for <code>${escapeTelegramHtml(resolvedMint)}</code>.`,
      parse_mode: "HTML",
      reply_markup: {
        force_reply: true,
        selective: true,
      },
      reply_parameters: callback.message.message_id
        ? { message_id: callback.message.message_id }
        : undefined,
    });
    return;
  }

  await telegramApi(token, "answerCallbackQuery", {
    callback_query_id: callback.id,
    text: "This action is no longer available.",
  });
}

function isFatalTelegramPollingError(err: unknown): boolean {
  return (
    err instanceof TelegramApiError &&
    (err.statusCode === 401 || err.statusCode === 404)
  );
}

async function safeSendTelegramMessage(
  token: string,
  payload: Record<string, unknown>,
  context: string,
): Promise<void> {
  try {
    await telegramApi(token, "sendMessage", payload);
  } catch (sendErr) {
    logger.warn(
      { error: getSafeTelegramError(sendErr, token) },
      context,
    );
  }
}

// Keep the original group context for call history, but never post points to the group.
export async function deliverPrivateCallStatus(
  message: TelegramMessage,
  text: string,
  send: (payload: Record<string, unknown>) => Promise<unknown>,
): Promise<void> {
  const userId = message.from?.id;
  if (userId && Number.isSafeInteger(userId) && userId > 0 && !message.sender_chat && !message.from?.is_bot) {
    try {
      await send({ chat_id: userId, text, parse_mode: "HTML", disable_web_page_preview: true });
      return;
    } catch {
      // A bot cannot open a private conversation until the user starts one.
    }
  }
  await send({
    chat_id: message.chat.id,
    text: "I couldn’t send your private status. Start a private chat with me and try /callstatus here again.",
  });
}

/** Dispatch sensitive commands before public replies, thesis text, or wallet parsing. */
export async function handleTelegramDashboardCommand(token: string, update: Pick<TelegramUpdate, "message" | "channel_post">): Promise<boolean> {
  const message = update.message ?? update.channel_post;
  if (!message?.text) return false;
  const target = /^\/\w+@(\w+)(?:\s|$)/.exec(message.text.trim())?.[1];
  if (target && target.toLowerCase() !== telegramBotStatus.botTag?.toLowerCase()) return true;
  const loginStart = parseTelegramLoginStartCode(message.text);
  if (loginStart || /^\/start(?:@\w+)?\s+login_/i.test(message.text.trim())) {
    const { chat, from } = message;
    // Never deliver sign-in codes to groups, channels, bots or anonymous senders.
    if (!loginStart || !update.message || chat.type !== "private" || !from || from.is_bot ||
      message.sender_chat || from.id !== chat.id || !Number.isSafeInteger(from.id) || from.id <= 0) return true;
    try {
      const proof = await approveTelegramLogin({
        start: loginStart, telegramUserId: String(from.id), telegramUsername: from.username ?? null,
      });
      await telegramApi(token, "sendMessage", {
        chat_id: chat.id,
        text: proof
          ? `Your Scanny sign-in code: ${proof}\nCopy it only into the original https://scanny.cash/login tab where you requested it. Never share it with another person. If you didn't start this sign-in, ignore this message.`
          : "This sign-in link was used or expired. Start again at https://scanny.cash/login.",
      });
    } catch {
      // Never log an upstream error that could include the sign-in code.
      logger.warn("Telegram sign-in approval or private delivery failed");
    }
    return true;
  }
  const code = parseTelegramPositionStartCode(message.text);
  const showPositions = isTelegramPositionsCommand(message.text);
  const communityCode = parseTelegramLinkCommand(message.text);
  if (!communityCode && /^\/link(?:@\w+)?(?:\s|$)/i.test(message.text.trim()) && !message.from?.is_bot) {
    await safeSendTelegramMessage(token, {
      chat_id: message.chat.id,
      text: "Open Communities → Connect Telegram in the Scanny dashboard. As a group admin, send /link CODE in the group using the one-time code.",
    }, "Could not send Telegram linking instructions");
    return true;
  }
  if (!code && !showPositions && !communityCode) return false;
  const { chat, from } = message;
  const reply = (text: string) => safeSendTelegramMessage(token, { chat_id: chat.id, text }, "Could not send Telegram dashboard response");
  try {
    if (code || showPositions) {
      if (!update.message || chat.type !== "private") {
        if (showPositions) await reply("For privacy, use /positions in a private chat with Scanny.");
        return true;
      }
      // Private Telegram DMs are between this bot and this exact user. Never
      // treat a channel sender_chat or an anonymous group admin as a person.
      if (!from || from.is_bot || message.sender_chat || from.id !== chat.id || from.id <= 0) return true;
      if (code) {
        const linked = await claimTelegramPositionLink({
          code, telegramUserId: String(from.id), telegramUsername: from.username ?? null,
        });
        await reply(linked === "pending"
          ? "Wallet change requested. Your existing wallet stays linked until a Scanny admin approves the change."
          : linked
          ? "Telegram is linked to your Solana positions. Use /positions here to monitor them privately."
          : "That position link is invalid or expired. For a replacement, sign in with the new Solana wallet and generate a fresh link.");
      } else {
        const walletAddress = await getWalletForTelegramUser(String(from.id));
        if (!walletAddress) {
          await reply("Link Telegram from the Positions panel in your Scanny dashboard first.");
        } else {
          const snapshot = await getUserPositionSnapshot(walletAddress);
          const open = snapshot.positions.filter((item) => item.status === "open");
          const lines = open.slice(0, 8).map((item) => {
            const amount = item.remainingTokens.toLocaleString(undefined, { maximumFractionDigits: 4 });
            const value = item.currentValueUsd === null ? "" : ` · $${item.currentValueUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
            return `• ${item.mint.slice(0, 6)}…${item.mint.slice(-4)} · ${amount} tokens${value}`;
          });
          await reply([`Wallet ${walletAddress}`, `${open.length} open position${open.length === 1 ? "" : "s"}`,
            ...(lines.length ? lines : ["No open positions found."]),
            snapshot.lastSyncedAt ? `Last synced ${snapshot.lastSyncedAt}` : "Refresh from the dashboard to scan recent transactions.",
          ].join("\n"));
        }
      }
      return true;
    }
    if (!communityCode || from?.is_bot) return true;
    if (chat.type === "channel") {
      // Only a Bot API channel_post represents a post to the managed channel.
      if (!update.channel_post || (message.sender_chat && message.sender_chat.id !== chat.id)) return true;
    } else if (chat.type === "group" || chat.type === "supergroup") {
      if (!update.message || !from || message.sender_chat) return true;
      const member = await telegramApi<{ status: string }>(token, "getChatMember", { chat_id: chat.id, user_id: from.id });
      if (member.status !== "administrator" && member.status !== "creator") {
        await reply("Only a group admin can connect this chat to a Scanny dashboard.");
        return true;
      }
    } else {
      await reply("Use /link <code> in the group or channel you want to connect.");
      return true;
    }
    const claimed = await claimTelegramCommunityLink({ code: communityCode, chatId: String(chat.id),
      title: chat.title ?? (chat.username ? `@${chat.username}` : `Telegram ${chat.id}`), chatType: chat.type });
    await reply(claimed.ok ? `Connected ${claimed.title} to the Scanny dashboard. Manage its features under Communities.`
      : claimed.reason === "already_linked" ? "This Telegram community is already linked to another Scanny account."
      : "That link code is invalid or expired. Generate a new one in the dashboard.");
  } catch {
    // Query errors may include bound link codes or user identifiers.
    logger.warn("Telegram dashboard command failed");
    await reply("Scanny could not complete that request. Please try again shortly.");
  }
  return true;
}

// A private one-time keyboard keeps commands discoverable even with a
// custom Web App menu button or an out-of-date Telegram client menu.
async function showTelegramCommands(token: string, message: TelegramMessage): Promise<void> {
  const names = telegramPrivateCommandNames().filter(name => !["start", "commands"].includes(name));
  const keyboard = [];
  for (let i = 0; i < names.length; i += 2) {
    keyboard.push(names.slice(i, i + 2).map(name => ({ text: "/" + name })));
  }
  const payload = {
    chat_id: message.chat.id,
    text: formatTelegramResult({ command: "help" }),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(message.chat.type === "private" ? {
      reply_markup: { keyboard, resize_keyboard: true, one_time_keyboard: true },
    } : {}),
  };
  try {
    await telegramApi(token, "sendMessage", payload);
  } catch (err) {
    if (!(err instanceof TelegramApiError) || err.statusCode !== 429) throw err;
    const delay = telegramRetryDelay(err, 0);
    if (delay === null) throw err;
    // Retry only the rejected public help text, once. Don't hold up polling
    // or retain link codes, wallet addresses or the original incoming update.
    setTimeout(() => {
      void safeSendTelegramMessage(token, payload, "Could not send delayed Telegram command list");
    }, delay).unref();
  }
}

async function pollTelegramUpdates(token: string): Promise<void> {
  let offset = 0;

  while (telegramBotStatus.connected) {
    let updates: TelegramUpdate[];
    try {
      updates = await telegramApi<TelegramUpdate[]>(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message", "channel_post", "callback_query"],
      });
    } catch (err) {
      const message = getSafeTelegramError(err, token);
      telegramBotStatus.lastError = message;
      if (isFatalTelegramPollingError(err)) {
        telegramBotStatus.connected = false;
        logger.error({ error: message }, "Telegram bot polling stopped");
        recordOperationSignal("telegram", false, "Telegram polling stopped.");
        return;
      }
      logger.warn({ error: message }, "Telegram update polling failed");
      const backoff = err instanceof TelegramApiError && err.statusCode === 429
        ? telegramRetryDelay(err, 0) ?? 300_000 : 3000;
      await new Promise((resolve) => setTimeout(resolve, backoff));
      continue;
    }

    const receivedAt = new Date();
    telegramBotStatus.lastError = null;
    for (const update of updates) {
      offset = update.update_id + 1;
      try {
        if (update.callback_query) {
          await handleTelegramCallbackQuery(token, update.callback_query, receivedAt);
          continue;
        }
        const message = update.message ?? update.channel_post;
        if (!message?.text || message.from?.is_bot) continue;
        if (await handleTelegramDashboardCommand(token, update)) continue;
        if (/^\/(start|help|commands)(?:@\w+)?(?:\s|$)/i.test(message.text.trim())) {
          await showTelegramCommands(token, message);
          continue;
        }
        if (update.channel_post) {
          // A channel is not a human principal. Only public scan/pnl/help work
          // here; do not synthesize a Telegram user for wallet or status DMs.
          const input = normalizeTelegramCommand(message.text.trim());
          if (message.chat.type !== "channel" || !(input.startsWith("/")
            ? /^\/(scan|pnl|help)(?:\s|$)/i.test(input)
            : extractSolanaAddresses(input).length > 0)) continue;
        } else if (!message.from) continue;

        const pendingKey = pendingThesisKey(message.chat.id, message.from?.id ?? message.chat.id);
        const pendingThesis = pendingTelegramTheses.get(pendingKey);
        if (pendingThesis) {
          if (pendingThesis.expiresAt < Date.now()) {
            pendingTelegramTheses.delete(pendingKey);
          } else {
            const thesisText = message.text.trim();
            if (thesisText.length > 0 && !thesisText.startsWith("/")) {
              pendingTelegramTheses.delete(pendingKey);
              try {
                const ctx = getTelegramCommandContext(message);
                if (!ctx.sourceEventId || (await scannyAccess({ sender: ctx.discordUserId })).banned) continue;
                const [tokenMeta] = await db
                  .select({
                    symbol: callsTable.symbol,
                    name: callsTable.name,
                    mint: callsTable.mint,
                  })
                  .from(callsTable)
                  .where(eq(callsTable.mint, pendingThesis.mint))
                  .limit(1);
                const parentMessageId = `telegram:${message.chat.id}:${pendingThesis.mint}`;
                const guildId = ctx.guildId ?? `telegram:${message.chat.id}`;
                await upsertCallThesis({
                  callId: pendingThesis.callId ?? null,
                  guildId,
                  channelId: ctx.channelId ?? `telegram:${message.chat.id}`,
                  parentMessageId,
                  mint: pendingThesis.mint,
                  symbol: tokenMeta?.symbol ?? "UNKNOWN",
                  name: tokenMeta?.name ?? "Unknown",
                  discordUserId: ctx.discordUserId,
                  username: ctx.username,
                  displayName: ctx.displayName || ctx.username,
                  thesis: thesisText,
                });
                if (pendingThesis.scanMessageId !== undefined) {
                  const cardKey = telegramScanCardKey(
                    message.chat.id,
                    pendingThesis.scanMessageId,
                  );
                  const storedCard = recentTelegramScanCards.get(cardKey);
                  if (storedCard) {
                    try {
                      const theses = await loadTelegramThesisBlocks(
                        guildId,
                        pendingThesis.mint,
                        0,
                      );
                      const updatedHtml = withThesesOnTelegramScanHtml(
                        storedCard.html,
                        theses,
                      );
                      await telegramApi(token, "editMessageText", {
                        chat_id: message.chat.id,
                        message_id: pendingThesis.scanMessageId,
                        text: updatedHtml,
                        parse_mode: "HTML",
                        reply_markup: storedCard.replyMarkup,
                        link_preview_options: storedCard.imageUrl
                          ? {
                              url: storedCard.imageUrl,
                              prefer_small_media: true,
                              show_above_text: true,
                            }
                          : { is_disabled: true },
                      });
                      recentTelegramScanCards.set(cardKey, {
                        ...storedCard,
                        html: updatedHtml,
                      });
                    } catch (editErr) {
                      logger.warn(
                        { error: getSafeTelegramError(editErr, token) },
                        "Could not update Telegram scan card with thesis",
                      );
                    }
                  }
                }
                await telegramApi(token, "sendMessage", {
                  chat_id: message.chat.id,
                  text: "Thesis saved.",
                  reply_parameters: message.message_id
                    ? { message_id: message.message_id }
                    : undefined,
                });
              } catch (err) {
                logger.warn(
                  { error: getSafeTelegramError(err, token) },
                  "Telegram thesis save failed",
                );
                await safeSendTelegramMessage(
                  token,
                  {
                    chat_id: message.chat.id,
                    text: "Could not save that thesis. Try again.",
                  },
                  "Could not send Telegram thesis error reply",
                );
              }
              continue;
            }
          }
        }

        const input = routePrivateTelegramWalletReply(
          message.text,
          message.chat.type,
        );
        const isCommand = input.startsWith("/");
        const hasAddress = extractSolanaAddresses(input).length > 0;
        if (!isCommand && !hasAddress) continue;

        try {
          const commandName = input.split(/\s/, 1)[0]?.toLowerCase();
          if (isGroupPayoutWalletCommand(commandName, message.chat.type)) {
            await telegramApi(token, "sendMessage", {
              chat_id: message.chat.id,
              text: "For privacy, set your payout wallet in a private chat with the bot. Open the bot and send /wallet <Solana address>. Never post a payout address in a group.",
            });
            continue;
          }
          const result = await executeDiscordCommand(
            input,
            { ...getTelegramCommandContext(message), receivedAt },
          );
          const text = formatTelegramResult(result);
          if (result.command === "callstatus") {
            await deliverPrivateCallStatus(message, text, (payload) => telegramApi(token, "sendMessage", payload));
            continue;
          }
          if (result.imageAttachment) {
            let photoSent = false;
            try {
              const replyMarkup =
                result.command === "pnl"
                  ? createPnlShareMarkup(result.xShareUrl)
                  : undefined;
              await telegramSendPhoto(
                token,
                message.chat.id,
                result.imageAttachment,
                undefined,
                replyMarkup ? { replyMarkup } : undefined,
              );
              photoSent = true;
            } catch (err) {
              logger.warn(
                { error: getSafeTelegramError(err, token) },
                "Telegram PnL card delivery failed",
              );
            }
            if (!photoSent) {
              await telegramApi(token, "sendMessage", {
                chat_id: message.chat.id,
                text,
                parse_mode: "HTML",
                disable_web_page_preview: true,
              });
            }
          } else if (result.scan) {
            const previewId = typeof result.data?.previewId === "number" ? result.data.previewId : undefined;
            const telegramCtx = getTelegramCommandContext(message);
            const theses = await loadTelegramThesisBlocks(
              telegramCtx.guildId,
              result.scan.mint,
              0,
            );
            const scanMessage = formatTelegramScanResult(result.scan, {
              scanCard: result.scanCard,
              firstCallText: result.scanCard ? undefined : result.embed?.footerText,
              theses,
              actions: { previewId },
            });
            await deliverTelegramScanResult(
              scanMessage,
              message.message_id,
              async (text, replyMarkup, replyToMessageId, linkPreviewUrl) => {
                const sent = await telegramApi<TelegramMessage>(
                  token,
                  "sendMessage",
                  {
                    chat_id: message.chat.id,
                    text,
                    parse_mode: "HTML",
                    reply_markup: replyMarkup,
                    link_preview_options: linkPreviewUrl
                      ? {
                          url: linkPreviewUrl,
                          prefer_small_media: true,
                          show_above_text: true,
                        }
                      : { is_disabled: true },
                    ...(replyToMessageId !== undefined
                      ? {
                          reply_parameters: {
                            message_id: replyToMessageId,
                          },
                        }
                      : {}),
                  },
                );
                rememberTelegramScanCard(message.chat.id, sent.message_id, {
                  html: text,
                  replyMarkup,
                  imageUrl: linkPreviewUrl ?? null,
                });
              },
            );
          } else {
            await telegramApi(token, "sendMessage", {
              chat_id: message.chat.id,
              text,
              parse_mode: "HTML",
              disable_web_page_preview: true,
            });
          }
        } catch (err) {
          if (err instanceof AccessError && message.chat.type !== "private") continue;
          const errorMessage = getSafeTelegramError(err, token);
          logger.warn({ error: errorMessage }, "Telegram bot command failed");
          await safeSendTelegramMessage(
            token,
            {
              chat_id: message.chat.id,
              text: `Unable to run that command: ${errorMessage}`,
            },
            "Could not send Telegram command error reply",
          );
        }
      } catch (updateErr) {
        logger.warn(
          { error: getSafeTelegramError(updateErr, token), updateId: update.update_id },
          "Telegram update handling failed; continuing polling",
        );
      }
    }
  }
}
