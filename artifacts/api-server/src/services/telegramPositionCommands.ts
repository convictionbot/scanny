export function parseTelegramPositionStartCode(text: string): string | null {
  return /^\/start(?:@[a-z0-9_]+)?\s+pos_([a-f0-9]{24})\s*$/i.exec(text.trim())?.[1]?.toUpperCase() ?? null;
}

export function isTelegramPositionsCommand(text: string): boolean {
  return /^\/positions(?:@[a-z0-9_]+)?\s*$/i.test(text.trim());
}

export function isValidTelegramUserId(value: string): boolean {
  return /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
}
