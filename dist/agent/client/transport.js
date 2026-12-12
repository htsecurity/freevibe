import { z } from "zod";
import { oneLine } from "../../lib/sanitize.js";
/**
 * Transport building blocks (§2.1, §6.4, §6.7): the single-flight mutex, the idle watchdog around
 * body reads, and the mapping of the embedded gateway's error answers to `TransportError`.
 */
/** No SSE event for this long after the headers aborts a cloud answer (§6.4). */
export const CLOUD_STALL_MS = 90_000;
/** The same for a local model, which can be slow on modest machines. */
export const LOCAL_STALL_MS = 300_000;
/** Longest error body read; the rest is cancelled unread. */
export const MAX_ERROR_BODY_BYTES = 64 * 1024;
/** Longest error message kept (one line). */
export const ERROR_MESSAGE_CHARS = 300;
const MAX_ATTEMPTS_KEPT = 32;
const LABEL_CHARS = 120;
/* ───────────────────────── Single flight ───────────────────────── */
/**
 * At most one request in flight per transport. That is how the interceptor ties upstream attempts
 * to the app request without any header (§2.1). Waiters are served in order; a waiter whose signal
 * aborts leaves the queue without ever holding the lock.
 */
export class SingleFlight {
    #held = false;
    #waiters = [];
    /** Resolves to a release function (idempotent), or `undefined` if `signal` aborted first. */
    acquire(signal) {
        if (signal.aborted)
            return Promise.resolve(undefined);
        if (!this.#held) {
            this.#held = true;
            return Promise.resolve(this.#releaser());
        }
        return new Promise((resolve) => {
            const grant = () => {
                signal.removeEventListener("abort", leave);
                resolve(this.#releaser());
            };
            const leave = () => {
                const at = this.#waiters.indexOf(grant);
                if (at !== -1)
                    this.#waiters.splice(at, 1);
                resolve(undefined);
            };
            this.#waiters.push(grant);
            signal.addEventListener("abort", leave, { once: true });
        });
    }
    #releaser() {
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            const next = this.#waiters.shift();
            if (next)
                next();
            else
                this.#held = false;
        };
    }
}
/**
 * Reads a response body under the caller's signal and an idle watchdog. The watchdog runs only
 * while a read is pending, and is re-armed with the full budget after `progress()`, so time a slow
 * consumer spends between events never counts as a stall, while bytes that complete no event
 * (keep-alive comments, half a line) do not reset it.
 *
 * An abort or a stall wakes only the read in progress, through a hook that lives as long as that
 * read. Racing every read against one long-lived "interrupted" promise would leave a reaction per
 * read on it, each holding its chunk, so a long answer would stay in memory until the end.
 */
