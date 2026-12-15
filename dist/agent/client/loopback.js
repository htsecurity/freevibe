import { z } from "zod";
import { oneLine } from "../../lib/sanitize.js";
import { applyChunk, completionToChunk, EMPTY_ANSWER, endAnswer, finishEvent, parseFrame } from "./accumulate.js";
import { createSseDecoder } from "./sse.js";
import { CLOUD_STALL_MS, ERROR_MESSAGE_CHARS, errorFromResponse, GuardedReader, LOCAL_STALL_MS, SingleFlight } from "./transport.js";
/** Largest JSON (stream:false) answer read. */
const MAX_JSON_BYTES = 32 * 1024 * 1024;
/** Largest SSE message (data lines plus the unfinished line) held before the answer counts as broken. */
const MAX_SSE_MESSAGE_CHARS = 32 * 1024 * 1024;
const LABEL_CHARS = 120;
const DONE = "[DONE]";
const ABORTED = { type: "error", error: { kind: "aborted" } };
const servedHeadersSchema = z.object({
    provider: z.string().trim().min(1),
    model: z.string().catch(""),
    attempt: z.coerce.number().int().positive().optional().catch(undefined),
});
function servedFrom(headers) {
    const parsed = servedHeadersSchema.safeParse({
        provider: headers.get("x-freevibe-provider") ?? undefined,
        model: headers.get("x-freevibe-model") ?? "",
        attempt: headers.get("x-freevibe-attempt") ?? undefined,
    });
    if (!parsed.success)
        return undefined;
    const { provider, model, attempt } = parsed.data;
    return { type: "served", provider: oneLine(provider, LABEL_CHARS), model: oneLine(model, LABEL_CHARS), ...(attempt ? { attempt } : {}) };
}
function errorText(error) {
    if (!(error instanceof Error))
        return String(error);
    const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
    return `${error.message}${cause}`;
}
/** Resolves like `promise`, or rejects as soon as `signal` aborts (even if the fetch ignores it). */
function untilAborted(promise, signal) {
    promise.catch(() => undefined);
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(new Error("aborted"));
        if (signal.aborted)
            onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
}
/** Yields the text held back by the think splitter and returns the terminal event. */
function* closing(state, outcome) {
    const end = endAnswer(state);
    yield* end.events;
    return outcome === "finish" ? finishEvent(end.state) : { type: "error", error: { kind: "stream_broken", partialText: end.state.text } };
}
/** Applies one SSE message; `end` says the answer is over. */
function applyMessage(state, message) {
    if (message.event === "error")
        return { state, events: [], end: "broken" };
    if (message.data.trim() === DONE)
        return { state, events: [], end: "finish" };
    const frame = parseFrame(message.data);
    if (frame.kind === "error")
        return { state, events: [], end: "broken" };
    if (frame.kind === "skip")
        return { state, events: [] };
    return applyChunk(state, frame.chunk);
}
/**
 * A transport failure (stall, body error) after the finish_reason loses nothing: the answer was
 * complete, so it finishes instead of being retried on another provider.
 */
