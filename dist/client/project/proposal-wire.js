import { reportOf, reviewersOf } from "./guard-wire.js";
import { isRecord } from "./wire-check.js";
const validTicket = (v) => typeof v === "string" && /^[a-f0-9]{32}$/u.test(v);
export function catalogOf(data) {
    const reviewers = reviewersOf(data);
    if (!reviewers || !isRecord(data) || typeof data.partial !== "boolean" ||
        !Array.isArray(data.files) || data.files.length > 3000 || !data.files.every((path) => typeof path === "string" && path.length <= 256))
        return;
    return { reviewers, files: data.files, partial: data.partial };
}
export function preparedOf(data) {
    if (isRecord(data) && validTicket(data.ticket) && typeof data.packet === "string" && data.packet.length <= 58_000) {
        return { ticket: data.ticket, packet: data.packet };
    }
    return;
}
export function patchOf(data) {
    if (isRecord(data) && typeof data.patch === "string" && data.patch.length < 24_000 && data.patch.startsWith("--- a/"))
        return data.patch;
    return;
}
export function batchOf(data) {
    if (!isRecord(data) || !validTicket(data.ticket) || !Array.isArray(data.lanes) || data.lanes.length !== 2)
        return;
    const lanes = [];
    for (const entry of data.lanes) {
        if (!isRecord(entry) || (entry.who !== "codex" && entry.who !== "claude") || lanes.some(l => l.who === entry.who))
            return;
        const { who, phase } = entry;
        if (phase === "working" || phase === "failed" || phase === "invalid")
            lanes.push({ who, phase });
        else if (phase === "ready") {
            const report = reportOf(entry.report);
            if (!report || report.changes.length !== 1 || typeof entry.summary !== "string" || entry.summary.length > 280 ||
                typeof entry.text !== "string" || entry.text.length > 14_000)
                return;
            lanes.push({ who, phase, text: entry.text, summary: entry.summary, report });
        }
        else
            return;
    }
    return { ticket: data.ticket, lanes };
}
