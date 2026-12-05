/**
 * Context budget (spec §6.3): the window W, the reserve and limit, the character estimate with its
 * per-provider calibration, pruning before every request, the automatic-summary decision, /compactar,
 * the silent-truncation detector and the context-overflow matcher.
 *
 * Pure: no transport, no serialization (history.ts owns the wire form). Every function returns new
 * values; nothing passed in is changed.
 */
import type { HistoryEntry, ToolDef, TransportError } from "./types.js";

export const CHARS_PER_TOKEN = 4;
/** W unknown: a soft budget computed as if W were this (§4.7 "32k assumed"); no automatic summary. */
export const ASSUMED_WINDOW = 32_768;
/** W ≤ this is the compact profile (§6.1, §4.1). */
export const COMPACT_WINDOW_MAX = 8_192;
export const RESERVE_MIN = 1_024;
export const RESERVE_MAX = 8_192;
/** Step 1 keeps this many newest tool results (1 when pruning hard). */
export const KEEP_TOOL_RESULTS = 3;
/** Step 2 keeps this many newest message groups, besides the first and the last user message. */
export const KEEP_LAST_GROUPS = 2;
export const OMITTED_TOOL_RESULT = "[omitted to save space — call read_file again if you need it]";
/** Rough per-message overhead of the wire form (role, ids, punctuation), in characters. */
export const MESSAGE_OVERHEAD_CHARS = 16;
/** The auto summary is turned off for the session after this many failures in a row. */
export const SUMMARY_MAX_FAILURES = 3;

const PRUNE_AT = 0.8;
const HARD_TARGET = 0.5;
const SUMMARY_AT = 0.7;
const TRUNCATION_RATIO = 0.6;
const TRUNCATION_FILL = 0.8;
const CALIBRATION_MIN = 0.5;
const CALIBRATION_MAX = 2;
const CALIBRATION_WEIGHT = 0.5;

/* ───────────────────────── Window ───────────────────────── */

export type WindowSource = "num_ctx" | "ps" | "catalog" | "unknown";

export interface WindowSources {
  /** num_ctx the native Ollama adapter sent (local). */
  readonly numCtx?: number;
  /** context_length reported by /api/ps (local; confirms num_ctx after the first answer). */
  readonly psContextLength?: number;
  /** The catalog `context` of each ready candidate of the route (cloud); undefined where not sourced. */
  readonly candidateContexts?: readonly (number | undefined)[];
}

const positive = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0;

/**
 * W in order of preference (§6.3). When /api/ps disagrees with num_ctx, /api/ps wins: it is what the
 * model really loaded. The catalog minimum counts only when every ready candidate has a sourced value.
 */
export function resolveWindow(sources: WindowSources): { readonly window?: number; readonly source: WindowSource } {
  if (positive(sources.numCtx)) {
    return positive(sources.psContextLength) ? { window: sources.psContextLength, source: "ps" } : { window: sources.numCtx, source: "num_ctx" };
  }
  if (positive(sources.psContextLength)) return { window: sources.psContextLength, source: "ps" };
  const contexts = sources.candidateContexts ?? [];
  if (contexts.length > 0 && contexts.every(positive)) return { window: Math.min(...contexts), source: "catalog" };
  return { source: "unknown" };
}

export interface Budget {
  /** W when known. */
  readonly window?: number;
  readonly known: boolean;
  /** W, or ASSUMED_WINDOW when unknown. */
  readonly effectiveWindow: number;
  /** R = clamp(0.25 W, 1,024, 8,192). */
  readonly reserve: number;
  /** L = W − R. */
  readonly limit: number;
  readonly compact: boolean;
}

export function isCompactProfile(window: number | undefined): boolean {
  return window !== undefined && window <= COMPACT_WINDOW_MAX;
}

