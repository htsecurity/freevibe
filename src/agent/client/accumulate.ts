import { z } from "zod";
import { inBandError } from "../../gateway/responses-relay.js";
import type { ChatEvent, FinishReason, TokenUsage, ToolCall, ToolProgressEvent, VendorFields } from "../types.js";
import { endThink, splitThink, THINK_START, type ThinkState } from "./think-split.js";

/**
 * Answer accumulation (§2.7 step 6): text deltas, reasoning, tool calls collected by index from
 * partial arguments, finish reason, usage and vendor fields, as a pure reducer over chunks.
 *
 * The boundary for answer bytes from the gateway is here too: one SSE `data:` payload or one JSON
 * completion, validated with zod and reduced to the few fields the agent uses. Providers differ in
 * small ways, so a field of the wrong type is dropped (`.catch`) instead of failing the whole chunk.
 */

/* ───────────────────────── Chunks (the zod boundary) ───────────────────────── */

import { attachContinuation, signatureOf } from "./tool-continuation.js";

export interface ToolCallDelta {
  readonly continuation?: string;
  readonly index?: number;
  readonly id?: string;
  readonly name?: string;
  /** Raw arguments text (an object is stringified). */
  readonly args?: string;
  /** Starts a call of its own: a later element of one streamed chunk that carries neither index nor id. */
  readonly separate?: true;
}

export interface StreamChunk {
  readonly content?: string;
  readonly reasoning?: string;
  readonly reasoningDetails?: readonly unknown[];
  readonly extraContent?: unknown;
  readonly toolCalls?: readonly ToolCallDelta[];
  readonly finishReason?: string;
  readonly usage?: TokenUsage;
}

export type Frame =
  | { readonly kind: "chunk"; readonly chunk: StreamChunk }
  /** An in-band error (an `error` field, even next to `choices`, or `finish_reason: "error"`), or data that is not JSON. */
  | { readonly kind: "error"; readonly message: string }
  /** Empty data, or JSON that is not an object: nothing to use. */
  | { readonly kind: "skip" };

const optionalString = z.string().nullish().catch(undefined);
const optionalCount = z.number().nonnegative().optional().catch(undefined);

const toolCallSchema = z.looseObject({
  index: z.number().int().nonnegative().optional().catch(undefined),
  id: optionalString,
  function: z.looseObject({ name: optionalString, arguments: z.unknown().optional() }).optional().catch(undefined),
});

const messageSchema = z.looseObject({
  content: optionalString,
  reasoning: optionalString,
  reasoning_content: optionalString,
  reasoning_details: z.array(z.unknown()).optional().catch(undefined),
  extra_content: z.unknown().optional(),
  tool_calls: z.array(toolCallSchema.nullable().catch(null)).nullish().catch(undefined),
});

const choiceSchema = z.looseObject({
  index: z.number().optional().catch(undefined),
  delta: messageSchema.optional().catch(undefined),
  message: messageSchema.optional().catch(undefined),
  finish_reason: optionalString,
});

const usageSchema = z.looseObject({
  prompt_tokens: optionalCount,
  completion_tokens: optionalCount,
  cache_read_input_tokens: optionalCount,
  cache_creation_input_tokens: optionalCount,
  prompt_tokens_details: z.looseObject({ cached_tokens: optionalCount, cache_write_tokens: optionalCount }).nullish().catch(undefined),
  /** OpenRouter: what it charged, in USD credits. */
  cost: optionalCount,
  is_byok: z.boolean().optional().catch(undefined),
  cost_details: z.looseObject({ upstream_inference_cost: optionalCount }).nullish().catch(undefined),
});

const bodySchema = z.looseObject({
  choices: z.array(choiceSchema.nullable().catch(null)).optional().catch(undefined),
  usage: usageSchema.nullish().catch(undefined),
  error: z.unknown().optional(),
});

type Body = z.infer<typeof bodySchema>;
type Message = z.infer<typeof messageSchema>;
type Choice = z.infer<typeof choiceSchema>;

