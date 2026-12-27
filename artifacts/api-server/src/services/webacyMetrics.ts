import { createSecretKey, randomUUID, type KeyObject } from "node:crypto";
import { recordOperationSignal } from "./operationsHealth";

/** Optional display-only evidence, separate from the trading-lite risk inputs. */
export interface WebacyDisplayMetrics {
  webacyRisk: number | null;
  earlyBuyers: number | null;
  earlyHoldingPct: number | null;
  /** Number of early buyers still holding, not a percentage. */
  earlyRetention: number | null;
}

export interface WebacyMappedMetrics extends Partial<WebacyDisplayMetrics> {
  pumpCurvePct: number | null;
  holderCount: number | null;
  topHolderPercentages: number[];
  averageTopHolderAgeWeeks: number | null;
  snipers: { count: number | null; percentage: number | null };
  bundlers: {
    count: number | null;
    percentage: number | null;
    initialPercentage: number | null;
  };
  insiders: { count: number | null; percentage: number | null };
  freshWallets: {
    count: number | null;
    percentage: number | null;
    initialPercentage: number | null;
  };
  devPercentage: number | null;
  sniperConfidence: number | null;
  deployerAddress: string | null;
  devLaunched24Hours: number | null;
  buySellTaxes: {
    hasBuyTax: boolean | null;
    hasSellTax: boolean | null;
    hasTransferTax: boolean | null;
    buyTaxPct: number | null;
    sellTaxPct: number | null;
    transferTaxPct: number | null;
  };
  poolFees: {
    dex: string | null;
    tradeFeePct: number | null;
    creatorFeePct: number | null;
    totalFeePct: number | null;
  };
  totalEffectiveFeePct: number | null;
  sniperAddresses: WebacyMappedWallet[];
  bundlerAddresses: WebacyMappedWallet[];
}

export interface WebacyMappedWallet {
  address: string | null;
  initiallyAcquiredPct: number | null;
  currentHoldingPct: number | null;
}

export interface WebacyBuySellTaxes {
  has_buy_tax?: boolean;
  has_sell_tax?: boolean;
  has_transfer_tax?: boolean;
  buy_tax_percentage?: number;
  sell_tax_percentage?: number;
  transfer_tax_percentage?: number;
}

export interface WebacyPoolFees {
  pool_address?: string;
  dex?: string;
  pool_type?: string;
  trade_fee_percentage?: number;
  creator_fee_percentage?: number;
  total_fee_percentage?: number;
}

export interface WebacyTradingLiteWallet {
  address?: string;
  initiallyAcquiredPercentage?: number;
  initiallyAcquiredAmount?: number;
  currentHoldingPercentage?: number;
  currentHoldingAmount?: number;
}

export interface WebacyTradingLiteResponse {
  CA?: string;
  DA?: string;
  Top10Holders?: number;
  SniperPercentageOnLaunch?: number;
  SniperPercentageHolding?: number;
  SniperAddresses?: unknown[];
  SniperConfidence?: number | null;
  BundlerPercentageOnLaunch?: number;
  BundlerPercentageHolding?: number;
  BundlerAddresses?: WebacyTradingLiteWallet[];
  TotalHolders?: number;
  DevHoldingPercentage?: number;
  DevLaunched24Hours?: number;
  buy_sell_taxes?: WebacyBuySellTaxes;
  pool_fees?: WebacyPoolFees;
  total_effective_fee_percentage?: number;
  mintable?: boolean;
  freezable?: boolean;
  analysisTimestamp?: number;
}

export interface WebacyEvidence {
  /** Local provider request time, not the provider's underlying analysis timestamp. */
  tradingLite: number | null;
  holderAnalysis: number | null;
  tokenHistory: number | null;
}

