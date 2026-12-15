import { z } from "zod";
import { oneLine } from "../../lib/sanitize.js";
import type { ChatEvent, ChatRequest, Transport, TransportError } from "../types.js";
import { applyChunk, completionToChunk, EMPTY_ANSWER, endAnswer, finishEvent, parseFrame, type AnswerState, type StreamChunk } from "./accumulate.js";
import { createSseDecoder, type SseMessage } from "./sse.js";
import { CLOUD_STALL_MS, ERROR_MESSAGE_CHARS, errorFromResponse, GuardedReader, LOCAL_STALL_MS, SingleFlight } from "./transport.js";

/**
 * The agent's client to its embedded gateway over loopback HTTP (§2.1, §2.7 steps 4–6).
 *
 * `send()` never throws: every outcome is events ending in exactly one `finish` or `error`.
 * One request at a time (SingleFlight). The idle watchdog starts after the headers. Cancelling
 * the signal, a stall, the end of the answer or a consumer that stops early all abort the fetch,
 * so no socket or timer outlives the request.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface LoopbackOptions {
  /** The gateway's `/v1` base, e.g. `http://127.0.0.1:53124/v1`. */
  readonly baseUrl: string;
  /** The gateway's ephemeral token (memory only, §2.1). */
  readonly token: string;
  readonly fetchImpl?: FetchLike;
  /**
   * Whether a provider id (from `x-freevibe-provider`) is a local model; local answers get the longer
   * stall limit. Required, so the wiring cannot be forgotten: without it every local model would be
   * held to the cloud limit and benched on slow machines.
   */
  readonly isLocalProvider: (providerId: string) => boolean;
  /** Stall limits in ms (tests shorten them). */
  readonly stallMs?: { readonly cloud: number; readonly local: number };
}

/** Largest JSON (stream:false) answer read. */
const MAX_JSON_BYTES = 32 * 1024 * 1024;
/** Largest SSE message (data lines plus the unfinished line) held before the answer counts as broken. */
const MAX_SSE_MESSAGE_CHARS = 32 * 1024 * 1024;
const LABEL_CHARS = 120;
const DONE = "[DONE]";
const ABORTED: ChatEvent = { type: "error", error: { kind: "aborted" } };

type Served = Extract<ChatEvent, { type: "served" }>;
/**
 * Yields the events before the end and returns the terminal `finish` or `error`, so the caller can
 * release the lock, the reader and the fetch before that last event leaves the generator.
 */
type Answer = AsyncGenerator<ChatEvent, ChatEvent>;

const servedHeadersSchema = z.object({
  provider: z.string().trim().min(1),
  model: z.string().catch(""),
  attempt: z.coerce.number().int().positive().optional().catch(undefined),
});

