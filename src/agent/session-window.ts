/**
 * The context window W of the model a session actually uses (§6.3). The local Ollama window counts only
 * when every target of the model is local; a cloud model gets its own context_length (live discovery
 * first, then the catalog), and an alias gets resolveWindow over its ready candidates. Each candidate is
 * capped first, so a 1M-token free model or a cheap paid one never makes a session send more than the
 * cap per request (cost stays bounded). Premium models (paid, output above the picker's flagship price,
 * models/price-tier.ts) are capped by cost instead (premiumWindow): as many tokens as the user's step cost
 * (/ajustes, $0.50 by default) buys at a mostly-cached price, never below 64k; the loop warns once per
 * session when a request passes the paid cap (A3 item 5).
 *
 * Pure apart from reading the gateway's current runtime: nothing is fetched here.
 */
import { resolveModel, type Target, type TargetContext } from "../gateway/targets.js";
import type { Runtime } from "../lib/runtime.js";
import { isPremiumPrice } from "../models/price-tier.js";
import { CACHE_WRITE_MULTIPLIER, knownModelPrice } from "./orchestrator/pricing.js";
import { resolveWindow } from "./context.js";
import { deriveAgentRoutes, FREE_AGENT_ROUTES } from "./gateway/agent-routes.js";
import type { OllamaModelInfo } from "./gateway/ollama-native.js";

/** Most tokens a session sends to a free cloud model per request, whatever its context_length. */
export const FREE_WINDOW_CAP = 200_000;
/** Most tokens a session sends to a paid (or not known to be free) cloud model per request. */
export const PAID_WINDOW_CAP = 128_000;
/** USD one request to a premium model may cost by default (the /ajustes step cost). */
export const DEFAULT_MAX_STEP_USD = 0.5;
/** A premium model's window never drops below this, whatever the step cost. */
export const PREMIUM_MIN_WINDOW = 64_000;
/** Share of a long session's prompt served from the provider's cache, for the blended price. */
export const PREMIUM_CACHE_HIT_SHARE = 0.85;

/**
 * W of a premium model: min(context, max(64k, maxStepUsd / blended price per token)), blended =
 * 0.85 x cache read + 0.15 x input x 1.25 (the uncached part is written to the cache; input alone when the
 * list has no cache price). Without an input price the cost cannot be bounded, so the paid cap applies.
 * The 85 % holds while the prompt's start stays unchanged; step 1 pruning moves in chunks for that
 * (context.ts pruneChunkFor), but a request that drops whole groups or summarizes is rewritten in full.
 */
export function premiumWindow(context: number, price: { readonly inputPer1M?: number; readonly cacheReadPer1M?: number }, maxStepUsd: number): number {
  const input = price.inputPer1M;
  if (input === undefined || !Number.isFinite(input) || input <= 0) return Math.min(context, PAID_WINDOW_CAP);
  const blendedPer1M = price.cacheReadPer1M === undefined
    ? input
    : PREMIUM_CACHE_HIT_SHARE * price.cacheReadPer1M + (1 - PREMIUM_CACHE_HIT_SHARE) * input * CACHE_WRITE_MULTIPLIER;
  const affordable = Math.floor((maxStepUsd * 1_000_000) / blendedPer1M);
  return Math.min(context, Math.max(PREMIUM_MIN_WINDOW, affordable));
}

/** What live discovery knows about one model (LiveModelInfo has these fields). */
export interface WindowModelInfo {
  /** `provider/model`, the same form a session model uses. */
  readonly ref: string;
  readonly contextLength?: number;
  readonly isFree: boolean;
  /** USD per 1M tokens, when live discovery knows the price. */
  readonly inputPer1M?: number;
  readonly outputPer1M?: number;
  /** USD per 1M cached prompt tokens, when the list publishes it. */
  readonly cacheReadPer1M?: number;
  /** Nobody knows its price (LiveModelInfo.priceUnknown): not free, but not known to be paid either. */
  readonly priceUnknown?: true;
}

