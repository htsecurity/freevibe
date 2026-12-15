import type { Provider } from "../catalog/schema.js";
import { analyzeMarket, blendedPrice, type CapabilitySource, type ModelSignals } from "../models/capability.js";
import { toolsOnlyParams, type MarketIndex, type MarketModel } from "../models/market.js";
import { loadMarket } from "../models/market-source.js";
import type { TargetContext } from "../gateway/targets.js";
import type { FetchLike } from "../gateway/upstream.js";
import { knownModelPrice, modelCostProfile, notFreeOnGateway, registerLiveModelPrice, type ModelCostProfile } from "../agent/orchestrator/pricing.js";
import type { OllamaModelInfo } from "../agent/gateway/ollama-native.js";
import { parseModelList, type ModelEntry } from "./model-list.js";
import { localApi } from "./local-api.js";
import { fetchModelList } from "./probe.js";
import { hasKey, readyAccess, readyProviders } from "./readiness.js";

export interface LiveModelInfo {
  /** Advertised by this exact model, never inferred from its name or price. */
  readonly vision?:true;
  readonly ref: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly modelId: string;
  readonly displayName: string;
  readonly inputPer1M: number;
  readonly outputPer1M: number;
  readonly isFree: boolean;
  /** Set when no list publishes this model's price and the shown price is an estimate. */
  readonly priceGuessed?: true;
  /** Set when not even a paid family or the price table knows it: the price is unknown, not paid (R3-REG). */
  readonly priceUnknown?: true;
  readonly contextLength?: number;
  readonly supportsTools: boolean;
  readonly isChinese: boolean;
  readonly quality: number;
  readonly speed: number;
  readonly keyState: "key" | "keyless" | "local";
  /** Model maker (`anthropic`, `z-ai`, …), from the market match or the id. */
  readonly vendor: string;
  /** The OpenRouter market record this model was matched to, when any. */
  readonly marketId?: string;
  readonly createdMs?: number;
  /** General capability on the Artificial Analysis intelligence scale (see models/capability.ts). */
  readonly general: number;
  readonly coding: number;
  readonly confidence: number;
  readonly capabilitySource: CapabilitySource;
  readonly isNew: boolean;
  readonly expiresSoon: boolean;
  readonly superseded: boolean;
  /** False for aliases, routers with variable prices, batch/TEE variants, expiring or superseded models. */
  readonly eligible: boolean;
  /** Why `eligible` is false, when it is (refusals name it); absent on an eligible model. */
  readonly ineligible?: IneligibleReason;
  readonly reasoning: boolean;
  readonly paramsB?: number;
  readonly programmingRank?: number;
  readonly cacheReadPer1M?: number;
}

/**
 * Why a listed model is not eligible: `route` (a router or alias that picks another model per request, or
 * a variable price), `price-guessed` (no list publishes its price), `variant` (a batch or TEE variant),
 * `expires-soon`, `superseded` (a newer version replaces it), `no-text` (it returns tool calls only and never
 * answers in text, so an agent turn on it never ends: ScaleDown Toolcall).
 */
export type IneligibleReason = "route" | "price-guessed" | "variant" | "expires-soon" | "superseded" | "no-text";

/** Vendor slug a provider's own ids belong to, when the ids do not say it. */
const PROVIDER_VENDOR: Readonly<Record<string, string>> = {
  gemini: "google",
  anthropic: "anthropic",
  openai: "openai",
  deepseek: "deepseek",
  xai: "x-ai",
  mistral: "mistralai",
  zai: "z-ai",
  cohere: "cohere",
};

const CACHE_TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 6_500;

interface CacheEntry {
  readonly fingerprint: string;
  readonly fetchedAt: number;
  readonly models: readonly LiveModelInfo[];
}

let cache: CacheEntry | undefined;

/** Vendor (organisation) names of Chinese labs, matched against the model ref; used only to exclude on request. */
const CHINESE_PATTERNS = /(?:deepseek|qwen|alibaba|moonshot|kimi|z-ai|zai-org|zai|thudm|glm-|minimax|stepfun|baidu|ernie|yi-|01-ai|bytedance|doubao|seed-coder|tencent|hunyuan|xiaomi|mimo|inclusionai|meituan|longcat|kwaipilot|internlm|baichuan|iflytek|sensetime)/i;

