import type { EffortLevel } from "../types.js";
import { claudeModelPrice, isClaudeRef } from "./claude-pricing.js";
import type { RoleAssignments } from "./roles.js";

export interface ModelCostProfile {
  /** USD per 1M input tokens (0 for free/local). */
  readonly inputPer1M: number;
  /** USD per 1M output tokens (0 for free/local). */
  readonly outputPer1M: number;
  readonly isFree: boolean;
  /** 1 (basic) .. 5 (flagship frontier). */
  readonly quality: number;
  /** 1 (slow reasoning) .. 5 (instant). */
  readonly speed: number;
  readonly supportsEffort: boolean;
  /** USD per 1M cached prompt tokens, when the provider publishes it. */
  readonly cacheReadPer1M?: number;
  /** A live entry nobody prices (no list, no market, no table): the $1/$3 estimate, never a known price. */
  readonly estimated?: true;
  /** Higher rates for the whole request once its prompt passes a size (Claude Haiku 5.5 above 100K tokens). */
  readonly longPrompt?: LongPromptRates;
}

export interface LongPromptRates {
  readonly abovePromptTokens: number;
  readonly inputPer1M: number;
  readonly outputPer1M: number;
  readonly cacheReadPer1M: number;
}

/** The rates a request of `promptTokens` bills at. */
function ratesFor(profile: ModelCostProfile, promptTokens: number): ModelCostProfile {
  const long = profile.longPrompt;
  return long !== undefined && promptTokens > long.abovePromptTokens ? { ...profile, ...long } : profile;
}

const KNOWN_PRICING: Readonly<Record<string, ModelCostProfile>> = {
  // Anthropic: claude-pricing.ts (every id form, unlisted ids at their family's highest price).
  // OpenAI
  "openai/gpt-5.2": { inputPer1M: 2.5, outputPer1M: 10, isFree: false, quality: 5, speed: 4, supportsEffort: true },
  "openai/gpt-5-mini": { inputPer1M: 0.3, outputPer1M: 1.25, isFree: false, quality: 4, speed: 5, supportsEffort: true },
  "openai/o3": { inputPer1M: 10, outputPer1M: 40, isFree: false, quality: 5, speed: 2, supportsEffort: true },
  "openai/o4-mini": { inputPer1M: 1.1, outputPer1M: 4.4, isFree: false, quality: 4, speed: 4, supportsEffort: true },
  // DeepSeek
  "deepseek/deepseek-chat": { inputPer1M: 0.27, outputPer1M: 1.1, isFree: false, quality: 4, speed: 4, supportsEffort: false },
  "deepseek/deepseek-reasoner": { inputPer1M: 0.55, outputPer1M: 2.19, isFree: false, quality: 4, speed: 3, supportsEffort: true },
  // Google API (standard text rates, distinct from an Antigravity subscription)
  "gemini/gemini-4-neon": { inputPer1M: 3, outputPer1M: 15, cacheReadPer1M: 0.15, isFree: false, quality: 5, speed: 4, supportsEffort: true },
  "gemini/gemini-4-carbon": { inputPer1M: 4, outputPer1M: 20, isFree: false, quality: 5, speed: 4, supportsEffort: true },
  "gemini/gemini-4-argon": { inputPer1M: 4, outputPer1M: 20, cacheReadPer1M: 0.2, isFree: false, quality: 5, speed: 4, supportsEffort: true },
  // xAI
  "xai/grok-4.7": { inputPer1M: 2, outputPer1M: 6, isFree: false, quality: 5, speed: 4, supportsEffort: true },
  "xai/grok-4": { inputPer1M: 3, outputPer1M: 15, isFree: false, quality: 4, speed: 4, supportsEffort: true },
  "xai/grok-3-mini": { inputPer1M: 0.3, outputPer1M: 0.5, isFree: false, quality: 3, speed: 5, supportsEffort: true },
  // Mistral
  "mistral/devstral-medium-latest": { inputPer1M: 0.4, outputPer1M: 2, isFree: false, quality: 4, speed: 4, supportsEffort: false },
  "mistral/mistral-large-latest": { inputPer1M: 2, outputPer1M: 6, isFree: false, quality: 4, speed: 4, supportsEffort: false },
  "mistral/codestral-latest": { inputPer1M: 0.3, outputPer1M: 0.9, isFree: false, quality: 3, speed: 5, supportsEffort: false },
};

const FREE_PROVIDERS = new Set(["groq", "nvidia", "cloudflare", "zai", "cohere", "ollama"]);