export interface SessionModelProfile {
  /** W in tokens, already capped; undefined when unknown. */
  readonly window?: number;
  /** True when every cloud target is known to be free; false when any is paid or not known to be free. */
  readonly free: boolean;
  /** Every target is a local model. */
  readonly local: boolean;
  /** Set when every cloud target is premium (cost-sized window): the highest input price among them, for the cost notice. */
  readonly premiumInputPer1M?: number;
}

export interface SessionModelInput {
  /** The session model: an alias (`freevibe/agent`) or `provider/model`. */
  readonly model: string;
  /** The gateway's routing context, agent routes included (see agentRoutingContext). */
  readonly context: TargetContext;
  readonly liveModels?: readonly WindowModelInfo[];
  /** The local Ollama window (num_ctx or /api/ps), used only for local targets. */
  readonly localWindow?: number;
  /**
   * The provider that served the last answer. When it is the alias's local candidate (the cloud ones
   * were benched), the next request most likely goes there too, so the local window applies.
   */
  readonly lastProvider?: string;
  /** USD a premium request may cost (premiumWindow); default DEFAULT_MAX_STEP_USD. */
  readonly maxStepUsd?: number;
}

const UNKNOWN: SessionModelProfile = Object.freeze({ free: false, local: false });

const refOf = (target: Target): string => `${target.provider.id}/${target.model}`;

function liveInfo(target: Target, liveModels: readonly WindowModelInfo[]): WindowModelInfo | undefined {
  const ref = refOf(target);
  return liveModels.find((info) => info.ref === ref);
}

function contextOf(target: Target, live: WindowModelInfo | undefined): number | undefined {
  return live?.contextLength ?? target.provider.models.find(({ id }) => id === target.model)?.context;
}

/**
 * Free when live discovery says so, else only when the id carries the `:free` suffix. The catalog's
 * `billing: never` is not enough: OpenRouter and Kilo are marked so but also serve paid models.
 */
const isFreeTarget = (target: Target, live: WindowModelInfo | undefined): boolean => live?.isFree ?? target.model.endsWith(":free");

function capped(context: number | undefined, free: boolean, premium: WindowModelInfo | undefined, maxStepUsd: number): number | undefined {
  if (context === undefined || !Number.isFinite(context) || context <= 0) return undefined;
  if (premium !== undefined) return premiumWindow(context, premium, maxStepUsd);
  return Math.min(context, free ? FREE_WINDOW_CAP : PAID_WINDOW_CAP);
}

/** Window, price class and locality of the session model. */
export function sessionModelProfile(input: SessionModelInput): SessionModelProfile {
  const resolution = resolveModel(input.model, input.context);
  if (!resolution.ok) return UNKNOWN;
  const cloud = resolution.targets.filter((target) => target.provider.kind !== "local");
  const localWindow = input.localWindow === undefined ? {} : { window: input.localWindow };
  if (cloud.length === 0) return { ...localWindow, free: true, local: true };
  const servedLocally = resolution.targets.some((target) => target.provider.kind === "local" && target.provider.id === input.lastProvider);
  if (servedLocally && input.localWindow !== undefined) return { ...localWindow, free: true, local: false };
  const liveModels = input.liveModels ?? [];
  const facts = cloud.map((target) => {
    const live = liveInfo(target, liveModels);
    const free = isFreeTarget(target, live);
    const premium = live !== undefined && isPremiumPrice({ isFree: free, ...(live.outputPer1M === undefined ? {} : { outputPer1M: live.outputPer1M }) });
    const window = capped(contextOf(target, live), free, premium ? live : undefined, input.maxStepUsd ?? DEFAULT_MAX_STEP_USD);
    return { free, premium, inputPer1M: live?.inputPer1M ?? 0, window };
  });
  const { window } = resolveWindow({ candidateContexts: facts.map((fact) => fact.window) });
  const premiumInputPer1M = facts.every((fact) => fact.premium) ? Math.max(...facts.map((fact) => fact.inputPer1M)) : undefined;
  return {
    ...(window === undefined ? {} : { window }),
    free: facts.every((fact) => fact.free),
    local: false,
    ...(premiumInputPer1M === undefined ? {} : { premiumInputPer1M }),
  };
}