export function isChineseModelRef(ref: string): boolean {
  return CHINESE_PATTERNS.test(ref);
}

/** Filters out image/audio/embedding/moderation/rerank endpoints that cannot chat or code. */
function isChatCodeCandidate(id: string): boolean {
  const lower = id.toLowerCase();
  if (/(?:embed|embedding|whisper|tts|dall-e|imagen|lyria|sora|veo|flux|stable-diffusion|midjourney|moderation|rerank|bge-|e5-|transcribe|audio-preview|realtime-preview)/i.test(lower)) {
    return false;
  }
  // OpenRouter's ":batch" is the asynchronous Batch API (50 % cheaper, hours of latency): it cannot
  // answer a live agent turn, so it is never offered as a model.
  if (lower.endsWith(":batch") || lower.includes(":batch-")) return false;
  return true;
}

function parsePerMillion(raw: string | number | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const n = typeof raw === "number" ? raw : Number(raw.trim());
  if (!Number.isFinite(n) || n < 0) return undefined;
  // OpenRouter & standard gateways publish USD per single token (e.g. 0.00000027 -> $0.27/1M).
  // Values > 0.05 are already per-1M; normal token prices are << 0.01.
  const per1M = n > 0.05 ? n : n * 1_000_000;
  return Number(per1M.toFixed(4));
}

/** 1..5 stars from the capability score (65 ≈ today's best). */
function qualityStars(general: number): number {
  return Number((1 + (4 * Math.min(Math.max(general, 0), 65)) / 65).toFixed(1));
}

/** 1..5 speed guess: large free models are slow, cheap models are small and quick. */
function speedGuess(isFree: boolean, blended: number, paramsB: number | undefined): number {
  if (paramsB !== undefined) return paramsB >= 200 ? 2.5 : paramsB >= 60 ? 3.5 : 5;
  if (isFree) return 3.5;
  if (blended <= 1) return 5;
  if (blended <= 4) return 4;
  return 3;
}

/** ScaleDown Toolcall by id, whatever its listing says: it only ever returns the tool call it is given. */
const TOOL_CALL_ONLY_ID = /^scaledown\/toolcall(?::[a-z0-9-]+)?$/i;

/**
 * A model that never answers in text: its listing (or the market's) names tool parameters only
 * (toolsOnlyParams), or it is ScaleDown Toolcall. An agent turn on it would never end with an answer.
 */
function noTextModel(entry: ModelEntry, market: MarketModel | undefined): boolean {
  return TOOL_CALL_ONLY_ID.test(entry.id) || toolsOnlyParams(entry.supported_parameters) || market?.toolsOnly === true;
}

/** Routers pick another model per request (`openrouter/auto`, `openrouter/free`, `kilo-auto/free`). */
export function isRouterId(id: string): boolean {
  return /^[^/]+\/(?:auto(?:-[a-z0-9-]+)?|free)$/i.test(id.replace(/:[a-z0-9-]+$/i, ""));
}

const NEUTRAL_SIGNALS: ModelSignals = {
  capability: { general: 8, coding: 8, confidence: 0.25, source: "none" },
  flags: { isNew: false, expiresSoon: false, superseded: false },
};

interface Enrichment {
  readonly market?: MarketModel;
  readonly signals: ModelSignals;
}

interface EligibilityFacts {
  readonly routerOrAlias: boolean;
  readonly noText: boolean;
  readonly priceGuessed: boolean;
  readonly variant: string | undefined;
  readonly expiresSoon: boolean;
  readonly superseded: boolean;
}

/** The first reason a model is kept out of plans and races, or undefined when it is eligible. */
function ineligibleReason(facts: EligibilityFacts): IneligibleReason | undefined {
  if (facts.routerOrAlias) return "route";
  if (facts.noText) return "no-text";
  if (facts.priceGuessed) return "price-guessed";
  if (facts.variant === "tee" || facts.variant === "batch") return "variant";
  if (facts.expiresSoon) return "expires-soon";
  if (facts.superseded) return "superseded";
  return undefined;
}

