import { randomBytes } from "node:crypto";
import { z } from "zod";
/** §1.7 (D10): a turn prompt nobody answers resolves to its cancel value after 8 h. */
export const PROMPT_ORPHAN_MS = 8 * 60 * 60 * 1_000;
/** §1.5: a ui prompt (consent for a click) lives 10 min. */
export const PROMPT_UI_TTL_MS = 10 * 60 * 1_000;
/** Answered ids remembered for the 409; older ones fall back to 404. */
const ANSWERED_MEMORY = 512;
const ID_BYTES = 16;
/** Draws before an id refused by acceptId is used anyway (a 128-bit draw is almost never refused). */
const ID_DRAWS = 16;
const MAX_VALUE = 64;
const MAX_NOTE = 4_000;
const MAX_FIELD = 1_000;
/** §2.10: a `confirm/sandbox-apply` selection names at most this many entries. */
export const MAX_SELECTION = 2_000;
/** The TUI shows the whole diff (or `d` opens it) before any answer, so it satisfies `full-diff` (F17). */
export const TUI_CLIENT = { id: "tui", kind: "tui" };
export const PromptAnswerSchema = z
    .object({
    value: z.string().min(1).max(MAX_VALUE),
    note: z.string().max(MAX_NOTE).optional(),
    field: z.string().max(MAX_FIELD).optional(),
    /** Indices of offered, selectable entries (`confirm/sandbox-apply` only, §7.5 step 4); unique. */
    selection: z.array(z.number().int().min(0)).max(MAX_SELECTION).refine((list) => new Set(list).size === list.length).optional(),
})
    .strict();