function servedFrom(headers: Headers): Served | undefined {
  const parsed = servedHeadersSchema.safeParse({
    provider: headers.get("x-freevibe-provider") ?? undefined,
    model: headers.get("x-freevibe-model") ?? "",
    attempt: headers.get("x-freevibe-attempt") ?? undefined,
  });
  if (!parsed.success) return undefined;
  const { provider, model, attempt } = parsed.data;
  return { type: "served", provider: oneLine(provider, LABEL_CHARS), model: oneLine(model, LABEL_CHARS), ...(attempt ? { attempt } : {}) };
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${error.message}${cause}`;
}

/** Resolves like `promise`, or rejects as soon as `signal` aborts (even if the fetch ignores it). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  promise.catch(() => undefined);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error("aborted"));
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Yields the text held back by the think splitter and returns the terminal event. */
function* closing(state: AnswerState, outcome: "finish" | "broken"): Generator<ChatEvent, ChatEvent> {
  const end = endAnswer(state);
  yield* end.events;
  return outcome === "finish" ? finishEvent(end.state) : { type: "error", error: { kind: "stream_broken", partialText: end.state.text } };
}

/** Applies one SSE message; `end` says the answer is over. */
function applyMessage(state: AnswerState, message: SseMessage): { state: AnswerState; events: readonly ChatEvent[]; end?: "finish" | "broken" } {
  if (message.event === "error") return { state, events: [], end: "broken" };
  if (message.data.trim() === DONE) return { state, events: [], end: "finish" };
  const frame = parseFrame(message.data);
  if (frame.kind === "error") return { state, events: [], end: "broken" };
  if (frame.kind === "skip") return { state, events: [] };
  return applyChunk(state, frame.chunk);
}

/**
 * A transport failure (stall, body error) after the finish_reason loses nothing: the answer was
 * complete, so it finishes instead of being retried on another provider.
 */
function* failedTransport(state: AnswerState, kind: "stall" | "failed"): Generator<ChatEvent, ChatEvent> {
  if (state.finishReason) return yield* closing(state, "finish");
  if (kind === "stall") return { type: "error", error: { kind: "stall" } };
  return yield* closing(state, "broken");
}

/** An SSE answer: complete only with a finish_reason or `[DONE]`; a bare end of stream means it broke. */
async function* sseAnswer(reader: GuardedReader): Answer {
  const decoder = createSseDecoder();
  let state = EMPTY_ANSWER;
  for (;;) {
    const read = await reader.read();
    if (read.kind === "aborted") return ABORTED;
    if (read.kind === "stall" || read.kind === "failed") return yield* failedTransport(state, read.kind);
    const messages = read.kind === "done" ? decoder.end() : decoder.push(read.value);
    if (messages.length > 0) reader.progress();
    for (const message of messages) {
      const step = applyMessage(state, message);
      state = step.state;
      yield* step.events;
      if (step.end) return yield* closing(state, step.end);
    }
    if (read.kind === "done") return yield* closing(state, state.finishReason ? "finish" : "broken");
    if (decoder.buffered() > MAX_SSE_MESSAGE_CHARS) return yield* closing(state, "broken");
  }
}

function parseCompletion(parts: readonly Uint8Array[]): StreamChunk | undefined {
  try {
    return completionToChunk(JSON.parse(new TextDecoder().decode(Buffer.concat(parts))) as unknown);
  } catch {
    return undefined;
  }
}

/** A JSON answer (stream:false, §14 risk 2); anything but a chat completion counts as broken. */
async function* jsonAnswer(reader: GuardedReader): Answer {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const read = await reader.read();
    if (read.kind === "aborted") return ABORTED;
    if (read.kind === "stall") return { type: "error", error: { kind: "stall" } };
    if (read.kind === "failed") return yield* closing(EMPTY_ANSWER, "broken");
    if (read.kind === "done") break;
    reader.progress();
    parts.push(read.value);
    size += read.value.byteLength;
    if (size > MAX_JSON_BYTES) return yield* closing(EMPTY_ANSWER, "broken");
  }
  const chunk = parseCompletion(parts);
  if (!chunk) return yield* closing(EMPTY_ANSWER, "broken");
  const step = applyChunk(EMPTY_ANSWER, chunk);
  yield* step.events;
  return yield* closing(step.state, "finish");
}

export class LoopbackTransport implements Transport {
  readonly #options: LoopbackOptions;
  readonly #flight = new SingleFlight();

  constructor(options: LoopbackOptions) {
    this.#options = options;
  }

  send(request: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent> {
    return this.#run(request, signal);
  }

  /**
   * The terminal event is yielded last, after the lock, the reader, the body and the fetch are all
   * released: a consumer may stop at it (types.ts) or send the next request while handling it.
   */
  async *#run(request: ChatRequest, signal: AbortSignal): AsyncGenerator<ChatEvent> {
    const release = await this.#flight.acquire(signal);
    if (!release) return yield ABORTED;
    let terminal: ChatEvent;
    try {
      // The lock can be granted at once, so an abort right after next() lands here: no fetch then.
      terminal = signal.aborted ? ABORTED : yield* this.#exchange(request, signal);
    } finally {
      release();
    }
    yield terminal;
  }

  async *#exchange(request: ChatRequest, signal: AbortSignal): Answer {
    const controller = new AbortController();
    const forward = (): void => controller.abort();
    signal.addEventListener("abort", forward, { once: true });
    let body: ReadableStream<Uint8Array> | null = null;
    try {
      const response = await this.#post(request, controller.signal, signal);
      if (!(response instanceof Response)) return { type: "error", error: response };
      body = response.body;
      const served = servedFrom(response.headers);
      if (!response.ok) return { type: "error", error: await errorFromResponse(response, signal, this.#idleMs(served?.provider)) };
      if (served) yield served;
      return yield* this.#answer(response, signal, served?.provider);
    } finally {
      signal.removeEventListener("abort", forward);
      // A consumer that stopped before the body was read: cancel it too, whatever the fetch does with the abort.
      if (body && !body.locked) body.cancel().catch(() => undefined);
      controller.abort();
    }
  }

  async #post(request: ChatRequest, fetchSignal: AbortSignal, signal: AbortSignal): Promise<Response | TransportError> {
    const fetchImpl = this.#options.fetchImpl ?? fetch;
    const { effort, sessionId, maxTokens, patientFirstToken,images, ...wire } = request;
    const turn=wire.messages.findLastIndex(message=>message.role==="user");
    if(images?.length&&turn<0)return {kind:"http",status:400,message:"Missing image destination"};
    const messages=images?.length?wire.messages.map((message,index)=>index===turn?{role:"user",content:[
      {type:"text",text:message.content},...images.map(({data,mime})=>({type:"image_url",image_url:{url:"data:"+mime+";base64,"+data}})),
    ]}:message):wire.messages;
    const payload = {
      ...wire,messages,
      ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
      ...(effort ? { freevibe_effort: effort } : {}),
      ...(sessionId ? { freevibe_session: sessionId } : {}),
      ...(patientFirstToken === true ? { freevibe_patient: true } : {}),
    };
    const init: RequestInit = {
      method: "POST",
      headers: { authorization: `Bearer ${this.#options.token}`, "content-type": "application/json", accept: "text/event-stream, application/json" },
      body: JSON.stringify(payload),
      signal: fetchSignal,
      // The gateway token never follows a redirect (SC-25).
      redirect: "error",
    };
    try {
      return await untilAborted(fetchImpl(`${this.#options.baseUrl.replace(/\/+$/, "")}/chat/completions`, init), signal);
    } catch (error: unknown) {
      if (signal.aborted) return { kind: "aborted" };
      return { kind: "network", message: oneLine(errorText(error), ERROR_MESSAGE_CHARS) };
    }
  }

  async *#answer(response: Response, signal: AbortSignal, provider: string | undefined): Answer {
    if (!response.body) return yield* closing(EMPTY_ANSWER, "broken");
    const reader = new GuardedReader(response.body, signal, this.#idleMs(provider));
    try {
      const isJson = (response.headers.get("content-type") ?? "").toLowerCase().includes("application/json");
      return yield* isJson ? jsonAnswer(reader) : sseAnswer(reader);
    } finally {
      reader.close();
    }
  }

  #idleMs(provider: string | undefined): number {
    const limits = this.#options.stallMs ?? { cloud: CLOUD_STALL_MS, local: LOCAL_STALL_MS };
    const local = provider !== undefined && this.#options.isLocalProvider(provider);
    return local ? limits.local : limits.cloud;
  }
}