export interface WebacyScanResult {
  evidence?: WebacyEvidence;
  metrics: WebacyMappedMetrics | null;
  top10HolderPct: number | null;
  mintable: boolean | null;
  freezable: boolean | null;
  deployerAddress: string | null;
  totalEffectiveFeePct: number | null;
  error: string | null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function mapWebacyTradingLiteToMetrics(
  data: WebacyTradingLiteResponse | null,
  details?: WebacyDisplayMetrics,
): WebacyScanResult {
  if (!data) {
    return {
      metrics: null,
      top10HolderPct: null,
      mintable: null,
      freezable: null,
      deployerAddress: null,
      totalEffectiveFeePct: null,
      error: "no data",
    };
  }

  const sniperAddresses = Array.isArray(data.SniperAddresses)
    ? data.SniperAddresses
    : [];
  const bundlerAddresses = Array.isArray(data.BundlerAddresses)
    ? data.BundlerAddresses
    : [];
  const top10HolderPct = finiteNumber(data.Top10Holders);
  const holderCount = finiteNumber(data.TotalHolders);
  const sniperPct = finiteNumber(data.SniperPercentageHolding);
  const bundlerPct = finiteNumber(data.BundlerPercentageHolding);
  const bundlerInitialPct = finiteNumber(data.BundlerPercentageOnLaunch);
  const sniperLaunchPct = finiteNumber(data.SniperPercentageOnLaunch);

  const deployerAddress =
    typeof data.DA === "string" && data.DA.trim() !== "" ? data.DA.trim() : null;
  const totalEffectiveFeePct = finiteNumber(data.total_effective_fee_percentage);
  const sniperConfidence = finiteNumber(data.SniperConfidence);
  const devLaunched24Hours = finiteNumber(data.DevLaunched24Hours);

  const taxes = data.buy_sell_taxes;
  const buySellTaxes = {
    hasBuyTax: typeof taxes?.has_buy_tax === "boolean" ? taxes.has_buy_tax : null,
    hasSellTax:
      typeof taxes?.has_sell_tax === "boolean" ? taxes.has_sell_tax : null,
    hasTransferTax:
      typeof taxes?.has_transfer_tax === "boolean"
        ? taxes.has_transfer_tax
        : null,
    buyTaxPct: finiteNumber(taxes?.buy_tax_percentage),
    sellTaxPct: finiteNumber(taxes?.sell_tax_percentage),
    transferTaxPct: finiteNumber(taxes?.transfer_tax_percentage),
  };

  const fees = data.pool_fees;
  const poolFees = {
    dex: typeof fees?.dex === "string" && fees.dex !== "" ? fees.dex : null,
    tradeFeePct: finiteNumber(fees?.trade_fee_percentage),
    creatorFeePct: finiteNumber(fees?.creator_fee_percentage),
    totalFeePct: finiteNumber(fees?.total_fee_percentage),
  };

  function mapWallets(wallets: WebacyTradingLiteWallet[]): WebacyMappedWallet[] {
    return wallets.map((wallet) => ({
      address:
        typeof wallet.address === "string" && wallet.address !== ""
          ? wallet.address
          : null,
      initiallyAcquiredPct: finiteNumber(wallet.initiallyAcquiredPercentage),
      currentHoldingPct: finiteNumber(wallet.currentHoldingPercentage),
    }));
  }
  const sniperWallets = mapWallets(
    sniperAddresses.filter(
      (entry): entry is WebacyTradingLiteWallet =>
        typeof entry === "object" && entry !== null,
    ),
  );
  const bundlerWallets = mapWallets(bundlerAddresses.filter(value => value && typeof value === "object"));

  const hasSignal =
    (details && Object.values(details).some(value => value !== null)) ||
    holderCount !== null ||
    top10HolderPct !== null ||
    sniperAddresses.length > 0 ||
    bundlerAddresses.length > 0 ||
    sniperPct !== null ||
    bundlerPct !== null ||
    finiteNumber(data.DevHoldingPercentage) !== null ||
    buySellTaxes.hasBuyTax !== null ||
    buySellTaxes.hasSellTax !== null ||
    buySellTaxes.hasTransferTax !== null ||
    buySellTaxes.buyTaxPct !== null ||
    buySellTaxes.sellTaxPct !== null ||
    buySellTaxes.transferTaxPct !== null ||
    poolFees.tradeFeePct !== null ||
    poolFees.totalFeePct !== null ||
    totalEffectiveFeePct !== null ||
    sniperConfidence !== null ||
    devLaunched24Hours !== null ||
    deployerAddress !== null;

  if (!hasSignal) {
    return {
      metrics: null,
      top10HolderPct,
      mintable:
        typeof data.mintable === "boolean" ? data.mintable : null,
      freezable:
        typeof data.freezable === "boolean" ? data.freezable : null,
      deployerAddress,
      totalEffectiveFeePct,
      error: null,
    };
  }

  return {
    metrics: {
      ...details,
      pumpCurvePct: null,
      holderCount,
      // trading-lite returns a single Top10 aggregate, not per-wallet %.
      topHolderPercentages: top10HolderPct !== null ? [top10HolderPct] : [],
      averageTopHolderAgeWeeks: null,
      snipers: {
        count: sniperAddresses.length > 0 ? sniperAddresses.length : null,
        percentage: sniperPct ?? sniperLaunchPct,
      },
      bundlers: {
        count: bundlerAddresses.length > 0 ? bundlerAddresses.length : null,
        percentage: bundlerPct,
        initialPercentage: bundlerInitialPct,
      },
      insiders: { count: null, percentage: null },
      freshWallets: {
        count: null,
        percentage: null,
        initialPercentage: null,
      },
      devPercentage: finiteNumber(data.DevHoldingPercentage),
      sniperConfidence,
      deployerAddress,
      devLaunched24Hours,
      buySellTaxes,
      poolFees,
      totalEffectiveFeePct,
      sniperAddresses: sniperWallets,
      bundlerAddresses: bundlerWallets,
    },
    top10HolderPct,
    mintable: typeof data.mintable === "boolean" ? data.mintable : null,
    freezable: typeof data.freezable === "boolean" ? data.freezable : null,
    deployerAddress,
    totalEffectiveFeePct,
    error: null,
  };
}

// Separate endpoint caches keep independent freshness and negative results. Keys
// include an opaque credential partition, chain and exact case-sensitive mint.
const LITE_TTL = 60_000;
const ENTRY_DETAILS_TTL = 300_000;
const DISPLAY_DETAILS_TTL = 30 * 60_000;
const MAX_SETTLED = 500;
const MAX_PENDING = 32;
const MAX_OPTIONAL_PENDING = 8;
const MAX_CREDENTIALS = 16;
const QUOTA_COOLDOWN = 60 * 60_000;
type Evidence<T> = { value: T; requestedAt: number | null };
type Cache<T> = WeakMap<typeof fetch, {
  settled: Map<string, { expiresAt: number; result: Evidence<T> }>;
  pending: Map<string, Promise<Evidence<T>>>;
}>;
let liteCache: Cache<WebacyScanResult> = new WeakMap();
let holderCache: Cache<Pick<WebacyDisplayMetrics, "earlyBuyers" | "earlyHoldingPct" | "earlyRetention">> = new WeakMap();
let historyCache: Cache<Pick<WebacyDisplayMetrics, "webacyRisk">> = new WeakMap();
let cooldowns = new WeakMap<typeof fetch, Map<string, { until: number; error: string }>>();

// Native key handles are used only to compare credentials in memory. Random
// IDs, independent of credential contents, partition cache and cooldown state.
// No plaintext registry key, export, password hash, log or persistence.
type CredentialSlot = { key: KeyObject; id: string };
let credentialSlots = new WeakMap<typeof fetch, CredentialSlot[]>();
function credentialPartition(fetchImpl: typeof fetch, apiKey: string): string | null {
  let slots = credentialSlots.get(fetchImpl);
  if (!slots) { slots = []; credentialSlots.set(fetchImpl, slots); }
  const candidate = createSecretKey(apiKey, "utf8");
  const existing = slots.find(slot => slot.key.equals(candidate));
  if (existing) return existing.id;
  // No eviction: changing credentials cannot erase a live quota cooldown or
  // allow an earlier partition's pending work to cross into another key.
  if (slots.length >= MAX_CREDENTIALS) return null;
  const id = randomUUID();
  slots.push({ key: candidate, id });
  return id;
}

function providerCooldown(fetchImpl: typeof fetch, credential: string) {
  const records = cooldowns.get(fetchImpl);
  const entry = records?.get(credential);
  if (!entry) return null;
  if (entry.until > Date.now()) return entry.error;
  records?.delete(credential);
  return null;
}

function setCooldown(fetchImpl: typeof fetch, credential: string, response: Response) {
  if (![402, 429].includes(response.status)) return;
  const now = Date.now();
  const retry = response.headers.get("Retry-After")?.trim() || "";
  const parsed = /^\d+(?:\.\d+)?$/.test(retry)
    ? now + Math.ceil(Number(retry) * 1000) : Date.parse(retry);
  // A zero Retry-After is valid. An exhausted account without an explicit
  // retry time needs a much longer pause than a burst-rate limit.
  const defaultDelay = response.status === 402 ? QUOTA_COOLDOWN : LITE_TTL;
  const until = Number.isSafeInteger(parsed) && parsed >= now
    ? parsed : now + defaultDelay;
  let records = cooldowns.get(fetchImpl);
  if (!records) { records = new Map(); cooldowns.set(fetchImpl, records); }
  for (const [key, entry] of records) if (entry.until <= now) records.delete(key);
  if ((records.get(credential)?.until ?? 0) >= until) return;
  // Credential admission already bounds this map to MAX_CREDENTIALS slots.
  records.set(credential, { until, error: `HTTP ${response.status} (Webacy cooling down)` });
}

function cached<T>(cache: Cache<T>, fetchImpl: typeof fetch, key: string, ttlMs: number,
  unavailable: (error: string) => T, load: () => Promise<T>, usable: (value: T) => boolean, maxAgeMs = ttlMs, maxPending = MAX_PENDING): Promise<Evidence<T>> {
  let entries = cache.get(fetchImpl);
  if (!entries) {
    entries = { settled: new Map(), pending: new Map() };
    cache.set(fetchImpl, entries);
  }
  const now = Date.now();
  const existing = entries.settled.get(key);
  if (existing && existing.expiresAt > now &&
    (existing.result.requestedAt === null || now - existing.result.requestedAt < maxAgeMs)) {
    entries.settled.delete(key);
    entries.settled.set(key, existing);
    return Promise.resolve(existing.result);
  }
  entries.settled.delete(key);
  const pending = entries.pending.get(key);
  if (pending) return pending;
  if (entries.pending.size >= maxPending) {
    return Promise.resolve({ value: unavailable("Webacy request capacity exhausted"), requestedAt: null });
  }
  const owner = entries;
  const result = (async () => {
    let value: T;
    try { value = await load(); }
    catch { value = unavailable("invalid provider response"); }
    const good = usable(value);
    const evidence = { value, requestedAt: good ? now : null };
    // Positive TTL starts at dispatch; no late completion extends evidence age.
    const expiresAt = good ? now + ttlMs : Date.now() + (ttlMs === LITE_TTL ? LITE_TTL : ENTRY_DETAILS_TTL);
    if (expiresAt > Date.now()) {
      owner.settled.set(key, { expiresAt, result: evidence });
      if (owner.settled.size > MAX_SETTLED) owner.settled.delete(owner.settled.keys().next().value!);
      return evidence;
    }
    return { value: unavailable("Webacy evidence expired"), requestedAt: null };
  })().finally(() => owner.pending.delete(key));
  owner.pending.set(key, result);
  return result;
}

async function fetchWebacyJson<T>(
  url: string,
  apiKey: string,
  credential: string,
  fetchImpl: typeof fetch,
  optional = false,
): Promise<{ data: T | null; error: string | null }> {
  const blocked = providerCooldown(fetchImpl, credential);
  if (blocked) {
    if (!optional) recordOperationSignal("webacy", false, "Provider cooling down.");
    return { data: null, error: blocked };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), optional ? 2_500 : 12_000);
  try {
    const response = await fetchImpl(url, {
      redirect: "error",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "ScannyMemecoinScanner/1.0",
        "x-api-key": apiKey,
      },
    });
    if (!response.ok) {
      setCooldown(fetchImpl, credential, response);
      if (!optional) recordOperationSignal("webacy", false, "Provider request failed.");
      return { data: null, error: `HTTP ${response.status}` };
    }
    try {
      const data = (await response.json()) as T;
      if (!optional) recordOperationSignal("webacy", true);
      return { data, error: null };
    } catch {
      if (!optional) recordOperationSignal("webacy", false, "Provider returned invalid data.");
      return { data: null, error: "invalid JSON response" };
    }
  } catch (error) {
    if (!optional) recordOperationSignal("webacy", false, "Provider request failed.");
    return {
      data: null,
      error:
        error instanceof Error && error.name === "AbortError"
          ? "request timed out"
          : "network error",
    };
  } finally {
    clearTimeout(timer);
  }
}

