import { randomBytes } from "node:crypto";
import { inBandError, shapedFailure } from "./responses-relay.js";
export function newId(prefix) {
    return `${prefix}_${randomBytes(12).toString("hex")}`;
}
export function newResponseMeta(model, now = Date.now()) {
    return { id: newId("resp"), createdAt: Math.floor(now / 1000), model };
}
export function messageItem(id, text, status = "completed") {
    return {
        type: "message",
        id,
        status,
        role: "assistant",
        content: status === "completed" ? [{ type: "output_text", text, annotations: [] }] : [],
    };
}
/** Pulls the `input` string out of a freeform tool call; falls back to the raw text. */
export function customInput(args) {
    try {
        const parsed = JSON.parse(args);
        if (typeof parsed === "object" && parsed !== null && typeof parsed.input === "string") {
            return parsed.input;
        }
    }
    catch {
        // The model wrote the raw input instead of JSON: use it as-is.
    }
    return args;
}
export function isCustomTool(chatName, bindings) {
    return bindings.get(chatName)?.kind === "custom";
}
/** A finished tool call as a `function_call` or `custom_tool_call` item. */
export function toolCallItem(call, bindings, status = "completed") {
    const binding = bindings.get(call.chatName);
    const name = binding?.name ?? call.chatName;
    const namespace = binding?.namespace ? { namespace: binding.namespace } : {};
    const done = status === "completed";
    if (binding?.kind === "custom") {
        return { type: "custom_tool_call", id: call.itemId, status, call_id: call.callId, name, ...namespace, input: done ? customInput(call.args) : "" };
    }
    return { type: "function_call", id: call.itemId, status, call_id: call.callId, name, ...namespace, arguments: done ? call.args || "{}" : "" };
}
function count(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
/** Chat `usage` → Responses `usage`; undefined when the provider sent none. */
export function toResponseUsage(usage) {
    if (typeof usage !== "object" || usage === null)
        return undefined;
    const record = usage;
    const input = count(record.prompt_tokens);
    const output = count(record.completion_tokens);
    const promptDetails = (record.prompt_tokens_details ?? {});
    const completionDetails = (record.completion_tokens_details ?? {});
    return {
        input_tokens: input,
        input_tokens_details: { cached_tokens: count(promptDetails.cached_tokens) },
        output_tokens: output,
        output_tokens_details: { reasoning_tokens: count(completionDetails.reasoning_tokens) },
        total_tokens: count(record.total_tokens) || input + output,
    };
}
/** The Response object used by the non-stream answer and by created/completed/failed events. */
export function responseObject(meta, fields) {
    return {
        id: meta.id,
        object: "response",
        created_at: meta.createdAt,
        status: fields.status,
        model: meta.model,
        output: fields.output,
        usage: fields.usage ?? null,
        error: fields.error ?? null,
        incomplete_details: fields.status === "incomplete" ? { reason: "max_output_tokens" } : null,
    };
}
/** A finish_reason of "length" means the answer was cut at max_tokens. */
export function statusFor(finishReason) {
    return finishReason === "length" ? "incomplete" : "completed";
}
/** Text of a chat message or delta `content`: a string or an array of `{ text }` parts. */
export function contentText(content) {
    if (typeof content === "string")
        return content;
    if (!Array.isArray(content))
        return "";
    return content
        .map((part) => (typeof part === "object" && part !== null && typeof part.text === "string" ? part.text : ""))
        .join("");
}
/**
 * Why a whole chat.completion must not become a Responses answer: an in-band error, or no text
 * and no tool call to show (e.g. `choices: []`; a refusal alone counts as empty too). A cut at
 * the length limit is an answer: it becomes `incomplete`, as in a stream. The chat path forwards
 * such answers unchanged.
 */
export function completionFailure(completion) {
    const failed = shapedFailure(completion);
    if (failed)
        return failed;
    const choices = typeof completion === "object" && completion !== null ? completion.choices : undefined;
    const choice = Array.isArray(choices) ? choices[0] : undefined;
    const { message, finish_reason: finishReason } = (typeof choice === "object" && choice !== null ? choice : {});
    if (finishReason === "length")
        return undefined;
    const { content, tool_calls: calls } = (message ?? {});
    const answered = contentText(content).length > 0 || (Array.isArray(calls) && calls.length > 0);
    return answered ? undefined : { kind: "empty", message: "the provider sent an empty answer" };
}
/**
 * A whole chat.completion → a Response object (non-stream /v1/responses). `redact` cleans
 * provider error text (keys) before the client sees it.
 */
export function completionToResponse(completion, meta, bindings, redact) {
    const choices = Array.isArray(completion.choices) ? completion.choices : [];
    const choice = choices[0] ?? {};
    const message = (choice.message ?? {});
    const text = contentText(message.content);
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const output = [
        ...(text.length > 0 ? [messageItem(newId("msg"), text)] : []),
        ...calls.map((call) => {
            const chatName = typeof call.function?.name === "string" ? call.function.name : "";
            const args = typeof call.function?.arguments === "string" ? call.function.arguments : JSON.stringify(call.function?.arguments ?? {});
            const callId = typeof call.id === "string" && call.id.length > 0 ? call.id : newId("call");
            const itemId = newId(isCustomTool(chatName, bindings) ? "ctc" : "fc");
            return toolCallItem({ itemId, callId, chatName, args }, bindings);
        }),
    ];
    const usage = toResponseUsage(completion.usage);
    // The router falls back on these before answering; this only guards direct callers.
    const error = inBandError(completion);
    if (error)
        return responseObject(meta, { status: "failed", output, usage, error: { code: "server_error", message: redact(error.message) } });
    return responseObject(meta, { status: statusFor(choice.finish_reason), output, usage });
}
