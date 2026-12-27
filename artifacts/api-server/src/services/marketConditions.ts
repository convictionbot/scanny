/** Public, read-only market context. Never feeds caller scoring or execution. */
import type { ScannerEmbedPayload } from "./solanaScanner";
import { BOT_COLORS } from "./botPresentation";

const CHAINS = {
  solana: { label: "Solana", symbol: "SOL", priceId: "coingecko:solana", dex: "solana", llama: "Solana" },
} as const;
export type ConditionsChain = keyof typeof CHAINS;
export function conditionsChain(input?: string): ConditionsChain | null {
  const chain = (input ?? "solana").trim().toLowerCase();
  return chain === "sol" || chain === "solana" ? "solana" : null;
}

const DAY = 86_400;
const TTL_MS = 30 * 60_000;
const FAILURE_COOLDOWN_MS = 5 * 60_000;
const MAX_STALE_MS = 6 * 60 * 60_000;
const REQUEST_TIMEOUT_MS = 4_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_ROWS = 5_000;
const PRICE_FRESH_MS = 60 * 60_000;
type RecordValue = Record<string, unknown>;
type Source = "price" | "dex" | "tvl" | "stablecoins";
type Metric = { amount: number; sourceAt: number; previousDayPct: number | null; previousWeekPct: number | null; weekTotal?: number };
type Observation = { metric: Metric; fetchedAt: number };
type Slot = { observation?: Observation; nextAt: number; failed: boolean };
type ChainState = { slots: Record<Source, Slot>; pending?: Promise<void> };
type TransportState = { chains: Map<ConditionsChain, ChainState>; cooldowns: Map<string, number> };
let states = new WeakMap<typeof fetch, TransportState>();
const SOURCES: Source[] = ["price", "dex", "tvl", "stablecoins"];
const emptySlot = (): Slot => ({ nextAt: 0, failed: false });
const record = (value: unknown): RecordValue | null => value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : null;
const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
function seconds(value: unknown): number | null {
  const normalized = typeof value === "string" && /^\d{1,11}$/.test(value) ? Number(value) : value;
  return typeof normalized === "number" && Number.isSafeInteger(normalized) && normalized > 0 ? normalized : null;
}
const dayStart = (seconds: number) => Math.floor(seconds / DAY) * DAY;
function change(current: number | undefined, prior: number | undefined): number | null {
  if (current === undefined || prior === undefined || prior <= 0) return null;
  const result = (current / prior - 1) * 100;
  return Number.isFinite(result) ? result : null;
}

