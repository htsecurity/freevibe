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
    const paid = state.picked.filter(ref => apiPaid(ref, models)).length;
    const perLane = Math.min(Math.floor((state.maxCostUsd / lanes) * 1_000_000) / 1_000_000, state.maxCostUsd);
    return Math.min(state.maxCostUsd, paid * perLane);
}
export function requestOf(state, models) {
    const check = state.check.trim();
    return {
        task: state.task.trim(), models: state.picked,
        ...(models && { paidRates: models.filter(row => !row.free && !row.account && state.picked.includes(row.ref))
                .map(row => ({ model: row.ref, inputPer1M: row.inPer1M, outputPer1M: row.outPer1M })) }),
        caps: { maxCostUsd: state.maxCostUsd, maxRequests: state.maxRequests, minutes: state.minutes },
        ...(check !== "" ? { check } : {}), ...(state.pid !== "" ? { pid: state.pid } : {}),
    };
}
/** A plan has a quota; it is neither a zero-price provider nor a paid API key. */
export function apiPaid(ref, models) {
    const match = models.find(row => row.ref === ref);
    return match?.free !== true && !match?.account;
}
const normalize = (value) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export function matchesModel(row, filter, query) {
    const paid = !row.account && !row.free;
    if (filter === "free" && !row.free || filter === "paid" && !paid || filter === "account" && !row.account
        || filter === "premium" && (!paid || !row.premium))
        return false;
    const labels = row.account ? "cuenta mis cuentas suscripcion mi plan account my accounts subscription" :
        row.free ? "free gratis" : "api de pago paid" + (row.premium ? " premium" : "");
    const text = normalize([row.name, row.providerName, row.ref, labels].join(" "));
    return normalize(query).split(/\s+/u).every(word => text.includes(word));
}
export function remainingPicks(picked, rows, max) {
    const known = new Set(rows.map(row => row.ref));
    return [...new Set(picked.filter(ref => known.has(ref)))].slice(0, max);
}
