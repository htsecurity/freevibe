import { z } from "zod";
import { inBandError } from "../../gateway/responses-relay.js";
import { endThink, splitThink, THINK_START } from "./think-split.js";
const optionalString = z.string().nullish().catch(undefined);
const optionalCount = z.number().nonnegative().optional().catch(undefined);
const toolCallSchema = z.looseObject({
    index: z.number().int().nonnegative().optional().catch(undefined),
    id: optionalString,
    function: z.looseObject({ name: optionalString, arguments: z.unknown().optional() }).optional().catch(undefined),
});
const messageSchema = z.looseObject({
    content: optionalString,
    reasoning: optionalString,
    reasoning_content: optionalString,
    reasoning_details: z.array(z.unknown()).optional().catch(undefined),
    extra_content: z.unknown().optional(),
    tool_calls: z.array(toolCallSchema.nullable().catch(null)).nullish().catch(undefined),
});
const choiceSchema = z.looseObject({
    index: z.number().optional().catch(undefined),
    delta: messageSchema.optional().catch(undefined),
    message: messageSchema.optional().catch(undefined),
    finish_reason: optionalString,
});
const usageSchema = z.looseObject({ prompt_tokens: optionalCount, completion_tokens: optionalCount });
const bodySchema = z.looseObject({
    choices: z.array(choiceSchema.nullable().catch(null)).optional().catch(undefined),
    usage: usageSchema.nullish().catch(undefined),
    error: z.unknown().optional(),
});
function argsText(value) {
    if (typeof value === "string")
        return value;
    if (value === undefined || value === null)
        return undefined;
    return JSON.stringify(value);
}
/** Choice 0 (the agent never asks for n > 1). */
function firstChoice(body) {
    const choices = (body.choices ?? []).filter((choice) => choice !== null);
    return choices.find((choice) => choice.index === undefined || choice.index === 0) ?? choices[0];
}
function usageOf(body) {
    const usage = body.usage;
    if (!usage || (usage.prompt_tokens === undefined && usage.completion_tokens === undefined))
        return undefined;
    return { prompt: usage.prompt_tokens ?? 0, completion: usage.completion_tokens ?? 0 };
}
/**
 * The tool-call deltas of a message. A whole message (`indexByPosition`) numbers calls by position.
 * In a streamed chunk, an element after the first with neither index nor id is a call of its own:
 * array position is the only thing that tells two such calls apart.
 */