interface HolderAnalysis {
  token_address?: string;
  data_availability?: string;
  first_buyers_analysis?: {
    unique_buyers_count?: number;
    buyers_still_holding_count?: number;
    current_holding_percentage?: number;
  };
}

interface TokenHistory {
  metadata?: { chain?: string; contract_address?: string };
  risk?: { overallRisk?: number; analyzed?: boolean };
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function percentage(value: unknown): number | null {
  const n = finiteNumber(value);
  return n !== null && n >= 0 && n <= 100 ? n : null;
}

const missingHolders = () => ({ earlyBuyers: null, earlyHoldingPct: null, earlyRetention: null });
const missingHistory = () => ({ webacyRisk: null });
const unavailableLite = (error: string) => ({ ...mapWebacyTradingLiteToMetrics(null), error });
function usableLite(result: WebacyScanResult) {
  return !result.error && (result.metrics !== null || result.mintable !== null || result.freezable !== null);
}
function usableDetails(result: object) { return Object.values(result).some(value => value !== null); }

async function fetchHolders(mint: string, apiKey: string, credential: string, fetchImpl: typeof fetch) {
  const { data: holders } = await fetchWebacyJson<HolderAnalysis>(
    `https://api.webacy.com/holder-analysis/${encodeURIComponent(mint)}?chain=sol`, apiKey, credential, fetchImpl, true);
  const first = holders && !holders.data_availability &&
    (holders.token_address === undefined || holders.token_address === mint) ? holders.first_buyers_analysis : null;
  const buyers = count(first?.unique_buyers_count);
  const remaining = count(first?.buyers_still_holding_count);
  return { earlyBuyers: buyers, earlyHoldingPct: percentage(first?.current_holding_percentage),
    earlyRetention: buyers !== null && remaining !== null && remaining > buyers ? null : remaining };
}

async function fetchHistory(mint: string, apiKey: string, credential: string, fetchImpl: typeof fetch, date: string) {
  const { data: history } = await fetchWebacyJson<TokenHistory>(
    `https://api.webacy.com/tokens/${encodeURIComponent(mint)}?chain=sol&metrics-date=${date}`, apiKey, credential, fetchImpl, true);
  const metadata = history?.metadata;
  const risk = history?.risk;
  const metadataValid = metadata === undefined ||
    (metadata !== null && typeof metadata === "object" && !Array.isArray(metadata));
  const validToken = metadataValid && (metadata?.contract_address === undefined || metadata.contract_address === mint) &&
    (metadata?.chain === undefined || (typeof metadata.chain === "string" && /^(sol|solana)$/i.test(metadata.chain)));
  return { webacyRisk: validToken && risk?.analyzed !== false ? percentage(risk?.overallRisk) : null };
}

export async function fetchWebacyScanMetrics(
  mint: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  includeDetails = false,
  freshEntry = false,
): Promise<WebacyScanResult> {
  if (!apiKey.trim()) return unavailableLite("API key not configured");
  const credential = credentialPartition(fetchImpl, apiKey);
  if (credential === null) return unavailableLite("Webacy credential partition capacity exhausted");
  const key = `${credential}:sol:${mint}`;
  const base = await cached(liteCache, fetchImpl, key, LITE_TTL, unavailableLite, async () => {
    const url = `https://api.webacy.com/trading-lite/${encodeURIComponent(mint)}?chain=sol`;
    const { data, error } = await fetchWebacyJson<WebacyTradingLiteResponse>(url, apiKey, credential, fetchImpl);
    if (error) return unavailableLite(error);
    if (!data || typeof data !== "object" || Array.isArray(data) || (data.CA !== undefined && data.CA !== mint)) {
      return unavailableLite("invalid or mismatched provider response");
    }
    const mapped = mapWebacyTradingLiteToMetrics(data);
    return usableLite(mapped) ? mapped : unavailableLite("no usable risk evidence");
  }, usableLite);
  const evidence: WebacyEvidence = { tradingLite: base.requestedAt, holderAnalysis: null, tokenHistory: null };
  if (!includeDetails) return expireWebacyResult({ ...base.value, evidence }, freshEntry);

  // Primary 402/429 opens the shared provider circuit before any optional
  // requests are launched, avoiding two extra requests on a depleted account.
  const utcDate = new Date().toISOString().slice(0, 10).split("-").reverse().join("-");
  const maxDetailsAge = freshEntry ? ENTRY_DETAILS_TTL : DISPLAY_DETAILS_TTL;
  const [holders, history] = await Promise.all([
    cached<Pick<WebacyDisplayMetrics, "earlyBuyers" | "earlyHoldingPct" | "earlyRetention">>(holderCache, fetchImpl, key, DISPLAY_DETAILS_TTL, missingHolders,
      () => fetchHolders(mint, apiKey, credential, fetchImpl), usableDetails, maxDetailsAge, MAX_OPTIONAL_PENDING),
    cached<Pick<WebacyDisplayMetrics, "webacyRisk">>(historyCache, fetchImpl, key + ":" + utcDate, DISPLAY_DETAILS_TTL, missingHistory,
      () => fetchHistory(mint, apiKey, credential, fetchImpl, utcDate), usableDetails, maxDetailsAge, MAX_OPTIONAL_PENDING),
  ]);
  evidence.holderAnalysis = holders.requestedAt;
  evidence.tokenHistory = history.requestedAt;
  const details = { ...holders.value, ...history.value };
  const metrics = base.value.metrics
    ? { ...base.value.metrics, ...details }
    : mapWebacyTradingLiteToMetrics({}, details).metrics;
  return expireWebacyResult({ ...base.value, metrics, evidence }, freshEntry);
}

/** True if an actual observation no longer qualifies at this consumption boundary. */
export function webacyExpiry(evidence: WebacyEvidence | undefined, freshEntry: boolean, now = Date.now()) {
  const expired = (at: number | null | undefined, age: number) => at != null &&
    (!Number.isSafeInteger(at) || at > now || now - at >= age);
  const maxDetailsAge = freshEntry ? ENTRY_DETAILS_TTL : DISPLAY_DETAILS_TTL;
  return { lite: expired(evidence?.tradingLite, LITE_TTL),
    holders: expired(evidence?.holderAnalysis, maxDetailsAge), history: expired(evidence?.tokenHistory, maxDetailsAge) };
}

/** Strip only expired evidence, preserving another endpoint's valid observation. */
export function expireWebacyResult(result: WebacyScanResult, freshEntry: boolean, now = Date.now()): WebacyScanResult {
  const { lite, holders, history } = webacyExpiry(result.evidence, freshEntry, now);
  if (!result.evidence) return result;
  const evidence = { ...result.evidence };
  const base = lite ? unavailableLite("Webacy evidence expired") : result;
  if (lite) evidence.tradingLite = null;
  if (holders) evidence.holderAnalysis = null;
  if (history) evidence.tokenHistory = null;
  if (Object.values(evidence).every(at => at === null)) {
    // No successful endpoint remains. Do not keep an all-null mapped object
    // that would falsely mark Webacy as a data source for this scan.
    return { ...unavailableLite(base.error ?? "Webacy evidence expired"), evidence };
  }
  if (!lite && !holders && !history) return result;
  const details: WebacyDisplayMetrics = {
    webacyRisk: history ? null : result.metrics?.webacyRisk ?? null,
    earlyBuyers: holders ? null : result.metrics?.earlyBuyers ?? null,
    earlyHoldingPct: holders ? null : result.metrics?.earlyHoldingPct ?? null,
    earlyRetention: holders ? null : result.metrics?.earlyRetention ?? null,
  };
  const metrics = evidence.tradingLite === null ? mapWebacyTradingLiteToMetrics({}, details).metrics
    : base.metrics ? { ...base.metrics, ...details } : null;
  return { ...base, metrics, evidence };
}

export function resetWebacyCacheForTests(): void {
  liteCache = new WeakMap();
  holderCache = new WeakMap();
  historyCache = new WeakMap();
  cooldowns = new WeakMap();
  credentialSlots = new WeakMap();
}
