import type { Target } from "./targets.js";
import type { FailureKind } from "./retry.js";

export const STREAM_HEADERS_TIMEOUT_MS = 90_000;
export const JSON_HEADERS_TIMEOUT_MS = 300_000;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Error codes that mean the provider itself could not be reached (DNS, refused, TLS), so
 * every model on it will fail. Anything else (a socket closed mid-request, a reset) is
 * usually one slow or overloaded model: other models on the same provider may still work.
 */
const CONNECT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

export class UpstreamError extends Error {
  readonly kind: FailureKind | "client_gone";
  /** True when the provider could not be reached at all (see CONNECT_ERROR_CODES). */
  readonly unreachable: boolean;

  constructor(kind: FailureKind | "client_gone", message: string, unreachable = false) {
    super(message);
    this.name = "UpstreamError";
    this.kind = kind;
    this.unreachable = unreachable;
  }
}

export interface SendOptions {
  clientSignal: AbortSignal;
  fetchImpl: FetchLike;
  headersTimeoutMs?: number;
}

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

/** The body sent upstream: the tool's request with this target's model and without fields the provider rejects. */
export function upstreamBody(body: Readonly<Record<string, unknown>>, target: Target): Record<string, unknown> {
  const drop = new Set(target.provider.dropParams);
  const kept = Object.fromEntries(Object.entries(body).filter(([key]) => !drop.has(key)));
  return { ...kept, model: target.model };
}

export function upstreamHeaders(target: Target, stream: boolean): Record<string, string> {
  return {
    ...target.provider.headers,
    "content-type": "application/json",
    accept: stream ? "text/event-stream" : "application/json",
    ...(target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {}),
  };
}

/**
 * POSTs a chat completion to one target. Resolves once response headers arrive; the body is
 * still tied to the client's signal, so a disconnected tool stops the upstream generation.
 */
export async function sendChat(
  target: Target,
  body: Readonly<Record<string, unknown>>,
  options: SendOptions,
): Promise<Response> {
  const stream = body.stream === true;
  const timeoutMs = options.headersTimeoutMs ?? (stream ? STREAM_HEADERS_TIMEOUT_MS : JSON_HEADERS_TIMEOUT_MS);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  timer.unref();
  const signal = AbortSignal.any([options.clientSignal, timeout.signal]);
  try {
    return await options.fetchImpl(chatCompletionsUrl(target.baseUrl), {
      method: "POST",
      headers: upstreamHeaders(target, stream),
      body: JSON.stringify(upstreamBody(body, target)),
      signal,
    });
  } catch (error: unknown) {
    if (options.clientSignal.aborted) throw new UpstreamError("client_gone", "client disconnected");
    if (timeout.signal.aborted) throw new UpstreamError("timeout", `no response within ${Math.round(timeoutMs / 1000)}s`);
    const message = error instanceof Error ? describeNetworkError(error) : "network error";
    const code = error instanceof Error ? networkErrorCode(error) : undefined;
    throw new UpstreamError("network", message, code !== undefined && CONNECT_ERROR_CODES.has(code));
  } finally {
    clearTimeout(timer);
  }
}

function networkErrorCode(error: Error): string | undefined {
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause && typeof cause === "object" && "code" in cause) return String((cause as { code: unknown }).code);
  return undefined;
}

function describeNetworkError(error: Error): string {
  const code = networkErrorCode(error);
  return code ? `${error.message} (${code})` : error.message;
}