function dailyRows(data: unknown, source: Exclude<Source,"price">, now: number): Map<number, number> {
  const rows = source === "dex" ? record(data)?.totalDataChart : data;
  const result = new Map<number, number>();
  const duplicates = new Set<number>();
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) return result;
  const completedBefore = dayStart(now / 1000);
  for (const row of rows) {
    const object = record(row);
    const date = seconds(source === "dex" && Array.isArray(row) ? row[0] : object?.date);
    const amount = finite(source === "dex" && Array.isArray(row) ? row[1] : source === "tvl" ? object?.tvl : record(object?.totalCirculatingUSD)?.peggedUSD);
    if (date === null || date >= completedBefore || date % DAY !== 0 || amount === null) continue;
    // Conflicting/duplicate buckets are not silently double-counted or inferred.
    if (result.has(date) || duplicates.has(date)) { result.delete(date); duplicates.add(date); continue; }
    result.set(date, amount);
  }
  return result;
}
function dailyMetric(data: unknown, source: Exclude<Source,"price">, now: number): Metric | null {
  const rows = dailyRows(data, source, now);
  const latest = Math.max(...rows.keys());
  if (!Number.isFinite(latest)) return null;
  const amount = rows.get(latest)!;
  const previousDayPct = change(amount, rows.get(latest - DAY));
  if (source !== "dex") return { amount, sourceAt: latest * 1000, previousDayPct, previousWeekPct: change(amount, rows.get(latest - 7 * DAY)) };
  const sumDays = (last: number): number | undefined => {
    let sum = 0;
    for (let i = 0; i < 7; i++) {
      const value = rows.get(last - i * DAY);
      if (value === undefined) return undefined;
      sum += value;
    }
    return Number.isFinite(sum) ? sum : undefined;
  };
  const weekTotal = sumDays(latest);
  return { amount, sourceAt: latest * 1000, previousDayPct, previousWeekPct: change(weekTotal, sumDays(latest - 7 * DAY)), ...(weekTotal !== undefined ? { weekTotal } : {}) };
}
function priceMetric(data: unknown, chain: ConditionsChain, now: number): Metric | null {
  const coin = record(record(record(data)?.coins)?.[CHAINS[chain].priceId]);
  const price = finite(coin?.price);
  const timestamp = seconds(coin?.timestamp);
  if (price === null || price <= 0 || timestamp === null || timestamp * 1000 > now) return null;
  return { amount: price, sourceAt: timestamp * 1000, previousDayPct: null, previousWeekPct: null };
}
function urls(chain: ConditionsChain): Record<Source,string> {
  const { priceId, dex, llama } = CHAINS[chain];
  return {
    price: `https://coins.llama.fi/prices/current/${priceId}`,
    dex: `https://api.llama.fi/overview/dexs/${dex}?excludeTotalDataChart=false&excludeTotalDataChartBreakdown=true`,
    tvl: `https://api.llama.fi/v2/historicalChainTvl/${llama}`,
    stablecoins: `https://stablecoins.llama.fi/stablecoincharts/${llama}`,
  };
}
function retryAt(header: string | null, now: number): number {
  const value = header?.trim() ?? "";
  const parsed = /^\d+(?:\.\d+)?$/.test(value) ? now + Math.ceil(Number(value) * 1000) : Date.parse(value);
  return Number.isSafeInteger(parsed) && parsed >= now ? Math.max(parsed, now + FAILURE_COOLDOWN_MS) : now + FAILURE_COOLDOWN_MS;
}
async function boundedJson(response: Response): Promise<unknown> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_BODY_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw Error("response too large");
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error("missing response body");
  const decoder = new TextDecoder();
  let size = 0, body = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_BODY_BYTES) throw Error("response too large");
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body) as unknown;
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

async function refreshSlot(transport: TransportState, slot: Slot, source: Source, chain: ConditionsChain, fetcher: typeof fetch): Promise<void> {
  const now = Date.now();
  if (slot.nextAt > now) return;
  const url = urls(chain)[source];
  const origin = new URL(url).origin;
  const cooldown = transport.cooldowns.get(origin) ?? 0;
  if (cooldown > now) { slot.nextAt = cooldown; slot.failed = true; return; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetcher(url, { signal: controller.signal, redirect: "error", headers: { Accept: "application/json" } });
    if (response.status === 429) {
      const until = retryAt(response.headers.get("retry-after"), Date.now());
      transport.cooldowns.set(origin, Math.max(until, transport.cooldowns.get(origin) ?? 0));
    }
    if (!response.ok) throw Error("provider unavailable");
    const data = await boundedJson(response);
    const received = Date.now();
    const metric = source === "price" ? priceMetric(data, chain, received) : dailyMetric(data, source, received);
    if (!metric) throw Error("missing valid observation");
    // A successful HTTP request returning an older data revision must not erase
    // a more recent, already-received source observation.
    if (slot.observation && metric.sourceAt < slot.observation.metric.sourceAt) throw Error("older source observation");
    slot.observation = { metric, fetchedAt: received };
    slot.failed = false;
    slot.nextAt = received + TTL_MS;
  } catch {
    controller.abort();
    slot.failed = true;
    slot.nextAt = Math.max(Date.now() + FAILURE_COOLDOWN_MS, transport.cooldowns.get(origin) ?? 0);
  } finally { clearTimeout(timer); }
}

