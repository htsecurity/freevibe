import { once } from "node:events";
import { modelKey, providerKey } from "./cooldown.js";
import { classifyStatus, cooldownFor } from "./retry.js";
import { completionFailure } from "./responses-output.js";
import { firstDataLineEnded, firstFrame, firstFrameFailure, relayTranslated } from "./responses-relay.js";
import { resolveModel } from "./targets.js";
import { PATIENT_FIELD, sendChat, UpstreamError } from "./upstream.js";
import { redactSecrets } from "../lib/keys.js";
import { oneLine } from "../lib/sanitize.js";
/** Most bytes inspected before deciding a stream really started (comments/keep-alives first). */
const STREAM_PEEK_LIMIT = 64 * 1024;
/**
 * Longest wait for the first `data:` line of a stream. Some free gateways accept the request
 * and then only send keep-alive comments while it waits in a queue; past this, try the next one.
 */
export const STREAM_FIRST_DATA_TIMEOUT_MS = 60_000;
/**
 * A patient request (the arena judge: one pinned model, nothing to fall back to) keeps waiting for its first
 * `data:` line while the provider sends anything (keep-alive comments) at least every
 * STREAM_FIRST_DATA_TIMEOUT_MS, up to this in all. Upstream headers may take STREAM_HEADERS_TIMEOUT_MS first, and
 * the sum must stay under the 300 s in which Node's fetch stops waiting for this gateway's own headers (the
 * client gets none before the first data line).
 */
export const PATIENT_FIRST_DATA_MAX_MS = 180_000;
const ERROR_SNIPPET_LIMIT = 300;
const MAX_ERROR_BODY = 64 * 1024;
export function sendJson(res, status, payload, headers = {}) {
    if (res.headersSent) {
        res.end();
        return;
    }
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "cache-control": "no-store",
        ...headers,
    });
    res.end(body);
}
export function openAiError(message, type, code, extra = {}) {
    return { error: { message, type, code, ...extra } };
}
function secretsOf(deps) {
    return Object.values(deps.ctx.keys).map((key) => key.value);
}
export function snippet(text, deps) {
    const clean = redactSecrets(text, secretsOf(deps)).replace(/\s+/g, " ").trim();
    return clean.length > ERROR_SNIPPET_LIMIT ? `${clean.slice(0, ERROR_SNIPPET_LIMIT)}…` : clean;
}
/** An OpenAI-style error object inside a 200 body (some providers do this). */
function embeddedError(value) {
    if (typeof value !== "object" || value === null || "choices" in value)
        return undefined;
    const error = value.error;
    if (error === undefined || error === null)
        return undefined;
    if (typeof error === "string")
        return { status: undefined, message: error };
    if (typeof error !== "object")
        return { status: undefined, message: String(error) };
    const record = error;
    const numeric = [record.code, record.status].find((item) => typeof item === "number" && item >= 400 && item < 600);
    return {
        status: typeof numeric === "number" ? numeric : undefined,
        message: typeof record.message === "string" ? record.message : JSON.stringify(error),
    };
}
function usageTokens(value) {
    if (typeof value !== "object" || value === null)
        return undefined;
    const usage = value.usage;
    if (typeof usage !== "object" || usage === null)
        return undefined;
    const { prompt_tokens: prompt, completion_tokens: completion } = usage;
    return {
        prompt: typeof prompt === "number" ? prompt : 0,
        completion: typeof completion === "number" ? completion : 0,
    };
}
async function writeChunk(res, chunk) {
    if (res.destroyed)
        return false;
    if (res.write(chunk))
        return true;
    await Promise.race([once(res, "drain"), once(res, "close")]);
    return !res.destroyed;
}
function routingHeaders(target, attempt) {
    return {
        "x-freevibe-provider": target.provider.id,
        "x-freevibe-model": target.model,
        "x-freevibe-attempt": String(attempt),
    };
}
function failure(target, outcome, message, status) {
    return { provider: target.provider.id, model: target.model, outcome, message, ...(status ? { status } : {}) };
}
async function readLimited(response) {
    const text = await response.text();
    return text.length > MAX_ERROR_BODY ? text.slice(0, MAX_ERROR_BODY) : text;
}
async function deliverJson(response, target, attemptNo, res, deps, shaper) {
    const text = await response.text();
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return { kind: "failed", attempt: failure(target, "upstream", `invalid JSON: ${snippet(text, deps)}`, response.status), errorBody: text };
    }
    const embedded = embeddedError(parsed);
    if (embedded) {
        const kind = embedded.status ? classifyStatus(embedded.status) : "upstream";
        return { kind: "failed", attempt: failure(target, kind, snippet(embedded.message, deps), embedded.status), errorBody: text };
    }
    if (shaper && !isCompletion(parsed)) {
        return { kind: "failed", attempt: failure(target, "upstream", `not a chat completion: ${snippet(text, deps)}`, response.status), errorBody: text };
    }
    const shapedError = shaper ? shapedAttemptFailure(completionFailure(parsed), target, deps, text) : undefined;
    if (shapedError)
        return shapedError;
    deps.usage.record(target.provider.id, target.model, "ok", usageTokens(parsed));
    sendJson(res, 200, shaper && isCompletion(parsed) ? shaper.json(parsed) : parsed, routingHeaders(target, attemptNo));
    return { kind: "delivered" };
}
function isCompletion(value) {
    return typeof value === "object" && value !== null && Array.isArray(value.choices);
}
/** For shaped APIs, an in-band error (even next to `choices`) or an empty answer fails the attempt before the first byte. */
function shapedAttemptFailure(error, target, deps, errorBody) {
    if (!error)
        return undefined;
    return { kind: "failed", attempt: failure(target, error.kind, snippet(error.message, deps), error.status), errorBody };
}
/** Turns a full chat.completion into the SSE chunks a streaming client expects. */
export function completionToSse(completion) {
    const choices = Array.isArray(completion.choices) ? completion.choices : [];
    const chunk = {
        id: completion.id ?? "chatcmpl-freevibe",
        object: "chat.completion.chunk",
        created: completion.created ?? 0,
        model: completion.model ?? "",
        choices: choices.map((choice, position) => {
            const message = (choice.message ?? {});
            const toolCalls = Array.isArray(message.tool_calls)
                ? message.tool_calls.map((call, index) => ({ index, ...call }))
                : undefined;
            return {
                index: typeof choice.index === "number" ? choice.index : position,
                delta: {
                    role: message.role ?? "assistant",
                    ...(message.content !== undefined && message.content !== null ? { content: message.content } : {}),
                    ...(toolCalls ? { tool_calls: toolCalls } : {}),
                },
                finish_reason: choice.finish_reason ?? "stop",
            };
        }),
        ...(completion.usage ? { usage: completion.usage } : {}),
    };
    return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}
