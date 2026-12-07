/**
 * A session's fallback chain (A3): the chosen model first, then alternates. The loop registers the part
 * of the chain it still wants as one in-memory gateway route and sends that alias, so the gateway's own
 * failover and benches apply: a benched or rate-limited model is skipped within the same request.
 *
 * The chain is computed once per model and kept; a new session (controller.open) builds a new router.
 */
export const SESSION_ROUTE_PREFIX = "freevibe/session-";
let nextRouteId = 1;
/** Each session (subtask children included) gets its own alias, so one never overwrites another's. */
function newAlias() {
    const alias = `${SESSION_ROUTE_PREFIX}${nextRouteId}`;
    nextRouteId += 1;
    return alias;
}
/** Each model once, in order, blanks dropped. */
export function uniqueModels(models) {
    const kept = models.filter((model) => model !== undefined && model.trim() !== "");
    return kept.filter((model, index) => kept.indexOf(model) === index);
}
export function createSessionRoute(registry, chainFor) {
    const alias = newAlias();
    const chains = new Map();
    return {
        chain(model) {
            const known = chains.get(model);
            if (known !== undefined)
                return known;
            const chain = uniqueModels([model, ...chainFor(model)]);
            chains.set(model, chain);
            return chain;
        },
        register(models) {
            registry.setSessionRoute(alias, models);
            return alias;
        },
        release() {
            registry.clearSessionRoute(alias);
        },
    };
}
