import { openAiError, routeChat, sendJson, snippet } from "./router.js";
import { translateRequest } from "./responses-request.js";
import { completionToResponse, newResponseMeta } from "./responses-output.js";
import { ResponsesStream } from "./responses-stream.js";
import { oneLine } from "../lib/sanitize.js";
/**
 * POST /v1/responses (OpenAI Responses API, the only wire format of OpenAI Codex CLI).
 * The request becomes a chat completion and goes through routeChat, so aliases, fallback,
 * cooldowns, usage and logs are the same as /v1/chat/completions; only successful answers
 * are reshaped. Errors before the first byte keep the chat-style JSON error body and status.
 */
export const DEFAULT_RESPONSES_MODEL = "freevibe/coder";
const MAX_LOGGED_NOTES = 200;
const NOTE_CHARS = 200;
function shaperFor(model, bindings, deps) {
    const now = deps.clock();
    // Provider error text that reaches the client is redacted like the log copy.
    const redact = (text) => snippet(text, deps);
    return {
        json: (completion) => completionToResponse(completion, newResponseMeta(model, now), bindings, redact),
        stream: () => new ResponsesStream(newResponseMeta(model, now), bindings, redact),
    };
}
export function createResponsesHandler(deps) {
    // Codex sends the same unsupported tools (e.g. web_search) on every turn: log each note once.
    const logged = new Set();
    return async (body, res, clientSignal) => {
        const translation = translateRequest(body);
        if (!translation.ok) {
            sendJson(res, 400, openAiError(translation.message, "invalid_request_error", translation.code));
            return;
        }
        const { chat, bindings, notes } = translation.value;
        for (const note of notes) {
            // Notes quote names from the request: keep them on one printable line.
            const line = oneLine(note, NOTE_CHARS);
            if (logged.has(line) || logged.size >= MAX_LOGGED_NOTES)
                continue;
            logged.add(line);
            deps.log(`/v1/responses: ${line}`);
        }
        const model = typeof chat.model === "string" && chat.model.trim().length > 0 ? chat.model : DEFAULT_RESPONSES_MODEL;
        await routeChat(chat, res, clientSignal, deps, shaperFor(model, bindings, deps));
    };
}