/** Some providers ignore `stream: true` and answer with JSON; re-wrap it as SSE. */
async function deliverJsonAsStream(response, target, attemptNo, res, deps, shaper) {
    const text = await response.text();
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return { kind: "failed", attempt: failure(target, "upstream", `invalid JSON: ${snippet(text, deps)}`, response.status), errorBody: text };
    }
    const embedded = embeddedError(parsed);
    if (embedded || typeof parsed !== "object" || parsed === null || !("choices" in parsed)) {
        const kind = embedded?.status ? classifyStatus(embedded.status) : "upstream";
        return { kind: "failed", attempt: failure(target, kind, snippet(embedded?.message ?? text, deps), embedded?.status), errorBody: text };
    }
    const shapedError = shaper ? shapedAttemptFailure(completionFailure(parsed), target, deps, text) : undefined;
    if (shapedError)
        return shapedError;
    deps.usage.record(target.provider.id, target.model, "ok", usageTokens(parsed));
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", ...routingHeaders(target, attemptNo) });
    const sse = completionToSse(parsed);
    if (!shaper) {
        res.end(sse);
        return { kind: "delivered" };
    }
    const translator = shaper.stream();
    res.end(translator.push(sse) + translator.finish());
    return { kind: "delivered" };
}
/** `silenceMs` without a byte (re-armed by touch) or `capMs` in all, whichever comes first. */
function firstDataWait(silenceMs, capMs) {
    let expire = () => undefined;
    const expired = new Promise((resolve) => {
        expire = resolve;
    });
    let silence;
    const arm = () => {
        clearTimeout(silence);
        silence = setTimeout(() => expire("silent"), silenceMs);
        silence.unref();
    };
    arm();
    const cap = setTimeout(() => expire("capped"), capMs);
    cap.unref();
    return { expired, touch: arm, stop: () => { clearTimeout(silence); clearTimeout(cap); } };
}
function firstDataTimeoutMessage(limit, patient, silenceMs, capMs) {
    const seconds = (ms) => Math.round(ms / 1000);
    if (!patient)
        return `no tokens within ${seconds(silenceMs)}s (the provider may be queueing)`;
    return limit === "silent"
        ? `the provider sent nothing for ${seconds(silenceMs)}s`
        : `no tokens within ${seconds(capMs)}s, although the provider kept the request open`;
}
/**
 * Streams an SSE response. It first buffers until the first `data:` line so an error event
 * that arrives before any content still falls back to the next provider; after the first
 * byte reaches the tool, the provider is committed.
 */
