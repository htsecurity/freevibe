/**
 * The AI judge's model and spend (design: docs/superpowers/specs/2026-12-10-arena-judge-design.md,
 * "Spend ceiling", "Budget", "Model choice"). Everything here is pure, so the CLI and the web can show
 * the worst case before they ask, and `judgeRun` refuses with the same numbers before it sends anything.
 */
import { modelCostProfile } from "../agent/orchestrator/pricing.js";
import type { Localized } from "../catalog/schema.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import { unavailableReason } from "./refusal.js";
import { modelRefSchema } from "./types.js";

/** The judge's default spend ceiling (`--max-cost`, `--judge-max-cost`, the web's `maxCostUsd`). */
export const JUDGE_DEFAULT_MAX_USD = 0.25;
/** Most prompt characters a judge request carries, whatever the model's context. */
export const JUDGE_MAX_PROMPT_CHARS = 240_000;
/** The prompt budget never drops below this: a small-context model still reads each entry's outline. */
export const JUDGE_MIN_PROMPT_CHARS = 12_000;
/**
 * The most `max_tokens` a judge request asks for: room for a reasoning model to think and still write the
 * JSON. Reasoning counts against it: a real DeepSeek V4.1 Flash judge of a 4-lane race used 5,998 tokens
 * once and ran past 8,000 the next time (`too-long`, billed), so it is 3x the larger of those. The cap
 * lowers it (judgeOutputTokens), never below JUDGE_MIN_OUTPUT_TOKENS.
 */
export const JUDGE_MAX_OUTPUT_TOKENS = 24_000;
/**
 * The least `max_tokens` the cap may lower a judge request to: a model that cannot afford this much room
 * under the cap is refused (`over-cap`), never sent with less. A small context window still wins (JUDGE_OUTPUT_SHARE).
 */
export const JUDGE_MIN_OUTPUT_TOKENS = 8_000;
/**
 * Characters per token for the judge's sums. Lower than the agent's 4 on purpose: source code and
 * Spanish text tokenize denser than English prose, and this number bounds a spend ceiling.
 */
export const JUDGE_CHARS_PER_TOKEN = 3;
/** Share of a known context window the prompt may fill; the rest is the answer and the estimate's slack. */
export const JUDGE_CONTEXT_SHARE = 0.6;
/** Share of a known context window `max_tokens` may take (a small window keeps room for the prompt). */
export const JUDGE_OUTPUT_SHARE = 0.3;
/** A model whose context is not listed is budgeted as this many tokens. */
export const JUDGE_UNKNOWN_CONTEXT_TOKENS = 32_000;
/** Characters of a bad answer quoted back in the repair request. */
export const JUDGE_REPAIR_ECHO_CHARS = 600;
/** Characters the repair request adds to the first prompt: the echoed answer, the zod issue, the instruction. */
export const JUDGE_REPAIR_EXTRA_CHARS = 2_000;
/**
 * Fewest characters each entry must get once the fixed prompt (system message, task, check) is paid for:
 * below this a long task on a small-context judge would leave the entries nothing to show, and a verdict
 * would rest on no evidence. The judge is refused instead ("task-too-long").
 */
export const JUDGE_MIN_ENTRY_CHARS = 1_500;
/**
 * A long-prompt price tier (Claude Haiku 5.5 above 100K tokens) is assumed once the estimated prompt
 * times this passes its threshold: real tokenizers count code, the `│ ` line marks, CJK, emoji and
 * base64 denser than JUDGE_CHARS_PER_TOKEN, and crossing the tier reprices the whole request (several
 * times the confirmed figure). 3 is one character per token, the densest a judge prompt gets, so no
 * prompt crosses a tier its worst case did not price.
 */
export const JUDGE_TIER_MARGIN = 3;

const PER_MILLION = 1_000_000;

export interface JudgeBudget {
  /** Most characters the whole prompt (system and user message) may hold. */
  readonly promptChars: number;
  /**
   * Most `max_tokens` the context window allows (JUDGE_MAX_OUTPUT_TOKENS, or JUDGE_OUTPUT_SHARE of a
   * small window). The request's own is judgeOutputTokens: the cap may lower it.
   */
  readonly maxOutputTokens: number;
}