function argsText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return undefined;
  return JSON.stringify(value);
}

/** Choice 0 (the agent never asks for n > 1). */
function firstChoice(body: Body): Choice | undefined {
  const choices = (body.choices ?? []).filter((choice): choice is Choice => choice !== null);
  return choices.find((choice) => choice.index === undefined || choice.index === 0) ?? choices[0];
}

type Usage = z.infer<typeof usageSchema>;

/**
 * The charged USD: OpenRouter's fee, plus the provider's own bill when the key is the user's (BYOK).
 * A BYOK answer without the provider's bill is undefined, so the price table bills it instead of $0.
 */
function chargedUsd(usage: Usage): number | undefined {
  if (usage.cost === undefined) return undefined;
  if (usage.is_byok !== true) return usage.cost;
  const upstream = usage.cost_details?.upstream_inference_cost;
  return upstream === undefined || upstream === null ? undefined : usage.cost + upstream;
}

function usageOf(body: Body): TokenUsage | undefined {
  const usage = body.usage;
  if (!usage || (usage.prompt_tokens === undefined && usage.completion_tokens === undefined)) return undefined;
  const cached = usage.cache_read_input_tokens ?? usage.prompt_tokens_details?.cached_tokens;
  const cacheWrite = usage.cache_creation_input_tokens ?? usage.prompt_tokens_details?.cache_write_tokens;
  const costUsd = chargedUsd(usage);
  return {
    prompt: usage.prompt_tokens ?? 0,
    completion: usage.completion_tokens ?? 0,
    ...(cached !== undefined && cached > 0 ? { cached } : {}),
    ...(cacheWrite !== undefined && cacheWrite > 0 ? { cacheWrite } : {}),
    ...(costUsd === undefined ? {} : { costUsd }),
  };
}

/**
 * The tool-call deltas of a message. A whole message (`indexByPosition`) numbers calls by position.
 * In a streamed chunk, an element after the first with neither index nor id is a call of its own:
 * array position is the only thing that tells two such calls apart.
 */
function toolCallsOf(message: Message, indexByPosition: boolean): readonly ToolCallDelta[] | undefined {
  const calls = message.tool_calls?.filter((call) => call !== null);
  if (!calls || calls.length === 0) return undefined;
  return calls.map((call, position) => {
    const index = call.index ?? (indexByPosition ? position : undefined);
    const args = argsText(call.function?.arguments);
    const continuation = signatureOf(call.extra_content);
    const separate = index === undefined && !call.id && position > 0;
    return {
      ...(index === undefined ? {} : { index }),
      ...(call.id ? { id: call.id } : {}),
      ...(call.function?.name ? { name: call.function.name } : {}),
      ...(args === undefined ? {} : { args }),
      ...(separate ? { separate } : {}),
      ...(continuation ? { continuation } : {}),
    };
  });
}

