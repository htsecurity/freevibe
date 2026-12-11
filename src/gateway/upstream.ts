import type { Target } from "./targets.js";
import type { FailureKind } from "./retry.js";
import { adaptAnthropicResponse, anthropicHeaders, anthropicMessagesUrl, toAnthropicBody } from "./anthropic.js";
import { anthropicModelShape, isOpenRouterAnthropic, type AnthropicCapabilities } from "./anthropic-models.js";
import { clampEffort, type ReasoningEfforts } from "./effort.js";
import { openRouterCacheFields, SESSION_FIELD } from "./openrouter-cache.js";
import { inToolLoop, replaysSignedThinking } from "./tool-loop.js";

export const STREAM_HEADERS_TIMEOUT_MS = 90_000;
export const JSON_HEADERS_TIMEOUT_MS = 300_000;
/** Request field (never sent upstream) that asks for the patient first-token wait (router.ts, deliverStream). */
export const PATIENT_FIELD = "freevibe_patient";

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
  /** The efforts each model accepts (market data); without it only direct OpenAI's old name rule applies. */
  reasoningEfforts?: ReasoningEfforts;
  /** Live Models API capabilities of a direct Anthropic model (anthropic-models.ts); the id rule without it. */
  anthropicCapabilities?: AnthropicCapabilities;
}

export function chatCompletionsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

/** Direct OpenAI reasoning models, used only when the market list has no record of the model. */
const OPENAI_REASONING_NAME = /^(?:o[134]|gpt-5)/i;

/**
 * freevibe's default effort. The agent sends it on every request (R5-5) so direct Anthropic models get it as
 * output_config.effort; on these OpenAI-compatible paths it sends nothing, as when the loop left it out.
 */
const DEFAULT_EFFORT = "medium";

/**
 * The effort field for this target: OpenRouter's `reasoning: { effort }` and direct OpenAI's
 * `reasoning_effort`, each clamped to the efforts the model publishes. A model that lists none gets none.
 */
function effortFields(effort: string | undefined, target: Target, efforts: ReasoningEfforts | undefined): Record<string, unknown> {
  if (effort === undefined || effort === DEFAULT_EFFORT) return {};
  const supported = efforts?.(target);
  if (target.provider.id === "openrouter") {
    const level = supported === undefined ? undefined : clampEffort(effort, supported);
    return level === undefined ? {} : { reasoning: { effort: level } };
  }
  if (target.provider.id !== "openai") return {};
  if (supported === undefined) {
    return OPENAI_REASONING_NAME.test(target.model) ? { reasoning_effort: effort === "max" ? "high" : effort } : {};
  }
  const level = clampEffort(effort, supported);
  return level === undefined ? {} : { reasoning_effort: level };
}

/**
 * OpenAI's own API refuses `max_tokens` on its reasoning models (gpt-5, o-series: "use
 * max_completion_tokens"), and every chat model there takes `max_completion_tokens`. A request that
 * carries `max_tokens` (the arena judge, Aider) has it renamed for provider `openai`; a request without
 * one is never given a cap. An explicit null counts as a missing field (clients that serialize every
 * optional field send it), so a numeric cap is never dropped for a null. Unverified against the live
 * API (docs/decisions.md).
 */
function openAiTokenField(body: Record<string, unknown>, target: Target): Record<string, unknown> {
  if (target.provider.id !== "openai" || body.max_tokens === undefined) return body;
  const { max_tokens: maxTokens, ...rest } = body;
  if (maxTokens === null) return rest;
  return rest.max_completion_tokens == null ? { ...rest, max_completion_tokens: maxTokens } : rest;
}

/**
 * The body sent upstream: the tool's request with this target's model and without fields the provider
 * rejects. OpenRouter also gets its prompt-cache and sticky-routing fields (openrouter-cache.ts).
 */
export function upstreamBody(body: Readonly<Record<string, unknown>>, target: Target, efforts?: ReasoningEfforts): Record<string, unknown> {
  const drop = new Set([...target.provider.dropParams, "freevibe_effort", SESSION_FIELD, PATIENT_FIELD]);
  const kept = openAiTokenField(Object.fromEntries(Object.entries(body).filter(([key]) => !drop.has(key))), target);
  const effort = typeof body.freevibe_effort === "string" ? body.freevibe_effort : undefined;
  const reasoning = effortFields(effort, target, efforts);
  const shaped = target.provider.id === "openrouter" && isOpenRouterAnthropic(target.model) ? anthropicOnOpenRouter(kept, target.model, reasoning) : { body: kept, reasoning };
  const cache = target.provider.id === "openrouter" ? openRouterCacheFields(shaped.body, target.model, body[SESSION_FIELD]) : {};
  return { ...shaped.body, ...cache, model: target.model, ...shaped.reasoning };
}

