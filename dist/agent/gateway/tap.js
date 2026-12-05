import { z } from "zod";
import { safeLabel } from "../../lib/sanitize.js";
import { parseLiveHeaders } from "../../usage/live-parsers.js";
/**
 * The success tap (spec §2.2 job 4). On a 2xx it learns the model that really answered and, for
 * SSE, the token counts of the final chunk; it never changes a byte the router relays. JSON bodies
 * only get the served model: the router already counts their tokens, so nothing is counted twice.
 * Live limit headers are read on every status (OpenRouter sends its readings only on a 429).
 */
export const SERVED_MAX = 80;
const SERVED_CHARS = /^[\w.:/@+-]+$/;
const SERVED_HEADER = "x-kilo-resolved-model";
/** An SSE line longer than this is skipped by the tap (the bytes still pass through). */
const MAX_TAP_LINE = 1024 * 1024;
/** The model id a reading or a bench belongs to: none when the provider limits as a whole. */
export function scopedModel(target) {
    return target.provider.rateLimitScope === "provider" ? undefined : target.model;
}
/** A served-model label: only `[\w.:/@+-]`, at most 80 characters. Anything else is dropped, never rewritten. */
export function servedLabel(raw) {
    if (typeof raw !== "string" || raw.length > SERVED_MAX || !SERVED_CHARS.test(raw))
        return undefined;
    return safeLabel(raw, SERVED_MAX);
}
/** Response headers for a rebuilt body: the length and encoding of the original no longer apply. */
export function copyHeaders(headers) {
    return new Headers([...headers].filter(([name]) => name !== "content-length" && name !== "content-encoding"));
}
function rebuilt(body, from) {
    return new Response(body, { status: from.status, statusText: from.statusText, headers: copyHeaders(from.headers) });
}
/** Writes one `live` event per reading of the catalog's header parser. */
export function recordLiveHeaders(headers, status, target, deps) {
    const parser = target.provider.liveUsage.headers;
    if (!parser || !deps.usage)
        return;
    for (const reading of parseLiveHeaders(parser, headers, deps.clock(), status)) {
        deps.usage.recordLive(target.provider.id, scopedModel(target), parser, reading);
    }
}
const modelField = z.looseObject({ model: z.unknown().optional() });
const count = z.number().int().nonnegative();
const usageField = z.looseObject({ usage: z.looseObject({ prompt_tokens: count, completion_tokens: count }) });
function parseJson(text) {
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
const errorField = z.looseObject({ error: z.unknown() });
const choicesField = z.looseObject({ choices: z.array(z.unknown()) });
/** A first frame or body that is an answer, not an in-band `{error}` the router will reject. */
function isAnswer(parsed) {
    return typeof parsed === "object" && parsed !== null && !errorField.safeParse(parsed).success;
}
/**
 * Watches SSE lines on the side: the first data chunk's model and the last `usage`. Nothing counts
 * until a first data frame that is an answer: an in-band error makes the router try the next target.
 */
class SseWatcher {
    #pending = "";
    #skipping = false;
    #sawData = false;
    answered = false;
    served;
    tokens;
    #headerServed;
    #onServed;
    constructor(headerServed, onServed) {
        this.#headerServed = headerServed;
        this.#onServed = onServed;
    }
    push(text) {
        this.#pending += text;
        let newline = this.#pending.indexOf("\n");
        while (newline >= 0) {
            const line = this.#pending.slice(0, newline);
            this.#pending = this.#pending.slice(newline + 1);
            if (!this.#skipping)
                this.#line(line.trim());
            this.#skipping = false;
            newline = this.#pending.indexOf("\n");
        }
        if (this.#pending.length > MAX_TAP_LINE) {
            this.#pending = "";
            this.#skipping = true;
        }
    }
    #line(line) {
        if (!line.startsWith("data:"))
            return;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]")
            return;
        const first = !this.#sawData;
        this.#sawData = true;
        if (!first && !payload.includes("\"usage\""))
            return;
        const parsed = parseJson(payload);
        if (first)
            this.#first(parsed);
        const usage = usageField.safeParse(parsed).data?.usage;
        if (usage && this.answered)
            this.tokens = { prompt: usage.prompt_tokens, completion: usage.completion_tokens };
    }
    #first(parsed) {
        this.answered = isAnswer(parsed);
        if (!this.answered)
            return;
        this.served = this.#headerServed ?? servedLabel(modelField.safeParse(parsed).data?.model);
        if (this.served !== undefined)
            this.#onServed(this.served);
    }
}
/** Pass-through SSE body that records one `tok` event when the stream ends, breaks or is cancelled. */
function tapSse(source, target, deps, headerServed) {
    const reader = source.getReader();
    const decoder = new TextDecoder();
    const watcher = new SseWatcher(headerServed, (served) => deps.onServed?.(served));
    let recorded = false;
    const record = () => {
        if (recorded)
            return;
        recorded = true;
        const { answered, served, tokens } = watcher;
        if (!answered || (served === undefined && tokens === undefined))
            return;
        deps.usage?.recordTokens(target.provider.id, target.model, {
            ...(served !== undefined ? { served } : {}),
            ...(tokens ? { prompt: tokens.prompt, completion: tokens.completion } : {}),
        });
    };
    return new ReadableStream({
        async pull(controller) {
            let read;
            try {
                read = await reader.read();
            }
            catch (error) {
                record();
                controller.error(error);
                return;
            }
            if (read.done) {
                watcher.push(decoder.decode());
                record();
                controller.close();
                return;
            }
            controller.enqueue(read.value);
            watcher.push(decoder.decode(read.value, { stream: true }));
        },
        async cancel(reason) {
            record();
            await reader.cancel(reason).catch(() => undefined);
        },
    });
}
/** Taps a 2xx response. The router gets the same status, headers and an unread body. */
export async function tapSuccess(response, target, deps) {
    const headerServed = servedLabel(response.headers.get(SERVED_HEADER));
    if (!response.body)
        return response;
    const isJson = (response.headers.get("content-type") ?? "").includes("application/json");
    if (!isJson)
        return rebuilt(tapSse(response.body, target, deps, headerServed), response);
    const text = await response.text();
    const parsed = parseJson(text);
    if (!choicesField.safeParse(parsed).success || !isAnswer(parsed))
        return rebuilt(text, response);
    const served = headerServed ?? servedLabel(modelField.safeParse(parsed).data?.model);
    if (served === undefined)
        return rebuilt(text, response);
    deps.onServed?.(served);
    deps.usage?.recordTokens(target.provider.id, target.model, { served });
    return rebuilt(text, response);
}
