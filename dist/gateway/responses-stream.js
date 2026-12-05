import { errorFrame, inBandError, isRateLimitError } from "./responses-relay.js";
import { classifyStatus } from "./retry.js";
import { contentText, isCustomTool, messageItem, newId, responseObject, statusFor, toolCallItem, toResponseUsage, } from "./responses-output.js";
const PART = { type: "output_text", text: "", annotations: [] };
export class ResponsesStream {
    meta;
    bindings;
    sequence = 0;
    started = false;
    ended = false;
    pending = "";
    nextIndex = 0;
    items = new Map();
    text;
    /** Tool calls by slot, in arrival order. */
    tools = new Map();
    /** Provider index (or id) → the slot of the call currently using it. */
    slots = new Map();
    lastToolKey;
    usage;
    finishReason;
    failed;
    /** The `event:` name of the SSE frame being read; frames end at a blank line. */
    frameEvent;
    /** Cleans provider error text (keys) before the client sees it in response.failed. */
    redact;
    constructor(meta, bindings, redact) {
        this.meta = meta;
        this.bindings = bindings;
        this.redact = redact;
    }
    get finished() {
        return this.ended;
    }
    get failure() {
        return this.failed;
    }
    push(text) {
        if (this.ended)
            return "";
        const out = [this.start()];
        const lines = (this.pending + text).split(/\r?\n/);
        this.pending = lines.pop() ?? "";
        for (const line of lines) {
            out.push(this.line(line));
            if (this.ended)
                break;
        }
        return out.join("");
    }
    finish(error) {
        if (this.ended)
            return "";
        const out = [this.start()];
        if (this.pending.length > 0)
            out.push(this.line(this.pending));
        this.pending = "";
        if (this.ended)
            return out.join("");
        const failure = error !== undefined ? { kind: "network", message: error } : this.truncation();
        out.push(failure ? this.fail(failure) : this.complete());
        return out.join("");
    }
    /** Without `[DONE]`, only a finish_reason shows the provider finished the answer. */
    truncation() {
        if (this.finishReason !== undefined && this.finishReason !== null)
            return undefined;
        return { kind: "network", message: "the provider ended the stream before the answer was finished" };
    }
    event(type, data) {
        const payload = { type, sequence_number: this.sequence, ...data };
        this.sequence += 1;
        return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    }
    start() {
        if (this.started)
            return "";
        this.started = true;
        const response = responseObject(this.meta, { status: "in_progress", output: [] });
        return this.event("response.created", { response }) + this.event("response.in_progress", { response });
    }
    line(raw) {
        if (raw.length === 0)
            this.frameEvent = undefined;
        if (raw.startsWith("event:"))
            this.frameEvent = raw.slice(6).trim();
        if (!raw.startsWith("data:"))
            return "";
        const payload = raw.slice(5).trim();
        if (payload.length === 0)
            return "";
        if (this.frameEvent === "error")
            return this.fail(chunkFailure(errorFrame(payload)) ?? { kind: "upstream", message: payload });
        if (payload === "[DONE]")
            return this.complete();
        let chunk;
        try {
            chunk = JSON.parse(payload);
        }
        catch {
            return "";
        }
        return typeof chunk === "object" && chunk !== null ? this.chunk(chunk) : "";
    }
    chunk(chunk) {
        const failure = chunkFailure(chunk);
        if (failure)
            return this.fail(failure);
        const usage = toResponseUsage(chunk.usage);
        if (usage)
            this.usage = usage;
        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
        if (!choice)
            return "";
        if (choice.finish_reason)
            this.finishReason = choice.finish_reason;
        const delta = (choice.delta ?? choice.message ?? {});
        const out = [];
        const text = contentText(delta.content);
        if (text.length > 0)
            out.push(this.textDelta(text));
        if (Array.isArray(delta.tool_calls)) {
            for (const call of delta.tool_calls)
                out.push(this.toolDelta(call));
        }
        return out.join("");
    }
    textDelta(delta) {
        const out = [];
        if (!this.text) {
            const text = { itemId: newId("msg"), index: this.nextIndex, text: "" };
            this.nextIndex += 1;
            this.text = text;
            out.push(this.event("response.output_item.added", { output_index: text.index, item: messageItem(text.itemId, "", "in_progress") }));
            out.push(this.event("response.content_part.added", { item_id: text.itemId, output_index: text.index, content_index: 0, part: PART }));
        }
        const text = this.text;
        this.text = { ...text, text: text.text + delta };
        out.push(this.event("response.output_text.delta", { item_id: text.itemId, output_index: text.index, content_index: 0, delta, logprobs: [] }));
        return out.join("");
    }
    toolKey(call) {
        if (typeof call.index === "number")
            return `i${call.index}`;
        const id = typeof call.id === "string" && call.id.length > 0 ? call.id : undefined;
        if (id)
            return `id:${id}`;
        return this.lastToolKey ?? "i0";
    }
    /** The call a chunk continues; a new provider id on a used index starts a new call. */
    toolSlot(call) {
        const key = this.toolKey(call);
        this.lastToolKey = key;
        const id = typeof call.id === "string" && call.id.length > 0 ? call.id : undefined;
        const slot = this.slots.get(key);
        const current = slot === undefined ? undefined : this.tools.get(slot);
        if (slot !== undefined && current && !(id && current.providerId && current.callId !== id)) {
            // A provider id that arrives after the first chunk replaces the generated one, if still unseen.
            const adopt = id !== undefined && !current.providerId && !current.added;
            return { slot, state: adopt ? { ...current, callId: id, providerId: true } : current };
        }
        const fresh = `t${this.tools.size}`;
        this.slots.set(key, fresh);
        return { slot: fresh, state: { index: -1, itemId: "", callId: id ?? newId("call"), providerId: id !== undefined, chatName: "", args: "", added: false } };
    }
    toolDelta(call) {
        const out = [];
        // A tool call after text: the text item is finished.
        if (this.text)
            out.push(this.closeText());
        const { slot, state } = this.toolSlot(call);
        const name = typeof call.function?.name === "string" ? call.function.name : "";
        const rawArgs = call.function?.arguments;
        const argsDelta = typeof rawArgs === "string" ? rawArgs : typeof rawArgs === "object" && rawArgs !== null ? JSON.stringify(rawArgs) : "";
        // Some providers repeat the full name in every chunk; others split it.
        const chatName = name.length === 0 || name === state.chatName ? state.chatName : state.chatName + name;
        const next = { ...state, chatName, args: state.args + argsDelta };
        // Wait for the arguments before announcing the item: by then the name is complete.
        if (!next.added && next.chatName.length > 0 && argsDelta.length > 0) {
            const added = this.announce(next);
            this.tools.set(slot, added);
            out.push(this.event("response.output_item.added", { output_index: added.index, item: toolCallItem(added, this.bindings, "in_progress") }));
            out.push(this.argsDelta(added, added.args));
            return out.join("");
        }
        this.tools.set(slot, next);
        if (next.added && argsDelta.length > 0)
            out.push(this.argsDelta(next, argsDelta));
        return out.join("");
    }
    /** Gives a tool call its output index and an item id that matches its final type. */
    announce(tool) {
        const index = this.nextIndex;
        this.nextIndex += 1;
        return { ...tool, added: true, index, itemId: newId(isCustomTool(tool.chatName, this.bindings) ? "ctc" : "fc") };
    }
    /** Freeform (custom) tool input is only known once the JSON wrapper is complete, so it has no deltas. */
    argsDelta(tool, delta) {
        if (isCustomTool(tool.chatName, this.bindings))
            return "";
        return this.event("response.function_call_arguments.delta", { item_id: tool.itemId, output_index: tool.index, delta });
    }
    closeText() {
        const text = this.text;
        if (!text)
            return "";
        this.text = undefined;
        const item = messageItem(text.itemId, text.text);
        this.items.set(text.index, item);
        return [
            this.event("response.output_text.done", { item_id: text.itemId, output_index: text.index, content_index: 0, text: text.text, logprobs: [] }),
            this.event("response.content_part.done", { item_id: text.itemId, output_index: text.index, content_index: 0, part: { ...PART, text: text.text } }),
            this.event("response.output_item.done", { output_index: text.index, item }),
        ].join("");
    }
    closeTool(tool) {
        const out = [];
        const ready = tool.added ? tool : this.announce(tool);
        if (!tool.added) {
            out.push(this.event("response.output_item.added", { output_index: ready.index, item: toolCallItem(ready, this.bindings, "in_progress") }));
        }
        const item = toolCallItem(ready, this.bindings);
        this.items.set(ready.index, item);
        if (item.type === "custom_tool_call") {
            out.push(this.event("response.custom_tool_call_input.done", { item_id: ready.itemId, output_index: ready.index, input: item.input }));
        }
        else {
            out.push(this.event("response.function_call_arguments.done", { item_id: ready.itemId, output_index: ready.index, arguments: item.arguments }));
        }
        out.push(this.event("response.output_item.done", { output_index: ready.index, item }));
        return out.join("");
    }
    output() {
        return [...this.items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
    }
    /** Nothing to show: no text and no tool call. A length cut stays `incomplete`, as with JSON. */
    empty() {
        return this.text === undefined && this.items.size === 0 && this.tools.size === 0 && this.finishReason !== "length";
    }
    complete() {
        if (this.empty())
            return this.fail({ kind: "empty", message: "the provider sent an empty answer" });
        const out = [this.closeText()];
        const tools = [...this.tools.values()].sort((a, b) => (a.added ? a.index : Infinity) - (b.added ? b.index : Infinity));
        for (const tool of tools)
            out.push(this.closeTool(tool));
        this.tools.clear();
        this.ended = true;
        const response = responseObject(this.meta, { status: statusFor(this.finishReason), output: this.output(), usage: this.usage });
        out.push(this.event("response.completed", { response }));
        return out.join("");
    }
    /** Ends the answer with response.failed. */
    fail(failure) {
        this.ended = true;
        this.failed = failure;
        const code = failure.kind === "rate_limited" ? "rate_limit_exceeded" : "server_error";
        const error = { code, message: this.redact(failure.message) };
        const response = responseObject(this.meta, { status: "failed", output: this.output(), usage: this.usage, error });
        return this.event("response.failed", { response });
    }
}
/**
 * An error sent inside the stream: an `error` object (alone, or next to `choices` as OpenRouter
 * does) or `finish_reason: "error"`. Either way the answer failed and must not look complete.
 */
function chunkFailure(chunk) {
    const error = inBandError(chunk);
    if (!error)
        return undefined;
    const limited = isRateLimitError(chunk) || (error.status !== undefined && classifyStatus(error.status) === "rate_limited");
    return {
        kind: limited ? "rate_limited" : "upstream",
        message: error.message,
        ...(error.status !== undefined ? { status: error.status } : {}),
        ...(chunk.error !== undefined ? { detail: JSON.stringify(chunk.error) } : {}),
    };
}