function chunkOf(body: Body, message: Message | undefined, finishReason: string | null | undefined, indexByPosition: boolean): StreamChunk {
  const reasoning = message?.reasoning ?? message?.reasoning_content ?? undefined;
  const toolCalls = message ? toolCallsOf(message, indexByPosition) : undefined;
  const usage = usageOf(body);
  return {
    ...(message?.content ? { content: message.content } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(message?.reasoning_details?.length ? { reasoningDetails: message.reasoning_details } : {}),
    ...(message?.extra_content !== undefined && message.extra_content !== null ? { extraContent: message.extra_content } : {}),
    ...(toolCalls ? { toolCalls } : {}),
    ...(finishReason ? { finishReason } : {}),
    ...(usage ? { usage } : {}),
  };
}

const NOT_JSON: Frame = { kind: "error", message: "the gateway sent data that is not JSON" };

/**
 * One SSE `data:` payload (not `[DONE]`). Data that does not parse is an error, never skipped: a lost
 * frame inside tool arguments would still leave valid JSON, with content silently missing.
 */
export function parseFrame(data: string): Frame {
  if (data.trim() === "") return { kind: "skip" };
  let value: unknown;
  try {
    value = JSON.parse(data) as unknown;
  } catch {
    return NOT_JSON;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { kind: "skip" };
  // The same fail-closed rule as the gateway's /v1/responses relay: a dying stream must not look complete.
  const error = inBandError(value);
  if (error) return { kind: "error", message: error.message };
  const body = bodySchema.parse(value);
  const choice = firstChoice(body);
  return { kind: "chunk", chunk: chunkOf(body, choice?.delta, choice?.finish_reason, false) };
}

/** A whole `chat.completion` body (the stream:false path) as one chunk; `undefined` when it is not one or reports an error. */
export function completionToChunk(value: unknown): StreamChunk | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  if (inBandError(value)) return undefined;
  const body = bodySchema.parse(value);
  const choice = firstChoice(body);
  if (!choice) return undefined;
  return chunkOf(body, choice.message ?? choice.delta, choice.finish_reason, true);
}

/* ───────────────────────── The answer reducer ───────────────────────── */

interface CallDraft {
  readonly continuation?: string;
  readonly index: number;
  readonly id?: string;
  readonly name: string;
  readonly args: string;
  /** The decoded `path` argument once its string has closed (live progress only, never sent back). */
  readonly path?: string;
}

export interface AnswerState {
  /** Visible text so far (think blocks removed). */
  readonly text: string;
  readonly think: ThinkState;
  readonly calls: readonly CallDraft[];
  readonly finishReason?: FinishReason;
  readonly usage?: TokenUsage;
  readonly reasoningDetails: readonly unknown[];
  readonly extraContent?: unknown;
}

export interface AnswerStep {
  readonly state: AnswerState;
  /** `text` and `reasoning` events, in order. */
  readonly events: readonly ChatEvent[];
}

export const EMPTY_ANSWER: AnswerState = { text: "", think: THINK_START, calls: [], reasoningDetails: [] };

const FINISH_REASONS: Readonly<Record<string, FinishReason>> = {
  stop: "stop",
  end_turn: "stop",
  eos: "stop",
  stop_sequence: "stop",
  tool_calls: "tool_calls",
  function_call: "tool_calls",
  tool_use: "tool_calls",
  length: "length",
  max_tokens: "length",
  content_filter: "content_filter",
  safety: "content_filter",
};

function normalizeFinish(reason: string): FinishReason {
  return FINISH_REASONS[reason.toLowerCase()] ?? "unknown";
}

function lastPosition(calls: readonly CallDraft[], match: (call: CallDraft) => boolean): number {
  for (let position = calls.length - 1; position >= 0; position -= 1) {
    const call = calls[position];
    if (call && match(call)) return position;
  }
  return -1;
}

/**
 * Which draft a delta continues, or -1 for a new call. A reused index with a different id is a new
 * call. With neither index nor id (and not marked separate), the delta continues the last call while
 * that call has no arguments yet, because its name may still be arriving in pieces (`read_` then
 * `file`). Once its arguments have started, a delta naming a different tool starts a new call; a
 * call that has arguments but no name yet takes the name instead.
 */
function targetOf(calls: readonly CallDraft[], delta: ToolCallDelta): number {
  if (delta.index !== undefined) {
    const position = lastPosition(calls, (call) => call.index === delta.index);
    const current = calls[position];
    if (!current) return -1;
    return delta.id && current.id && delta.id !== current.id ? -1 : position;
  }
  if (delta.id) return lastPosition(calls, (call) => call.id === delta.id);
  const last = calls.at(-1);
  if (!last || delta.separate) return -1;
  const startsAnotherTool = delta.name !== undefined && last.name !== "" && last.args !== "" && delta.name !== last.name;
  return startsAnotherTool ? -1 : calls.length - 1;
}

function mergedName(current: string, incoming: string | undefined): string {
  if (!incoming || incoming === current) return current;
  return current === "" ? incoming : current + incoming;
}

function applyToolDelta(calls: readonly CallDraft[], delta: ToolCallDelta): readonly CallDraft[] {
  const target = targetOf(calls, delta);
  const opaque = delta.continuation ? { continuation: delta.continuation } : {};
  if (target === -1) {
    const index = delta.index ?? calls.reduce((max, call) => Math.max(max, call.index + 1), 0);
    return [...calls, { index, ...opaque, ...(delta.id ? { id: delta.id } : {}), name: delta.name ?? "", args: delta.args ?? "" }];
  }
  return calls.map((call, position) =>
    position !== target
      ? call
      : { ...call, ...opaque, ...(call.id || !delta.id ? {} : { id: delta.id }), name: mergedName(call.name, delta.name), args: call.args + (delta.args ?? "") },
  );
}

const MERGED_DETAIL_FIELDS = ["text", "summary", "data"] as const;

type Detail = Readonly<Record<string, unknown>>;

function isDetail(value: unknown): value is Detail {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Detail).index === "number";
}

