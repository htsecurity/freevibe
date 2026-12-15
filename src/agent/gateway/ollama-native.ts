import { inlinePhotos } from "../../direct/input-images.js";
import { z } from "zod";
import type { FetchLike } from "../../gateway/upstream.js";
import { oneLine } from "../../lib/sanitize.js";
import { readBodyLimited } from "./error-resets.js";

/**
 * Local Ollama through its native API (spec §2.4, driven by R1/R2). The router POSTs an OpenAI chat
 * request to `<ollama baseUrl>/chat/completions`; this adapter sends the native equivalent to
 * `<origin>/api/chat` and turns the answer back into the OpenAI shape: NDJSON → SSE when streaming,
 * one `chat.completion` otherwise. A refused connection rejects unchanged, so the router sees `network`.
 */

export const MIN_NUM_CTX = 4_096;
export const DEFAULT_NUM_CTX = 16_384;
export const LARGE_NUM_CTX = 32_768;
const LARGE_MEMORY_BYTES = 32 * 1024 ** 3;
/** One NDJSON line larger than this is treated as a broken answer. */
const MAX_LINE_CHARS = 8 * 1024 * 1024;
const ERROR_MESSAGE_CHARS = 500;
const CHUNK_ID = "chatcmpl-ollama";

/** What S12's `/api/show` probe learned about the local model. */
export interface OllamaModelInfo {
  readonly capabilities: readonly string[];
  readonly contextLength?: number;
}

/** App settings for local models (`/local`, `/pensar`) plus the probe result. */
export interface LocalSettings {
  readonly numCtx?: number;
  /** `/pensar`; sent only when the model lists the "thinking" capability. Default false. */
  readonly thinking?: boolean;
  readonly show?: OllamaModelInfo;
}

/* ───────────── Request ───────────── */

const wireCallSchema = z.looseObject({
  id: z.string(),
  function: z.looseObject({ name: z.string(), arguments: z.string().optional() }),
});
const wireMessageSchema = z.looseObject({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.union([z.string(), z.null(), z.array(z.unknown())]).optional(),
  tool_calls: z.array(wireCallSchema).optional(),
  tool_call_id: z.string().optional(),
});
const wireRequestSchema = z.looseObject({
  model: z.string().min(1),
  messages: z.array(wireMessageSchema),
  tools: z.array(z.unknown()).optional(),
  stream: z.boolean().optional(),
  temperature: z.number().optional(),
  max_tokens: z.number().int().positive().optional(),
});
type WireMessage = z.infer<typeof wireMessageSchema>;
const textPartSchema = z.looseObject({ text: z.string() });

export function defaultNumCtx(totalMemoryBytes: number): number {
  return totalMemoryBytes >= LARGE_MEMORY_BYTES ? LARGE_NUM_CTX : DEFAULT_NUM_CTX;
}

/** `num_ctx`: the setting (or the default), never below 4,096 or above the model's context_length. */
export function resolveNumCtx(settings: LocalSettings, totalMemoryBytes: number): number {
  const wanted = Math.floor(settings.numCtx ?? defaultNumCtx(totalMemoryBytes));
  const atLeast = Math.max(wanted, MIN_NUM_CTX);
  const ceiling = settings.show?.contextLength;
  return ceiling !== undefined && ceiling > 0 ? Math.min(atLeast, Math.floor(ceiling)) : atLeast;
}

/** `<origin>/api/chat`, where origin is the base URL minus a trailing `/v1`. */
export function nativeChatUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return `${trimmed.replace(/\/v1$/, "")}/api/chat`;
}

function contentText(content: WireMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => textPartSchema.safeParse(part).data?.text ?? "").join("");
}

function argumentsObject(text: string | undefined): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text ?? "");
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function nativeMessage(message: WireMessage, toolNames: ReadonlyMap<string, string>): Record<string, unknown> {
  const content = contentText(message.content);
  if (message.role === "assistant") {
    const calls = message.tool_calls?.map((call) => ({ id: call.id, function: { name: call.function.name, arguments: argumentsObject(call.function.arguments) } }));
    return { role: "assistant", content, ...(calls && calls.length > 0 ? { tool_calls: calls } : {}) };
  }
  if (message.role === "tool") {
    const id = message.tool_call_id ?? "";
    const name = toolNames.get(id);
    return { role: "tool", content, tool_call_id: id, ...(name !== undefined ? { tool_name: name } : {}) };
  }
  if(message.role==="user"&&Array.isArray(message.content)){
    const images=inlinePhotos(message.content).map(photo=>photo.data);
    if(images.length)return {role:message.role,content,images};
  }
  return { role: message.role, content };
}