/**
 * The judge's prompt budget and its most `max_tokens` for a model, fitted to its context window. The prompt
 * never drops below JUDGE_MIN_PROMPT_CHARS, so a very small window may not hold it: see judgeContextFits.
 */
export function judgeBudget(model: Pick<LiveModelInfo, "contextLength">): JudgeBudget {
  const context = model.contextLength !== undefined && model.contextLength > 0 ? model.contextLength : JUDGE_UNKNOWN_CONTEXT_TOKENS;
  const fitted = Math.floor(context * JUDGE_CHARS_PER_TOKEN * JUDGE_CONTEXT_SHARE);
  return {
    promptChars: Math.max(JUDGE_MIN_PROMPT_CHARS, Math.min(JUDGE_MAX_PROMPT_CHARS, fitted)),
    maxOutputTokens: Math.max(1, Math.min(JUDGE_MAX_OUTPUT_TOKENS, Math.floor(context * JUDGE_OUTPUT_SHARE))),
  };
}

/** The least `max_tokens` a judge request on `model` is sent with: JUDGE_MIN_OUTPUT_TOKENS, or less when its window allows less. */
const judgeMinOutputTokens = (model: Pick<LiveModelInfo, "contextLength">): number => Math.min(JUDGE_MIN_OUTPUT_TOKENS, judgeBudget(model).maxOutputTokens);

/** Tokens a judge prompt of `chars` characters is counted as (rounded up). */
export const judgePromptTokens = (chars: number): number => Math.ceil(Math.max(0, chars) / JUDGE_CHARS_PER_TOKEN);

/**
 * Whether the model's context window holds the judge's prompt budget and its `max_tokens` together. A
 * window too small for even the minimum prompt would fail the request, or be silently cut (Ollama). A
 * model whose window is not listed is budgeted as JUDGE_UNKNOWN_CONTEXT_TOKENS, which fits. Checked with
 * the most `max_tokens` the window allows, so no cap is needed: the cap only lowers the room on a window
 * of 26,667 tokens or more (below it JUDGE_OUTPUT_SHARE already holds it under JUDGE_MIN_OUTPUT_TOKENS),
 * where the prompt budget and that room take at most 0.9 of it, so the answer is the same at any cap.
 */
export function judgeContextFits(model: Pick<LiveModelInfo, "contextLength">): boolean {
  if (model.contextLength === undefined || model.contextLength <= 0) return true;
  const budget = judgeBudget(model);
  return judgePromptTokens(budget.promptChars) + budget.maxOutputTokens <= model.contextLength;
}

/**
 * The model as the judge sees it: a local model runs with the gateway's num_ctx (`localWindow`), never
 * with the catalog's or the market's context, so its window is the smaller of the two.
 */
export function judgeView(model: LiveModelInfo, localWindow: number | undefined): LiveModelInfo {
  if (model.keyState !== "local" || localWindow === undefined || localWindow <= 0) return model;
  const contextLength = model.contextLength !== undefined && model.contextLength > 0 ? Math.min(model.contextLength, localWindow) : localWindow;
  return { ...model, contextLength };
}

/** Whether `capUsd` can bound a judge's spend: a finite number of dollars, 0 or more (Infinity bounds nothing). */
export const validJudgeCap = (capUsd: number): boolean => Number.isFinite(capUsd) && capUsd >= 0;

/**
 * USD of one judge request of `promptTokens` answering `maxTokens` at the model's prices: 0 when free,
 * Infinity when unknown. A long-prompt tier of the price table is charged once the prompt may cross it
 * (JUDGE_TIER_MARGIN): the whole request then bills at the higher rates. A Claude prompt's cache write
 * (x1.25 on input, the Anthropic adapter and OpenRouter mark it) is not added: the worst case prices two
 * full requests, which holds the first one's write up to twice the estimated density, and adding it
 * would push Claude Haiku 4.5 over the default cap (docs/decisions.md).
 */
export function judgeRequestUsd(model: LiveModelInfo, promptTokens: number, maxTokens: number): number {
  if (model.isFree) return 0;
  if (model.priceUnknown === true) return Number.POSITIVE_INFINITY;
  const long = modelCostProfile(model.ref).longPrompt;
  const tiered = long !== undefined && promptTokens * JUDGE_TIER_MARGIN > long.abovePromptTokens;
  const inputPer1M = tiered ? Math.max(model.inputPer1M, long.inputPer1M) : model.inputPer1M;
  const outputPer1M = tiered ? Math.max(model.outputPer1M, long.outputPer1M) : model.outputPer1M;
  return (promptTokens * inputPer1M + maxTokens * outputPer1M) / PER_MILLION;
}