export function budgetFor(window: number | undefined): Budget {
  const known = positive(window);
  const effectiveWindow = known ? window : ASSUMED_WINDOW;
  const reserve = Math.min(RESERVE_MAX, Math.max(RESERVE_MIN, Math.floor(0.25 * effectiveWindow)));
  return {
    ...(known ? { window } : {}),
    known,
    effectiveWindow,
    reserve,
    limit: Math.max(0, effectiveWindow - reserve),
    compact: known && isCompactProfile(window),
  };
}

/* ───────────────────────── Estimate and calibration ───────────────────────── */

/** Characters one history entry costs on the wire (approximate). */
export function entryChars(entry: HistoryEntry): number {
  switch (entry.role) {
    case "user":
      return entry.text.length + MESSAGE_OVERHEAD_CHARS;
    case "tool":
      return entry.content.length + entry.callId.length + MESSAGE_OVERHEAD_CHARS;
    case "assistant": {
      const calls = entry.toolCalls.reduce((sum, call) => sum + call.id.length + call.name.length + call.args.length + MESSAGE_OVERHEAD_CHARS, 0);
      const vendor = entry.vendor === undefined ? 0 : JSON.stringify(entry.vendor).length;
      return entry.text.length + calls + vendor + MESSAGE_OVERHEAD_CHARS;
    }
  }
}

export interface RequestParts {
  readonly system: string;
  readonly tools?: readonly ToolDef[];
  readonly history: readonly HistoryEntry[];
}

export function estimateChars(parts: RequestParts): number {
  const tools = parts.tools !== undefined && parts.tools.length > 0 ? JSON.stringify(parts.tools).length : 0;
  return parts.system.length + MESSAGE_OVERHEAD_CHARS + tools + parts.history.reduce((sum, entry) => sum + entryChars(entry), 0);
}

/** Tokens from characters (÷ 4), times the provider's calibration ratio. Always shown with `~`. */
export function estimateTokens(chars: number, ratio = 1): number {
  return Math.ceil((chars / CHARS_PER_TOKEN) * ratio);
}

/** Observed prompt_tokens ÷ raw estimate, per provider. */
export interface Calibration {
  readonly ratios: Readonly<Record<string, number>>;
}

export const EMPTY_CALIBRATION: Calibration = Object.freeze({ ratios: Object.freeze({}) });

export function calibrationRatio(calibration: Calibration, provider: string): number {
  return Object.hasOwn(calibration.ratios, provider) ? sanitizeRatio(calibration.ratios[provider]) : 1;
}

export interface UsageSample {
  readonly provider: string;
  /** The raw (uncalibrated) token estimate of the request that was sent: RequestPlan.rawEstimate. */
  readonly estimate: number;
  readonly promptTokens: number;
  /** W of that request, if known. */
  readonly window?: number;
  /**
   * The calibration ratio the request was planned with (PlanInput.ratio). Required: a default of 1 would
   * miss a truncated request planned at a higher ratio and fold it into the calibration (review R5a).
   */
  readonly ratio: number;
}

/** A usable calibration ratio: finite and positive, clamped to 0.5–2; anything else is 1. */
export function sanitizeRatio(ratio: number | undefined): number {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return 1;
  return Math.min(CALIBRATION_MAX, Math.max(CALIBRATION_MIN, ratio));
}

/**
 * §6.3 detector: prompt_tokens < 0.6 × estimate while the request was nearly full. The estimate is the
 * calibrated one (raw × ratio), like the planner's. "Nearly full" is judged against the planner's own
 * limit, 0.8 × L from budgetFor (the assumed 32k when W is unknown), not 0.8 × W: planRequest never
 * sends more than L ≤ 0.75 W for W ≤ 32k, so a 0.8 W threshold could never fire on a request it sent.
 * A count of 0 means "not reported" and never trips it.
 */
export function detectSilentTruncation(sample: Omit<UsageSample, "provider">): boolean {
  if (!Number.isFinite(sample.estimate) || !Number.isFinite(sample.promptTokens) || sample.promptTokens <= 0) return false;
  const estimate = sample.estimate * sanitizeRatio(sample.ratio);
  const limit = budgetFor(sample.window).limit;
  return sample.promptTokens < TRUNCATION_RATIO * estimate && estimate > TRUNCATION_FILL * limit;
}

