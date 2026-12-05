import { classifyStatus } from "./retry.js";
function errorDetails(error) {
    if (typeof error === "string")
        return { status: undefined, message: error };
    if (typeof error !== "object" || error === null)
        return { status: undefined, message: String(error) };
    const record = error;
    const numeric = [record.code, record.status].find((item) => typeof item === "number" && item >= 400 && item < 600);
    return {
        status: typeof numeric === "number" ? numeric : undefined,
        message: typeof record.message === "string" ? record.message : JSON.stringify(error),
    };
}
/**
 * A failure reported inside a 200 answer or stream chunk. Stricter than the chat relay's check:
 * OpenRouter-style providers send `error` together with `choices` and `finish_reason: "error"`
 * when a stream dies, and that must not look like a finished answer.
 */
export function inBandError(value) {
    if (typeof value !== "object" || value === null)
        return undefined;
    const record = value;
    if (record.error !== undefined && record.error !== null)
        return errorDetails(record.error);
    const choices = Array.isArray(record.choices) ? record.choices : [];
    const failed = choices.some((choice) => typeof choice === "object" && choice !== null && choice.finish_reason === "error");
    return failed ? { status: undefined, message: "the provider ended the answer with an error" } : undefined;
}
/** True when an in-band error is a rate limit (HTTP-style 429 or OpenAI's code string). */
export function isRateLimitError(value) {
    if (typeof value !== "object" || value === null)
        return false;
    const error = value.error;
    if (typeof error !== "object" || error === null)
        return false;
    const record = error;
    return record.code === 429 || record.status === 429 || record.code === "rate_limit_exceeded";
}
/** An in-band error classified like an HTTP failure (a rate limit, auth, …). */
export function shapedFailure(value) {
    const error = inBandError(value);
    if (!error)
        return undefined;
    const kind = isRateLimitError(value) ? "rate_limited" : error.status ? classifyStatus(error.status) : "upstream";
    return { kind, message: error.message, ...(error.status !== undefined ? { status: error.status } : {}) };
}
/**
 * The data of an SSE `event: error` frame as a value with an `error` key. Some providers
 * (Anthropic style) send `{"message": …}` or plain text there, which would otherwise look like
 * a chunk with nothing in it.
 */
export function errorFrame(data) {
    let parsed;
    try {
        parsed = JSON.parse(data);
    }
    catch {
        return { error: data };
    }
    const record = typeof parsed === "object" && parsed !== null ? parsed : undefined;
    return record && record.error !== undefined && record.error !== null ? record : { error: parsed ?? data };
}
/** The first `data:` line of an SSE text and the `event:` name of its frame. */
export function firstFrame(text) {
    let event;
    for (const line of text.split(/\r?\n/)) {
        if (line.length === 0)
            event = undefined;
        else if (line.startsWith("event:"))
            event = line.slice(6).trim();
        else if (line.startsWith("data:"))
            return { event, data: line.slice(5).trim() };
    }
    return undefined;
}
/** True once the first `data:` line has ended with a newline, so it can be judged whole. */
export function firstDataLineEnded(text) {
    const end = text.lastIndexOf("\n");
    return end >= 0 && firstFrame(text.slice(0, end)) !== undefined;
}
/**
 * Why the first frame of a shaped stream must not be relayed: an `event: error` frame, an
 * in-band error (even next to `choices`), or `[DONE]` before any answer.
 */
export function firstFrameFailure(peeked) {
    const frame = firstFrame(peeked);
    if (!frame)
        return undefined;
    if (frame.event === "error")
        return shapedFailure(errorFrame(frame.data));
    if (frame.data === "[DONE]")
        return { kind: "empty", message: "the stream ended without an answer" };
    try {
        return shapedFailure(JSON.parse(frame.data));
    }
    catch {
        return undefined;
    }
}
/**
 * Relays a provider stream through a translator. The caller has already sent the headers.
 * A provider that breaks off mid-way ends the answer with the translator's failure event.
 */
export async function relayTranslated(input) {
    const { reader, decode, translator, res, write } = input;
    const send = async (text) => text.length === 0 || write(text);
    const stop = () => {
        void reader.cancel().catch(() => undefined);
    };
    res.once("close", stop);
    let brokeOff;
    try {
        if (!(await send(translator.push(input.peeked))))
            return { kind: "client_gone" };
        while (!input.ended && !translator.finished) {
            const { value, done } = await reader.read();
            if (done)
                break;
            if (!(await send(translator.push(decode(value)))))
                return { kind: "client_gone" };
        }
        // Tools like Codex hang up as soon as they see the final event; stop reading first.
        if (translator.finished)
            stop();
    }
    catch {
        if (res.destroyed)
            return { kind: "client_gone" };
        brokeOff = `${input.label} stopped answering mid-stream`;
    }
    finally {
        res.off("close", stop);
        if (!res.writableEnded && !res.destroyed)
            res.end(translator.finish(brokeOff));
    }
    const failure = translator.failure;
    return failure ? { kind: "delivered", failure } : { kind: "delivered" };
}
