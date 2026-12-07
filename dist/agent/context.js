/**
 * Context budget (spec §6.3): the window W, the reserve and limit, the character estimate with its
 * per-provider calibration, pruning before every request, the automatic-summary decision, /compactar,
 * the silent-truncation detector and the context-overflow matcher.
 *
 * Pure: no transport, no serialization (history.ts owns the wire form). Every function returns new
 * values; nothing passed in is changed.
 */
import { attemptLedger, toolResultsById } from "./attempt-ledger.js";
export const CHARS_PER_TOKEN = 4;
/** W unknown: a soft budget computed as if W were this (§4.7 "32k assumed"); no automatic summary. */
export const ASSUMED_WINDOW = 32_768;
/** W ≤ this is the compact profile (§6.1, §4.1). */
export const COMPACT_WINDOW_MAX = 8_192;
/** W ≥ this is the standard profile (prompt.ts STANDARD_RULES). An unknown W stays on the full profile. */
export const STANDARD_WINDOW_MIN = 32_768;
export const RESERVE_MIN = 1_024;
export const RESERVE_MAX = 8_192;
/** Step 1 keeps this many newest tool results up to KEEP_SMALL_WINDOW (1 when pruning hard). */
export const KEEP_TOOL_RESULTS = 3;
/** Step 1 keeps this many newest tool results from KEEP_LARGE_WINDOW up. */
export const KEEP_TOOL_RESULTS_LARGE = 12;
/** At or below this window step 1 keeps KEEP_TOOL_RESULTS; between the two it scales linearly. */
export const KEEP_SMALL_WINDOW = 32_768;
export const KEEP_LARGE_WINDOW = 128_000;
/** Step 2 keeps this many newest message groups, besides the first and the last user message. */
export const KEEP_LAST_GROUPS = 2;
export const OMITTED_TOOL_RESULT = "[omitted to save space — call read_file again if you need it]";
/**
 * Step 1 leaves tool results of at most this many characters as they are, and does not count them towards
 * the kept results: swapping a short result ("Created w1.ts (80 lines).") for the longer marker grew the
 * prompt and changed its start, so the provider's cache was rewritten for nothing. Above the marker's length,
 * so an omitted result always shrinks the prompt.
 */
export const OMIT_MIN_CHARS = 200;
/** Rough per-message overhead of the wire form (role, ids, punctuation), in characters. */
export const MESSAGE_OVERHEAD_CHARS = 16;
/** The auto summary is turned off for the session after this many failures in a row. */
export const SUMMARY_MAX_FAILURES = 3;
/** Step 2 drops in steps of this share of its target, so the kept part runs from about 0.65 of it up to it. */
export const DROP_STEP_SHARE = 0.35;
/** Step 2's level keeps at least this share of the target (calibrated), whatever the ratio (lead decision F3). */
export const DROP_KEEP_FLOOR = 0.6;
const PRUNE_AT = 0.8;
const HARD_TARGET = 0.5;
const SUMMARY_AT = 0.7;
const TRUNCATION_RATIO = 0.6;
const TRUNCATION_FILL = 0.8;
const CALIBRATION_MIN = 0.5;
const CALIBRATION_MAX = 2;
const CALIBRATION_WEIGHT = 0.5;
const positive = (n) => n !== undefined && Number.isFinite(n) && n > 0;
/**
 * W in order of preference (§6.3). When /api/ps disagrees with num_ctx, /api/ps wins: it is what the
 * model really loaded. The catalog minimum counts only when every ready candidate has a sourced value.
 */
