/**
 * Spend accounting for the `/maxcost` ceiling: the price seam the loop gets (`CostOf`) and the rule
 * that a ceiling never blocks a free request.
 */
import { estimateTokens } from "./context.js";
import type { ChatEvent, TokenUsage, TransportError } from "./types.js";

/** One answer's usage, priced by the same table the model picker shows. */
export interface CallUsage {
  readonly provider: string;
  readonly model: string;
  /**
   * The model id the request asked the provider for, when the answer named another one (a free router
   * such as kilo-auto/free answers with the model that served it). A request asked of a model known to
   * be free is free whoever served it; absent, `model` alone prices the answer.
   */
  readonly requested?: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cachedTokens: number;
  /** Prompt tokens written to the provider's cache. */
  readonly cacheWriteTokens?: number;
  /** What the provider says it charged (OpenRouter `usage.cost`), when it said. */
  readonly costUsd?: number;
}

/** Estimated USD cost of one answer. */
export type CostOf = (usage: CallUsage) => number;

export interface FreeCheck {
  readonly costOf?: CostOf;
  /** Whether a session model (an alias or `provider/model`) is free; undefined when unknown. */
  readonly freeModel?: (model: string) => boolean | undefined;
  /**
   * Whether a model is KNOWN to be paid (live data, or a known price above $0 for one of its targets).
   * With it, a known paid model is never free, and only a head known to be paid unlocks paid links.
   */
  readonly paidModel?: (model: string) => boolean;
}

/** `provider/model` → its parts; a bare id has an empty provider. */
export function splitRef(ref: string): { readonly provider: string; readonly model: string } {
  const slash = ref.indexOf("/");
  return slash < 0 ? { provider: "", model: ref } : { provider: ref.slice(0, slash), model: ref.slice(slash + 1) };
}

/** True when one token in and one out of `ref` costs nothing: only the sign matters here. */
function pricedFree(costOf: CostOf, ref: string): boolean {
  return costOf({ ...splitRef(ref), promptTokens: 1, completionTokens: 1, cachedTokens: 0 }) <= 0;
}

/**
 * True when every model a request may reach is free (the session's live price data, else the price
 * table). Unknown price is not free: with neither seam nothing counts as free.
 */
export function isFreeRequest(models: readonly string[], check: FreeCheck): boolean {
  if (models.length === 0) return false;
  return models.every((model) => check.paidModel?.(model) !== true
    && (check.freeModel?.(model) === true || (check.costOf !== undefined && pricedFree(check.costOf, model))));
}

/**
 * The session's spend and ceiling. The app keeps one for its whole run and hands it to every session
 * it opens (reopen, subtasks, the advisor), so a reopened session never starts again from $0.
 */
export interface SpendMeter {
  /** Estimated USD spent so far. */
  spent(): number;
  /** The `/maxcost` ceiling; undefined when there is none. */
  limit(): number | undefined;
  setLimit(usd: number | undefined): void;
  add(usd: number): void;
  /** The ceiling is set and the spend has reached it. */
  reached(): boolean;
}

/**
 * A saved ceiling as the app takes it. 0 is kept: a $0 ceiling means free models only (paid requests
 * stop, free ones never do), which is also what the role planner reads from `budgetUsd: 0`.
 */
export function savedCeiling(usd: number | undefined): number | undefined {
  return usd !== undefined && Number.isFinite(usd) && usd >= 0 ? usd : undefined;
}

/** A ceiling above $0: the user accepted spending up to it (0 means free models only). */
export function acceptsSpending(meter: Pick<SpendMeter, "limit">): boolean {
  return (meter.limit() ?? 0) > 0;
}

export function createSpendMeter(initialLimit?: number): SpendMeter {
  let state: { readonly spent: number; readonly limit: number | undefined } = { spent: 0, limit: initialLimit };
  return {
    spent: () => state.spent,
    limit: () => state.limit,
    setLimit: (usd) => {
      state = { ...state, limit: usd };
    },
    add: (usd) => {
      if (Number.isFinite(usd) && usd > 0) state = { ...state, spent: state.spent + usd };
    },
    reached: () => state.limit !== undefined && state.spent >= state.limit,
  };
}

/** An interactive session without a /maxcost ceiling pauses every this many USD spent (premium cost fix item 5). */
export const SPEND_CHECKPOINT_USD = 5;

/**
 * The "$5 spent, go on?" checkpoint. The app keeps one for its run, like the meter, so a reopened session
 * does not ask again for the same $5. Due once per step: a jump across several steps asks once.
 */
export interface SpendCheckpoint {
  readonly everyUsd: number;
  /** A step boundary not yet asked about has been reached. */
  due(spent: number): boolean;
  /** The user was asked at `spent` (whatever the answer): the next ask is at the next step. */
  acknowledge(spent: number): void;
}