export class GuardedReader {
    #reader;
    #signal;
    #idleMs;
    /** Set only while a read is pending. */
    #wake;
    #timer;
    #stalled = false;
    #onAbort = () => this.#wake?.("aborted");
    constructor(body, signal, idleMs) {
        this.#reader = body.getReader();
        this.#signal = signal;
        this.#idleMs = idleMs;
        signal.addEventListener("abort", this.#onAbort, { once: true });
    }
    async read() {
        const before = this.#interruption();
        if (before)
            return { kind: before };
        this.#arm();
        const pending = this.#reader.read();
        try {
            const result = await new Promise((resolve, reject) => {
                this.#wake = resolve;
                pending.then(resolve, reject);
            });
            if (typeof result === "string")
                return { kind: this.#interruption() ?? result };
            return result.done ? { kind: "done" } : { kind: "data", value: result.value };
        }
        catch {
            return { kind: this.#interruption() ?? "failed" };
        }
        finally {
            this.#wake = undefined;
        }
    }
    /** A complete event arrived: the next read gets the full idle budget again. */
    progress() {
        this.#disarm();
    }
    /** Stops the watchdog, drops the abort listener and cancels whatever is left of the body. */
    close() {
        this.#disarm();
        this.#signal.removeEventListener("abort", this.#onAbort);
        this.#reader.cancel().catch(() => undefined);
    }
    /** Abort wins over a stall; both stick, so every later read returns at once. */
    #interruption() {
        if (this.#signal.aborted)
            return "aborted";
        return this.#stalled ? "stall" : undefined;
    }
    #arm() {
        if (this.#timer !== undefined || this.#idleMs <= 0)
            return;
        this.#timer = setTimeout(() => {
            this.#timer = undefined;
            this.#stalled = true;
            this.#wake?.("stall");
        }, this.#idleMs);
    }
    #disarm() {
        if (this.#timer === undefined)
            return;
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }
}
/* ───────────────────────── Error answers ───────────────────────── */
const ATTEMPT_KINDS = [
    "rate_limited",
    "auth",
    "not_found",
    "bad_request",
    "upstream",
    "network",
    "timeout",
    "empty",
    "cooldown",
    "no_key",
];
/** The gateway's own failure kinds: what a `cooldown` attempt's `reason` may be. */
const FAILURE_KINDS = ["rate_limited", "auth", "not_found", "bad_request", "upstream", "network", "timeout", "empty"];
const attemptSchema = z.looseObject({
    provider: z.string(),
    model: z.string(),
    outcome: z.string(),
    status: z.number().int().optional().catch(undefined),
    message: z.string().optional().catch(undefined),
    reason: z.enum(FAILURE_KINDS).optional().catch(undefined),
});
const errorBodySchema = z.looseObject({
    error: z
        .union([
        z.string(),
        z.looseObject({
            message: z.string().optional().catch(undefined),
            code: z.union([z.string(), z.number()]).optional().catch(undefined),
            attempts: z.array(z.unknown()).optional().catch(undefined),
        }),
    ])
        .optional()
        .catch(undefined),
});
function attemptsOf(body) {
    const raw = typeof body?.error === "object" ? (body.error.attempts ?? []) : [];
    return raw.slice(0, MAX_ATTEMPTS_KEPT).flatMap((item) => {
        const parsed = attemptSchema.safeParse(item);
        if (!parsed.success)
            return [];
        const { provider, model, outcome, status, message, reason } = parsed.data;
        const kind = ATTEMPT_KINDS.find((known) => known === outcome) ?? "upstream";
        const said = message === undefined ? "" : attemptMessage(message);
        return [{
                provider: oneLine(provider, LABEL_CHARS), model: oneLine(model, LABEL_CHARS), kind, ...(status === undefined ? {} : { status }), ...(said === "" ? {} : { message: said }),
                ...(kind === "cooldown" && reason !== undefined ? { reason } : {}),
            }];
    });
}
/** How many JSON error bodies wrapped in one another an attempt message is unwrapped through (Ollama's `{"error":"<body>"}`). */
const MAX_ERROR_NESTING = 3;
/**
 * An attempt's message on one line. The gateway passes a provider's error body through as it came: when
 * it is a JSON error body (possibly wrapped in another), only its message is kept, decoded, so no escaped
 * control character survives.
 */
function attemptMessage(message) {
    let text = message;
    for (let depth = 0; depth < MAX_ERROR_NESTING; depth += 1) {
        const body = parseErrorBody(text);
        const inner = typeof body?.error === "string" ? body.error : body?.error?.message;
        if (inner === undefined)
            break;
        text = inner;
    }
    return oneLine(text, ERROR_MESSAGE_CHARS);
}
function retryAfterMs(headers) {
    const value = headers.get("retry-after")?.trim();
    return value && /^\d+(\.\d+)?$/.test(value) ? Math.round(Number(value) * 1000) : undefined;
}
/**
 * Reads at most `MAX_ERROR_BODY_BYTES` of a body under the answer's idle watchdog. The whole body is
 * one event, so it gets one budget (no `progress()`): a body that drips a byte at a time cannot hold
 * the lock either. A body that stalls or fails keeps what arrived; `undefined` if `signal` aborted.
 */
async function readCapped(response, signal, idleMs) {
    if (!response.body)
        return "";
    const reader = new GuardedReader(response.body, signal, idleMs);
    const parts = [];
    let size = 0;
    try {
        while (size < MAX_ERROR_BODY_BYTES) {
            const read = await reader.read();
            if (read.kind === "aborted")
                return undefined;
            if (read.kind !== "data")
                break;
            parts.push(read.value);
            size += read.value.byteLength;
        }
    }
    finally {
        reader.close();
    }
    return new TextDecoder().decode(Buffer.concat(parts).subarray(0, MAX_ERROR_BODY_BYTES));
}
function parseErrorBody(text) {
    try {
        const parsed = errorBodySchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Maps a non-2xx answer from the embedded gateway; the error `code` decides before the status.
 * `idleMs` is the answer's stall limit: an error body that stops arriving is mapped from its status
 * and what arrived, never reported as a stall (the router already decided the outcome).
 */
export async function errorFromResponse(response, signal, idleMs) {
    const text = await readCapped(response, signal, idleMs);
    if (text === undefined)
        return { kind: "aborted" };
    const body = parseErrorBody(text);
    const code = typeof body?.error === "object" ? body.error.code : undefined;
    if (code === "all_providers_rate_limited" || (code === undefined && response.status === 429)) {
        const wait = retryAfterMs(response.headers);
        return { kind: "rate_limited", ...(wait === undefined ? {} : { retryAfterMs: wait }), attempts: attemptsOf(body) };
    }
    if (code === "all_providers_failed" || (code === undefined && response.status === 502))
        return { kind: "all_failed", attempts: attemptsOf(body) };
    if (code === "no_providers" || (code === undefined && response.status === 503))
        return { kind: "no_providers" };
    const message = typeof body?.error === "string" ? body.error : (body?.error?.message ?? text);
    return { kind: "http", status: response.status, message: oneLine(message || response.statusText || `HTTP ${response.status}`, ERROR_MESSAGE_CHARS) };
}