/** Runtime cache of live prices fetched from OpenRouter / provider /models endpoints. */
const LIVE_PRICING = new Map<string, ModelCostProfile>();

export function registerLiveModelPrice(ref: string, profile: ModelCostProfile): void {
  LIVE_PRICING.set(ref, profile);
}

export function clearLiveModelPrices(): void {
  LIVE_PRICING.clear();
}

function stripGatewayPrefix(ref: string): string {
  if (ref.startsWith("openrouter/")) return ref.slice("openrouter/".length);
  if (ref.startsWith("kilo/")) return ref.slice("kilo/".length);
  return ref;
}

/**
 * Gateways that serve paid models next to their free ones: a model there is free only when its id says
 * so (`:free`, `kilo-auto/free` on kilo) or the bundled catalog lists it for that gateway (BUNDLED_GATEWAY_FREE),
 * never because of the provider. A known paid family is priced by that family; any other id is unknown.
 */
const PAID_GATEWAYS = new Set(["kilo", "requesty", "gemini"]);

/**
 * The free models the bundled catalog lists on a paid gateway whose id does not say free (lower case).
 * Kept in step with catalog/providers.json by tests/free-gate-real-prices.test.ts (both directions).
 */
export const BUNDLED_GATEWAY_FREE: ReadonlySet<string> = new Set([
  "gemini/gemini-4-hydrogen",
  "gemini/gemini-3.8-flash",
  "gemini/gemini-3.6-flash",
  "gemini/gemini-3.5-flash-lite",
  "gemini/gemini-3.1-flash-lite",
  "gemini/gemma-4-31b-it",
  "gemini/gemma-4-26b-a4b-it",
  "requesty/nvidia/nemotron-3-ultra-550b-a55b",
  "requesty/google/gemma-4-31b-it",
  "requesty/nvidia/nemotron-3.5-lightning-30b-a3b",
]);

/** Price unknown: an estimate, never a known price (knownModelPrice leaves it out). */
const UNKNOWN_PRICE: ModelCostProfile = { inputPer1M: 1.0, outputPer1M: 3.0, isFree: false, quality: 3.5, speed: 4, supportsEffort: false };

function freeProfile(lower: string): ModelCostProfile {
  const isHeavy = lower.includes("ultra") || lower.includes("hydrogen") || lower.includes("kimi") || lower.includes("120b") || lower.includes("reason") || lower.includes("r1");
  const isFast = lower.includes("flash") || lower.includes("lite") || lower.includes("20b") || lower.includes("26b") || lower.includes("27b") || lower.includes("mini");
  return { inputPer1M: 0, outputPer1M: 0, isFree: true, quality: isHeavy ? 4 : 3, speed: isFast ? 5 : 3, supportsEffort: isHeavy };
}

/** Heuristic pricing for well-known paid model families on OpenRouter/gateways when offline. */
function paidFamilyPrice(lower: string): ModelCostProfile | undefined {
  if (isClaudeRef(lower)) return claudeModelPrice(lower);
  if (lower.includes("deepseek-r1") || lower.includes("deepseek-reasoner")) return { inputPer1M: 0.55, outputPer1M: 2.19, isFree: false, quality: 4.7, speed: 3, supportsEffort: true };
  if (lower.includes("deepseek")) return { inputPer1M: 0.27, outputPer1M: 1.1, isFree: false, quality: 4.6, speed: 4, supportsEffort: false };
  if (lower.includes("qwen3-coder") || lower.includes("qwen-2.5-coder") || lower.includes("qwen3-235b") || lower.includes("qwen3-max")) return { inputPer1M: 0.25, outputPer1M: 1.0, isFree: false, quality: 4.5, speed: 4, supportsEffort: true };
  if (lower.includes("kimi")) return { inputPer1M: 0.45, outputPer1M: 2.2, isFree: false, quality: 4.6, speed: 4, supportsEffort: true };
  if (lower.includes("glm-4") || lower.includes("glm-5")) return { inputPer1M: 0.35, outputPer1M: 1.4, isFree: false, quality: 4.4, speed: 4, supportsEffort: true };
  if (lower.includes("minimax")) return { inputPer1M: 0.3, outputPer1M: 1.2, isFree: false, quality: 4.3, speed: 4, supportsEffort: true };
  if (lower.includes("gemini-2.5-pro") || lower.includes("gemini-3") && lower.includes("pro")) return { inputPer1M: 1.25, outputPer1M: 10, isFree: false, quality: 4.8, speed: 4, supportsEffort: true };
  if (lower.includes("gemini") && lower.includes("flash")) return { inputPer1M: 0.15, outputPer1M: 0.6, isFree: false, quality: 4.2, speed: 5, supportsEffort: true };
  if (lower.includes("gpt-5-mini") || lower.includes("gpt-4o-mini") || lower.includes("gpt-4.1-mini")) return { inputPer1M: 0.3, outputPer1M: 1.25, isFree: false, quality: 4.2, speed: 5, supportsEffort: true };
  if (lower.includes("gpt-5") || lower.includes("gpt-4.1")) return { inputPer1M: 2.5, outputPer1M: 10, isFree: false, quality: 4.9, speed: 4, supportsEffort: true };
  if (lower.includes("o3-mini") || lower.includes("o4-mini")) return { inputPer1M: 1.1, outputPer1M: 4.4, isFree: false, quality: 4.6, speed: 4, supportsEffort: true };
  if (lower.includes("o3")) return { inputPer1M: 10, outputPer1M: 40, isFree: false, quality: 5, speed: 2, supportsEffort: true };
  if (lower.includes("devstral") || lower.includes("codestral")) return { inputPer1M: 0.35, outputPer1M: 1.5, isFree: false, quality: 4.2, speed: 4, supportsEffort: false };
  if (lower.includes("grok-4") || lower.includes("grok-3")) return { inputPer1M: 3, outputPer1M: 15, isFree: false, quality: 4.6, speed: 4, supportsEffort: true };
  return undefined;
}