async function deliverStream(response, target, attemptNo, res, deps, shaper, patient) {
    const body = response.body;
    if (!body)
        return { kind: "failed", attempt: failure(target, "empty", "empty stream", response.status), errorBody: "" };
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const buffered = [];
    let peeked = "";
    let size = 0;
    let ended = false;
    const silenceMs = deps.firstDataTimeoutMs ?? STREAM_FIRST_DATA_TIMEOUT_MS;
    const capMs = patient ? Math.max(silenceMs, deps.patientFirstDataMaxMs ?? PATIENT_FIRST_DATA_MAX_MS) : silenceMs;
    const wait = firstDataWait(silenceMs, capMs);
    try {
        // Shaped APIs judge the first data line, so they wait until it is whole.
        while ((shaper ? !firstDataLineEnded(peeked) : firstFrame(peeked) === undefined) && size < STREAM_PEEK_LIMIT) {
            const next = await Promise.race([reader.read(), wait.expired]);
            if (typeof next === "string") {
                await reader.cancel().catch(() => undefined);
                return { kind: "failed", attempt: failure(target, "timeout", firstDataTimeoutMessage(next, patient, silenceMs, capMs)), errorBody: peeked };
            }
            if (next.done) {
                ended = true;
                break;
            }
            // A patient request counts any byte (a keep-alive comment) as a provider that is still there.
            if (patient)
                wait.touch();
            buffered.push(next.value);
            size += next.value.byteLength;
            peeked += decoder.decode(next.value, { stream: true });
        }
    }
    catch {
        if (res.destroyed)
            return { kind: "client_gone" };
        return { kind: "failed", attempt: failure(target, "network", "stream broke before the first token"), errorBody: peeked };
    }
    finally {
        wait.stop();
    }
    const payload = firstFrame(peeked)?.data;
    if (payload === undefined) {
        await reader.cancel().catch(() => undefined);
        return { kind: "failed", attempt: failure(target, "empty", "stream ended without data"), errorBody: peeked };
    }
    const shapedError = shaper ? shapedAttemptFailure(firstFrameFailure(peeked), target, deps, payload) : undefined;
    if (shapedError) {
        await reader.cancel().catch(() => undefined);
        return shapedError;
    }
    if (payload !== "[DONE]") {
        try {
            const first = JSON.parse(payload);
            const embedded = embeddedError(first);
            if (embedded) {
                await reader.cancel().catch(() => undefined);
                const kind = embedded.status ? classifyStatus(embedded.status) : "upstream";
                return { kind: "failed", attempt: failure(target, kind, snippet(embedded.message, deps), embedded.status), errorBody: payload };
            }
        }
        catch {
            // Not JSON: forward as-is, the tool decides.
        }
    }
    if (shaper) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no", ...routingHeaders(target, attemptNo) });
        const outcome = await relayTranslated({
            reader,
            decode: (chunk) => decoder.decode(chunk, { stream: true }),
            peeked,
            ended,
            translator: shaper.stream(),
            res,
            write: (text) => writeChunk(res, Buffer.from(text, "utf8")),
            label: `${target.provider.id}/${target.model}`,
        });
        return relayResult(outcome, target, deps);
    }
    res.writeHead(200, {
        "content-type": response.headers.get("content-type") ?? "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        "x-accel-buffering": "no",
        ...routingHeaders(target, attemptNo),
    });
    deps.usage.record(target.provider.id, target.model, "ok");
    const stop = () => {
        void reader.cancel().catch(() => undefined);
    };
    res.once("close", stop);
    try {
        for (const chunk of buffered) {
            if (!(await writeChunk(res, chunk)))
                return { kind: "client_gone" };
        }
        while (!ended) {
            const { value, done } = await reader.read();
            if (done)
                break;
            if (!(await writeChunk(res, value)))
                return { kind: "client_gone" };
        }
    }
    catch {
        // The provider dropped the stream mid-way. Nothing can be retried after the first byte.
        deps.log(`stream from ${target.provider.id}/${target.model} ended early`);
    }
    finally {
        res.off("close", stop);
        if (!res.writableEnded)
            res.end();
    }
    return { kind: "delivered" };
}
/** Usage is recorded once per translated stream: ok, or the failure it ended with. */
function relayResult(outcome, target, deps) {
    const late = outcome.kind === "delivered" ? outcome.failure : undefined;
    if (!late) {
        deps.usage.record(target.provider.id, target.model, "ok");
        return outcome.kind === "delivered" ? { kind: "delivered" } : { kind: "client_gone" };
    }
    return { kind: "delivered", failed: failure(target, late.kind, snippet(late.message, deps), late.status), errorBody: late.detail ?? "" };
}
async function tryTarget(target, body, attemptNo, res, clientSignal, deps, shaper) {
    let response;
    try {
        response = await sendChat(target, body, {
            clientSignal,
            fetchImpl: deps.fetchImpl,
            ...(deps.headersTimeoutMs ? { headersTimeoutMs: deps.headersTimeoutMs } : {}),
            ...(deps.reasoningEfforts ? { reasoningEfforts: deps.reasoningEfforts } : {}),
            ...(deps.anthropicCapabilities ? { anthropicCapabilities: deps.anthropicCapabilities } : {}),
        });
    }
    catch (error) {
        if (error instanceof UpstreamError) {
            if (error.kind === "client_gone")
                return { kind: "client_gone" };
            return { kind: "failed", attempt: failure(target, error.kind, snippet(error.message, deps)), errorBody: "", unreachable: error.unreachable };
        }
        throw error;
    }
    if (response.ok) {
        try {
            if (body.stream !== true)
                return await deliverJson(response, target, attemptNo, res, deps, shaper);
            const isJson = (response.headers.get("content-type") ?? "").includes("application/json");
            return isJson
                ? await deliverJsonAsStream(response, target, attemptNo, res, deps, shaper)
                : await deliverStream(response, target, attemptNo, res, deps, shaper, body[PATIENT_FIELD] === true);
        }
        catch {
            if (clientSignal.aborted || res.destroyed)
                return { kind: "client_gone" };
            return { kind: "failed", attempt: failure(target, "network", "connection dropped while reading the response"), errorBody: "" };
        }
    }
    const text = await readLimited(response).catch(() => "");
    const kind = classifyStatus(response.status);
    const passthrough = kind === "bad_request"
        ? { status: response.status, contentType: response.headers.get("content-type") ?? "application/json", body: redactSecrets(text, secretsOf(deps)) }
        : undefined;
    return {
        kind: "failed",
        attempt: failure(target, kind, snippet(text || response.statusText, deps), response.status),
        headers: response.headers,
        errorBody: text,
        ...(passthrough ? { passthrough } : {}),
    };
}
function benchTarget(target, attempt, headers, errorBody, unreachable, deps) {
    if (attempt.outcome === "cooldown")
        return 0;
    const ms = cooldownFor(attempt.outcome, headers, errorBody, deps.clock());
    if (ms <= 0)
        return 0;
    // A dropped connection on one model (e.g. a serverless time limit) says nothing about the
    // provider's other models; only "cannot reach the provider at all" benches all of it.
    const wholeProvider = attempt.outcome === "auth" ||
        (attempt.outcome === "network" && unreachable) ||
        (attempt.outcome === "rate_limited" && target.provider.rateLimitScope === "provider");
    const key = wholeProvider ? providerKey(target.provider.id) : modelKey(target.provider.id, target.model);
    deps.cooldowns.bench(key, ms, attempt.outcome);
    return ms;
}
/**
 * Handles POST /v1/chat/completions: tries each target in order, benching the ones that
 * are rate limited or broken, until one answers. Fallback only happens before the first
 * byte reaches the tool. A `shaper` reshapes successful answers for another API.
 */