/** Streamed `reasoning_details` pieces are joined per (type, index), the way they are echoed back. */
function mergeDetail(details: readonly unknown[], piece: unknown): readonly unknown[] {
  if (!isDetail(piece)) return [...details, piece];
  const position = details.findIndex((item) => isDetail(item) && item.index === piece.index && item.type === piece.type);
  const current = details[position];
  if (!isDetail(current)) return [...details, piece];
  const joined = Object.fromEntries(
    MERGED_DETAIL_FIELDS.filter((field) => typeof current[field] === "string" && typeof piece[field] === "string").map((field) => [
      field,
      `${String(current[field])}${String(piece[field])}`,
    ]),
  );
  const merged: Detail = { ...piece, ...current, ...joined };
  return details.map((item, at) => (at === position ? merged : item));
}

function contentStep(think: ThinkState, content: string | undefined, reasoning: string | undefined): { think: ThinkState; text: string; events: ChatEvent[] } {
  const split = content ? splitThink(think, content) : { state: think, text: "", reasoning: "" };
  const thought = `${reasoning ?? ""}${split.reasoning}`;
  const chars = thought.length;
  const events: ChatEvent[] = [
    ...(chars > 0 ? [{ type: "reasoning" as const, chars, text: thought }] : []),
    ...(split.text ? [{ type: "text" as const, text: split.text }] : []),
  ];
  return { think: split.state, text: split.text, events };
}

/* ───────────────────────── Live tool-call progress ───────────────────────── */

/** A progress event at most once per this many characters of arguments (and when the path closes). */
export const PROGRESS_STEP_CHARS = 100;
/** Characters scanned again before the new text, so a key split across chunks is still found. */
const PATH_SCAN_OVERLAP = 1_024;
/**
 * A top-level `path` key (or a coerce.ts alias) with a closed string value. The quote before the key
 * must follow `{` or `,`: inside a JSON string every quote is escaped, so "path" text in the content
 * never matches.
 */
const PATH_KEY = /[{,]\s*"(?:path|file_path|filePath|filename|file)"\s*:\s*"((?:[^"\\]|\\.)*)"/u;

