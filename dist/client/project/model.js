import { noticeOf, noticeTone, serviceNoticeTone } from "./notice-tone.js";
import { isRecord, localizedOf, num, promptOf, queueOf, statusOf, str } from "./wire-check.js";
import { handoffOf, infoCardOf } from "./wire-tools.js";
/** Tool output lines kept per card (the card shows the tail, like the TUI's run_command card). */
export const TOOL_OUTPUT_LINES = 40;
const TARGET_MAX = 300;
function originOf(value) {
    if (!isRecord(value) || typeof value.provider !== "string" || typeof value.model !== "string")
        return undefined;
    return { provider: value.provider, model: value.model, ...(typeof value.served === "string" ? { served: value.served } : {}) };
}
function storedItem(item) {
    const id = str(item.id) ?? "";
    if (item.kind === "user" && typeof item.text === "string")
        return { kind: "user", id, text: item.text };
    if (item.kind === "assistant" && typeof item.text === "string") {
        const origin = originOf(item.origin);
        return { kind: "assistant", id, text: item.text, ...(origin !== undefined ? { origin } : {}) };
    }
    const text = localizedOf(item.text);
    if (item.kind === "notice" && text !== undefined)
        return { kind: "notice", id, text, tone: noticeTone(noticeOf(item.notice)) };
    if (item.kind === "handoff") {
        const handoff = handoffOf(item.handoff);
        return { kind: "handoff", id, ...(handoff !== undefined ? { handoff } : {}) };
    }
    return undefined;
}
export function storedItems(items) {
    return items.flatMap((item) => storedItem(item) ?? []);
}
export function modelFromState(state) {
    return {
        items: storedItems(state.transcript),
        ...(state.snapshot !== undefined ? { status: state.snapshot } : {}),
        pending: state.pending,
        queue: state.queue,
        turnActive: state.turn !== undefined,
        seen: state.turn !== undefined ? state.turn.startSeq - 1 : state.lastSeq,
        ...(state.session.id !== undefined ? { sessionId: state.session.id } : {}),
        needsReset: false,
    };
}
/** What a tool call is about, for its card title: the path or the command, else the tool name. */
export function toolTarget(name, args) {
    let parsed;
    try {
        parsed = typeof args === "string" ? JSON.parse(args) : undefined;
    }
    catch {
        parsed = undefined;
    }
    const record = isRecord(parsed) ? parsed : {};
    const target = str(record.path) ?? str(record.command) ?? str(record.pattern) ?? str(record.query) ?? str(record.url) ?? name;
    return target.length > TARGET_MAX ? `${target.slice(0, TARGET_MAX - 1)}…` : target;
}
const push = (model, item) => ({ ...model, items: [...model.items, item] });
const closeAnswer = (model) => (model.openAnswer === undefined ? model : { ...model, openAnswer: undefined });
function mapTool(model, id, update) {
    return { ...model, items: model.items.map((item) => (item.kind === "tool" && item.id === id ? update(item) : item)) };
}
function text(model, seq, chunk) {
    const open = model.openAnswer;
    if (open !== undefined)
        return { ...model, items: model.items.map((item) => (item.kind === "assistant" && item.id === open ? { ...item, text: item.text + chunk } : item)) };
    const id = `a${seq}`;
    return { ...push(model, { kind: "assistant", id, text: chunk, ...(model.origin !== undefined ? { origin: model.origin } : {}) }), openAnswer: id };
}
function toolEnd(model, event) {
    const result = isRecord(event.result) ? event.result : {};
    const state = event.declined === true ? "declined" : result.ok === true ? "ok" : "failed";
    const summary = localizedOf(result.summary);
    const reason = localizedOf(result.reason);
    const diff = isRecord(result.diff) && Array.isArray(result.diff.lines) ? result.diff : undefined;
    return mapTool(model, str(event.callId) ?? "", (item) => ({
        ...item, state,
        ...(summary !== undefined ? { summary } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(diff !== undefined ? { diff } : {}),
    }));
}
function thought(model, seq, chars, at) {
    const current = model.items.find((item) => item.kind === "thought" && item.id === model.stepThought);
    if (current?.kind === "thought") {
        // A release frame (chars 0) only carries held-back text: the clock stops at the last real chunk.
        const next = chars > 0 ? { ...current, chars: current.chars + chars, ms: Math.max(0, at - current.startAt) } : current;
        return { ...model, items: model.items.map((item) => (item === current ? next : item)) };
    }
    if (chars <= 0)
        return model;
    const startAt = model.attemptAt ?? at;
    const id = `r${seq}`;
    return { ...push(model, { kind: "thought", id, chars, ms: Math.max(0, at - startAt), startAt }), attemptAt: undefined, stepThought: id };
}
/** Which thought from the end `id` is (1 = the newest), as `/pensamiento n` and Alt+T count them. */
export function thoughtFromEnd(items, id) {
    const ids = items.filter((item) => item.kind === "thought").map((item) => item.id);
    const index = ids.indexOf(id);
    return index < 0 ? 1 : ids.length - index;
}
function agentEvent(model, seq, event, words, at) {
    switch (event.type) {
        case "step-start":
            return { ...closeAnswer(model), stepThought: undefined };
        case "attempt":
            return { ...model, attemptAt: at };
        case "answer": {
            const origin = originOf(event.origin);
            if (origin === undefined)
                return model;
            const privacy = str(event.privacy);
            const free = model.status?.facts?.isFree;
            return { ...model, origin: { ...origin, ...(privacy !== undefined ? { privacy } : {}), ...(free !== undefined ? { free } : {}) } };
        }
        case "reasoning":
            return thought(model, seq, num(event.chars) ?? 0, at);
        case "tool-start": {
            const call = isRecord(event.call) ? event.call : {};
            const name = str(event.name) ?? str(call.name) ?? "tool";
            return push(closeAnswer(model), { kind: "tool", id: str(call.id) ?? `t${seq}`, name, target: toolTarget(name, call.args), state: "running", output: [] });
        }
        case "tool-output":
            return mapTool(model, str(event.callId) ?? "", (item) => ({ ...item, output: [...item.output, str(event.line) ?? ""].slice(-TOOL_OUTPUT_LINES) }));
        case "tool-end":
            return toolEnd(model, event);
        case "notice":
            return words === undefined ? model : push(model, { kind: "notice", id: `n${seq}`, text: words, tone: noticeTone(noticeOf(event.notice)) });
        case "turn-end":
            return isRecord(event.summary) ? push(closeAnswer(model), { kind: "summary", id: `s${seq}`, summary: event.summary }) : model;
        case "error":
            return push(closeAnswer(model), { kind: "error", id: `e${seq}`, errorKind: (isRecord(event.error) ? str(event.error.kind) : undefined) ?? "unknown" });
        case "advisor":
            return push(model, { kind: "line", id: `l${seq}`, key: "advisorLine", vars: { m: str(event.model) ?? "", a: str(event.advice) ?? "" } });
        case "subtask-start":
            return push(model, { kind: "line", id: `l${seq}`, key: "subtaskStart", vars: { r: str(event.role) ?? "", m: str(event.model) ?? "", t: str(event.task) ?? "" } });
        case "subtask-end":
            return push(model, { kind: "line", id: `l${seq}`, key: "subtaskEnd", vars: { r: str(event.role) ?? "", s: str(event.summary) ?? "" } });
        default:
            return model;
    }
}
function promptOpened(model, value) {
    const prompt = promptOf(value);
    if (prompt === undefined)
        return model;
    const known = model.pending.some((item) => item.id === prompt.id);
    const next = known ? model : { ...model, pending: [...model.pending, prompt] };
    // A replayed card (already pending from /state) still links to its tool card.
    if (!prompt.kind.startsWith("permission/") || model.items.some((item) => item.kind === "tool" && item.promptId === prompt.id))
        return next;
    const tool = [...model.items].reverse().find((item) => item.kind === "tool" && item.state === "running" && item.promptId === undefined);
    return tool === undefined ? next : mapTool(next, tool.id, (item) => ({ ...item, promptId: prompt.id }));
}
function promptClosed(model, e) {
    const id = str(e.id) ?? "";
    const value = str(e.value) ?? "";
    const decided = model.items.map((item) => {
        if (item.kind !== "tool" || item.promptId !== id || item.decision !== undefined)
            return item;
        return { ...item, decision: value.startsWith("allow") ? "approved" : "denied" };
    });
    return { ...model, items: decided, pending: model.pending.filter((prompt) => prompt.id !== id) };
}
function userMessage(model, seq, e) {
    const clientMsgId = str(e.clientMsgId);
    if (clientMsgId !== undefined && model.items.some((item) => item.kind === "user" && item.clientMsgId === clientMsgId))
        return model;
    return push(closeAnswer(model), { kind: "user", id: `u${seq}`, text: str(e.text) ?? "", ...(clientMsgId !== undefined ? { clientMsgId } : {}) });
}
function serviceEvent(model, seq, e, at) {
    switch (e.type) {
        case "agent":
            return isRecord(e.event) ? agentEvent(model, seq, e.event, localizedOf(e.text), at) : model;
        case "text":
            return text(model, seq, str(e.text) ?? "");
        case "user-message":
            return userMessage(model, seq, e);
        case "status": {
            const status = statusOf(e.status);
            return status === undefined ? model : { ...model, status };
        }
        case "activity": {
            // Any activity (a `!`, compact, undo…) can be stopped; only a turn changes the transcript's answer.
            const other = typeof e.kind === "string" && e.state === "start" ? { activity: e.kind } : { activity: undefined };
            const next = { ...model, ...other };
            return e.kind === "turn" ? { ...closeAnswer(next), turnActive: e.state === "start" } : next;
        }
        case "prompt-open":
            return promptOpened(model, e.prompt);
        case "prompt-closed":
            return promptClosed(model, e);
        case "notice": {
            const words = isRecord(e.notice) ? localizedOf(e.notice.text) : undefined;
            return words === undefined ? model : push(model, { kind: "notice", id: `n${seq}`, text: words, tone: serviceNoticeTone(str(noticeOf(e.notice).kind) ?? "") });
        }
        case "queue":
            return { ...model, queue: queueOf(e.items) ?? model.queue };
        case "held-draft":
            return { ...model, heldDraft: { text: str(e.text) ?? "", ...(typeof e.reason === "string" ? { reason: e.reason } : {}) } };
        case "info": {
            const words = localizedOf(e.text);
            const tone = e.tone === "ok" || e.tone === "error" ? e.tone : "warn";
            return words === undefined ? model : push(model, { kind: "info", id: `i${seq}`, text: words, tone });
        }
        case "session-opened":
            // A conversation opened (new, resumed, continued; chat-only ones carry no id): its transcript, handoff
            // block and opening notices come from `/state` (S6-R1-04), so the old one never stays on screen.
            return { ...model, ...(typeof e.id === "string" && e.id !== "" ? { sessionId: e.id } : {}), needsReset: true };
        case "shell-output":
            return push(closeAnswer(model), {
                kind: "shell", id: `x${seq}`, command: str(e.command) ?? "", output: str(e.output) ?? "", sentToModel: e.sentToModel === true, where: e.where === "sandbox" ? "sandbox" : "host",
            });
        case "card": {
            const card = infoCardOf(e.card);
            return card === undefined ? model : push(closeAnswer(model), { kind: "card", id: `c${seq}`, card });
        }
        case "ui-open":
            return typeof e.panel === "string"
                ? { ...model, uiOpen: { panel: e.panel, ...(typeof e.arg === "string" ? { arg: e.arg } : {}), ...(typeof e.clientMsgId === "string" ? { clientMsgId: e.clientMsgId } : {}) } }
                : model;
        case "reset":
            return { ...model, needsReset: true };
        default:
            return model;
    }
}
export function applyFrame(model, frame) {
    if (frame.e.type === "reset")
        return { ...model, needsReset: true };
    if (frame.seq <= model.seen)
        return model;
    return { ...serviceEvent(model, frame.seq, frame.e, typeof frame.at === "number" ? frame.at : 0), seen: frame.seq };
}
/** The page opened the panel a `ui-open` asked for. */
export function takeUiOpen(model) {
    return model.uiOpen === undefined ? model : { ...model, uiOpen: undefined };
}
/** The held draft was put back in the composer. */
export function takeHeldDraft(model) {
    return model.heldDraft === undefined ? model : { ...model, heldDraft: undefined };
}