function entryToLiveModel(provider: Provider, entry: ModelEntry, keyState: "key" | "keyless" | "local", enrich: Enrichment = { signals: NEUTRAL_SIGNALS }): LiveModelInfo {
  const ref = `${provider.id}/${entry.id}`;
  const market = enrich.market;
  const parsedIn = parsePerMillion(entry.pricing?.prompt);
  const parsedOut = parsePerMillion(entry.pricing?.completion);
  const providerIsFree = provider.tier === "free" || provider.tier === "local";
  const fallback = modelCostProfile(ref);
  const tableKnows = knownModelPrice(ref) !== undefined;

  const isExplicitFree = entry.id.endsWith(":free") || entry.id.endsWith("/free") || provider.tier === "local"
    || (parsedIn !== undefined && parsedOut !== undefined && parsedIn === 0 && parsedOut === 0);
  // A direct paid provider rarely prices its own list: the market's list price is the same price.
  const marketPrice = !providerIsFree ? market?.price : undefined;
  const inputPer1M = isExplicitFree ? 0 : (parsedIn ?? marketPrice?.inputPer1M ?? fallback.inputPer1M);
  const outputPer1M = isExplicitFree ? 0 : (parsedOut ?? marketPrice?.outputPer1M ?? fallback.outputPer1M);
  // A priceless entry on a free-tier provider is free, unless it is on a gateway that lists paid models
  // next to its free ones (Kilo, Requesty) and is not known to be free there (its id or the bundled list).
  const isFree = (inputPer1M <= 0 && outputPer1M <= 0) || (providerIsFree && parsedIn === undefined && parsedOut === undefined && !notFreeOnGateway(ref));
  // Neither the provider nor the market lists a price: the number above is a family guess.
  const priceGuessed = !isFree && (parsedIn === undefined || parsedOut === undefined) && marketPrice === undefined;
  // Priceless and unknown to the table: the estimate below is no reason to call it paid (R3-REG).
  const priceUnknown = !isFree && parsedIn === undefined && parsedOut === undefined && marketPrice === undefined && !tableKnows;
  const cacheRead = !isFree ? (parsePerMillion((entry.pricing as { input_cache_read?: string | number } | undefined)?.input_cache_read) ?? marketPrice?.cacheReadPer1M) : undefined;

  const { capability, flags } = enrich.signals;
  const paramsB = enrich.signals.paramsB;
  const variablePrice = market !== undefined && market.price === undefined && !isFree;
  const variant = market?.variant;
  const profile: ModelCostProfile = {
    inputPer1M: isFree ? 0 : inputPer1M,
    outputPer1M: isFree ? 0 : outputPer1M,
    isFree,
    quality: qualityStars(capability.general),
    speed: speedGuess(isFree, (inputPer1M * 3 + outputPer1M) / 4, paramsB),
    supportsEffort: (market?.reasoningEfforts.length ?? 0) > 0 || fallback.supportsEffort,
    ...(cacheRead !== undefined ? { cacheReadPer1M: cacheRead } : {}),
    ...(priceUnknown ? { estimated: true as const } : {}),
    // The table's long-prompt tier (Claude Haiku 5.5) holds while the live base price is the table's.
    ...(fallback.longPrompt !== undefined && inputPer1M === fallback.inputPer1M && outputPer1M === fallback.outputPer1M ? { longPrompt: fallback.longPrompt } : {}),
  };
  registerLiveModelPrice(ref, profile);

  const catalogMatch = provider.models.find((m) => m.id === entry.id);
  const supportsTools = entry.supported_parameters
    ? entry.supported_parameters.includes("tools")
    : market
      ? market.tools
      : catalogMatch
        ? catalogMatch.tags.includes("tools")
        : true;

  const architecture=entry.architecture;
  const inputs=architecture&&typeof architecture==="object"&&"input_modalities" in architecture?architecture.input_modalities:entry.input_modalities;
  const images=Array.isArray(inputs)?inputs.includes("image"):catalogMatch?.tags.includes("vision");
  const rawName = entry.name?.trim();
  const cleanName = rawName ? rawName.replace(/^[^:]+:\s+/, "") : (market?.name ?? catalogMatch?.label ?? entry.id.replace(/:free$/i, "").split("/").at(-1) ?? entry.id);
  const vendor = market?.vendor ?? (entry.id.includes("/") ? (entry.id.split("/")[0] ?? provider.id) : (PROVIDER_VENDOR[provider.id] ?? provider.id));
  const routerOrAlias = entry.id.startsWith("~") || variablePrice || isRouterId(entry.id);
  // A plan must never rest on a guessed price: such models stay pickable by hand in /modelo only.
  const ineligible = ineligibleReason({ routerOrAlias, noText: noTextModel(entry, market), priceGuessed, variant, expiresSoon: flags.expiresSoon, superseded: flags.superseded });
  const eligible = ineligible === undefined;
  const contextLength = entry.context_length ?? market?.contextLength ?? catalogMatch?.context;

  return {
    ref,
    providerId: provider.id,
    providerName: provider.name,
    modelId: entry.id,
    displayName: cleanName,
    ...(images&&!routerOrAlias?{vision:true as const}:{}),
    inputPer1M: profile.inputPer1M,
    outputPer1M: profile.outputPer1M,
    isFree,
    ...(priceGuessed ? { priceGuessed: true as const } : {}),
    ...(priceUnknown ? { priceUnknown: true as const } : {}),
    ...(contextLength ? { contextLength } : {}),
    supportsTools,
    isChinese: isChineseModelRef(ref),
    quality: profile.quality,
    speed: profile.speed,
    keyState,
    vendor,
    ...(market ? { marketId: market.id } : {}),
    ...(market?.createdMs !== undefined ? { createdMs: market.createdMs } : {}),
    general: capability.general,
    coding: capability.coding,
    confidence: capability.confidence,
    capabilitySource: capability.source,
    isNew: flags.isNew,
    expiresSoon: flags.expiresSoon,
    superseded: flags.superseded,
    eligible,
    ...(ineligible !== undefined ? { ineligible } : {}),
    reasoning: (market?.reasoningEfforts.length ?? 0) > 0,
    ...(paramsB !== undefined ? { paramsB } : {}),
    ...(market?.programmingRank !== undefined ? { programmingRank: market.programmingRank } : {}),
    ...(cacheRead !== undefined ? { cacheReadPer1M: cacheRead } : {}),
  };
}

