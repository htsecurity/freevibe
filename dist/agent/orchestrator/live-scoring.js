import { optimizeTeam } from "../../models/optimizer.js";
const DEFAULT_HOURS = 4;
export function toPlanCandidate(m) {
    return {
        ref: m.ref,
        vendor: m.vendor,
        profile: {
            inputPer1M: m.inputPer1M,
            outputPer1M: m.outputPer1M,
            isFree: m.isFree,
            ...(m.cacheReadPer1M !== undefined ? { cacheReadPer1M: m.cacheReadPer1M } : {}),
        },
        tools: m.supportsTools,
        general: m.general,
        coding: m.coding,
        confidence: m.confidence,
        reasoning: m.reasoning,
        ...(m.paramsB !== undefined ? { paramsB: m.paramsB } : {}),
        eligible: m.eligible,
        keyed: m.keyState !== "keyless",
    };
}
/** Maps the user's words and saved preference onto an optimizer mode. */
export function planModeOf(prefs) {
    if (prefs.wantsFreeOnly || prefs.preference === "free-first" || prefs.budgetUsd === 0)
        return "free-only";
    if (prefs.preference === "best-quality")
        return "best";
    if (prefs.wantsCheapPremium)
        return "value";
    return "balanced";
}
/** Runs the optimizer; undefined when no team can be formed from the live models. */
export function optimizeLiveTeam(models, prefs) {
    const mode = planModeOf(prefs);
    const candidates = models.map(toPlanCandidate);
    const run = (m) => optimizeTeam({
        candidates,
        hours: prefs.hours ?? DEFAULT_HOURS,
        efforts: prefs.efforts ?? ["medium"],
        mode: m,
        ...(prefs.budgetUsd !== undefined && prefs.budgetUsd > 0 ? { budgetUsd: prefs.budgetUsd } : {}),
    });
    // A free-only user with no free model in some role still gets a team (shown as over budget).
    return run(mode) ?? (mode === "free-only" ? undefined : run("free-only"));
}
/** Picks the best model per role among every live model, falling back per role when none is usable. */
export function assignRolesFromLive(models, prefs, fallback = {}) {
    const result = optimizeLiveTeam(models, prefs);
    if (!result)
        return { ...fallback };
    return {
        architect: result.assignments.architect ?? fallback.architect,
        coder: result.assignments.coder ?? fallback.coder,
        advisor: result.assignments.advisor ?? fallback.advisor,
        worker: result.assignments.worker ?? fallback.worker,
        reviewer: result.assignments.reviewer ?? fallback.reviewer,
    };
}