/** Maps an OpenAI chat body to the native `/api/chat` body (§2.4 table). Throws on a body that is not a chat request. */
export function toNativeRequest(body: unknown, settings: LocalSettings, totalMemoryBytes: number): Record<string, unknown> {
  const request = wireRequestSchema.parse(body);
  const toolNames = new Map(request.messages.flatMap((message) => (message.tool_calls ?? []).map((call) => [call.id, call.function.name] as const)));
  const canThink = settings.show?.capabilities.includes("thinking") === true;
  const options = {
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.max_tokens !== undefined ? { num_predict: request.max_tokens } : {}),
    num_ctx: resolveNumCtx(settings, totalMemoryBytes),
  };
  return {
    model: request.model,
    messages: request.messages.map((message) => nativeMessage(message, toolNames)),
    ...(request.tools !== undefined ? { tools: request.tools } : {}),
    stream: request.stream === true,
    ...(canThink ? { think: settings.thinking === true } : {}),
    options,
  };
}

/* ───────────── Response ───────────── */

const nativeCallSchema = z.looseObject({
  id: z.string().optional(),
  function: z.looseObject({ name: z.string(), arguments: z.unknown().optional() }),
});
const count = z.number().int().nonnegative().optional();
const nativeLineSchema = z.looseObject({
  model: z.string().optional(),
  message: z
    .looseObject({ content: z.string().optional(), thinking: z.string().optional(), tool_calls: z.array(nativeCallSchema).optional() })
    .optional(),
  done: z.boolean().optional(),
  done_reason: z.string().optional(),
  prompt_eval_count: count,
  eval_count: count,
  error: z.string().optional(),
});
type NativeLine = z.infer<typeof nativeLineSchema>;
type NativeCall = z.infer<typeof nativeCallSchema>;

interface StreamState {
  readonly nextIndex: number;
  readonly sawCall: boolean;
}

function completionCall(call: NativeCall, index: number): Record<string, unknown> {
  return { id: call.id ?? `fv${index + 1}`, type: "function", function: { name: call.function.name, arguments: JSON.stringify(call.function.arguments ?? {}) } };
}

/** A streamed call carries its running index (not Ollama's own `function.index`). */
function wireCall(call: NativeCall, index: number): Record<string, unknown> {
  return { index, ...completionCall(call, index) };
}

function usageOf(line: NativeLine): Record<string, number> | undefined {
  if (line.prompt_eval_count === undefined || line.eval_count === undefined) return undefined;
  return { prompt_tokens: line.prompt_eval_count, completion_tokens: line.eval_count, total_tokens: line.prompt_eval_count + line.eval_count };
}

function finishReason(sawCall: boolean, line: NativeLine): string {
  if (sawCall) return "tool_calls";
  return line.done_reason === "length" ? "length" : "stop";
}

function sse(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function chunk(model: string, delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): string {
  return sse({ id: CHUNK_ID, object: "chat.completion.chunk", created: 0, model, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) });
}

function errorFrame(message: string): string {
  return sse({ error: { message: oneLine(message, ERROR_MESSAGE_CHARS) } });
}

/** One parsed NDJSON line → SSE text, the next state, and whether the stream is over. */
function lineToSse(line: NativeLine, state: StreamState): { text: string; state: StreamState; end: boolean } {
  if (line.error !== undefined) return { text: errorFrame(line.error), state, end: true };
  const model = line.model ?? "";
  const calls = (line.message?.tool_calls ?? []).map((call, offset) => wireCall(call, state.nextIndex + offset));
  const next = { nextIndex: state.nextIndex + calls.length, sawCall: state.sawCall || calls.length > 0 };
  const delta = {
    ...(line.message?.thinking ? { reasoning: line.message.thinking } : {}),
    ...(line.message?.content ? { content: line.message.content } : {}),
    ...(calls.length > 0 ? { tool_calls: calls } : {}),
  };
  const body = Object.keys(delta).length > 0 ? chunk(model, delta, null) : "";
  if (line.done !== true) return { text: body, state: next, end: false };
  return { text: `${body}${chunk(model, {}, finishReason(next.sawCall, line), usageOf(line))}data: [DONE]\n\n`, state: next, end: true };
}