function catalogFallbackModels(
  provider: Provider,
  keyState: "key" | "keyless" | "local",
  enrichFor: (provider: Provider, modelId: string) => Enrichment,
  ctx: Pick<TargetContext, "config">,
  localInfo?: OllamaModelInfo,
): LiveModelInfo[] {
  if (provider.kind === "local") {
    // config.localModel is an Ollama model: a custom OpenAI-compatible server never shows it under its own name.
    const localModel = ctx.config.localModel;
    if (!localModel || localApi(provider, ctx) !== "ollama") return [];
    const ref = `${provider.id}/${localModel}`;
    const local = entryToLiveModel(provider, { id: localModel, name: localModel }, "local", enrichFor(provider, localModel));
    const withTools = { ...local, supportsTools: localInfo?.capabilities.includes("tools") === true, keyState: "local" as const };
    registerLiveModelPrice(ref, { inputPer1M: 0, outputPer1M: 0, isFree: true, quality: withTools.quality, speed: withTools.speed, supportsEffort: false });
    return [withTools];
  }
  return provider.models.map((m) => entryToLiveModel(provider, { id: m.id, name: m.label, context_length: m.context }, keyState, enrichFor(provider, m.id)));
}

function runtimeFingerprint(ctx: TargetContext): string {
  const ready = readyProviders(ctx);
  return ready.map((p) => `${p.id}:${hasKey(p, ctx) ? "k" : "n"}:${ctx.config.localModel ?? ""}`).join("|");
}

export function clearLiveCatalogCache(): void {
  cache = undefined;
  lastMarket = undefined;
}

let lastMarket: MarketIndex | undefined;
/** `provider\0model` → the Models API `capabilities` of direct Anthropic models, from the last discovery (R4-3). */
let lastCapabilities: ReadonlyMap<string, unknown> = new Map();

/** The Models API `capabilities` the last discovery listed for a direct Anthropic model; undefined when none. */
export function lastModelCapabilities(providerId: string, model: string): unknown {
  return lastCapabilities.get(`${providerId}\0${model}`);
}

/** Keeps the `capabilities` of the Anthropic-protocol listings (the gateway shapes requests with them). */
function anthropicCapabilities(listings: readonly ProviderListing[]): ReadonlyMap<string, unknown> {
  return new Map(listings.flatMap(({ provider, entries }) =>
    provider.protocol !== "anthropic" ? [] : (entries ?? []).flatMap((entry): [string, unknown][] => (entry.capabilities === undefined ? [] : [[`${provider.id}\0${entry.id}`, entry.capabilities]]))));
}

