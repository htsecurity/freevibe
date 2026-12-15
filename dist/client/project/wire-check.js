export const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
export const str = (value) => (typeof value === "string" ? value : undefined);
export const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const OPAQUE = /^[A-Za-z0-9_-]{22}$/u;
const PID = /^[0-9a-f]{16}$/u;
const MODES = new Set(["ask", "auto-edit", "auto", "full", "accept-all", "plan"]);
const EFFORTS = new Set(["low", "medium", "high", "max"]);
const TONES = new Set(["normal", "careful", "danger"]);
export function localizedOf(value) {
    return isRecord(value) && typeof value.es === "string" && typeof value.en === "string" ? { es: value.es, en: value.en } : undefined;
}
/** Every element checked; one bad element drops the whole list. */
function listOf(value, check) {
    if (!Array.isArray(value))
        return undefined;
    const items = value.map(check);
    return items.every((item) => item !== undefined) ? items : undefined;
}
function optionOf(value) {
    if (!isRecord(value) || typeof value.value !== "string")
        return undefined;
    const label = localizedOf(value.label);
    if (label === undefined)
        return undefined;
    const note = isRecord(value.note) ? localizedOf(value.note.prompt) : undefined;
    const field = isRecord(value.field) ? localizedOf(value.field.label) : undefined;
    const maxLength = isRecord(value.field) ? num(value.field.maxLength) : undefined;
    return {
        value: value.value,
        label,
        ...(localizedOf(value.detail) !== undefined ? { detail: localizedOf(value.detail) } : {}),
        ...(value.tone === "danger" || value.tone === "normal" ? { tone: value.tone } : {}),
        ...(note !== undefined && isRecord(value.note) ? { note: { prompt: note, required: value.note.required === true } } : {}),
        ...(field !== undefined ? { field: { kind: "text", label: field, maxLength: maxLength ?? 120 } } : {}),
        ...(value.requires === "full-diff" ? { requires: "full-diff" } : {}),
    };
}
function cardOf(value) {
    if (!isRecord(value))
        return undefined;
    const title = localizedOf(value.title);
    const body = listOf(value.body, localizedOf);
    const options = listOf(value.options, optionOf);
    const tone = str(value.tone);
    const keyGuardMs = num(value.keyGuardMs) ?? 0;
    if (title === undefined || body === undefined || options === undefined || tone === undefined || !TONES.has(tone))
        return undefined;
    if (typeof value.defaultValue !== "string" || typeof value.cancelValue !== "string" || keyGuardMs < 0)
        return undefined;
    return { title, body, options, tone: tone, defaultValue: value.defaultValue, cancelValue: value.cancelValue, keyGuardMs };
}
function scopeOf(value) {
    if (!isRecord(value))
        return undefined;
    if (value.kind === "hub")
        return { kind: "hub" };
    return value.kind === "project" && typeof value.pid === "string" ? { kind: "project", pid: value.pid } : undefined;
}
/** A pending prompt (§2.7 PromptWire). Unlike an S4 consent, its cancel value need not be an offered option. */
export function promptOf(value) {
    if (!isRecord(value) || typeof value.id !== "string" || !OPAQUE.test(value.id) || typeof value.kind !== "string")
        return undefined;
    const card = cardOf(value.card);
    const scope = scopeOf(value.scope);
    const createdAt = num(value.createdAt);
    if (card === undefined || scope === undefined || createdAt === undefined || (value.lifetime !== "turn" && value.lifetime !== "ui"))
        return undefined;
    return {
        id: value.id, kind: value.kind, scope, lifetime: value.lifetime, card, createdAt,
        ...(isRecord(value.detail) ? { detail: value.detail } : {}),
        ...(num(value.expiresAt) !== undefined ? { expiresAt: num(value.expiresAt) } : {}),
    };
}
export function frameOf(value) {
    if (!isRecord(value) || !Number.isInteger(value.seq) || value.seq < 0 || num(value.at) === undefined)
        return undefined;
    if (!isRecord(value.e) || typeof value.e.type !== "string")
        return undefined;
    return { seq: value.seq, at: value.at, ...(typeof value.session === "string" ? { session: value.session } : {}), e: value.e };
}
const optionalNum = (value) => value === undefined || num(value) !== undefined;
/** One status-line meter (P76): the fields meterText reads, each of its type; anything else is dropped. */
function statusMeterOf(value) {
    if (!isRecord(value) || typeof value.provider !== "string" || !isRecord(value.meter))
        return undefined;
    const meter = value.meter;
    const shaped = typeof meter.unit === "string" && typeof meter.window === "string" && num(meter.used) !== undefined && typeof meter.basis === "string" && typeof meter.shared === "boolean";
    return shaped && optionalNum(meter.limit) && optionalNum(meter.remaining) && optionalNum(meter.observedAt) ? value : undefined;
}
const statusMetersOf = (value) => (Array.isArray(value) ? value : []).flatMap((item) => {
    const meter = statusMeterOf(item);
    return meter === undefined ? [] : [meter];
});
export function statusOf(value) {
    if (!isRecord(value) || typeof value.model !== "string" || typeof value.mode !== "string" || !MODES.has(value.mode))
        return undefined;
    if (typeof value.chatOnly !== "boolean" || typeof value.running !== "boolean")
        return undefined;
    const effort = typeof value.effort === "string" && EFFORTS.has(value.effort) ? value.effort : undefined;
    const sandbox = value.sandbox === "online" || value.sandbox === "offline" ? value.sandbox : undefined;
    return {
        ...value,
        vision: value.vision === true ? true : undefined,
        turnRequests: num(value.turnRequests) ?? 0,
        meters: statusMetersOf(value.meters),
        ...(effort === undefined ? { effort: undefined } : {}),
        ...(sandbox === undefined ? { sandbox: undefined } : {}),
        ...(value.noModel === true ? { noModel: true } : { noModel: undefined }),
    };
}
function queuedOf(value) {
    return isRecord(value) && typeof value.id === "string" && typeof value.text === "string" ? { id: value.id, text: value.text, ...(value.steerable === true ? { steerable: true } : {}) } : undefined;
}
export const queueOf = (value) => listOf(value, queuedOf);
const itemOf = (value) => (isRecord(value) && typeof value.kind === "string" ? value : undefined);
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
function readyOf(value) {
    if (!Array.isArray(value))
        return [];
    return value.flatMap((item) => (isRecord(item) && typeof item.name === "string" ? [{ name: item.name, keyless: item.keyless === true }] : []));
}
export function welcomeOf(value) {
    if (!isRecord(value) || typeof value.folder !== "string" || typeof value.model !== "string" || typeof value.mode !== "string" || !MODES.has(value.mode))
        return undefined;
    const roles = isRecord(value.roles) ? value.roles : {};
    const local = isRecord(value.local) && typeof value.local.model === "string" ? value.local : undefined;
    const last = isRecord(value.lastSession) && typeof value.lastSession.firstPrompt === "string" ? value.lastSession : undefined;
    const effort = typeof value.effort === "string" && EFFORTS.has(value.effort) ? value.effort : undefined;
    return {
        version: str(value.version) ?? "", folder: value.folder, git: value.git === true, subfolder: value.subfolder === true,
        ...(typeof value.branch === "string" ? { branch: value.branch } : {}),
        mode: value.mode, model: value.model,
        ...(typeof value.modelName === "string" ? { modelName: value.modelName } : {}),
        ...(typeof value.free === "boolean" ? { free: value.free } : {}),
        ready: readyOf(value.ready),
        ...(local !== undefined ? { local: { model: String(local.model), ...(num(local.contextTokens) !== undefined ? { contextTokens: num(local.contextTokens) } : {}) } } : {}),
        instructions: strings(value.instructions),
        roles: { ...(typeof roles.advisor === "string" ? { advisor: roles.advisor } : {}), ...(typeof roles.architect === "string" ? { architect: roles.architect } : {}) },
        isolated: value.isolated === true,
        ...(value.sandbox === "online" || value.sandbox === "offline" ? { sandbox: value.sandbox } : {}),
        ...(effort !== undefined ? { effort } : {}),
        ...(num(value.budgetUsd) !== undefined ? { budgetUsd: num(value.budgetUsd) } : {}),
        ...(last !== undefined ? { lastSession: { ageMs: num(last.ageMs) ?? 0, firstPrompt: String(last.firstPrompt) } } : {}),
        ...(value.noModel === true ? { noModel: true } : {}),
        ...(value.teamKept === true ? { teamKept: true } : {}),
    };
}
import { sessionActivityOf, workOf } from "./work-model.js";
export function projectStateOf(value) {
    if (!isRecord(value) || typeof value.pid !== "string" || !PID.test(value.pid) || typeof value.name !== "string")
        return undefined;
    const transcript = listOf(value.transcript, itemOf);
    const pending = listOf(value.pending, promptOf);
    const queue = queueOf(value.queue);
    const lastSeq = num(value.lastSeq);
    if (transcript === undefined || pending === undefined || queue === undefined || lastSeq === undefined || !isRecord(value.session))
        return undefined;
    const snapshot = value.snapshot === undefined ? undefined : statusOf(value.snapshot);
    const welcome = welcomeOf(value.welcome);
    const turn = isRecord(value.turn) && num(value.turn.startSeq) !== undefined ? { active: true, startSeq: value.turn.startSeq } : undefined;
    return {
        pid: value.pid, name: value.name, displayPath: str(value.displayPath) ?? "", chatOnly: value.chatOnly === true,
        ...(snapshot !== undefined ? { snapshot } : {}),
        session: { ...(typeof value.session.id === "string" ? { id: value.session.id } : {}), resumed: value.session.resumed === true,
            ...(value.session.resumed !== true && !transcript.length && typeof value.session.draftFrom === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(value.session.draftFrom) ? { draftFrom: value.session.draftFrom } : {}) },
        ...(value.work ? { work: workOf(value.work) } : {}),
        transcript, ...(typeof value.transcriptBefore === "string" ? { transcriptBefore: value.transcriptBefore } : {}),
        ...(turn !== undefined ? { turn } : {}), pending, queue, lastSeq,
        ...(welcome !== undefined ? { welcome } : {}),
    };
}
export function transcriptPageOf(value) {
    if (!isRecord(value))
        return undefined;
    const items = listOf(value.items, itemOf);
    return items === undefined ? undefined : { items, ...(typeof value.before === "string" ? { before: value.before } : {}) };
}
export function heldByOf(value) {
    if (!isRecord(value) || (value.client !== "tui" && value.client !== "headless" && value.client !== "web") || num(value.since) === undefined)
        return undefined;
    const relation = value.relation === "parent" || value.relation === "child" ? value.relation : "same";
    return { client: value.client, since: value.since, relation };
}
function summaryOf(value) {
    if (!isRecord(value) || typeof value.pid !== "string" || !PID.test(value.pid) || typeof value.name !== "string")
        return undefined;
    const live = value.live === "open" || value.live === "parked" ? value.live : "closed";
    const heldBy = heldByOf(value.heldBy);
    const activity = sessionActivityOf(value.activity);
    const branch = typeof value.branch === "string" && /^[^\p{C}]{1,120}$/u.test(value.branch) ? value.branch : undefined;
    const currentSession = typeof value.currentSession === "string" && /^[a-zA-Z0-9_-]{1,64}$/u.test(value.currentSession) ? value.currentSession : undefined;
    return {
        ...(activity ? { activity } : {}), ...(branch ? { branch } : {}), ...(currentSession ? { currentSession } : {}),
        ...(live === "open" && value.checkingAccount === true ? { checkingAccount: true } : {}),
        pid: value.pid, name: value.name, displayPath: str(value.displayPath) ?? "", trusted: value.trusted === true,
        ...(num(value.lastOpenedAt) !== undefined ? { lastOpenedAt: num(value.lastOpenedAt) } : {}),
        live, running: value.running === true, pendingPrompt: value.pendingPrompt === true, chatOnly: value.chatOnly === true,
        sessionCount: num(value.sessionCount) ?? 0, ...(heldBy !== undefined ? { heldBy } : {}),
    };
}
export const projectsOf = (value) => listOf(value, summaryOf);
export function openOf(value) {
    if (!isRecord(value))
        return undefined;
    if (value.status === "open" && typeof value.pid === "string" && PID.test(value.pid))
        return { status: "open", pid: value.pid };
    if (value.status === "awaiting-consent" && typeof value.promptId === "string")
        return { status: "awaiting-consent", promptId: value.promptId };
    return undefined;
}
export function pickOf(value) {
    if (!isRecord(value))
        return undefined;
    if (typeof value.path === "string")
        return { path: value.path };
    if (value.cancelled === true)
        return { cancelled: true };
    return value.unavailable === true ? { unavailable: true } : undefined;
}
function entryOf(value) {
    if (!isRecord(value) || typeof value.name !== "string")
        return undefined;
    const token = typeof value.token === "string" && OPAQUE.test(value.token) ? value.token : null;
    return { name: value.name, token, git: value.git === true, protected: value.protected === true || token === null, hidden: value.hidden === true };
}
export function browseOf(value) {
    if (!isRecord(value) || typeof value.token !== "string" || typeof value.display !== "string")
        return undefined;
    const entries = listOf(value.entries, entryOf);
    if (entries === undefined)
        return undefined;
    return {
        token: value.token, display: value.display, entries,
        ...(typeof value.parentToken === "string" ? { parentToken: value.parentToken } : {}),
        ...(value.truncated === true ? { truncated: true } : {}),
    };
}
export function inputAcceptedOf(value) {
    if (!isRecord(value))
        return undefined;
    const pending = value.draftPending === true ? { draftPending: true } : {};
    if (value.accepted === "run")
        return { accepted: "run", ...pending };
    return value.accepted === "queued" && num(value.position) !== undefined ? { accepted: "queued", position: value.position, ...pending } : undefined;
}
export const newProjectOf = (value) => (isRecord(value) && typeof value.path === "string" ? { path: value.path } : undefined);