const newPromptId = () => randomBytes(ID_BYTES).toString("base64url");
const sameScope = (a, b) => a.kind === b.kind && (a.kind === "hub" || (b.kind === "project" && a.pid === b.pid));
/** Why `answer` does not fit `option`, or undefined when it does. */
/** The cancel value with no note and no field: Esc, always safe (F3). */
function isBareCancel(card, answer) {
    return answer.value === card.cancelValue && answer.note === undefined && answer.field === undefined && answer.selection === undefined;
}
function optionProblem(option, answer) {
    if (answer.note !== undefined && option.note === undefined)
        return { ok: false, status: 422, code: "invalid-note" };
    if (option.note?.required === true && (answer.note ?? "").trim() === "")
        return { ok: false, status: 422, code: "invalid-note" };
    if (option.field === undefined)
        return answer.field !== undefined ? { ok: false, status: 422, code: "invalid-field" } : undefined;
    const field = answer.field?.trim() ?? "";
    if (field === "" || field.length > option.field.maxLength)
        return { ok: false, status: 422, code: "invalid-field" };
    return undefined;
}
export function createPromptBroker(options = {}) {
    const clock = options.clock ?? Date.now;
    const newId = options.newId ?? newPromptId;
    const drawId = () => {
        let id = newId();
        for (let draw = 1; draw < ID_DRAWS && options.acceptId?.(id) === false; draw += 1)
            id = newId();
        return id;
    };
    const open = new Map();
    const answered = [];
    let closed = false;
    const settle = (entry, resolution) => {
        open.delete(entry.prompt.id);
        answered.push(entry.prompt.id);
        if (answered.length > ANSWERED_MEMORY)
            answered.shift();
        // Only a client's answer carries the binding: the service acts on nothing else.
        entry.resolve(entry.binding !== undefined && resolution.by === "client" ? { ...resolution, binding: entry.binding } : resolution);
        options.emit?.({ type: "prompt-closed", id: entry.prompt.id, value: resolution.value, by: resolution.by });
    };
    const cancel = (entry, by) => settle(entry, { value: entry.prompt.card.cancelValue, by });
    const due = (entry, now) => entry.prompt.expiresAt !== undefined ? now >= entry.prompt.expiresAt : now - entry.prompt.createdAt >= PROMPT_ORPHAN_MS;
    const sweep = () => {
        const now = clock();
        for (const entry of [...open.values()])
            if (due(entry, now))
                cancel(entry, "expired");
    };
    return {
        open(request) {
            if (request.lifetime === "ui") {
                for (const entry of [...open.values()]) {
                    if (entry.prompt.lifetime === "ui" && entry.prompt.kind === request.kind && sameScope(entry.prompt.scope, request.scope))
                        cancel(entry, "expired");
                }
            }
            const createdAt = clock();
            const prompt = {
                id: drawId(),
                kind: request.kind,
                scope: request.scope,
                lifetime: request.lifetime,
                card: request.card,
                ...(request.detail !== undefined ? { detail: request.detail } : {}),
                createdAt,
                ...(request.lifetime === "ui" ? { expiresAt: createdAt + PROMPT_UI_TTL_MS } : {}),
            };
            // After close nobody can answer: the prompt resolves to its cancel value at once and is never listed.
            if (closed)
                return { prompt, result: Promise.resolve({ value: request.card.cancelValue, by: "cancel" }) };
            let resolve = () => undefined;
            const result = new Promise((done) => { resolve = done; });
            open.set(prompt.id, {
                prompt, served: new Set(), resolve,
                ...(request.binding !== undefined ? { binding: request.binding } : {}),
                ...(request.selectable !== undefined ? { selectable: new Set(request.selectable) } : {}),
            });
            options.onOpen?.(prompt);
            return { prompt, result };
        },
        answer(id, raw, by) {
            const entry = open.get(id);
            if (entry === undefined)
                return answered.includes(id) ? { ok: false, status: 409, code: "already-answered" } : { ok: false, status: 404, code: "not-found" };
            const now = clock();
            // The in-process TUI's own turn card stays answerable however long it was open, as it always was;
            // a sweep (pending(), a later part's timer) still resolves it at the orphan ceiling.
            const tuiTurn = by.kind === "tui" && entry.prompt.lifetime === "turn";
            if (!tuiTurn && due(entry, now)) {
                cancel(entry, "expired");
                return { ok: false, status: 409, code: "already-answered" };
            }
            const parsed = PromptAnswerSchema.safeParse(raw);
            if (!parsed.success)
                return { ok: false, status: 422, code: "invalid-answer" };
            const answer = parsed.data;
            // Esc (F3): the cancel value alone is the safe answer, offered or not and inside the key guard too.
            if (isBareCancel(entry.prompt.card, answer)) {
                settle(entry, { value: answer.value, by: "client", client: by });
                return { ok: true };
            }
            const option = entry.prompt.card.options.find((candidate) => candidate.value === answer.value);
            if (option === undefined || (option.requires === "full-diff" && by.kind !== "tui" && !entry.served.has(by.id)))
                return { ok: false, status: 422, code: "not-offered" };
            const problem = optionProblem(option, answer);
            if (problem !== undefined)
                return problem;
            // §7.5 step 4: a selection names only entries this prompt offered as selectable (a forged index is refused).
            const selectable = entry.selectable;
            if (answer.selection !== undefined && (selectable === undefined || answer.selection.some((index) => !selectable.has(index)))) {
                return { ok: false, status: 422, code: "not-offered" };
            }
            // The in-process TUI's own view ignores keys for keyGuardMs; its scripted screens answer at once.
            if (by.kind !== "tui" && now - entry.prompt.createdAt < entry.prompt.card.keyGuardMs)
                return { ok: false, status: 425, code: "too-early" };
            settle(entry, {
                value: answer.value,
                by: "client",
                client: by,
                ...(answer.note !== undefined ? { note: answer.note } : {}),
                ...(answer.field !== undefined ? { field: answer.field.trim() } : {}),
                ...(answer.selection !== undefined ? { selection: answer.selection } : {}),
            });
            return { ok: true };
        },
        markFullDiff(id, by) {
            open.get(id)?.served.add(by.id);
        },
        pending() {
            sweep();
            return [...open.values()].map((entry) => entry.prompt);
        },
        cancelTurn() {
            for (const entry of [...open.values()])
                if (entry.prompt.lifetime === "turn")
                    cancel(entry, "cancel");
        },
        cancel(id) {
            const entry = open.get(id);
            if (entry !== undefined)
                cancel(entry, "cancel");
        },
        retarget(scope, action, target) {
            for (const entry of [...open.values()]) {
                const binding = entry.binding;
                if (binding === undefined || binding.action !== action || !sameScope(entry.prompt.scope, scope))
                    continue;
                if (target === undefined || binding.target !== target)
                    cancel(entry, "cancel");
            }
        },
        sweep,
        close() {
            closed = true;
            for (const entry of [...open.values()])
                cancel(entry, "cancel");
        },
    };
}
/** `permission/*`: allow, allow-session, deny, deny-tell + note (an empty note stops the turn); anything else denies. */
export function decodePermissionAnswer(answer) {
    switch (answer.value) {
        case "allow": return { kind: "allow" };
        case "allow-session": return { kind: "allow-session" };
        case "deny-tell": return { kind: "deny", note: answer.note ?? "" };
        default: return { kind: "deny" };
    }
}
/** `question/*` maps 1:1 to LoopAnswer; `wait-until` takes the server-computed time; unknown values stop. */
export function decodeQuestionAnswer(answer, facts) {
    switch (answer.value) {
        case "continue": return { answer: { kind: "continue" } };
        // model-failed: the same model again.
        case "retry": return { answer: { kind: "continue" } };
        case "pick-model": return { answer: { kind: "stop" }, openModels: true };
        // An empty note stops, as the TUI always did.
        case "tell": return { answer: answer.note !== undefined && answer.note !== "" ? { kind: "tell", note: answer.note } : { kind: "stop" } };
        case "retry-other-model": return { answer: { kind: "retry-other-model" } };
        case "use-local": return { answer: { kind: "use-local" } };
        case "wait-until": return { answer: facts.waitUntil !== undefined ? { kind: "wait-until", at: facts.waitUntil } : { kind: "stop" } };
        case "add-key": return { answer: { kind: "stop" }, openKeys: true };
        default: return { answer: { kind: "stop" } };
    }
}
