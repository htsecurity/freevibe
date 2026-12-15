import { isRecord } from "./wire-check.js";
const deliveries = new Map();
export function recordDelivery(pid, value) {
    if (value)
        deliveries.set(pid, value);
    else
        deliveries.delete(pid);
}
export function delivery(pid, project) {
    const session = launches.get(pid)?.session;
    if (project && (projectStatus(project) !== "quiet" || project.live === "closed" ||
        session && project.currentSession && project.currentSession !== session))
        deliveries.delete(pid);
    return deliveries.get(pid);
}
export function deliveryText(report, es) {
    switch (report.state) {
        case "sending": return es ? "Enviando…" : "Sending…";
        case "accepted": return es ? "Enviada" : "Sent";
        case "refused": return es ? "Sin enviar" : "Not sent";
        case "unknown": return es ? "Sin confirmación" : "Unconfirmed";
    }
}
const id = (s) => typeof s === "string" && /^[a-f0-9]{16}$/u.test(s);
const uint = (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
export function copyOf(raw) {
    if (!isRecord(raw) || !id(raw.pid) || !id(raw.parentPid) || raw.pid === raw.parentPid || !uint(raw.createdAt) || !uint(raw.files) || !uint(raw.skipped) || raw.unknownInitialCount !== undefined && raw.unknownInitialCount !== true
        || typeof raw.group !== "string" || !/^[a-f0-9]{24}$/u.test(raw.group) || !uint(raw.index) || raw.index < 1 || raw.index > 3)
        return;
    return raw;
}
export function copiesOf(v) {
    if (!isRecord(v) || !Array.isArray(v.copies) || v.copies.length > 48)
        return;
    const seen = new Set();
    const result = [];
    for (const item of v.copies) {
        const copy = copyOf(item);
        if (!copy || seen.has(copy.pid))
            return;
        seen.add(copy.pid);
        result.push(copy);
    }
    return result.sort((a, b) => b.createdAt - a.createdAt || a.index - b.index);
}
function isComparison(value, source) {
    if (!isRecord(value) || typeof value.original !== "string" || typeof value.proposal !== "string" ||
        value.original.length + value.proposal.length > 320000)
        return false;
    const save = value.saveAs;
    if (save === undefined)
        return true;
    return isRecord(save) && typeof save.path === "string" && save.path !== source && save.path.length <= 200 &&
        save.path.startsWith(source.slice(0, source.lastIndexOf(".")) + "-") && /^[ABC](?:-\d{1,2})?$/u.test(save.path.slice(source.lastIndexOf(".") + 1, save.path.lastIndexOf("."))) &&
        save.path.slice(save.path.lastIndexOf(".")) === source.slice(source.lastIndexOf(".")) && typeof save.token === "string" && /^[A-Za-z0-9_-]{43}$/u.test(save.token);
}
export function reviewOf(v) {
    if (!isRecord(v) || !id(v.parentPid) || !Array.isArray(v.changes) || v.changes.length > 600 || !uint(v.skipped))
        return;
    for (const c of v.changes)
        if (!isRecord(c) || typeof c.path !== "string" || !c.path || c.path.length > 200 ||
            !["add", "edit", "delete"].some(k => k === c.kind) || typeof c.conflict !== "boolean" ||
            c.compare !== undefined && (!c.conflict || c.kind !== "add" || c.token !== undefined || c.diff !== undefined || !isComparison(c.compare, c.path)) ||
            c.diff !== undefined && (typeof c.diff !== "string" || c.diff.length > 320000) ||
            c.token !== undefined && (typeof c.token !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(c.token) || c.conflict || c.kind === "delete" || !c.diff))
            return;
    return v;
}
let registry = [];
const launches = new Map();
export const allCopies = () => registry.slice();
export function registerCopies(copies) {
    registry = copies;
    const ids = new Set(copies.map(c => c.pid));
    for (const map of [deliveries, launches])
        for (const pid of map.keys())
            if (!ids.has(pid))
                map.delete(pid);
}
export function copyInfo(pid) { return registry.find(c => c.pid === pid); }
export function family(pid) { return registry.filter(c => c.parentPid === pid); }
export function rememberChoice(copy, session, pick) { launches.set(copy.pid, { session, ...pick }); }
export function sentChoice(pid, session) {
    const found = launches.get(pid);
    return found?.session === session ? found : undefined;
}
export const letter = (index) => "ABC"[index - 1] ?? "";
export const copyTitle = (index, es) => (es ? "Copia " : "Copy ") + letter(index);
export function displayName(project, es) {
    const found = copyInfo(project.pid);
    if (found)
        return copyTitle(found.index, es);
    const marker = /^Freevibe-([ABC])-[0-9a-f]{24}$/iu.exec(project.name);
    return marker ? (es ? "Copia " : "Copy ") + marker[1] : project.name;
}
export const isCopy = (pid, name) => !!copyInfo(pid) || !!name && /^Freevibe-[ABC]-[0-9a-f]{24}$/iu.test(name);
export function projectStatus(p) {
    return p?.pendingPrompt ? "waiting" : p?.running ? "running" : p?.activity?.state ?? "quiet";
}