function decodedPath(raw: string): string | undefined {
  try {
    const value: unknown = JSON.parse(`"${raw}"`);
    return typeof value === "string" && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The draft with its path found in the text that arrived since `before` characters. */
function withPath(call: CallDraft, before: number): CallDraft {
  if (call.path !== undefined || call.args.length === before) return call;
  const found = PATH_KEY.exec(call.args.slice(Math.max(0, before - PATH_SCAN_OVERLAP)));
  const path = found?.[1] === undefined ? undefined : decodedPath(found[1]);
  return path === undefined ? call : { ...call, path };
}

/** Progress events for calls whose arguments grew: on a new call, a closed path or a 100-char step. */
function progressOf(previous: readonly CallDraft[], calls: readonly CallDraft[]): { calls: readonly CallDraft[]; events: readonly ToolProgressEvent[] } {
  const located = calls.map((call, position) => withPath(call, previous[position]?.args.length ?? 0));
  const events = located.flatMap((call, position): ToolProgressEvent[] => {
    const before = previous[position];
    const grew = call.args.length > (before?.args.length ?? 0);
    if (!grew) return [];
    const step = before === undefined || before.args.length === 0
      || Math.floor(before.args.length / PROGRESS_STEP_CHARS) !== Math.floor(call.args.length / PROGRESS_STEP_CHARS)
      || (before.path === undefined && call.path !== undefined);
    if (!step) return [];
    return [{ type: "tool-progress", index: call.index, name: call.name, chars: call.args.length, ...(call.path !== undefined ? { path: call.path } : {}) }];
  });
  return { calls: located, events };
}

/** Folds one chunk into the answer. Never mutates `state`. */
export function applyChunk(state: AnswerState, chunk: StreamChunk): AnswerStep {
  const content = contentStep(state.think, chunk.content, chunk.reasoning);
  const progress = chunk.toolCalls ? progressOf(state.calls, chunk.toolCalls.reduce(applyToolDelta, state.calls)) : { calls: state.calls, events: [] };
  const next: AnswerState = {
    ...state,
    text: state.text + content.text,
    think: content.think,
    calls: progress.calls,
    reasoningDetails: (chunk.reasoningDetails ?? []).reduce(mergeDetail, state.reasoningDetails),
    ...(chunk.finishReason ? { finishReason: normalizeFinish(chunk.finishReason) } : {}),
    ...(chunk.usage ? { usage: chunk.usage } : {}),
    ...(chunk.extraContent !== undefined ? { extraContent: chunk.extraContent } : {}),
  };
  return { state: next, events: [...content.events, ...progress.events] };
}

/** Ends the content: releases text held back by the think splitter. */
export function endAnswer(state: AnswerState): AnswerStep {
  const end = endThink(state.think);
  const events: ChatEvent[] = [
    ...(end.reasoning ? [{ type: "reasoning" as const, chars: end.reasoning.length, text: end.reasoning }] : []),
    ...(end.text ? [{ type: "text" as const, text: end.text }] : []),
  ];
  return { state: { ...state, text: state.text + end.text, think: end.state }, events };
}

/**
 * Complete calls in index order (stable, so a reused index keeps arrival order), with non-empty,
 * unique ids (a missing id gets a placeholder; S11 canonicalises all ids).
 */
function finalCalls(drafts: readonly CallDraft[]): readonly ToolCall[] {
  const calls = [...drafts].sort((a, b) => a.index - b.index);
  const taken = new Set(calls.flatMap((call) => (call.id ? [call.id] : [])));
  return calls.map((call, position) => {
    let id = call.id ?? `call_missing_${position}`;
    while (!call.id && taken.has(id)) id = `${id}_`;
    taken.add(id);
    return attachContinuation({ id, name: call.name, args: call.args }, call.continuation);
  });
}

function vendorOf(state: AnswerState): VendorFields | undefined {
  if (state.reasoningDetails.length === 0 && state.extraContent === undefined) return undefined;
  return {
    ...(state.reasoningDetails.length > 0 ? { reasoning_details: state.reasoningDetails } : {}),
    ...(state.extraContent !== undefined ? { extra_content: state.extraContent } : {}),
  };
}

/** The `finish` event for an answer that ended (call `endAnswer` first). */
export function finishEvent(state: AnswerState): Extract<ChatEvent, { type: "finish" }> {
  const vendor = vendorOf(state);
  return {
    type: "finish",
    reason: state.finishReason ?? "unknown",
    text: state.text,
    toolCalls: finalCalls(state.calls),
    ...(state.usage ? { usage: state.usage } : {}),
    ...(vendor ? { vendor } : {}),
  };
}
