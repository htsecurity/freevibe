const DAY_MS = 86_400_000;
/** Released within this window counts as current; older ones fill in only when too few are recent. */
export const RECENT_WINDOW_MS = 180 * DAY_MS;
/** Output price (USD per 1M tokens) up to which a paid model counts as cheap. */
export const CHEAP_MAX_OUTPUT_PER_1M = 3;
export const PICKS_PER_GROUP = 2;
export const RECOMMENDATION_GROUPS = ["free", "cheap", "premium"];
export function groupOf(model) {
    if (model.isFree)
        return "free";
    return model.outputPer1M <= CHEAP_MAX_OUTPUT_PER_1M ? "cheap" : "premium";
}
function usable(model) {
    return model.eligible && model.supportsTools && !model.expiresSoon && !model.superseded;
}
function isRecent(model, now) {
    return model.createdMs === undefined || now - model.createdMs <= RECENT_WINDOW_MS;
}
/** The same model offered by two providers (or as two ids) counts once. */
function identity(model) {
    return model.marketId?.replace(/:[a-z0-9-]+$/iu, "") ?? `${model.vendor}/${model.displayName}`.toLowerCase();
}
function byScore(a, b) {
    return b.coding - a.coding || b.general - a.general || a.outputPer1M - b.outputPer1M;
}
function pick(models, now) {
    const seen = new Set();
    const unique = [...models].sort(byScore).filter((model) => {
        const key = identity(model);
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
    const recent = unique.filter((model) => isRecent(model, now));
    const older = unique.filter((model) => !isRecent(model, now));
    return [...recent, ...older].slice(0, PICKS_PER_GROUP);
}
/** Up to two per group, best first: free, then cheap, then premium. */
export function recommendModels(models, now) {
    const candidates = models.filter(usable);
    return RECOMMENDATION_GROUPS.flatMap((group) => pick(candidates.filter((model) => groupOf(model) === group), now).map((model) => ({ group, model })));
}