/** USD the judge may spend on `model`: the first request and the repair request, each answering `maxTokens`. */
function judgeWorstUsd(model: LiveModelInfo, promptTokens: number, maxTokens: number): number {
  return judgeRequestUsd(model, promptTokens, maxTokens)
    + judgeRequestUsd(model, promptTokens + judgePromptTokens(JUDGE_REPAIR_EXTRA_CHARS), maxTokens);
}

/**
 * `max_tokens` of a judge request of `promptTokens` on `model` under `capUsd`: the most in
 * [JUDGE_MIN_OUTPUT_TOKENS, JUDGE_MAX_OUTPUT_TOKENS] whose worst case (judgeWorstUsd: both requests, the
 * long-prompt tier included) fits the cap, never more than JUDGE_OUTPUT_SHARE of the window (a small
 * window keeps its share, even below the minimum). A free model gets the most the window allows. When
 * even the minimum does not fit (or the price is unknown, or the cap bounds nothing) it is the minimum,
 * and the judge is refused as over-cap with that worst case. Every estimate, every check and the request
 * itself use this one number.
 */
export function judgeOutputTokens(model: LiveModelInfo, promptTokens: number, capUsd: number): number {
  const most = judgeBudget(model).maxOutputTokens;
  const least = judgeMinOutputTokens(model);
  if (model.isFree) return most;
  if (model.priceUnknown === true || !validJudgeCap(capUsd)) return least;
  const fits = (maxTokens: number): boolean => judgeWorstUsd(model, promptTokens, maxTokens) <= capUsd;
  if (!fits(least)) return least;
  // The worst case grows with max_tokens: the largest fitting value, on the very sum the cap is checked with.
  let [low, high] = [least, most];
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

export interface JudgeEstimate {
  readonly model: string;
  readonly isFree: boolean;
  /** False when no price list knows the model: its worst case is Infinity and it is never sent. */
  readonly priceKnown: boolean;
  /** Estimated prompt tokens of the first request. */
  readonly promptTokens: number;
  /** Sent as `max_tokens` (judgeOutputTokens). */
  readonly maxTokens: number;
  /** Most the judge can spend: the first request and the repair request, each answering `maxTokens`. */
  readonly worstCaseUsd: number;
}

/** What the judge's worst case is computed for. */
export interface JudgeEstimateInput {
  /** The spend ceiling `max_tokens` is fitted under (judgeOutputTokens). */
  readonly capUsd: number;
  /**
   * The real prompt's size once it is built; absent, the model's whole prompt budget (what a race shows
   * before it starts, when the entries do not exist yet).
   */
  readonly promptChars?: number;
}

function estimateAt(model: LiveModelInfo, promptTokens: number, maxTokens: number): JudgeEstimate {
  const base = { model: model.ref, isFree: model.isFree, promptTokens, maxTokens };
  if (model.isFree) return { ...base, priceKnown: true, worstCaseUsd: 0 };
  if (model.priceUnknown === true) return { ...base, priceKnown: false, worstCaseUsd: Number.POSITIVE_INFINITY };
  return { ...base, priceKnown: true, worstCaseUsd: judgeWorstUsd(model, promptTokens, maxTokens) };
}

/**
 * The judge's worst case on `model` under `capUsd`, with the `max_tokens` the request is sent with
 * (judgeOutputTokens). A free model costs 0; the repair request carries the first prompt again plus a
 * short echo.
 */
export function estimateJudgeCost(model: LiveModelInfo, input: JudgeEstimateInput): JudgeEstimate {
  const promptTokens = judgePromptTokens(input.promptChars ?? judgeBudget(model).promptChars);
  return estimateAt(model, promptTokens, judgeOutputTokens(model, promptTokens, input.capUsd));
}

/**
 * The least a judge on `model` can be sent for: an empty prompt answering the least `max_tokens`. A cap
 * below it refuses every judge on that model, whatever the entries (the race checks it before it starts,
 * and the web compares it with its cap). It needs no cap: the room the cap gives only grows from here.
 */
export function judgeFloorCost(model: LiveModelInfo): JudgeEstimate {
  return estimateAt(model, 0, judgeMinOutputTokens(model));
}

/**
 * Whether the estimate fits the cap: a free model always fits a valid cap, an unknown price never fits,
 * and nothing fits a cap that is not a finite number of dollars, 0 or more (`Infinity <= Infinity`).
 */
export const judgeFitsCap = (estimate: JudgeEstimate, capUsd: number): boolean =>
  estimate.priceKnown && validJudgeCap(capUsd) && estimate.worstCaseUsd <= capUsd;

export interface JudgeModelProblem {
  readonly reason: "unknown-model" | "not-pinnable";
  readonly message: Localized;
}

/**
 * A local model without tool support: the judge sends no tools, but the embedded gateway refuses every
 * request to such a model (it only serves local models that can call tools), so it would always fail.
 */
export const localWithoutTools = (model: Pick<LiveModelInfo, "keyState" | "supportsTools">): boolean => model.keyState === "local" && !model.supportsTools;

/**
 * Checks a judge model: listed live and eligible (tools are not needed: the judge only answers, but the
 * local gateway serves only local models that can call tools), with a context window that holds the
 * judge's minimum prompt and its answer (a local model's is the gateway's num_ctx, `localWindow`), and
 * pinned: `targets(ref)` (session-window.ts gatewayModelTargets) must be exactly that model, so no other
 * model can answer in its name.
 */
export function judgeModelProblem(ref: string, live: readonly LiveModelInfo[], targets: (ref: string) => readonly string[], localWindow?: number): JudgeModelProblem | undefined {
  const listed = live.find((model) => model.ref === ref);
  const known = listed === undefined ? undefined : judgeView(listed, localWindow);
  if (known === undefined || !known.eligible || !modelRefSchema.safeParse(ref).success) {
    const why = unavailableReason(ref, live, { needsTools: false });
    return {
      reason: "unknown-model",
      message: { en: `Not available as a judge: ${why.en}. See freevibe models.`, es: `No disponible como juez: ${why.es}. Mira freevibe models.` },
    };
  }
  if (localWithoutTools(known)) {
    return {
      reason: "unknown-model",
      message: {
        en: `${ref} is a local model without tool support, and the local gateway only serves local models that can use tools: pick another judge.`,
        es: `${ref} es un modelo local sin herramientas y la pasarela local solo sirve modelos locales que las usan: elige otro juez.`,
      },
    };
  }
  if (!judgeContextFits(known)) {
    return {
      reason: "unknown-model",
      message: {
        en: `${ref} has too small a context window to read the entries and answer.`,
        es: `${ref} tiene una ventana de contexto demasiado pequeña para leer las entradas y responder.`,
      },
    };
  }
  const resolved = targets(ref);
  if (resolved.length === 1 && resolved[0] === ref) return undefined;
  return {
    reason: "not-pinnable",
    message: {
      en: `${ref} is a route, not one exact model, so another model could answer as the judge.`,
      es: `${ref} es una ruta, no un modelo exacto, así que otro modelo podría responder como juez.`,
    },
  };
}

/**
 * The judge for `auto`: among eligible, non-local models with a known price, a context window that holds
 * the judge, and a worst case that fits a valid cap (and that `pinnable` accepts), models not in the race first (a contestant may favour its own
 * work), then the strongest coder, then the strongest overall. Undefined when none fits.
 */
export function pickJudgeModel(
  live: readonly LiveModelInfo[],
  contestants: readonly string[],
  capUsd: number,
  estimate: (model: LiveModelInfo) => number = (model) => estimateJudgeCost(model, { capUsd }).worstCaseUsd,
  pinnable: (ref: string) => boolean = () => true,
): string | undefined {
  if (!validJudgeCap(capUsd)) return undefined;
  const racing = new Set(contestants);
  const fits = live.filter((model) => model.eligible && model.keyState !== "local" && model.priceUnknown !== true && judgeContextFits(model)
    && modelRefSchema.safeParse(model.ref).success && estimate(model) <= capUsd && pinnable(model.ref));
  const ranked = [...fits].sort((a, b) => Number(racing.has(a.ref)) - Number(racing.has(b.ref))
    || b.coding - a.coding || b.general - a.general || (a.ref < b.ref ? -1 : 1));
  return ranked[0]?.ref;
}
