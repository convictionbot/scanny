import { validProfileId } from "./callerProfileLinks.ts";

type DirectoryCaller = {
  id: number;
  username: string;
  displayName: string;
  discordUserId: string;
  guildId: string;
};
export type DirectoryEntry = { rank: number; caller: DirectoryCaller };

export const DIRECTORY_PAGE_SIZE = 20;
export const DIRECTORY_QUERY_MAX = 100;
export function normalizeDirectoryQuery(value: string): string {
  return value.slice(0, DIRECTORY_QUERY_MAX).normalize("NFKC").trim().replace(/^@+/, "").trim().toLocaleLowerCase("en-US");
}
function normalizeHandle(value: string): string {
  return value.normalize("NFKC").trim().replace(/^@+/, "").trim().toLocaleLowerCase("en-US");
}
function validDirectoryEntry<T extends DirectoryEntry>(entry: T): boolean {
  const caller = entry?.caller;
  return !!caller && validProfileId(caller.id) && typeof caller.username === "string" &&
    typeof caller.displayName === "string" && typeof caller.discordUserId === "string" && typeof caller.guildId === "string";
}
export function directoryPlatform(id: string): "Discord" | "Telegram" | "Unknown platform" {
  if (/^[1-9]\d*$/.test(id)) return "Discord";
  if (/^telegram:[1-9]\d*$/.test(id)) return "Telegram";
  return "Unknown platform";
}

// Match the entire already-authorized directory snapshot. Do not truncate
// before searching, and never merge identities merely because names match.
export function searchCallerProfiles<T extends DirectoryEntry>(entries: readonly T[], input: string): T[] {
  const needle = normalizeDirectoryQuery(input);
  if (!needle) return [];
  const scores = entries.flatMap((entry) => {
    if (!validDirectoryEntry(entry)) return [];
    const handle = normalizeHandle(entry.caller.username);
    const name = normalizeHandle(entry.caller.displayName);
    const score = handle === needle ? 0 : name === needle ? 1 : handle.startsWith(needle) ? 2 :
      name.startsWith(needle) ? 3 : handle.includes(needle) ? 4 : name.includes(needle) ? 5 : -1;
    return score < 0 ? [] : [{ entry, score }];
  });
  return scores.sort((a,b) => a.score - b.score || a.entry.rank - b.entry.rank || a.entry.caller.id - b.entry.caller.id).map(item => item.entry);
}
export function directoryPage<T>(matches: readonly T[], requestedPage: number) {
  const totalPages = Math.max(1, Math.ceil(matches.length / DIRECTORY_PAGE_SIZE));
  const page = Math.min(totalPages, Math.max(1, Math.trunc(requestedPage) || 1));
  return { page, totalPages, rows: matches.slice((page - 1) * DIRECTORY_PAGE_SIZE, page * DIRECTORY_PAGE_SIZE) };
}