/**
 * Folds one observed usage into the provider's ratio (a moving average, clamped to 0.5–2). A sample
 * the detector flags is never used: a truncated prompt would shrink every later estimate and pruning
 * would stop firing. Non-finite or non-positive counts are ignored.
 */
export function recordUsage(calibration: Calibration, sample: UsageSample): Calibration {
  const usable = Number.isFinite(sample.estimate) && Number.isFinite(sample.promptTokens) && sample.estimate > 0 && sample.promptTokens > 0;
  if (!usable || detectSilentTruncation(sample)) return calibration;
  const observed = sanitizeRatio(sample.promptTokens / sample.estimate);
  const previous = Object.hasOwn(calibration.ratios, sample.provider) ? calibration.ratios[sample.provider] : undefined;
  const ratio = previous === undefined ? observed : sanitizeRatio(previous) * (1 - CALIBRATION_WEIGHT) + observed * CALIBRATION_WEIGHT;
  return { ratios: { ...calibration.ratios, [sample.provider]: ratio } };
}

/* ───────────────────────── Pruning ───────────────────────── */

/** Step 1: tool results older than the newest `keep` become the omitted marker (pairs stay intact). */
export function omitOldToolResults(history: readonly HistoryEntry[], keep: number): { readonly history: readonly HistoryEntry[]; readonly omitted: number } {
  const toolIndexes = history.flatMap((entry, i) => (entry.role === "tool" && entry.content !== OMITTED_TOOL_RESULT ? [i] : []));
  const old = new Set(toolIndexes.slice(0, Math.max(0, toolIndexes.length - keep)));
  const next = history.map((entry, i) => (old.has(i) && entry.role === "tool" ? { ...entry, content: OMITTED_TOOL_RESULT } : entry));
  return { history: next, omitted: old.size };
}

/** Message groups: a user message, or an assistant message with the tool results that follow it. */
export function groupHistory(history: readonly HistoryEntry[]): readonly (readonly HistoryEntry[])[] {
  return history.reduce<readonly (readonly HistoryEntry[])[]>((groups, entry) => {
    const last = groups[groups.length - 1];
    if (entry.role === "tool" && last !== undefined && last[0]?.role === "assistant") return [...groups.slice(0, -1), [...last, entry]];
    return [...groups, [entry]];
  }, []);
}

/**
 * Step 2: drops the oldest whole groups until the estimate fits `target`. Never dropped: the first user
 * message, the last user message and the newest KEEP_LAST_GROUPS groups. An assistant tool_calls
 * message always goes with its results.
 */
export function dropOldGroups(
  history: readonly HistoryEntry[],
  fits: (history: readonly HistoryEntry[]) => boolean,
): { readonly history: readonly HistoryEntry[]; readonly dropped: number } {
  const groups = groupHistory(history);
  const firstUser = groups.findIndex((group) => group[0]?.role === "user");
  const lastUser = groups.findLastIndex((group) => group[0]?.role === "user");
  const protectedFrom = Math.max(0, groups.length - KEEP_LAST_GROUPS);
  let kept = groups.map((_, i) => i);
  let dropped = 0;
  for (let i = 0; i < protectedFrom && !fits(kept.flatMap((k) => groups[k] ?? [])); i += 1) {
    if (i === firstUser || i === lastUser) continue;
    dropped += groups[i]?.length ?? 0;
    kept = kept.filter((k) => k !== i);
  }
  return { history: kept.flatMap((k) => groups[k] ?? []), dropped };
}

export interface PlanInput extends RequestParts {
  readonly budget: Budget;
  /** The provider's calibration ratio (calibrationRatio); 1 when unknown, non-finite or not positive. */
  readonly ratio?: number;
  /** Prune hard: after a context-overflow error or a detected silent truncation (§6.3). */
  readonly hard?: boolean;
}

