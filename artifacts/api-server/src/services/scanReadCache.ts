import type { LiveTokenAnalytics } from "./solanaScanner";

type Entry = { result: Promise<LiveTokenAnalytics>; expires: number };
const reads = new Map<string, Entry>();

// Market data only. Cards, provenance, audience and entry quotes must never be shared.
export async function sharedRead(key: string, load: () => Promise<LiveTokenAnalytics>) {
  const now = Date.now();
  for (const [k, item] of reads) if (item.expires <= now) reads.delete(k);
  const hit = reads.get(key);
  if (hit) return structuredClone(await hit.result);
  if (reads.size >= 256) throw new Error("Scanny is busy. Please retry shortly.");
  const entry = { result: load(), expires: Infinity };
  reads.set(key, entry);
  try {
    const scan = await entry.result;
    // Never extend the scanner's own evidence freshness window (#53).
    entry.expires = process.env["WEBACY_API_KEY"]?.trim() ? 0 : Date.now() + 3000;
    return structuredClone(scan);
  } catch (error) {
    reads.delete(key);
    throw error;
  }
}
