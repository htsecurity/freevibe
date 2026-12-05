import type { ServerResponse } from "node:http";
import { classifyStatus, type FailureKind } from "./retry.js";

/**
 * The hooks routeChat uses to serve another API (POST /v1/responses) with the same routing and
 * fallback: a shaper reshapes successful answers, and a stream translator turns chat SSE into
 * the other API's events. Besides types it only depends on retry.ts, so router.ts can import it.
 */

/** Why a translated stream ended in failure after the client got its first byte. */
export interface StreamFailure {
  kind: "rate_limited" | "upstream" | "network" | "empty";
  message: string;
  /** Numeric status from the provider's in-band error, when it gave one. */
  status?: number;
  /** The provider's raw error text, for cooldown hints (e.g. a daily quota). */
  detail?: string;
}

export interface StreamTranslator {
  /** Chat SSE text in (split anywhere), client SSE text out. */
  push: (text: string) => string;
  /** Last text of the stream; `error` is set when the provider broke off mid-way. */
  finish: (error?: string) => string;
  /** True once the client has its final event: the rest of the provider's stream is not needed. */
  readonly finished: boolean;
  /** Set when the stream ended with a failure event instead of a normal completion. */
  readonly failure: StreamFailure | undefined;
}

/**
 * Lets another API (e.g. /v1/responses) reuse the routing and fallback while reshaping what
 * the client sees. Without one, answers are forwarded exactly as the provider sent them.
 */
export interface ResponseShaper {
  /** Body for a non-stream answer, from the provider's chat.completion. */
  json: (completion: Readonly<Record<string, unknown>>) => unknown;
  /** A fresh translator for one streamed answer. */
  stream: () => StreamTranslator;
}

export interface InBandError {
  status: number | undefined;
  message: string;
}

function errorDetails(error: unknown): InBandError {
  if (typeof error === "string") return { status: undefined, message: error };
  if (typeof error !== "object" || error === null) return { status: undefined, message: String(error) };
  const record = error as { code?: unknown; status?: unknown; message?: unknown };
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
export function inBandError(value: unknown): InBandError | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as { error?: unknown; choices?: unknown };
  if (record.error !== undefined && record.error !== null) return errorDetails(record.error);
  const choices = Array.isArray(record.choices) ? (record.choices as unknown[]) : [];
  const failed = choices.some((choice) => typeof choice === "object" && choice !== null && (choice as { finish_reason?: unknown }).finish_reason === "error");
  return failed ? { status: undefined, message: "the provider ended the answer with an error" } : undefined;
}

/** True when an in-band error is a rate limit (HTTP-style 429 or OpenAI's code string). */
export function isRateLimitError(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const error = (value as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return false;
  const record = error as { code?: unknown; status?: unknown };
  return record.code === 429 || record.status === 429 || record.code === "rate_limit_exceeded";
}

/** Why a shaped answer must not reach the client: the router falls back to the next provider. */
export interface ShapedFailure {
  kind: FailureKind;
  message: string;
  status?: number;
}

/** An in-band error classified like an HTTP failure (a rate limit, auth, …). */
export function shapedFailure(value: unknown): ShapedFailure | undefined {
  const error = inBandError(value);
  if (!error) return undefined;
  const kind: FailureKind = isRateLimitError(value) ? "rate_limited" : error.status ? classifyStatus(error.status) : "upstream";
  return { kind, message: error.message, ...(error.status !== undefined ? { status: error.status } : {}) };
}

/**
 * The data of an SSE `event: error` frame as a value with an `error` key. Some providers
 * (Anthropic style) send `{"message": …}` or plain text there, which would otherwise look like
 * a chunk with nothing in it.
 */
export function errorFrame(data: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return { error: data };
  }
  const record = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  return record && record.error !== undefined && record.error !== null ? record : { error: parsed ?? data };
}

export interface SseFrame {
  event: string | undefined;
  data: string;
}

/** The first `data:` line of an SSE text and the `event:` name of its frame. */
export function firstFrame(text: string): SseFrame | undefined {
  let event: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.length === 0) event = undefined;
    else if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) return { event, data: line.slice(5).trim() };
  }
  return undefined;
}

/** True once the first `data:` line has ended with a newline, so it can be judged whole. */
export function firstDataLineEnded(text: string): boolean {
  const end = text.lastIndexOf("\n");
  return end >= 0 && firstFrame(text.slice(0, end)) !== undefined;
}

/**
 * Why the first frame of a shaped stream must not be relayed: an `event: error` frame, an
 * in-band error (even next to `choices`), or `[DONE]` before any answer.
 */
export function firstFrameFailure(peeked: string): ShapedFailure | undefined {
  const frame = firstFrame(peeked);
  if (!frame) return undefined;
  if (frame.event === "error") return shapedFailure(errorFrame(frame.data));
  if (frame.data === "[DONE]") return { kind: "empty", message: "the stream ended without an answer" };
  try {
    return shapedFailure(JSON.parse(frame.data));
  } catch {
    return undefined;
  }
}

export type RelayOutcome = { kind: "delivered"; failure?: StreamFailure } | { kind: "client_gone" };

export interface RelayInput {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  decode: (chunk: Uint8Array) => string;
  /** Text already read from the provider while looking for the first data line. */
  peeked: string;
  /** True when the provider's stream already ended during the peek. */
  ended: boolean;
  translator: StreamTranslator;
  res: ServerResponse;
  /** Writes to the client; false once the client is gone. */
  write: (text: string) => Promise<boolean>;
  /** Names the provider in the break-off message. */
  label: string;
}

/**
 * Relays a provider stream through a translator. The caller has already sent the headers.
 * A provider that breaks off mid-way ends the answer with the translator's failure event.
 */
export async function relayTranslated(input: RelayInput): Promise<RelayOutcome> {
  const { reader, decode, translator, res, write } = input;
  const send = async (text: string): Promise<boolean> => text.length === 0 || write(text);
  const stop = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  res.once("close", stop);
  let brokeOff: string | undefined;
  try {
    if (!(await send(translator.push(input.peeked)))) return { kind: "client_gone" };
    while (!input.ended && !translator.finished) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!(await send(translator.push(decode(value))))) return { kind: "client_gone" };
    }
    // Tools like Codex hang up as soon as they see the final event; stop reading first.
    if (translator.finished) stop();
  } catch {
    if (res.destroyed) return { kind: "client_gone" };
    brokeOff = `${input.label} stopped answering mid-stream`;
  } finally {
    res.off("close", stop);
    if (!res.writableEnded && !res.destroyed) res.end(translator.finish(brokeOff));
  }
  const failure = translator.failure;
  return failure ? { kind: "delivered", failure } : { kind: "delivered" };
}
