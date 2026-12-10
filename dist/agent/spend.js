/**
 * Spend accounting for the `/maxcost` ceiling: the price seam the loop gets (`CostOf`) and the rule
 * that a ceiling never blocks a free request.
 */
import { estimateTokens } from "./context.js";
/** `provider/model` → its parts; a bare id has an empty provider. */
export function splitRef(ref) {
    const slash = ref.indexOf("/");
    return slash < 0 ? { provider: "", model: ref } : { provider: ref.slice(0, slash), model: ref.slice(slash + 1) };
}
/** True when one token in and one out of `ref` costs nothing: only the sign matters here. */
function pricedFree(costOf, ref) {
    return costOf({ ...splitRef(ref), promptTokens: 1, completionTokens: 1, cachedTokens: 0 }) <= 0;
}
/**
 * True when every model a request may reach is free (the session's live price data, else the price
 * table). Unknown price is not free: with neither seam nothing counts as free.
 */
export function isFreeRequest(models, check) {
    if (models.length === 0)
        return false;
    return models.every((model) => check.paidModel?.(model) !== true
        && (check.freeModel?.(model) === true || (check.costOf !== undefined && pricedFree(check.costOf, model))));
}
/**
 * A saved ceiling as the app takes it. 0 is kept: a $0 ceiling means free models only (paid requests
 * stop, free ones never do), which is also what the role planner reads from `budgetUsd: 0`.
 */
export function savedCeiling(usd) {
    return usd !== undefined && Number.isFinite(usd) && usd >= 0 ? usd : undefined;
}
/** A ceiling above $0: the user accepted spending up to it (0 means free models only). */
export function acceptsSpending(meter) {
    return (meter.limit() ?? 0) > 0;
}
export function createSpendMeter(initialLimit) {
    let state = { spent: 0, limit: initialLimit };
    return {
        spent: () => state.spent,
        limit: () => state.limit,
        setLimit: (usd) => {
            state = { ...state, limit: usd };
        },
        add: (usd) => {
            if (Number.isFinite(usd) && usd > 0)
                state = { ...state, spent: state.spent + usd };
        },
        reached: () => state.limit !== undefined && state.spent >= state.limit,
    };
}
/** An interactive session without a /maxcost ceiling pauses every this many USD spent (premium cost fix item 5). */
export const SPEND_CHECKPOINT_USD = 5;
export function createSpendCheckpoint(everyUsd = SPEND_CHECKPOINT_USD) {
    const step = (spent) => (Number.isFinite(spent) && spent > 0 ? Math.floor(spent / everyUsd) : 0);
    let asked = 0;
    return {
        everyUsd,
        due: (spent) => step(spent) > asked,
        acknowledge: (spent) => {
            asked = Math.max(asked, step(spent));
        },
    };
}
/** An answer's usage as the meter bills it; `estimate` stands in for the counts the provider did not send. */
export function usageCounts(usage, estimate) {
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
export function paidLinksAllowed(billing, head) {
    const headPaid = billing.paidModel === undefined ? !isFreeRequest([head], billing) : billing.paidModel(head);
    return headPaid || acceptsSpending(billing.meter);
}
/**
 * `models` as a session on `head` may reach them: all of them, or only the free ones (paidLinksAllowed)
 * plus `head` itself, the model the user chose (it costs what the session already costs).
 */
export function reachableModels(billing, head, models) {
    return paidLinksAllowed(billing, head) ? models : models.filter((model) => model === head || isFreeRequest([model], billing));
}
/** True when the ceiling stops a request to `models` (free models never stop). */
export function billingBlocks(billing, models) {
    return billing.meter.reached() && !isFreeRequest(models, billing);
}
/** Errors that end a stream a provider already served (it charged for the prompt); errors before `served` cost nothing. */
export const UNFINISHED_ERRORS = new Set(["stream_broken", "stall", "aborted"]);
export function addToolProgress(chars, event) {
    return { ...chars, [event.index]: event.name.length + event.chars };
}
export function totalToolArgChars(chars) {
    return Object.values(chars).reduce((sum, n) => sum + n, 0);
}
/**
 * What a served request that broke, stalled or was aborted is billed. The prompt: `promptEstimate` (the
 * calibrated estimate where there is one), all of it priced as a cache write, no cache credit: the most the
 * provider can charge for it, so /maxcost and the $5 checkpoint over-count rather than under-count. The
 * output: every character it had generated, text, reasoning and tool-call arguments.
 */
export function unfinishedCounts(promptEstimate, outputChars) {
    return { promptTokens: promptEstimate, completionTokens: estimateTokens(outputChars), cachedTokens: 0, cacheWriteTokens: promptEstimate };
}
/**
 * Adds one answer of `ref` (`provider/model`, the model that served it) to the meter; returns its estimated
 * cost. `requested`: the model id asked of that provider when the answer named another one (CallUsage.requested).
 */
export function billAnswer(billing, ref, tokens, requested) {
    if (billing.costOf === undefined)
        return 0;
    const cost = billing.costOf({ ...splitRef(ref), ...(requested === undefined ? {} : { requested }), ...tokens });
    billing.meter.add(cost);
    return cost;
}
