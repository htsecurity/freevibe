export function initialForm(models) {
    return { task: "", picked: models.defaults.slice(0, models.maxLanes), maxCostUsd: models.caps.maxCostUsd, maxRequests: models.caps.maxRequests, minutes: models.caps.minutes, check: "", pid: "" };
}
/**
 * What the run can spend at most, as the server works it out (src/arena/models.ts estimateWorstCase): each
 * paid lane may spend its share of the cap (the cap split evenly, rounded down to a millionth), and all
 * together never more than the cap. Free lanes spend nothing.
 */
export function worstCase(state, models) {
    const lanes = state.picked.length;
    if (lanes === 0)
        return 0;
    const paid = state.picked.filter((ref) => models.find((model) => model.ref === ref)?.free !== true).length;
    const perLane = Math.min(Math.floor((state.maxCostUsd / lanes) * 1_000_000) / 1_000_000, state.maxCostUsd);
    return Math.min(state.maxCostUsd, paid * perLane);
}
export function requestOf(state) {
    const check = state.check.trim();
    return {
        task: state.task.trim(), models: state.picked,
        caps: { maxCostUsd: state.maxCostUsd, maxRequests: state.maxRequests, minutes: state.minutes },
        ...(check !== "" ? { check } : {}), ...(state.pid !== "" ? { pid: state.pid } : {}),
    };
}