/**
 * The price of `ref` when something says what it is (live data, the table, a free id or provider, a
 * paid family); undefined when only the $1/$3 estimate would remain.
 */
export function knownModelPrice(ref: string): ModelCostProfile | undefined {
  const live = LIVE_PRICING.get(ref);
  if (live !== undefined && live.estimated !== true) return live;
  const exact = KNOWN_PRICING[ref] ?? KNOWN_PRICING[stripGatewayPrefix(ref)];
  if (exact) return exact;
  const lower = ref.toLowerCase();
  const provider = lower.split("/")[0] ?? "";
  const family = paidFamilyPrice(lower);
  if (lower.endsWith(":free") || (provider === "kilo" && lower.includes("kilo-auto/free")) || lower === "openrouter/free") return freeProfile(lower);
  if (PAID_GATEWAYS.has(provider)) return BUNDLED_GATEWAY_FREE.has(lower) ? freeProfile(lower) : family;
  if (FREE_PROVIDERS.has(provider)) return freeProfile(lower);
  return family;
}

/** A model on a mixed provider that is not known to be free (knownModelPrice's rule): paid or unknown. */
export function notFreeOnGateway(ref: string): boolean {
  const lower = ref.toLowerCase();
  return PAID_GATEWAYS.has(lower.split("/")[0] ?? "") && knownModelPrice(ref)?.isFree !== true;
}

/**
 * Something says `ref` is free: live data, the table, a free id (`:free`, `kilo-auto/free`), the bundled
 * catalog or a free provider. Never the $1/$3 guess, and never an estimated live price.
 */
export function knownFreeModel(ref: string): boolean {
  return knownModelPrice(ref)?.isFree === true;
}

/**
 * A call asked of a free model id and answered by another one costs nothing: the requested id is known
 * to be free and nothing prices the model that served it as paid (a free router's served id is on no
 * price list). A served model with a paid price is always billed at that price, whatever was asked for.
 */
export function freeByRequestedModel(provider: string, served: string, requested: string | undefined): boolean {
  if (requested === undefined || !knownFreeModel(`${provider}/${requested}`)) return false;
  return knownModelPrice(`${provider}/${served}`)?.isFree !== false;
}

/**
 * The ref to price an answer with: the model that served it when any price list knows it; else the
 * model the request asked for when that one is known (a provider answering with a dated or prefixed
 * id of the same model, e.g. `gpt-4o-2024-08-06`, would otherwise fall to the $1/$3 guess); else the
 * served one (the guess).
 */
export function pricedServedRef(provider: string, served: string, requested: string | undefined): string {
  const servedRef = `${provider}/${served}`;
  if (requested === undefined || knownModelPrice(servedRef) !== undefined || LIVE_PRICING.has(servedRef)) return servedRef;
  const requestedRef = `${provider}/${requested}`;
  return knownModelPrice(requestedRef) !== undefined || LIVE_PRICING.has(requestedRef) ? requestedRef : servedRef;
}