export type RequestPlan =
  /**
   * Send this history. `estimate` is calibrated tokens (for display and the summary decision);
   * `rawEstimate` is the uncalibrated one that goes back into recordUsage and detectSilentTruncation as
   * UsageSample.estimate, with the same ratio. `dropped` > 0 ⇒ the `pruned` notice («Se olvidaron N mensajes antiguos…»).
   */
  | {
      readonly kind: "send";
      readonly history: readonly HistoryEntry[];
      readonly estimate: number;
      readonly rawEstimate: number;
      readonly omitted: number;
      readonly dropped: number;
    }
  /** Step 3: still over L after pruning: do not send; suggest /compactar (the `context-full` notice). */
  | { readonly kind: "too-big"; readonly estimate: number; readonly limit: number };

/** The §6.3 steps run before every request. Estimates are in calibrated tokens. */
export function planRequest(input: PlanInput): RequestPlan {
  const ratio = sanitizeRatio(input.ratio);
  const rawOf = (history: readonly HistoryEntry[]): number => estimateTokens(estimateChars({ ...input, history }));
  const estimateOf = (history: readonly HistoryEntry[]): number => estimateTokens(estimateChars({ ...input, history }), ratio);
  const limit = input.budget.limit;
  const target = input.hard === true ? Math.floor(HARD_TARGET * limit) : limit;
  const first = estimateOf(input.history);
  if (input.hard !== true && first <= PRUNE_AT * limit) {
    return { kind: "send", history: input.history, estimate: first, rawEstimate: rawOf(input.history), omitted: 0, dropped: 0 };
  }
  const step1 = omitOldToolResults(input.history, input.hard === true ? 1 : KEEP_TOOL_RESULTS);
  const step2 = estimateOf(step1.history) > target ? dropOldGroups(step1.history, (h) => estimateOf(h) <= target) : { history: step1.history, dropped: 0 };
  const estimate = estimateOf(step2.history);
  if (estimate > limit) return { kind: "too-big", estimate, limit };
  return { kind: "send", history: step2.history, estimate, rawEstimate: rawOf(step2.history), omitted: step1.omitted, dropped: step2.dropped };
}

/* ───────────────────────── Summaries ───────────────────────── */

export interface SummaryState {
  readonly summarizedThisTurn: boolean;
  readonly failuresInRow: number;
}

/** Automatic summary: W known, estimate > 0.7 L after pruning, once per turn, off after 3 failures in a row. */
export function shouldAutoSummarize(budget: Budget, estimate: number, state: SummaryState): boolean {
  return budget.known && estimate > SUMMARY_AT * budget.limit && !state.summarizedThisTurn && state.failuresInRow < SUMMARY_MAX_FAILURES;
}

/** The /compactar (and automatic) summary request: sent as the last user message, with no tools. */
export const SUMMARY_INSTRUCTION = [
  "Summarize the conversation so far so the work can continue from the summary alone.",
  "Use these sections: Objective; Requirements; Decisions; Work state; Next move; Relevant files (at most 15); Important context.",
  "Do not call tools. Preserve exact file paths.",
].join("\n");

const SUMMARY_PREFIX = "[Summary of the earlier conversation]";

/** The history to send for a summary: the current history plus the summary instruction. */
export function summaryRequestHistory(history: readonly HistoryEntry[]): readonly HistoryEntry[] {
  return [...history, { role: "user", text: SUMMARY_INSTRUCTION }];
}

/** The history after a successful summary: one user message holding it. */
export function compactedHistory(summary: string): readonly HistoryEntry[] {
  return [{ role: "user", text: `${SUMMARY_PREFIX}\n${summary.trim()}` }];
}

/* ───────────────────────── Overflow errors ───────────────────────── */

const OVERFLOW = /context|too long|maximum.*tokens|exceed|413/i;

/** A passed-through 400/413 whose body says the context is too long: prune hard and retry once (§6.3). */
export function isContextOverflow(error: TransportError): boolean {
  if (error.kind !== "http") return false;
  if (error.status === 413) return true;
  return error.status === 400 && OVERFLOW.test(error.message);
}
