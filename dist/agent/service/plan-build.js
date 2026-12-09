import { buildCustomPlan } from "../orchestrator/custom-planner.js";
import { billingBlocks, reachableModels } from "../spend.js";
import { billedTransport } from "../tools/advisor.js";
/**
 * How both clients build a /plan-uso plan (web spec §8.6): the quick plan is the data optimizer alone (no
 * planner call, no spend) from the saved strategy and cap; the custom plan makes one planner request on the
 * project's gateway with the planner the session's privacy allows (helpers.planner, §0.2-6). With the
 * session's spending the planner also obeys the paid rule (§3.4 T-PEND-5: a free session with no cap never
 * reaches a paid planner, spend.ts reachableModels; none at the cap) and its request is billed and counted
 * as a `planner` row; with no planner left the plan is the data plan (no request, no spend).
 */
/** What the quick plan asks the planner for: the saved strategy (and cap), in words its parser reads. */
const QUICK_PROMPTS = {
    balanced: "coding session",
    "free-first": "only free models",
    "best-quality": "best quality",
};
export function quickPlanPrompt(preference, budgetUsd) {
    const base = QUICK_PROMPTS[preference];
    return budgetUsd !== undefined ? `${base}, under ${budgetUsd}$` : base;
}
/** The planner the session may reach and afford, or undefined (then the data plan stands). */
function payablePlanner(spending, model) {
    if (model === undefined)
        return undefined;
    const billing = spending.billing();
    if (reachableModels(billing, spending.head(), [model]).length === 0)
        return undefined;
    return billingBlocks(billing, [model]) ? undefined : model;
}
function plannerHooks(sources) {
    const { spending } = sources;
    if (spending === undefined)
        return { transport: sources.transport, planner: sources.planner };
    return {
        transport: billedTransport(sources.transport, spending),
        // Privacy first (helpers.planner), then the paid rule.
        planner: (candidate) => payablePlanner(spending, sources.planner(candidate)),
    };
}
export function buildPlan(sources, request, signal) {
    const quick = request.kind === "quick";
    const prompt = request.kind === "custom" ? request.text : quickPlanPrompt(sources.preference(), sources.budgetUsd());
    const liveModels = sources.liveModels();
    const localInfo = sources.localInfo();
    return buildCustomPlan(sources.runtime(), {
        prompt,
        lang: sources.lang(),
        ...(localInfo ? { localInfo } : {}),
        ...(quick ? {} : plannerHooks(sources)),
        // The session already discovered its list; an empty one stays empty (no second discovery here).
        liveModels,
        marketCacheDir: sources.marketCacheDir,
        signal,
    });
}