/**
 * A target is known to be paid when live discovery says so (a priceless entry nobody knows is not a
 * "paid" answer: R3-REG), else when its id is not `:free` and either
 * its provider's catalog tier is `paid` (anthropic, openai, deepseek, xai: every model there bills) or
 * the price table knows a price above $0 for it (not the $1/$3 estimate of an unknown model).
 */
function isPaidTarget(target: Target, live: WindowModelInfo | undefined): boolean {
  if (live !== undefined && live.priceUnknown !== true) return !live.isFree;
  if (target.model.endsWith(":free")) return false;
  return target.provider.tier === "paid" || knownModelPrice(refOf(target))?.isFree === false;
}

/**
 * True when the session model is KNOWN to be paid: one of its cloud targets is (isPaidTarget). Unlike
 * `free`, a target whose price nobody knows does not count, so an alias like freevibe/agent whose live
 * data is incomplete is not a paid session (spend.ts paidLinksAllowed). The free agent routes
 * (freevibe/agent, -fast, -reasoning) never are, even when live data marks one of their targets paid:
 * the user picked a free route, not a paid model, so only /maxcost unlocks paid helpers there. They are
 * still not counted free (`free` is false), so the ceiling keeps applying to them.
 */
export function sessionModelPaid(input: Pick<SessionModelInput, "model" | "context" | "liveModels">): boolean {
  const resolution = resolveModel(input.model, input.context);
  if (!resolution.ok) return false;
  if (resolution.alias !== undefined && FREE_AGENT_ROUTES.includes(resolution.alias)) return false;
  const liveModels = input.liveModels ?? [];
  return resolution.targets.some((target) => target.provider.kind !== "local" && isPaidTarget(target, liveInfo(target, liveModels)));
}

/** The runtime plus the derived agent routes (`freevibe/agent`…), as the embedded gateway serves them. */
export function agentRoutingContext(runtime: Runtime, localInfo: OllamaModelInfo | undefined): TargetContext {
  if (runtime.aliasesOnly === true) return runtime;
  const routes = deriveAgentRoutes(runtime, localInfo);
  return { ...runtime, config: { ...runtime.config, routes: { ...runtime.config.routes, ...routes } } };
}

/** The session's current model and the provider that served its last answer (AgentSessionOptions.window). */
export interface SessionTarget {
  readonly model: string;
  readonly lastProvider?: string;
}

/** The gateway calls a session needs to work out its model's window. */
export interface WindowGateway {
  runtime(): Runtime;
  localInfo(): OllamaModelInfo | undefined;
  localWindow(): number | undefined;
}

/** The `provider/model` refs the embedded gateway may serve `model` with (an alias's candidates, or itself); [] when it does not resolve. */
export function gatewayModelTargets(gateway: WindowGateway, model: string): readonly string[] {
  const resolution = resolveModel(model, agentRoutingContext(gateway.runtime(), gateway.localInfo()));
  return resolution.ok ? resolution.targets.map(refOf) : [];
}

/** sessionModelProfile for a model served by the embedded gateway; `maxStepUsd` is the /ajustes step cost. */
export function gatewayModelProfile(gateway: WindowGateway, target: SessionTarget, liveModels: readonly WindowModelInfo[] = [], maxStepUsd?: number): SessionModelProfile {
  const localWindow = gateway.localWindow();
  return sessionModelProfile({
    model: target.model,
    context: agentRoutingContext(gateway.runtime(), gateway.localInfo()),
    liveModels,
    ...(localWindow === undefined ? {} : { localWindow }),
    ...(maxStepUsd === undefined ? {} : { maxStepUsd }),
    ...(target.lastProvider === undefined ? {} : { lastProvider: target.lastProvider }),
  });
}

/** sessionModelPaid for a model served by the embedded gateway. */
export function gatewayModelPaid(gateway: WindowGateway, model: string, liveModels: readonly WindowModelInfo[] = []): boolean {
  return sessionModelPaid({ model, context: agentRoutingContext(gateway.runtime(), gateway.localInfo()), liveModels });
}