function parseLine(text: string): NativeLine | undefined {
  try {
    return nativeLineSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * NDJSON → SSE (§2.4). A stream cut before the `done` line gets no finish and no `[DONE]`, so the
 * client sees a broken answer and never runs half-streamed tool calls (A15.6).
 */
export function nativeStreamToSse(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  let state: StreamState = { nextIndex: 0, sawCall: false };

  const consume = (text: string): { out: string; end: boolean } => {
    const parsed = parseLine(text);
    if (!parsed) return { out: errorFrame("Ollama sent a line that is not valid JSON"), end: true };
    const step = lineToSse(parsed, state);
    state = step.state;
    return { out: step.text, end: step.end };
  };

  const drain = (final: boolean): { out: string; end: boolean } => {
    let out = "";
    let newline = pending.indexOf("\n");
    while (newline >= 0 || (final && pending.trim().length > 0)) {
      const cut = newline >= 0 ? newline : pending.length;
      const line = pending.slice(0, cut).trim();
      pending = pending.slice(cut + 1);
      if (line.length > 0) {
        const step = consume(line);
        out += step.out;
        if (step.end) return { out, end: true };
      }
      newline = pending.indexOf("\n");
    }
    if (pending.length > MAX_LINE_CHARS) return { out: out + errorFrame("Ollama sent a line that is too long"), end: true };
    return { out, end: final };
  };

  return new ReadableStream<Uint8Array>({
    // Reads until there is something to enqueue: a pull that enqueues nothing is not called again.
    async pull(controller) {
      for (;;) {
        const read = await reader.read();
        pending += read.done ? decoder.decode() : decoder.decode(read.value, { stream: true });
        const step = drain(read.done);
        if (step.out.length > 0) controller.enqueue(encoder.encode(step.out));
        if (step.end) {
          controller.close();
          if (!read.done) await reader.cancel().catch(() => undefined);
          return;
        }
        if (step.out.length > 0) return;
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

/** A non-streaming native answer → one `chat.completion`. */
export function nativeToCompletion(line: NativeLine): Record<string, unknown> {
  const calls = (line.message?.tool_calls ?? []).map((call, index) => completionCall(call, index));
  const content = line.message?.content ?? "";
  const usage = usageOf(line);
  const message = {
    role: "assistant",
    content: content.length === 0 && calls.length > 0 ? null : content,
    ...(line.message?.thinking ? { reasoning: line.message.thinking } : {}),
    ...(calls.length > 0 ? { tool_calls: calls } : {}),
  };
  return {
    id: CHUNK_ID,
    object: "chat.completion",
    created: 0,
    model: line.model ?? "",
    choices: [{ index: 0, message, finish_reason: finishReason(calls.length > 0, line) }],
    ...(usage ? { usage } : {}),
  };
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

const nativeErrorSchema = z.looseObject({ error: z.string() });

/** A non-2xx `{error}` keeps its status and becomes `{error:{message}}`. */
async function errorResponse(response: Response): Promise<Response> {
  const text = await readBodyLimited(response);
  let message = oneLine(text, ERROR_MESSAGE_CHARS);
  try {
    const parsed = nativeErrorSchema.safeParse(JSON.parse(text));
    if (parsed.success) message = parsed.data.error;
  } catch {
    // Not JSON: the text itself is the message.
  }
  return jsonResponse(response.status, { error: { message: oneLine(message || `Ollama answered ${response.status}`, ERROR_MESSAGE_CHARS) } });
}

/** Turns a native `/api/chat` response into the OpenAI shape the router expects. */
export async function adaptNativeResponse(response: Response, stream: boolean): Promise<Response> {
  if (!response.ok) return errorResponse(response);
  if (stream) {
    const body = response.body ?? new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
    return new Response(nativeStreamToSse(body), { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
  }
  const line = parseLine((await response.text()).trim());
  if (!line) return jsonResponse(502, { error: { message: "Ollama sent an answer that is not valid JSON" } });
  if (line.error !== undefined) return jsonResponse(502, { error: { message: oneLine(line.error, ERROR_MESSAGE_CHARS) } });
  return jsonResponse(200, nativeToCompletion(line));
}

export interface NativeCallOptions {
  readonly fetchImpl: FetchLike;
  readonly settings: LocalSettings;
  readonly totalMemory: number;
}

/** Sends the router's OpenAI request to Ollama's native API and adapts the answer. */
export async function callOllamaNative(baseUrl: string, init: RequestInit, options: NativeCallOptions): Promise<Response> {
  let native: Record<string, unknown>;
  try {
    native = toNativeRequest(JSON.parse(typeof init.body === "string" ? init.body : ""), options.settings, options.totalMemory);
  } catch {
    return jsonResponse(400, { error: { message: "freevibe could not translate this request for Ollama" } });
  }
  const response = await options.fetchImpl(nativeChatUrl(baseUrl), { ...init, body: JSON.stringify(native) });
  return adaptNativeResponse(response, native.stream === true);
}