const SAMPLING_FIELDS: ReadonlySet<string> = new Set(["temperature", "top_p", "top_k"]);
const CLIENT_REASONING_FIELDS: ReadonlySet<string> = new Set(["reasoning", "reasoning_effort"]);

interface ShapedBody {
  readonly body: Record<string, unknown>;
  /** freevibe's own reasoning field, when it is still sent. */
  readonly reasoning: Record<string, unknown>;
}

/** Reasoning is on when freevibe sends it or the client sent its own `reasoning` / `reasoning_effort` (R5-3). */
function reasoningRequested(body: Readonly<Record<string, unknown>>, reasoning: Readonly<Record<string, unknown>>): boolean {
  return Object.keys(reasoning).length > 0 || [...CLIENT_REASONING_FIELDS].some((key) => body[key] !== undefined && body[key] !== null);
}

/**
 * OpenRouter forwards these to Anthropic as they are (R4-3, not verified against OpenRouter: no live call):
 * sampling parameters and a forced tool_choice go where the model takes them (and not with reasoning on, which
 * turns thinking on), and a trailing assistant message (prefill) only to models before 4.6 with reasoning off
 * (R5-3). On budget-thinking models reasoning is left out mid tool loop unless the last assistant message
 * replays its signed thinking (R5-4). The reasoning effort itself is left to OpenRouter's own translation.
 */
function anthropicOnOpenRouter(body: Readonly<Record<string, unknown>>, model: string, reasoning: Readonly<Record<string, unknown>>): ShapedBody {
  const shape = anthropicModelShape(model);
  const unsigned = shape.thinking === "budget" && inToolLoop(body.messages) && !replaysSignedThinking(body.messages);
  const reasoningOn = !unsigned && reasoningRequested(body, reasoning);
  const sampling = shape.sampling && !reasoningOn;
  const kept = Object.fromEntries(Object.entries(body).filter(([key]) => (sampling || !SAMPLING_FIELDS.has(key)) && (!unsigned || !CLIENT_REASONING_FIELDS.has(key))));
  const choice = body.tool_choice;
  const forced = choice === "required" || (typeof choice === "object" && choice !== null);
  const toolChoice = forced && (!shape.forcedToolChoice || reasoningOn) ? { tool_choice: "auto" } : {};
  const messages = Array.isArray(body.messages) ? (body.messages as readonly { readonly role?: unknown }[]) : undefined;
  const prefill = (!shape.prefill || reasoningOn) && messages !== undefined && messages.at(-1)?.role === "assistant" && messages.length > 1;
  return {
    body: { ...kept, ...toolChoice, ...(prefill && messages !== undefined ? { messages: messages.slice(0, -1) } : {}) },
    reasoning: unsigned ? {} : reasoning,
  };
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
    if (target.provider.protocol === "anthropic") {
      const response = await options.fetchImpl(anthropicMessagesUrl(target.baseUrl), {
        method: "POST",
        headers: anthropicHeaders(target, stream),
        body: JSON.stringify(toAnthropicBody({ ...upstreamBody(body, target), ...(body.freevibe_effort ? { freevibe_effort: body.freevibe_effort } : {}) }, target.model, options.anthropicCapabilities?.(target))),
        signal,
        // SC-25: a keyed request never follows a redirect (Node would forward x-api-key to another origin).
        redirect: "error",
      });
      return await adaptAnthropicResponse(response, target.model, stream);
    }
    return await options.fetchImpl(chatCompletionsUrl(target.baseUrl), {
      method: "POST",
      headers: upstreamHeaders(target, stream),
      body: JSON.stringify(upstreamBody(body, target, options.reasoningEfforts)),
      signal,
      redirect: "error",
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

/** "fetch failed: other side closed (UND_ERR_SOCKET)": Node's fetch keeps the socket's own words on `cause`. */
function describeNetworkError(error: Error): string {
  const code = networkErrorCode(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  const said = cause instanceof Error && cause.message !== "" && cause.message !== error.message ? `: ${cause.message}` : "";
  return `${error.message}${said}${code ? ` (${code})` : ""}`;
}