function toolCallsOf(message, indexByPosition) {
    const calls = message.tool_calls?.filter((call) => call !== null);
    if (!calls || calls.length === 0)
        return undefined;
    return calls.map((call, position) => {
        const index = call.index ?? (indexByPosition ? position : undefined);
        const args = argsText(call.function?.arguments);
        const separate = index === undefined && !call.id && position > 0;
        return {
            ...(index === undefined ? {} : { index }),
            ...(call.id ? { id: call.id } : {}),
            ...(call.function?.name ? { name: call.function.name } : {}),
            ...(args === undefined ? {} : { args }),
            ...(separate ? { separate } : {}),
        };
    });
}
function chunkOf(body, message, finishReason, indexByPosition) {
    const reasoning = message?.reasoning ?? message?.reasoning_content ?? undefined;
    const toolCalls = message ? toolCallsOf(message, indexByPosition) : undefined;
    const usage = usageOf(body);
    return {
        ...(message?.content ? { content: message.content } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(message?.reasoning_details?.length ? { reasoningDetails: message.reasoning_details } : {}),
        ...(message?.extra_content !== undefined && message.extra_content !== null ? { extraContent: message.extra_content } : {}),
        ...(toolCalls ? { toolCalls } : {}),
        ...(finishReason ? { finishReason } : {}),
        ...(usage ? { usage } : {}),
    };
}
const NOT_JSON = { kind: "error", message: "the gateway sent data that is not JSON" };
/**
 * One SSE `data:` payload (not `[DONE]`). Data that does not parse is an error, never skipped: a lost
 * frame inside tool arguments would still leave valid JSON, with content silently missing.
 */
export function parseFrame(data) {
    if (data.trim() === "")
        return { kind: "skip" };
    let value;
    try {
        value = JSON.parse(data);
    }
    catch {
        return NOT_JSON;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return { kind: "skip" };
    // The same fail-closed rule as the gateway's /v1/responses relay: a dying stream must not look complete.
    const error = inBandError(value);
    if (error)
        return { kind: "error", message: error.message };
    const body = bodySchema.parse(value);
    const choice = firstChoice(body);
    return { kind: "chunk", chunk: chunkOf(body, choice?.delta, choice?.finish_reason, false) };
}
/** A whole `chat.completion` body (the stream:false path) as one chunk; `undefined` when it is not one or reports an error. */
export function completionToChunk(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return undefined;
    if (inBandError(value))
        return undefined;
    const body = bodySchema.parse(value);
    const choice = firstChoice(body);
    if (!choice)
        return undefined;
    return chunkOf(body, choice.message ?? choice.delta, choice.finish_reason, true);
}
export const EMPTY_ANSWER = { text: "", think: THINK_START, calls: [], reasoningDetails: [] };
const FINISH_REASONS = {
    stop: "stop",
    end_turn: "stop",
    eos: "stop",
    stop_sequence: "stop",
    tool_calls: "tool_calls",
    function_call: "tool_calls",
    tool_use: "tool_calls",
    length: "length",
    max_tokens: "length",
    content_filter: "content_filter",
    safety: "content_filter",
};
function normalizeFinish(reason) {
    return FINISH_REASONS[reason.toLowerCase()] ?? "unknown";
}
function lastPosition(calls, match) {
    for (let position = calls.length - 1; position >= 0; position -= 1) {
        const call = calls[position];
        if (call && match(call))
            return position;
    }
    return -1;
}
/**
 * Which draft a delta continues, or -1 for a new call. A reused index with a different id is a new
 * call. With neither index nor id (and not marked separate), the delta continues the last call while
 * that call has no arguments yet, because its name may still be arriving in pieces (`read_` then
 * `file`). Once its arguments have started, a delta naming a different tool starts a new call; a
 * call that has arguments but no name yet takes the name instead.
 */
function targetOf(calls, delta) {
    if (delta.index !== undefined) {
        const position = lastPosition(calls, (call) => call.index === delta.index);
        const current = calls[position];
        if (!current)
            return -1;
        return delta.id && current.id && delta.id !== current.id ? -1 : position;
    }
    if (delta.id)
        return lastPosition(calls, (call) => call.id === delta.id);
    const last = calls.at(-1);
    if (!last || delta.separate)
        return -1;
    const startsAnotherTool = delta.name !== undefined && last.name !== "" && last.args !== "" && delta.name !== last.name;
    return startsAnotherTool ? -1 : calls.length - 1;
}
function mergedName(current, incoming) {
    if (!incoming || incoming === current)
        return current;
    return current === "" ? incoming : current + incoming;
}
function applyToolDelta(calls, delta) {
    const target = targetOf(calls, delta);
    if (target === -1) {
        const index = delta.index ?? calls.reduce((max, call) => Math.max(max, call.index + 1), 0);
        return [...calls, { index, ...(delta.id ? { id: delta.id } : {}), name: delta.name ?? "", args: delta.args ?? "" }];
    }
    return calls.map((call, position) => position !== target
        ? call
        : { ...call, ...(call.id || !delta.id ? {} : { id: delta.id }), name: mergedName(call.name, delta.name), args: call.args + (delta.args ?? "") });
}
const MERGED_DETAIL_FIELDS = ["text", "summary", "data"];
function isDetail(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value) && typeof value.index === "number";
}
/** Streamed `reasoning_details` pieces are joined per (type, index), the way they are echoed back. */
function mergeDetail(details, piece) {
    if (!isDetail(piece))
        return [...details, piece];
    const position = details.findIndex((item) => isDetail(item) && item.index === piece.index && item.type === piece.type);
    const current = details[position];
    if (!isDetail(current))
        return [...details, piece];
    const joined = Object.fromEntries(MERGED_DETAIL_FIELDS.filter((field) => typeof current[field] === "string" && typeof piece[field] === "string").map((field) => [
        field,
        `${String(current[field])}${String(piece[field])}`,
    ]));
    const merged = { ...piece, ...current, ...joined };
    return details.map((item, at) => (at === position ? merged : item));
}
function contentStep(think, content, reasoning) {
    const split = content ? splitThink(think, content) : { state: think, text: "", reasoning: "" };
    const chars = (reasoning?.length ?? 0) + split.reasoning.length;
    const events = [
        ...(chars > 0 ? [{ type: "reasoning", chars }] : []),
        ...(split.text ? [{ type: "text", text: split.text }] : []),
    ];
    return { think: split.state, text: split.text, events };
}
/** Folds one chunk into the answer. Never mutates `state`. */
export function applyChunk(state, chunk) {
    const content = contentStep(state.think, chunk.content, chunk.reasoning);
    const next = {
        ...state,
        text: state.text + content.text,
        think: content.think,
        calls: (chunk.toolCalls ?? []).reduce(applyToolDelta, state.calls),
        reasoningDetails: (chunk.reasoningDetails ?? []).reduce(mergeDetail, state.reasoningDetails),
        ...(chunk.finishReason ? { finishReason: normalizeFinish(chunk.finishReason) } : {}),
        ...(chunk.usage ? { usage: chunk.usage } : {}),
        ...(chunk.extraContent !== undefined ? { extraContent: chunk.extraContent } : {}),
    };
    return { state: next, events: content.events };
}
/** Ends the content: releases text held back by the think splitter. */
export function endAnswer(state) {
    const end = endThink(state.think);
    const events = [
        ...(end.reasoning ? [{ type: "reasoning", chars: end.reasoning.length }] : []),
        ...(end.text ? [{ type: "text", text: end.text }] : []),
    ];
    return { state: { ...state, text: state.text + end.text, think: end.state }, events };
}
/**
 * Complete calls in index order (stable, so a reused index keeps arrival order), with non-empty,
 * unique ids (a missing id gets a placeholder; S11 canonicalises all ids).
 */
function finalCalls(drafts) {
    const calls = [...drafts].sort((a, b) => a.index - b.index);
    const taken = new Set(calls.flatMap((call) => (call.id ? [call.id] : [])));
    return calls.map((call, position) => {
        let id = call.id ?? `call_missing_${position}`;
        while (!call.id && taken.has(id))
            id = `${id}_`;
        taken.add(id);
        return { id, name: call.name, args: call.args };
    });
}
function vendorOf(state) {
    if (state.reasoningDetails.length === 0 && state.extraContent === undefined)
        return undefined;
    return {
        ...(state.reasoningDetails.length > 0 ? { reasoning_details: state.reasoningDetails } : {}),
        ...(state.extraContent !== undefined ? { extra_content: state.extraContent } : {}),
    };
}
/** The `finish` event for an answer that ended (call `endAnswer` first). */
export function finishEvent(state) {
    const vendor = vendorOf(state);
    return {
        type: "finish",
        reason: state.finishReason ?? "unknown",
        text: state.text,
        toolCalls: finalCalls(state.calls),
        ...(state.usage ? { usage: state.usage } : {}),
        ...(vendor ? { vendor } : {}),
    };
}