export function createSpendCheckpoint(everyUsd: number = SPEND_CHECKPOINT_USD): SpendCheckpoint {
  const step = (spent: number): number => (Number.isFinite(spent) && spent > 0 ? Math.floor(spent / everyUsd) : 0);
  let asked = 0;
  return {
    everyUsd,
    due: (spent) => step(spent) > asked,
    acknowledge: (spent) => {
      asked = Math.max(asked, step(spent));
    },
  };
}

/** A meter plus the prices: what a request outside the loop (advisor, subtask) needs to obey the ceiling. */
export interface Billing extends FreeCheck {
  readonly meter: SpendMeter;
}

export interface TokenCounts {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cachedTokens: number;
  readonly cacheWriteTokens?: number;
  readonly costUsd?: number;
}

/** An answer's usage as the meter bills it; `estimate` stands in for the counts the provider did not send. */
export function usageCounts(usage: TokenUsage | undefined, estimate: Pick<TokenCounts, "promptTokens" | "completionTokens">): TokenCounts {
  return {
    promptTokens: usage?.prompt ?? estimate.promptTokens,
    completionTokens: usage?.completion ?? estimate.completionTokens,
    cachedTokens: usage?.cached ?? 0,
    ...(usage?.cacheWrite === undefined ? {} : { cacheWriteTokens: usage.cacheWrite }),
    ...(usage?.costUsd === undefined ? {} : { costUsd: usage.costUsd }),
  };
}

/**
 * Whether a session on `head` may reach paid models it did not choose (fallback links, escalation,
 * advisors): yes when `head` itself is paid, or a ceiling above $0 is set. With `paidModel` the head
 * must be KNOWN to be paid (an alias whose prices are partly unknown is no reason to spend); without
 * it, a head not known to be free counts as paid. A free session with no ceiling, or a $0 one, keeps
 * every other model it reaches free.
 */
export function paidLinksAllowed(billing: Billing, head: string): boolean {
  const headPaid = billing.paidModel === undefined ? !isFreeRequest([head], billing) : billing.paidModel(head);
  return headPaid || acceptsSpending(billing.meter);
}

/**
 * `models` as a session on `head` may reach them: all of them, or only the free ones (paidLinksAllowed)
 * plus `head` itself, the model the user chose (it costs what the session already costs).
 */
export function reachableModels(billing: Billing, head: string, models: readonly string[]): readonly string[] {
  return paidLinksAllowed(billing, head) ? models : models.filter((model) => model === head || isFreeRequest([model], billing));
}

/** True when the ceiling stops a request to `models` (free models never stop). */
export function billingBlocks(billing: Billing, models: readonly string[]): boolean {
  return billing.meter.reached() && !isFreeRequest(models, billing);
}

/** Errors that end a stream a provider already served (it charged for the prompt); errors before `served` cost nothing. */
export const UNFINISHED_ERRORS: ReadonlySet<TransportError["kind"]> = new Set(["stream_broken", "stall", "aborted"]);

/**
 * Tool-call argument characters a stream sent before it ended, per call index: `tool-progress` carries each
 * call's running total, so the latest count replaces the previous one (the call's name counts too).
 */
export type ToolArgChars = Readonly<Record<number, number>>;

export function addToolProgress(chars: ToolArgChars, event: Extract<ChatEvent, { type: "tool-progress" }>): ToolArgChars {
  return { ...chars, [event.index]: event.name.length + event.chars };
}

export function totalToolArgChars(chars: ToolArgChars): number {
  return Object.values(chars).reduce((sum, n) => sum + n, 0);
}

/**
 * What a served request that broke, stalled or was aborted is billed. The prompt: `promptEstimate` (the
 * calibrated estimate where there is one), all of it priced as a cache write, no cache credit: the most the
 * provider can charge for it, so /maxcost and the $5 checkpoint over-count rather than under-count. The
 * output: every character it had generated, text, reasoning and tool-call arguments.
 */
export function unfinishedCounts(promptEstimate: number, outputChars: number): TokenCounts {
  return { promptTokens: promptEstimate, completionTokens: estimateTokens(outputChars), cachedTokens: 0, cacheWriteTokens: promptEstimate };
}

/**
 * Adds one answer of `ref` (`provider/model`, the model that served it) to the meter; returns its estimated
 * cost. `requested`: the model id asked of that provider when the answer named another one (CallUsage.requested).
 */
export function billAnswer(billing: Billing, ref: string, tokens: TokenCounts, requested?: string): number {
  if (billing.costOf === undefined) return 0;
  const cost = billing.costOf({ ...splitRef(ref), ...(requested === undefined ? {} : { requested }), ...tokens });
  billing.meter.add(cost);
  return cost;
}