/** The market index used by the last discovery (for "data as of" labels). */
export function lastMarketIndex(): MarketIndex | undefined {
  return lastMarket;
}

export interface DiscoverOptions {
  readonly localInfo?: OllamaModelInfo;
  readonly fetchImpl?: FetchLike;
  readonly forceRefresh?: boolean;
  /** `~/.freevibe/cache` in the app; tests leave it out so nothing touches the disk. */
  readonly marketCacheDir?: string;
  readonly now?: number;
}

interface ProviderListing {
  readonly provider: Provider;
  readonly keyState: "key" | "keyless" | "local";
  readonly entries?: readonly ModelEntry[];
}

async function listProvider(provider: Provider, ctx: TargetContext, options: DiscoverOptions): Promise<ProviderListing> {
  const keyState: "key" | "keyless" | "local" = provider.kind === "local"
    ? "local"
    : hasKey(provider, ctx) ? "key" : "keyless";
  if (provider.kind === "local") return { provider, keyState };
  const access = readyAccess(provider, ctx);
  if (!access) return { provider, keyState };
  const res = await fetchModelList(provider, access, {
    timeoutMs: FETCH_TIMEOUT_MS,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  if (!res.ok || !res.entries || res.entries.length === 0) return { provider, keyState };
  // Google's OpenAI-compatible list prefixes ids with `models/`; chat requests use the bare id.
  const entries = res.entries.map((entry) => (entry.id.startsWith("models/") ? { ...entry, id: entry.id.slice("models/".length) } : entry));
  return { provider, keyState, entries };
}

/**
 * Fetches ALL live models (free AND paid, with real-time prices when published) across every
 * connected provider, and ranks each one with the public market data (release date, benchmarks,
 * deprecation) so pickers and planners always see the current generation of models.
 */
export async function discoverAllReadyModels(ctx: TargetContext, options: DiscoverOptions = {}): Promise<readonly LiveModelInfo[]> {
  const fp = runtimeFingerprint(ctx);
  const now = options.now ?? Date.now();
  if (!options.forceRefresh && cache && cache.fingerprint === fp && now - cache.fetchedAt < CACHE_TTL_MS) {
    return cache.models;
  }

  const listings = await Promise.all(readyProviders(ctx).map((provider) => listProvider(provider, ctx, options)));
  lastCapabilities = anthropicCapabilities(listings);
  const keyedOpenRouter = listings.find((l) => l.provider.id === "openrouter" && l.keyState === "key" && l.entries);
  const market = await loadMarket({
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.marketCacheDir ? { cacheDir: options.marketCacheDir } : {}),
    ...(keyedOpenRouter?.entries ? { listBody: { data: keyedOpenRouter.entries } } : {}),
    now,
    ...(options.forceRefresh ? { forceRefresh: true } : {}),
  });
  lastMarket = market;
  const signals = market ? analyzeMarket(market.models, { now }) : new Map<string, ModelSignals>();
  const enrichFor = (provider: Provider, modelId: string): Enrichment => {
    const matched = market?.match(modelId, PROVIDER_VENDOR[provider.id]);
    const found = matched ? signals.get(matched.id) : undefined;
    return matched && found ? { market: matched, signals: found } : { signals: NEUTRAL_SIGNALS };
  };

  // OpenRouter's keyed /models can stall for minutes while its public list (the market data: the same models and
  // prices) answers at once; a keyed OpenRouter whose own list failed uses that one instead of the free-only catalog.
  const publicOpenRouter = market !== undefined && market.source !== "keyed-list" ? parseModelList(market.listBody) : undefined;
  const perProvider = listings.map(({ provider, keyState, entries: listed }): LiveModelInfo[] => {
    const entries = listed ?? (provider.id === "openrouter" && keyState === "key" ? publicOpenRouter : undefined);
    // Only the anonymous Kilo gateway is a shared keyless pool with no access to paid models.
    const keylessAnonymous = keyState === "keyless" && provider.id === "kilo";
    const fallback = catalogFallbackModels(provider, keyState, enrichFor, ctx, options.localInfo);
    if (!entries) return fallback;
    const live: LiveModelInfo[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!isChatCodeCandidate(entry.id)) continue;
      if (keylessAnonymous && !entry.id.endsWith(":free") && entry.id !== "kilo-auto/free" && entry.id !== "openrouter/free") continue;
      if (seen.has(entry.id)) continue;
      const enrich = enrichFor(provider, entry.id);
      if (enrich.market && !enrich.market.textOutput) continue;
      seen.add(entry.id);
      live.push(entryToLiveModel(provider, entry, keyState, enrich));
    }
    // A live list is the truth: bundled ids that vanished from it are retired, not resurrected.
    // Only when the two share no id at all (a provider with another id format) keep the bundle.
    const overlaps = fallback.some((item) => seen.has(item.modelId));
    return overlaps || fallback.length === 0 ? live : [...live, ...fallback.filter((item) => !seen.has(item.modelId))];
  });

  const all = perProvider.flat().sort((a, b) => {
    if (a.supportsTools !== b.supportsTools) return Number(b.supportsTools) - Number(a.supportsTools);
    if (a.eligible !== b.eligible) return Number(b.eligible) - Number(a.eligible);
    if (Math.abs(b.coding - a.coding) >= 0.5) return b.coding - a.coding;
    return a.outputPer1M - b.outputPer1M;
  });

  cache = { fingerprint: fp, fetchedAt: now, models: all };
  return all;
}