export type ConditionsRow = { metric: Metric; fetchedAt: number; stale: boolean } | null;
export interface ConditionsSnapshot { chain: ConditionsChain; viewedAt: number; rows: Record<Source,ConditionsRow> }
export async function getMarketConditions(chain: ConditionsChain, fetcher: typeof fetch,
  reserve: (load: () => Promise<void>) => Promise<void> = load => load()): Promise<ConditionsSnapshot> {
  // Validate at runtime too. No arbitrary chain URL, no unbounded chain state.
  if (conditionsChain(chain) !== chain) throw Error("Unsupported conditions chain");
  let transport = states.get(fetcher);
  if (!transport) { transport = { chains: new Map(), cooldowns: new Map() }; states.set(fetcher, transport); }
  let state = transport.chains.get(chain);
  if (!state) { state = { slots: { price: emptySlot(), dex: emptySlot(), tvl: emptySlot(), stablecoins: emptySlot() } }; transport.chains.set(chain, state); }
  const owner = state;
  if (!owner.pending && SOURCES.some(source => owner.slots[source].nextAt <= Date.now())) {
    owner.pending = reserve(async () => {
      await Promise.all(SOURCES.map(source => refreshSlot(transport!, owner.slots[source], source, chain, fetcher)));
    }).finally(() => { owner.pending = undefined; });
  }
  await owner.pending;
  const viewedAt = Date.now();
  const rows = Object.fromEntries(SOURCES.map(source => {
    const { observation, failed } = owner.slots[source];
    if (!observation || viewedAt - observation.fetchedAt >= MAX_STALE_MS) return [source, null];
    const older = source === "price" ? viewedAt - observation.metric.sourceAt > PRICE_FRESH_MS
      : observation.metric.sourceAt < (dayStart(viewedAt / 1000) - DAY) * 1000;
    return [source, { ...observation, stale: failed || older }];
  })) as Record<Source,ConditionsRow>;
  return { chain, viewedAt, rows };
}

function amount(value: number, price = false): string {
  if (price) return `$${value.toLocaleString("en-US", { maximumFractionDigits: value < 1 ? 6 : 2, minimumFractionDigits: 2 })}`;
  const [factor, suffix] = value >= 1e12 ? [1e12, "T"] : value >= 1e9 ? [1e9, "B"] : value >= 1e6 ? [1e6, "M"] : value >= 1e3 ? [1e3, "K"] : [1, ""];
  return `$${(value / Number(factor)).toLocaleString("en-US", { maximumFractionDigits: 2 })}${suffix}`;
}
const pct = (value: number | null) => value === null ? "unavailable" : `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0,10);
const time = (timestamp: number) => new Date(timestamp).toISOString().slice(0,16).replace("T", " ") + " UTC";
export function marketConditionsEmbed(snapshot: ConditionsSnapshot): ScannerEmbedPayload {
  const { chain, rows, viewedAt } = snapshot;
  const labels: Record<Source,string> = { price: `${CHAINS[chain].symbol} price`, dex: "DEX volume", tvl: "DeFi TVL", stablecoins: "USD-pegged stablecoin supply" };
  const fields = SOURCES.map(source => {
    const item = rows[source];
    if (!item) return { name: labels[source], value: "Unavailable", inline: false };
    const { metric, stale, fetchedAt } = item;
    const freshness = stale ? " · STALE" : "";
    const read = `Provider read ${time(fetchedAt)}${freshness}`;
    const lines = source === "price" ? [`**${amount(metric.amount,true)}** · quoted ${time(metric.sourceAt)}`, read]
      : [`**${amount(metric.amount)}** · ${source === "dex" ? "completed UTC day" : "dated UTC snapshot"} ${date(metric.sourceAt)}`,
          `vs previous day: ${pct(metric.previousDayPct)} · ${source === "dex" ? "7d total vs prior 7d" : "vs 7 days earlier"}: ${pct(metric.previousWeekPct)}`,
          ...(metric.weekTotal !== undefined ? [`7 completed days: ${amount(metric.weekTotal)}`] : []), read];
    return { name: labels[source], value: lines.join("\n"), inline: false };
  });
  const available = SOURCES.filter(source => rows[source] !== null).length;
  const stale = SOURCES.some(source => rows[source]?.stale);
  return {
    title: `${CHAINS[chain].label} market conditions`, url: `https://defillama.com/chain/${CHAINS[chain].llama}`, color: BOT_COLORS.help,
    description: `${available === 4 && !stale ? "Market snapshot" : available === 0 ? "Data unavailable" : "Partial / stale market snapshot"} · ${time(viewedAt)}\nData is cached on demand; daily metrics exclude the current UTC day.`,
    fields, footerText: "Source: DefiLlama (public data). Daily aggregates are not live trade signals.", timestamp: "",
  };
}
export function resetMarketConditionsForTests() { states = new WeakMap(); }