function* failedTransport(state, kind) {
    if (state.finishReason)
        return yield* closing(state, "finish");
    if (kind === "stall")
        return { type: "error", error: { kind: "stall" } };
    return yield* closing(state, "broken");
}
/** An SSE answer: complete only with a finish_reason or `[DONE]`; a bare end of stream means it broke. */
async function* sseAnswer(reader) {
    const decoder = createSseDecoder();
    let state = EMPTY_ANSWER;
    for (;;) {
        const read = await reader.read();
        if (read.kind === "aborted")
            return ABORTED;
        if (read.kind === "stall" || read.kind === "failed")
            return yield* failedTransport(state, read.kind);
        const messages = read.kind === "done" ? decoder.end() : decoder.push(read.value);
        if (messages.length > 0)
            reader.progress();
        for (const message of messages) {
            const step = applyMessage(state, message);
            state = step.state;
            yield* step.events;
            if (step.end)
                return yield* closing(state, step.end);
        }
        if (read.kind === "done")
            return yield* closing(state, state.finishReason ? "finish" : "broken");
        if (decoder.buffered() > MAX_SSE_MESSAGE_CHARS)
            return yield* closing(state, "broken");
    }
}
function parseCompletion(parts) {
    try {
        return completionToChunk(JSON.parse(new TextDecoder().decode(Buffer.concat(parts))));
    }
    catch {
        return undefined;
    }
}
/** A JSON answer (stream:false, §14 risk 2); anything but a chat completion counts as broken. */
async function* jsonAnswer(reader) {
    const parts = [];
    let size = 0;
    for (;;) {
        const read = await reader.read();
        if (read.kind === "aborted")
            return ABORTED;
        if (read.kind === "stall")
            return { type: "error", error: { kind: "stall" } };
        if (read.kind === "failed")
            return yield* closing(EMPTY_ANSWER, "broken");
        if (read.kind === "done")
            break;
        reader.progress();
        parts.push(read.value);
        size += read.value.byteLength;
        if (size > MAX_JSON_BYTES)
            return yield* closing(EMPTY_ANSWER, "broken");
    }
    const chunk = parseCompletion(parts);
    if (!chunk)
        return yield* closing(EMPTY_ANSWER, "broken");
    const step = applyChunk(EMPTY_ANSWER, chunk);
    yield* step.events;
    return yield* closing(step.state, "finish");
}
export class LoopbackTransport {
    #options;
    #flight = new SingleFlight();
    constructor(options) {
        this.#options = options;
    }
    send(request, signal) {
        return this.#run(request, signal);
    }
    /**
     * The terminal event is yielded last, after the lock, the reader, the body and the fetch are all
     * released: a consumer may stop at it (types.ts) or send the next request while handling it.
     */
    async *#run(request, signal) {
        const release = await this.#flight.acquire(signal);
        if (!release)
            return yield ABORTED;
        let terminal;
        try {
            // The lock can be granted at once, so an abort right after next() lands here: no fetch then.
            terminal = signal.aborted ? ABORTED : yield* this.#exchange(request, signal);
        }
        finally {
            release();
        }
        yield terminal;
    }
    async *#exchange(request, signal) {
        const controller = new AbortController();
        const forward = () => controller.abort();
        signal.addEventListener("abort", forward, { once: true });
        let body = null;
        try {
            const response = await this.#post(request, controller.signal, signal);
            if (!(response instanceof Response))
                return { type: "error", error: response };
            body = response.body;
            const served = servedFrom(response.headers);
            if (!response.ok)
                return { type: "error", error: await errorFromResponse(response, signal, this.#idleMs(served?.provider)) };
            if (served)
                yield served;
            return yield* this.#answer(response, signal, served?.provider);
        }
        finally {
            signal.removeEventListener("abort", forward);
            // A consumer that stopped before the body was read: cancel it too, whatever the fetch does with the abort.
            if (body && !body.locked)
                body.cancel().catch(() => undefined);
            controller.abort();
        }
    }
    async #post(request, fetchSignal, signal) {
        const fetchImpl = this.#options.fetchImpl ?? fetch;
        const { effort, sessionId, maxTokens, patientFirstToken, images, ...wire } = request;
        const turn = wire.messages.findLastIndex(message => message.role === "user");
        if (images?.length && turn < 0)
            return { kind: "http", status: 400, message: "Missing image destination" };
        const messages = images?.length ? wire.messages.map((message, index) => index === turn ? { role: "user", content: [
                { type: "text", text: message.content }, ...images.map(({ data, mime }) => ({ type: "image_url", image_url: { url: "data:" + mime + ";base64," + data } })),
            ] } : message) : wire.messages;
        const payload = {
            ...wire, messages,
            ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
            ...(effort ? { freevibe_effort: effort } : {}),
            ...(sessionId ? { freevibe_session: sessionId } : {}),
            ...(patientFirstToken === true ? { freevibe_patient: true } : {}),
        };
        const init = {
            method: "POST",
            headers: { authorization: `Bearer ${this.#options.token}`, "content-type": "application/json", accept: "text/event-stream, application/json" },
            body: JSON.stringify(payload),
            signal: fetchSignal,
            // The gateway token never follows a redirect (SC-25).
            redirect: "error",
        };
        try {
            return await untilAborted(fetchImpl(`${this.#options.baseUrl.replace(/\/+$/, "")}/chat/completions`, init), signal);
        }
        catch (error) {
            if (signal.aborted)
                return { kind: "aborted" };
            return { kind: "network", message: oneLine(errorText(error), ERROR_MESSAGE_CHARS) };
        }
    }
    async *#answer(response, signal, provider) {
        if (!response.body)
            return yield* closing(EMPTY_ANSWER, "broken");
        const reader = new GuardedReader(response.body, signal, this.#idleMs(provider));
        try {
            const isJson = (response.headers.get("content-type") ?? "").toLowerCase().includes("application/json");
            return yield* isJson ? jsonAnswer(reader) : sseAnswer(reader);
        }
        finally {
            reader.close();
        }
    }
    #idleMs(provider) {
        const limits = this.#options.stallMs ?? { cloud: CLOUD_STALL_MS, local: LOCAL_STALL_MS };
        const local = provider !== undefined && this.#options.isLocalProvider(provider);
        return local ? limits.local : limits.cloud;
    }
}
