import { z } from "zod";
import { chatToolName, translateToolChoice, translateTools } from "./responses-tools.js";
const MISSING_OUTPUT = "(no output: the tool call was interrupted)";
const requestSchema = z.looseObject({
    model: z.string().nullish(),
    input: z.union([z.string(), z.array(z.unknown())]),
    instructions: z.string().nullish(),
    tools: z.array(z.unknown()).nullish(),
    tool_choice: z.unknown().optional(),
    max_output_tokens: z.number().int().positive().nullish(),
    temperature: z.number().nullish(),
    top_p: z.number().nullish(),
    parallel_tool_calls: z.boolean().nullish(),
    stream: z.boolean().nullish(),
    previous_response_id: z.string().nullish(),
});
const partSchema = z.looseObject({ type: z.string() });
const contentSchema = z.union([z.string(), z.array(partSchema)]);
const outputSchema = z.union([z.string(), z.array(partSchema)]);
const messageItemSchema = z.looseObject({
    type: z.literal("message").optional(),
    role: z.enum(["user", "assistant", "system", "developer"]),
    content: contentSchema,
});
const functionCallSchema = z.looseObject({
    type: z.literal("function_call"),
    call_id: z.string().min(1),
    name: z.string().min(1),
    arguments: z.string().nullish(),
    namespace: z.string().nullish(),
});
const customCallSchema = z.looseObject({
    type: z.literal("custom_tool_call"),
    call_id: z.string().min(1),
    name: z.string().min(1),
    input: z.string().nullish(),
    namespace: z.string().nullish(),
});
const callOutputSchema = z.looseObject({
    type: z.enum(["function_call_output", "custom_tool_call_output"]),
    call_id: z.string().min(1),
    output: outputSchema,
});
/** Item types that carry nothing a chat provider can use; skipped without a note. */
const SILENT_ITEM_TYPES = new Set(["reasoning", "item_reference"]);
function partText(part) {
    if ((part.type === "input_text" || part.type === "output_text" || part.type === "text") && typeof part.text === "string")
        return part.text;
    if (part.type === "refusal" && typeof part.refusal === "string")
        return part.refusal;
    return undefined;
}
function partToChat(part, notes) {
    const text = partText(part);
    if (text !== undefined)
        return { type: "text", text };
    if (part.type === "input_image" && typeof part.image_url === "string" && part.image_url.length > 0) {
        const detail = typeof part.detail === "string" ? part.detail : undefined;
        return { type: "image_url", image_url: { url: part.image_url, ...(detail ? { detail } : {}) } };
    }
    notes.push(`dropped content part "${part.type}"`);
    return undefined;
}
function plainText(content) {
    if (typeof content === "string")
        return content;
    return content.map((part) => partText(part) ?? "").filter((text) => text.length > 0).join("\n");
}
function userContent(content, notes) {
    if (typeof content === "string")
        return content;
    const parts = content.map((part) => partToChat(part, notes)).filter((part) => part !== undefined);
    return parts.every((part) => part.type === "text") ? parts.map((part) => part.text).join("\n") : parts;
}
function outputText(output) {
    if (typeof output === "string")
        return output;
    return output
        .map((part) => partText(part) ?? (part.type === "input_image" ? "[image omitted]" : ""))
        .filter((text) => text.length > 0)
        .join("\n");
}
function addToolCall(call, into) {
    into.calls.add(call.id);
    const last = into.messages.at(-1);
    if (last?.role === "assistant") {
        into.messages[into.messages.length - 1] = { ...last, tool_calls: [...(last.tool_calls ?? []), call] };
        return;
    }
    into.messages.push({ role: "assistant", content: null, tool_calls: [call] });
}
function addItem(raw, into) {
    const message = messageItemSchema.safeParse(raw);
    if (message.success) {
        const { role, content } = message.data;
        if (role === "system" || role === "developer") {
            const text = plainText(content);
            if (into.messages.length === 0)
                into.system.push(text);
            else
                into.messages.push({ role: "system", content: text });
        }
        else if (role === "assistant") {
            into.messages.push({ role: "assistant", content: plainText(content) });
        }
        else {
            into.messages.push({ role: "user", content: userContent(content, into.notes) });
        }
        return;
    }
    const fn = functionCallSchema.safeParse(raw);
    if (fn.success) {
        const name = chatToolName(fn.data.name, fn.data.namespace ?? undefined);
        addToolCall({ id: fn.data.call_id, type: "function", function: { name, arguments: fn.data.arguments || "{}" } }, into);
        return;
    }
    const custom = customCallSchema.safeParse(raw);
    if (custom.success) {
        const name = chatToolName(custom.data.name, custom.data.namespace ?? undefined);
        addToolCall({ id: custom.data.call_id, type: "function", function: { name, arguments: JSON.stringify({ input: custom.data.input ?? "" }) } }, into);
        return;
    }
    const output = callOutputSchema.safeParse(raw);
    if (output.success) {
        const text = outputText(output.data.output);
        if (into.calls.has(output.data.call_id))
            into.messages.push({ role: "tool", tool_call_id: output.data.call_id, content: text });
        else
            into.messages.push({ role: "user", content: `Output of tool call ${output.data.call_id}:\n${text}` });
        return;
    }
    const type = typeof raw === "object" && raw !== null && "type" in raw ? String(raw.type) : "unknown";
    if (!SILENT_ITEM_TYPES.has(type))
        into.notes.push(`ignored input item "${type}"`);
}
/**
 * Chat providers want every assistant tool call followed directly by its tool message. Each call
 * gets a slot right after its assistant message; an output fills the slot of the latest call
 * with its call_id, even when a user message was sent while the tool ran. A second output for the
 * same call becomes user text, and a call that never got an output keeps a placeholder.
 */