export function modelCostProfile(ref: string): ModelCostProfile {
  return knownModelPrice(ref) ?? LIVE_PRICING.get(ref) ?? UNKNOWN_PRICE;
}

function fmtPriceNum(n: number): string {
  if (n <= 0) return "0";
  if (n < 0.01) return n.toFixed(3);
  if (n < 1) return n.toFixed(2);
  if (n < 10 && !Number.isInteger(n)) return n.toFixed(2).replace(/0$/, "");
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** Compact price label per 1M input/output tokens, e.g. "$0.27/$1.10" or "free". */
export function formatModelPrice(profile: Pick<ModelCostProfile, "inputPer1M" | "outputPer1M" | "isFree">, lang: "es" | "en" = "es"): string {
  if (profile.isFree || (profile.inputPer1M <= 0 && profile.outputPer1M <= 0)) {
    return lang === "es" ? "gratis" : "free";
  }
  return `$${fmtPriceNum(profile.inputPer1M)}/$${fmtPriceNum(profile.outputPer1M)}`;
}

export function estimateCallCostUsd(ref: string, promptTokens: number, completionTokens: number): number {
  return estimateCallCostUsdCached(ref, promptTokens, completionTokens, 0);
}

/** A prompt token written to the cache (5-minute cache) costs this much more than a plain input token. */
export const CACHE_WRITE_MULTIPLIER = 1.25;

/**
 * Cache-aware cost. `promptTokens` is the whole prompt, cache reads and writes included (the OpenAI
 * shape). A cached prompt token is billed at 10 % of the input price on Anthropic and DeepSeek, and at
 * ~25–50 % on OpenAI, so 0.1 is the conservative (lowest-saving) choice when the list publishes no
 * cache price; a cache write at CACHE_WRITE_MULTIPLIER x input. Free and local models always cost 0.
 */
export function estimateCallCostUsdCached(ref: string, promptTokens: number, completionTokens: number, cachedTokens = 0, cacheWriteTokens = 0): number {
  const profile = ratesFor(modelCostProfile(ref), promptTokens);
  if (profile.isFree) return 0;
  const cached = Math.max(0, Math.min(cachedTokens, promptTokens));
  const written = Math.max(0, Math.min(cacheWriteTokens, promptTokens - cached));
  const fresh = Math.max(0, promptTokens - cached - written);
  const cachedPer1M = profile.cacheReadPer1M ?? profile.inputPer1M * 0.1;
  const inCost = (fresh * profile.inputPer1M + cached * cachedPer1M + written * profile.inputPer1M * CACHE_WRITE_MULTIPLIER) / 1_000_000;
  const outCost = (Math.max(0, completionTokens) / 1_000_000) * profile.outputPer1M;
  return inCost + outCost;
}

/** What the same prompt would have cost without a prompt cache. */
export function estimateCacheSavingsUsd(ref: string, promptTokens: number, cachedTokens: number): number {
  const profile = ratesFor(modelCostProfile(ref), promptTokens);
  if (profile.isFree || cachedTokens <= 0) return 0;
  return ((Math.min(cachedTokens, promptTokens) * 0.9) / 1_000_000) * profile.inputPer1M;
}

export function effortTokenMultiplier(effort: EffortLevel): number {
  switch (effort) {
    case "low": return 0.65;
    case "medium": return 1.0;
    case "high": return 1.45;
    case "max": return 2.1;
  }
}

export interface RoleCostProjection {
  readonly role: "architect" | "coder" | "advisor" | "worker" | "reviewer";
  readonly model: string;
  readonly sharePct: number;
  readonly projectedRequests: number;
  readonly projectedUsd: number;
  readonly isFree: boolean;
}

export interface BudgetProjection {
  readonly hours: number;
  readonly effort: EffortLevel;
  readonly totalRequests: number;
  readonly totalUsd: number;
  readonly singleFlagshipUsd: number;
  readonly savingsPct: number;
  readonly roles: readonly RoleCostProjection[];
}

/** Agent requests per hour of active coding (exploration, edits, tests, review). */
export const SESSION_REQUESTS_PER_HOUR = 45;
/**
 * Share of prompt tokens served from the provider's prompt cache in a long session. Only applied
 * to models whose list publishes a cache price, so a provider without caching is never flattered.
 */
export const PROJECTED_CACHE_HIT_SHARE = 0.5;

export interface RoleWorkload {
  readonly share: number;
  readonly avgIn: number;
  readonly avgOut: number;
  /** Output grows with reasoning effort for the roles that think. */
  readonly effortScaled: boolean;
}

/**
 * Share of a session's requests each role serves. The architect routes requests only when a turn goes
 * badly (escalation: repeat guard, 2nd loop, 2 empty replies, 3 malformed answers) or as the last
 * fallback of the session route, so it is billed for about 1 request in 20; the coder serves the rest
 * of the main loop. Estimate, not measured: revisit with the session stats' role counts.
 */
export const ROLE_WORKLOAD: Readonly<Record<RoleCostProjection["role"], RoleWorkload>> = {
  architect: { share: 0.05, avgIn: 14_000, avgOut: 2_600, effortScaled: true },
  coder: { share: 0.45, avgIn: 12_000, avgOut: 1_900, effortScaled: true },
  advisor: { share: 0.12, avgIn: 4_500, avgOut: 650, effortScaled: false },
  worker: { share: 0.28, avgIn: 9_000, avgOut: 1_100, effortScaled: false },
  reviewer: { share: 0.10, avgIn: 10_000, avgOut: 1_200, effortScaled: false },
};

/** Requests a role makes in a session of `hours`. */
export function roleRequests(role: RoleCostProjection["role"], hours: number): number {
  const total = Math.round(Math.max(0.5, Math.min(24, hours)) * SESSION_REQUESTS_PER_HOUR);
  return Math.max(1, Math.round(total * ROLE_WORKLOAD[role].share));
}

/** Projected cost of one request of `role` on a model with this price profile. */
export function roleRequestCostUsd(
  profile: Pick<ModelCostProfile, "inputPer1M" | "outputPer1M" | "isFree" | "cacheReadPer1M">,
  role: RoleCostProjection["role"],
  effort: EffortLevel,
): number {
  if (profile.isFree) return 0;
  const w = ROLE_WORKLOAD[role];
  const out = w.effortScaled ? w.avgOut * effortTokenMultiplier(effort) : w.avgOut;
  const cached = profile.cacheReadPer1M !== undefined ? w.avgIn * PROJECTED_CACHE_HIT_SHARE : 0;
  const fresh = w.avgIn - cached;
  return (fresh * profile.inputPer1M + cached * (profile.cacheReadPer1M ?? 0) + out * profile.outputPer1M) / 1_000_000;
}

/**
 * Estimates realistic multi-hour coding session spend across roles: requests per role from
 * `ROLE_WORKLOAD`, live prices, and the prompt cache where the model's list prices it.
 */
export function projectSessionBudget(
  assignments: RoleAssignments,
  options: { readonly hours: number; readonly effort: EffortLevel },
): BudgetProjection {
  const hours = Math.max(0.5, Math.min(24, options.hours));
  const totalRequests = Math.round(hours * SESSION_REQUESTS_PER_HOUR);

  const roles: RoleCostProjection[] = [];
  let totalUsd = 0;
  for (const role of Object.keys(ROLE_WORKLOAD) as RoleCostProjection["role"][]) {
    const model = assignments[role];
    if (!model) continue;
    const profile = modelCostProfile(model);
    const reqs = roleRequests(role, hours);
    const projectedUsd = Number((roleRequestCostUsd(profile, role, options.effort) * reqs).toFixed(2));
    totalUsd += projectedUsd;
    roles.push({
      role,
      model,
      sharePct: Math.round(ROLE_WORKLOAD[role].share * 100),
      projectedRequests: reqs,
      projectedUsd,
      isFree: profile.isFree,
    });
  }

  // Baseline for "savings": the primary model doing every request with the coder workload.
  const primaryRef = assignments.architect ?? assignments.coder ?? "";
  const singleFlagshipUsd = primaryRef
    ? Number((roleRequestCostUsd(modelCostProfile(primaryRef), "coder", options.effort) * totalRequests).toFixed(2))
    : 0;
  const savingsPct = singleFlagshipUsd > 0
    ? Math.max(0, Math.min(95, Math.round(((singleFlagshipUsd - totalUsd) / singleFlagshipUsd) * 100)))
    : 0;

  return {
    hours,
    effort: options.effort,
    totalRequests,
    totalUsd: Number(totalUsd.toFixed(2)),
    singleFlagshipUsd,
    savingsPct,
    roles,
  };
}

/** Like formatUsd but keeps four decimals under $1, so a $0.0005 ceiling still reads as a ceiling. */
export function formatUsdPrecise(amount: number): string {
  if (amount <= 0) return "$0.00";
  if (amount < 0.0001) return "<$0.0001";
  if (amount < 1) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatUsd(amount: number): string {
  if (amount <= 0) return "$0.00";
  if (amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}
