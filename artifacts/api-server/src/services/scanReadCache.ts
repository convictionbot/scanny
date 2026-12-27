import { ReservationRefused, type ProviderScope } from "./scannyAccess";
import type { LiveTokenAnalytics } from "./solanaScanner";

type Entry = {
  result: Promise<LiveTokenAnalytics>;
  expires: number;
  promotable: boolean;
  promotion?: Promise<LiveTokenAnalytics>;
};
const reads = new Map<string, Entry>();

// Market data only. Cards, provenance, audience and entry quotes must never be shared.
export function sharedRead(key: string, load: () => Promise<LiveTokenAnalytics>, scope?: ProviderScope) {
  return read(key, load, scope, true);
}

async function read(key: string, load: () => Promise<LiveTokenAnalytics>,
  scope: ProviderScope | undefined, promotable: boolean): Promise<LiveTokenAnalytics> {
  const now = Date.now();
  for (const [k, item] of reads) if (item.expires <= now) reads.delete(k);
  const hit = reads.get(key);
  if (hit) {
    try {
      return structuredClone(await hit.result);
    } catch (error) {
      if (!promotable || !hit.promotable || !scope ||
          !(error instanceof ReservationRefused) || !error.canPromote(scope)) throw error;
      // The failed leader evicted its entry before followers resumed. Elect
      // one eligible follower synchronously, sharing even a failed promotion.
      hit.promotion ??= read(key, load, scope, false);
      return structuredClone(await hit.promotion);
    }
  }
  if (reads.size >= 256) throw new Error("Scanny is busy. Please retry shortly.");
  const entry = { result: load(), expires: Infinity, promotable };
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