const PER_TOKEN = 1_000_000;

/**
 * OpenRouter's public market list as models of `provider` while it has no key, so a picker can
 * offer "connect and activate" with real prices. Nothing here is usable until the key is added.
 */
export function marketModelsFor(provider: Provider, market: MarketIndex, now: number): LiveModelInfo[] {
  const signals = analyzeMarket(market.models, { now });
  return market.models.flatMap((model) => {
    const found = signals.get(model.id);
    if (!found || !model.textOutput || !isChatCodeCandidate(model.id)) return [];
    const entry: ModelEntry = {
      id: model.id,
      name: model.name,
      supported_parameters: model.tools ? ["tools"] : [],
      ...(model.contextLength ? { context_length: model.contextLength } : {}),
      ...(model.price ? { pricing: { prompt: String(model.price.inputPer1M / PER_TOKEN), completion: String(model.price.outputPer1M / PER_TOKEN) } } : {}),
    };
    return [entryToLiveModel(provider, entry, "keyless", { market: model, signals: found })];
  });
}

/** Blended USD per 1M tokens of a live model (prompt-heavy, like an agent turn). */
export function liveBlendedPrice(m: Pick<LiveModelInfo, "inputPer1M" | "outputPer1M">): number {
  return blendedPrice({ price: { inputPer1M: m.inputPer1M, outputPer1M: m.outputPer1M } }) ?? 0;
}

/** A free model of a provider the user has not connected yet, scored from the market data. */
export interface UnconnectedFreeOption {
  readonly providerId: string;
  readonly providerName: string;
  readonly displayName: string;
  readonly general: number;
  readonly coding: number;
  readonly measured: boolean;
}

/**
 * Free tool-capable models of free-tier providers that are not ready yet (they need a key), scored
 * with the last market list. Used to suggest a connection only when it would improve a plan.
 */
export function unconnectedFreeOptions(ctx: TargetContext, now: number = Date.now()): readonly UnconnectedFreeOption[] {
  const market = lastMarket;
  if (!market) return [];
  const ready = new Set(readyProviders(ctx).map((p) => p.id));
  const signals = analyzeMarket(market.models, { now });
  const out: UnconnectedFreeOption[] = [];
  for (const provider of ctx.catalog.providers) {
    if (ready.has(provider.id) || provider.tier !== "free" || provider.keyOptional) continue;
    for (const model of provider.models) {
      if (!model.tags.includes("tools")) continue;
      const matched = market.match(model.id, PROVIDER_VENDOR[provider.id]);
      const found = matched ? signals.get(matched.id) : undefined;
      if (!matched || !found || found.flags.expiresSoon) continue;
      out.push({
        providerId: provider.id,
        providerName: provider.name,
        displayName: model.label ?? matched.name,
        general: found.capability.general,
        coding: found.capability.coding,
        measured: found.capability.source === "measured" || found.capability.source === "arena",
      });
    }
  }
  return out;
}