export async function routeChat(body, res, clientSignal, deps, shaper) {
    const requested = typeof body.model === "string" && body.model.trim().length > 0 ? body.model : "freevibe/coder";
    const resolution = resolveModel(requested, deps.ctx);
    // The model name comes from the tool's request and is printed in the gateway's terminal log.
    const shown = oneLine(requested, 120);
    if (!resolution.ok) {
        sendJson(res, resolution.status, openAiError(resolution.message, "invalid_request_error", resolution.code));
        return;
    }
    const attempts = [];
    let firstBadRequest;
    let tried = 0;
    for (const target of resolution.targets) {
        if (clientSignal.aborted)
            return;
        if (tried >= deps.ctx.config.maxAttempts)
            break;
        const bench = deps.cooldowns.benched(target.provider.id, target.model);
        if (bench !== undefined && bench.ms > 0) {
            attempts.push({ provider: target.provider.id, model: target.model, outcome: "cooldown", message: "resting after a recent failure", retryInMs: bench.ms, reason: bench.reason });
            continue;
        }
        tried += 1;
        const started = deps.clock();
        const result = await tryTarget(target, body, tried, res, clientSignal, deps, shaper);
        const took = deps.clock() - started;
        if (result.kind === "delivered" && result.failed) {
            reportLateFailure(target, result.failed, result.errorBody ?? "", deps);
            const { outcome, status, message } = result.failed;
            deps.log(`${shown} → ${target.provider.id}/${target.model} ${outcome}${status ? ` ${status}` : ""} after the answer started ${took}ms (attempt ${tried}): ${oneLine(message, 200)}`);
            return;
        }
        if (result.kind === "delivered") {
            deps.log(`${shown} → ${target.provider.id}/${target.model} ok ${took}ms (attempt ${tried})`);
            return;
        }
        if (result.kind === "client_gone") {
            deps.log(`${shown} → ${target.provider.id}/${target.model} client disconnected`);
            return;
        }
        const benchedFor = benchTarget(target, result.attempt, result.headers, result.errorBody, result.unreachable === true, deps);
        attempts.push(benchedFor > 0 ? { ...result.attempt, retryInMs: benchedFor } : result.attempt);
        deps.usage.record(target.provider.id, target.model, result.attempt.outcome === "rate_limited" ? "rate_limited" : "failed");
        deps.log(`${shown} → ${target.provider.id}/${target.model} ${result.attempt.outcome}${result.attempt.status ? ` ${result.attempt.status}` : ""} ${took}ms, trying next`);
        if (result.passthrough && !firstBadRequest)
            firstBadRequest = result.passthrough;
    }
    respondAllFailed(res, requested, attempts, firstBadRequest);
}
/** Nothing can be retried after the first byte, but the failure still counts (and a rate limit benches). */
function reportLateFailure(target, attempt, errorBody, deps) {
    deps.usage.record(target.provider.id, target.model, attempt.outcome === "rate_limited" ? "rate_limited" : "failed");
    // Codex retries a failed answer: send the retry elsewhere only when the provider said it is at its limit.
    if (attempt.outcome === "rate_limited")
        benchTarget(target, attempt, undefined, errorBody, false, deps);
}
function respondAllFailed(res, requested, attempts, firstBadRequest) {
    const onlyLimits = attempts.length > 0 && attempts.every((item) => item.outcome === "rate_limited" || item.outcome === "cooldown");
    if (onlyLimits) {
        const waits = attempts.map((item) => item.retryInMs ?? 60_000);
        const retryAfter = Math.max(1, Math.ceil(Math.min(...waits) / 1000));
        sendJson(res, 429, openAiError(`Every free provider for ${requested} is at its limit right now. Try again in ${retryAfter}s, add another free key with "freevibe setup", or use a local model (freevibe/local).`, "rate_limit_error", "all_providers_rate_limited", { attempts }), { "retry-after": String(retryAfter) });
        return;
    }
    const onlyBadRequests = firstBadRequest && attempts.every((item) => item.outcome === "bad_request" || item.outcome === "cooldown");
    if (onlyBadRequests && firstBadRequest) {
        res.writeHead(firstBadRequest.status, { "content-type": firstBadRequest.contentType, "cache-control": "no-store" });
        res.end(firstBadRequest.body);
        return;
    }
    sendJson(res, 502, openAiError(`No provider could answer ${requested}. See "attempts" for what each one said, or run "freevibe test".`, "api_error", "all_providers_failed", { attempts }));
}