export function fillMissingToolResults(messages) {
    const result = [];
    const pending = new Map();
    for (const message of messages) {
        if (message.role === "tool") {
            const slot = pending.get(message.tool_call_id);
            if (slot === undefined) {
                result.push({ role: "user", content: `Output of tool call ${message.tool_call_id}:\n${message.content}` });
                continue;
            }
            result[slot] = message;
            pending.delete(message.tool_call_id);
            continue;
        }
        result.push(message);
        if (message.role !== "assistant")
            continue;
        for (const call of message.tool_calls ?? []) {
            pending.set(call.id, result.length);
            result.push({ role: "tool", tool_call_id: call.id, content: MISSING_OUTPUT });
        }
    }
    return result;
}
function buildMessages(instructions, input, notes) {
    const into = { system: instructions ? [instructions] : [], messages: [], calls: new Set(), notes };
    if (typeof input === "string")
        into.messages.push({ role: "user", content: input });
    else
        for (const item of input)
            addItem(item, into);
    const system = into.system.length > 0 ? [{ role: "system", content: into.system.join("\n\n") }] : [];
    return [...system, ...fillMissingToolResults(into.messages)];
}
function zodMessage(error) {
    return error.issues.map((issue) => `${issue.path.join(".") || "(body)"}: ${issue.message}`).join("; ");
}
/** Validates a Responses request and converts it to a chat-completions body. */
export function translateRequest(body) {
    const parsed = requestSchema.safeParse(body);
    if (!parsed.success)
        return { ok: false, code: "invalid_request", message: `Invalid Responses request: ${zodMessage(parsed.error)}` };
    const request = parsed.data;
    if (request.previous_response_id) {
        return {
            ok: false,
            code: "previous_response_not_supported",
            message: "freevibe does not store responses, so previous_response_id cannot be used. Send the whole conversation in \"input\" (with store: false).",
        };
    }
    const notes = [];
    const messages = buildMessages(request.instructions ?? undefined, request.input, notes);
    if (!messages.some((message) => message.role !== "system")) {
        return { ok: false, code: "empty_input", message: "\"input\" has no message a model can answer." };
    }
    const tools = translateTools(request.tools ?? undefined);
    const toolChoice = translateToolChoice(request.tool_choice, tools.bindings);
    const hasTools = tools.tools.length > 0;
    const chat = {
        ...(request.model ? { model: request.model } : {}),
        messages,
        ...(request.stream === true ? { stream: true } : {}),
        ...(hasTools ? { tools: tools.tools } : {}),
        ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
        ...(hasTools && typeof request.parallel_tool_calls === "boolean" ? { parallel_tool_calls: request.parallel_tool_calls } : {}),
        ...(typeof request.max_output_tokens === "number" ? { max_tokens: request.max_output_tokens } : {}),
        ...(typeof request.temperature === "number" ? { temperature: request.temperature } : {}),
        ...(typeof request.top_p === "number" ? { top_p: request.top_p } : {}),
    };
    return { ok: true, value: { chat, bindings: tools.bindings, notes: [...notes, ...tools.notes] } };
}