export function resolveWindow(sources) {
    if (positive(sources.numCtx)) {
        return positive(sources.psContextLength) ? { window: sources.psContextLength, source: "ps" } : { window: sources.numCtx, source: "num_ctx" };
    }
    if (positive(sources.psContextLength))
        return { window: sources.psContextLength, source: "ps" };
    const contexts = sources.candidateContexts ?? [];
    if (contexts.length > 0 && contexts.every(positive))
        return { window: Math.min(...contexts), source: "catalog" };
    return { source: "unknown" };
}
export function isCompactProfile(window) {
    return window !== undefined && window <= COMPACT_WINDOW_MAX;
}
export function isStandardProfile(window) {
    return window !== undefined && window >= STANDARD_WINDOW_MIN;
}
export function budgetFor(window) {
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
export function entryChars(entry) {
    switch (entry.role) {
        case "user":
        case "note":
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
export function estimateChars(parts) {
    const tools = parts.tools !== undefined && parts.tools.length > 0 ? JSON.stringify(parts.tools).length : 0;
    return parts.system.length + MESSAGE_OVERHEAD_CHARS + tools + parts.history.reduce((sum, entry) => sum + entryChars(entry), 0);
}
/** Tokens from characters (÷ 4), times the provider's calibration ratio. Always shown with `~`. */
export function estimateTokens(chars, ratio = 1) {
    return Math.ceil((chars / CHARS_PER_TOKEN) * ratio);
}
export const EMPTY_CALIBRATION = Object.freeze({ ratios: Object.freeze({}) });
export function calibrationRatio(calibration, provider) {
    return Object.hasOwn(calibration.ratios, provider) ? sanitizeRatio(calibration.ratios[provider]) : 1;
}
/** A usable calibration ratio: finite and positive, clamped to 0.5–2; anything else is 1. */
export function sanitizeRatio(ratio) {
    if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0)
        return 1;
    return Math.min(CALIBRATION_MAX, Math.max(CALIBRATION_MIN, ratio));
}
/**
 * §6.3 detector: prompt_tokens < 0.6 × estimate while the request was nearly full. The estimate is the
 * calibrated one (raw × ratio), like the planner's. "Nearly full" is judged against the planner's own
 * limit, 0.8 × L from budgetFor (the assumed 32k when W is unknown), not 0.8 × W: planRequest never
 * sends more than L ≤ 0.75 W for W ≤ 32k, so a 0.8 W threshold could never fire on a request it sent.
 * A count of 0 means "not reported" and never trips it.
 */
export function detectSilentTruncation(sample) {
    if (!Number.isFinite(sample.estimate) || !Number.isFinite(sample.promptTokens) || sample.promptTokens <= 0)
        return false;
    const estimate = sample.estimate * sanitizeRatio(sample.ratio);
    const limit = budgetFor(sample.window).limit;
    return sample.promptTokens < TRUNCATION_RATIO * estimate && estimate > TRUNCATION_FILL * limit;
}
/**
 * Folds one observed usage into the provider's ratio (a moving average, clamped to 0.5–2). A sample
 * the detector flags is never used: a truncated prompt would shrink every later estimate and pruning
 * would stop firing. Non-finite or non-positive counts are ignored.
 */
export function recordUsage(calibration, sample) {
    const usable = Number.isFinite(sample.estimate) && Number.isFinite(sample.promptTokens) && sample.estimate > 0 && sample.promptTokens > 0;
    if (!usable || detectSilentTruncation(sample))
        return calibration;
    const observed = sanitizeRatio(sample.promptTokens / sample.estimate);
    const previous = Object.hasOwn(calibration.ratios, sample.provider) ? calibration.ratios[sample.provider] : undefined;
    const ratio = previous === undefined ? observed : sanitizeRatio(previous) * (1 - CALIBRATION_WEIGHT) + observed * CALIBRATION_WEIGHT;
    return { ratios: { ...calibration.ratios, [sample.provider]: ratio } };
}
/* ───────────────────────── Pruning ───────────────────────── */
/** How many newest tool results step 1 keeps for a window: 3 up to 32k, 12 from 128k, linear in between. */
export function keepToolResultsFor(window) {
    if (!positive(window) || window <= KEEP_SMALL_WINDOW)
        return KEEP_TOOL_RESULTS;
    if (window >= KEEP_LARGE_WINDOW)
        return KEEP_TOOL_RESULTS_LARGE;
    const share = (window - KEEP_SMALL_WINDOW) / (KEEP_LARGE_WINDOW - KEEP_SMALL_WINDOW);
    return Math.round(KEEP_TOOL_RESULTS + share * (KEEP_TOOL_RESULTS_LARGE - KEEP_TOOL_RESULTS));
}
/**
 * How far step 1's boundary moves at once: half the kept results (at least 1). Provider caches reuse the
 * unchanged start of the previous request, so a boundary that moved one result per request rewrote every
 * kept result each time (cache writes at 1.25x input); in chunks most requests start unchanged.
 */
export function pruneChunkFor(keep) {
    return Math.max(1, Math.floor(keep / 2));
}
/** A tool result step 1 may omit: longer than OMIT_MIN_CHARS (so never the marker itself). */
const omittable = (entry) => entry.role === "tool" && entry.content.length > OMIT_MIN_CHARS;
/**
 * Step 1: tool results older than the newest `keep` become the omitted marker (pairs stay intact). With
 * `chunk` > 1 the omitted count is rounded up to a multiple of it, so between keep - chunk + 1 and keep stay.
 * Only results longer than OMIT_MIN_CHARS are omitted or counted: short ones stay and never move the boundary.
 */
export function omitOldToolResults(history, keep, chunk = 1) {
    const toolIndexes = history.flatMap((entry, i) => (omittable(entry) ? [i] : []));
    const over = Math.max(0, toolIndexes.length - keep);
    const step = Math.max(1, Math.floor(chunk));
    const old = new Set(toolIndexes.slice(0, Math.min(toolIndexes.length, Math.ceil(over / step) * step)));
    const next = history.map((entry, i) => (old.has(i) && entry.role === "tool" ? { ...entry, content: OMITTED_TOOL_RESULT } : entry));
    return { history: next, omitted: old.size };
}
/** Message groups: a user message, or an assistant message with the tool results that follow it. */
export function groupHistory(history) {
    return history.reduce((groups, entry) => {
        const last = groups[groups.length - 1];
        if (entry.role === "tool" && last !== undefined && last[0]?.role === "assistant")
            return [...groups.slice(0, -1), [...last, entry]];
        return [...groups, [entry]];
    }, []);
}
/** The kept groups in order, with the ledger (if any) where the first dropped group was. */
function assemble(groups, kept, ledgerFor) {
    const keptSet = new Set(kept);
    const droppedIndexes = groups.map((_, i) => i).filter((i) => !keptSet.has(i));
    const ledger = droppedIndexes.length === 0 ? undefined : ledgerFor?.(droppedIndexes.map((i) => groups[i] ?? []));
    const at = ledger === undefined ? -1 : kept.findIndex((k) => k > (droppedIndexes[0] ?? 0));
    return kept.flatMap((k, i) => [...(i === at && ledger !== undefined ? [ledger] : []), ...(groups[k] ?? [])]);
}
/**
 * Step 2: drops the oldest whole groups until the estimate fits `target`. Never dropped: the first user
 * message, the last user message and the newest KEEP_LAST_GROUPS groups. An assistant tool_calls
 * message always goes with its results. With `ledgerFor`, the note it builds for the dropped groups
 * takes their place and counts towards `target`; `dropped` counts only the removed entries.
 */
export function dropOldGroups(history, fits, ledgerFor) {
    const groups = groupHistory(history);
    const firstUser = groups.findIndex((group) => group[0]?.role === "user");
    const lastUser = groups.findLastIndex((group) => group[0]?.role === "user");
    const protectedFrom = Math.max(0, groups.length - KEEP_LAST_GROUPS);
    let kept = groups.map((_, i) => i);
    let dropped = 0;
    for (let i = 0; i < protectedFrom && !fits(assemble(groups, kept, ledgerFor)); i += 1) {
        if (i === firstUser || i === lastUser)
            continue;
        dropped += groups[i]?.length ?? 0;
        kept = kept.filter((k) => k !== i);
    }
    return { history: assemble(groups, kept, ledgerFor), dropped };
}
/**
 * The raw (uncalibrated) size step 2 drops the history under: `raw` minus as many whole steps
 * (DROP_STEP_SHARE x target) as it takes to get under the target (target / ratio in raw tokens).
 * planRequest re-plans the whole stored history before every request, so dropping to exactly the target
 * dropped one more group, and changed the prompt's start, on every request. With whole steps the amount
 * dropped stays the same while the history grows by less than a step, and the same oldest groups go: the
 * provider's cache keeps reading the prompt's start between moves. The steps are raw sizes, so the
 * calibration ratio (which moves with every answer's usage) only picks how many steps, never where they
 * end. Stateless, like step 1's chunks: reopen and /reanudar plan the same way. A level whose calibrated
 * size (level x ratio) would fall under `floor` is taken on a grid of half steps instead (then quarters...):
 * the grids nest, so the amount dropped still only grows with `raw`, and at a high ratio the kept part stays
 * near 0.65 of the target instead of falling to 0.3 of it (lead decision F3).
 */
export function dropFitLevel(raw, target, ratio = 1, floor = 0) {
    const r = sanitizeRatio(ratio);
    for (let step = Math.max(1, Math.floor(DROP_STEP_SHARE * target));; step = Math.max(1, Math.floor(step / 2))) {
        const level = raw - Math.ceil(Math.max(0, raw - target / r) / step) * step;
        if (level * r >= floor || step === 1)
            return level;
    }
}
/**
 * The lowest step 1 level (keep, keep - chunk, ...) that is at least `chunk`. A level keeps between
 * level - chunk + 1 and level results (the omitted count is rounded up to a chunk), so this floor always
 * keeps the newest result: a level under `chunk` (1 at keep 11, chunk 5) omitted every result 4 times in 5.
 */
function lowestKeep(keep, chunk) {
    return keep - Math.floor(Math.max(0, keep - chunk) / chunk) * chunk;
}
/**
 * Step 1 for cache-friendly (paid) requests: the levels keep, keep - chunk, ... down to lowestKeep, the first
 * whose result fits. Every level omits a multiple of `chunk` past the same grid, so moving down a level never
 * brings an omitted result back, and the history shrinks by more omitted results before any group is dropped.
 */
function omitToFit(history, keep, chunk, fits) {
    const floor = lowestKeep(keep, chunk);
    let level = keep;
    let step1 = omitOldToolResults(history, level, chunk);
    while (level - chunk >= floor && !fits(step1.history)) {
        level -= chunk;
        step1 = omitOldToolResults(history, level, chunk);
    }
    return step1;
}
/**
 * Step 2 for cache-friendly (paid) requests. Its boundary (dropFitLevel) comes from the envelope: the history
 * with exactly lowestKeep results kept, which only grows with the history, unlike step 1's output, which
 * shrinks at every chunk move. Measured on step 1's output a chunk move took the estimate under the target,
 * step 2 stopped and every dropped group came back, to go again a few requests later (review N1). The drop
 * applies even when step 1 alone fits; the oldest groups are the same in both, so dropping them takes the
 * same tokens from each (`offset` is the constant gap).
 */
function dropInSteps(input) {
    const envelope = input.rawOf(omitOldToolResults(input.history, lowestKeep(input.keep, input.chunk)).history);
    const level = dropFitLevel(envelope, input.target, input.ratio, input.floor);
    if (envelope <= level && input.estimateOf(input.step1) <= input.target)
        return { history: input.step1, dropped: 0 };
    const offset = envelope - input.rawOf(input.step1);
    return dropOldGroups(input.step1, (h) => input.rawOf(h) + offset <= level && input.estimateOf(h) <= input.target, input.ledgerFor);
}
/** The §6.3 steps run before every request. Estimates are in calibrated tokens. */
export function planRequest(input) {
    const ratio = sanitizeRatio(input.ratio);
    const rawOf = (history) => estimateTokens(estimateChars({ ...input, history }));
    const estimateOf = (history) => estimateTokens(estimateChars({ ...input, history }), ratio);
    const limit = input.budget.limit;
    const target = input.hard === true ? Math.floor(HARD_TARGET * limit) : limit;
    const first = estimateOf(input.history);
    if (input.hard !== true && first <= PRUNE_AT * limit) {
        return { kind: "send", history: input.history, estimate: first, rawEstimate: rawOf(input.history), omitted: 0, dropped: 0 };
    }
    const keep = input.hard === true ? 1 : keepToolResultsFor(input.budget.window);
    const chunk = input.hard === true ? 1 : pruneChunkFor(keep);
    // Hard pruning is a one-off after an overflow, and a free request has no cache to keep: both drop to exactly the target.
    const stepped = input.hard !== true && input.stepDrops === true;
    const fitsTarget = (h) => estimateOf(h) <= target;
    const step1 = stepped ? omitToFit(input.history, keep, chunk, fitsTarget) : omitOldToolResults(input.history, keep, chunk);
    // The ledger reads the original results: step 1 may already have replaced them with the marker.
    const results = toolResultsById(input.history);
    const ledgerFor = (dropped) => attemptLedger(dropped, results);
    const step2 = stepped
        ? dropInSteps({ history: input.history, step1: step1.history, keep, chunk, target, ratio, floor: Math.max(DROP_KEEP_FLOOR * target, HARD_TARGET * limit), rawOf, estimateOf, ledgerFor })
        : fitsTarget(step1.history) ? { history: step1.history, dropped: 0 } : dropOldGroups(step1.history, fitsTarget, ledgerFor);
    const estimate = estimateOf(step2.history);
    if (estimate > limit)
        return { kind: "too-big", estimate, limit };
    return { kind: "send", history: step2.history, estimate, rawEstimate: rawOf(step2.history), omitted: step1.omitted, dropped: step2.dropped };
}
/** Automatic summary: W known, estimate > 0.7 L after pruning, once per turn, off after 3 failures in a row. */
export function shouldAutoSummarize(budget, estimate, state) {
    return budget.known && estimate > SUMMARY_AT * budget.limit && !state.summarizedThisTurn && state.failuresInRow < SUMMARY_MAX_FAILURES;
}
/** The /compactar (and automatic) summary request: sent as the last user message, after the loop's request (tools included, R4-1). */
export const SUMMARY_INSTRUCTION = [
    "Summarize the conversation so far so the work can continue from the summary alone.",
    "Use these sections: Objective; Requirements; Decisions; Work state; Next move; Relevant files (at most 15); Important context.",
    "Do not call tools. Preserve exact file paths.",
].join("\n");
const SUMMARY_PREFIX = "[Summary of the earlier conversation]";
/** The history to send for a summary: the current history plus the summary instruction. */
export function summaryRequestHistory(history) {
    return [...history, { role: "user", text: SUMMARY_INSTRUCTION }];
}
/** The history after a successful summary: one user message holding it. */
export function compactedHistory(summary) {
    return [{ role: "user", text: `${SUMMARY_PREFIX}\n${summary.trim()}` }];
}
/* ───────────────────────── Overflow errors ───────────────────────── */
const OVERFLOW = /context|too long|maximum.*tokens|exceed|413/i;
/** A passed-through 400/413 whose body says the context is too long: prune hard and retry once (§6.3). */
export function isContextOverflow(error) {
    if (error.kind !== "http")
        return false;
    if (error.status === 413)
        return true;
    return error.status === 400 && OVERFLOW.test(error.message);
}
