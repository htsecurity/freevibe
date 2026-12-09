import { isRecord, localizedOf, num, str } from "../project/wire-check.js";
function downloadRowOf(value) {
    if (!isRecord(value) || str(value.id) === undefined || str(value.name) === undefined)
        return undefined;
    const minMemoryGb = num(value.minMemoryGb);
    if (minMemoryGb === undefined || typeof value.fits !== "boolean" || typeof value.recommended !== "boolean")
        return undefined;
    const downloadGb = num(value.downloadGb);
    return {
        id: value.id, name: value.name, minMemoryGb, fits: value.fits, recommended: value.recommended,
        ...(downloadGb !== undefined ? { downloadGb } : {}),
    };
}
export function pullOf(value) {
    if (!isRecord(value) || str(value.model) === undefined || str(value.phase) === undefined)
        return undefined;
    const pct = num(value.pct);
    if (pct === undefined || (value.state !== "running" && value.state !== "done" && value.state !== "failed"))
        return undefined;
    const reason = localizedOf(value.reason);
    return { model: value.model, state: value.state, pct, phase: value.phase, ...(reason !== undefined ? { reason } : {}) };
}
/** The download half of `GET /models/local` (an older server without it: nothing to download). */
export function downloadsOf(data) {
    if (!isRecord(data))
        return { downloads: [] };
    const downloads = Array.isArray(data.downloads) ? data.downloads.flatMap((item) => downloadRowOf(item) ?? []) : [];
    const pull = pullOf(data.pull);
    return { downloads, ...(pull !== undefined ? { pull } : {}) };
}
/** `GET /models/local/setup`. */
export function pullStateOf(data) {
    if (!isRecord(data))
        return undefined;
    const pull = pullOf(data.pull);
    return pull !== undefined ? { pull } : {};
}
