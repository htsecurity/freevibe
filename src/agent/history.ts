/**
 * Provider-neutral history (spec §6.5) and the request it serializes to (§2.7 step 3).
 *
 * Call ids are canonicalised on receipt to `fv` + 7 base-36 characters (9 alphanumerics, which every
 * provider accepts), unique within the session, so a missing, reused or over-long provider id can
 * never reach history. Assistant messages carry `freevibe_origin` (the interceptor strips it and echoes
 * vendor fields only to the same provider, §2.2). `reasoning` and `reasoning_content` are never stored.
 *
 * Pure: every function returns new values and never changes what it is given.
 */
import { randomInt } from "node:crypto";
import { attachContinuation, continuationOf } from "./client/tool-continuation.js";
import type { ChatRequest, HistoryEntry, ToolCall, ToolDef, WireMessage, WireToolCall } from "./types.js";

export const CALL_ID_PATTERN = /^fv[0-9a-z]{7}$/;
const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const ID_LENGTH = 7;

/** A fresh canonical id not in `taken`. `random(n)` returns an integer in [0, n). */
export function newCallId(taken: ReadonlySet<string>, random: (n: number) => number = randomInt): string {
  for (;;) {
    const tail = Array.from({ length: ID_LENGTH }, () => ID_ALPHABET[random(ID_ALPHABET.length)] ?? "0").join("");
    const id = `fv${tail}`;
    if (!taken.has(id)) return id;
  }
}

/** Every call id already used in `history`. */
export function historyCallIds(history: readonly HistoryEntry[]): ReadonlySet<string> {
  return new Set(history.flatMap((entry) => (entry.role === "assistant" ? entry.toolCalls.map((call) => call.id) : [])));
}

/** The received calls with fresh canonical ids, unique against the history and each other. */
export function canonicalCalls(calls: readonly ToolCall[], history: readonly HistoryEntry[]): readonly ToolCall[] {
  return calls.reduce<{ readonly taken: ReadonlySet<string>; readonly out: readonly ToolCall[] }>(
    (acc, call) => {
      const id = newCallId(acc.taken);
      const canonical = attachContinuation({ id, name: call.name, args: call.args }, continuationOf(call));
      return { taken: new Set([...acc.taken, id]), out: [...acc.out, canonical] };
    },
    { taken: historyCallIds(history), out: [] },
  ).out;
}

function wireCall(call: ToolCall, provider: string): WireToolCall {
  const opaque = provider === "gemini" ? continuationOf(call) : undefined;
  return {
    id: call.id, type: "function", function: { name: call.name, arguments: call.args },
    ...(opaque ? { extra_content: { google: { thought_signature: opaque } } } : {}),
  };
}

/** One stored entry as sent to the gateway (§6.5 "Serialized"). */
export function toWireMessage(entry: HistoryEntry): WireMessage {
  switch (entry.role) {
    case "user":
    case "note":
      return { role: "user", content: entry.text };
    case "tool":
      return { role: "tool", tool_call_id: entry.callId, content: entry.content };
    case "assistant":
      return {
        role: "assistant",
        content: entry.text === "" ? null : entry.text,
        ...(entry.toolCalls.length > 0 ? { tool_calls: entry.toolCalls.map((call) => wireCall(call, entry.origin.provider)) } : {}),
        freevibe_origin: entry.origin.provider,
        ...(entry.vendor?.reasoning_details !== undefined ? { reasoning_details: entry.vendor.reasoning_details } : {}),
        ...(entry.vendor?.extra_content !== undefined ? { extra_content: entry.vendor.extra_content } : {}),
      };
  }
}

const LEGACY_LOOP_NOTE = /^\[Loop Detector: ([\w-]+)\] ([^\n]*)/;

/**
 * The loop notice a stored entry stands for: a `note` entry, or a loop note saved as a user message by
 * an older version ("[Loop Detector: kind] summary…"). Undefined for anything else.
 */
export function loopNoticeOf(entry: HistoryEntry): { readonly loopKind: string; readonly summary: string } | undefined {
  if (entry.role === "note") return { loopKind: entry.loopKind, summary: entry.summary };
  if (entry.role !== "user") return undefined;
  const legacy = LEGACY_LOOP_NOTE.exec(entry.text);
  return legacy?.[1] === undefined ? undefined : { loopKind: legacy[1], summary: legacy[2] ?? "" };
}

export function toWireMessages(history: readonly HistoryEntry[]): readonly WireMessage[] {
  return history.map(toWireMessage);
}

export interface RequestInput {
  /** The route alias, default `freevibe/agent`. */
  readonly model: string;
  readonly system: string;
  readonly history: readonly HistoryEntry[];
  /** Omitted (chat-only mode, a fork's last no-tools fallback) or empty ⇒ no `tools` field. */
  readonly tools?: readonly ToolDef[];
}

/** `stream: true`; no temperature, max_tokens, parallel_tool_calls or stream_options (§2.7 step 3). */
export function buildChatRequest(input: RequestInput): ChatRequest {
  const tools = input.tools !== undefined && input.tools.length > 0 ? { tools: input.tools } : {};
  return {
    model: input.model,
    messages: [{ role: "system", content: input.system }, ...toWireMessages(input.history)],
    ...tools,
    stream: true,
  };
}

/** Calls of the history that have no tool message yet, in order. */
export function unansweredCalls(history: readonly HistoryEntry[]): readonly { readonly id: string; readonly name: string }[] {
  const answered = new Set(history.flatMap((entry) => (entry.role === "tool" ? [entry.callId] : [])));
  return history.flatMap((entry) =>
    entry.role === "assistant" ? entry.toolCalls.filter((call) => !answered.has(call.id)).map((call) => ({ id: call.id, name: call.name })) : [],
  );
}

/**
 * A new history where every unanswered call gets `content`, placed after its assistant message and
 * the results it already has, so a tool_calls message is never separated from its results.
 */
export function answerCalls(history: readonly HistoryEntry[], content: string): readonly HistoryEntry[] {
  const answered = new Set(history.flatMap((entry) => (entry.role === "tool" ? [entry.callId] : [])));
  const missingFor = (entry: HistoryEntry): readonly HistoryEntry[] =>
    entry.role === "assistant"
      ? entry.toolCalls.filter((call) => !answered.has(call.id)).map((call): HistoryEntry => ({ role: "tool", callId: call.id, name: call.name, content }))
      : [];
  const out: HistoryEntry[] = [];
  let missing: readonly HistoryEntry[] = [];
  for (const entry of history) {
    if (entry.role !== "tool") {
      out.push(...missing);
      missing = missingFor(entry);
    }
    out.push(entry);
  }
  return [...out, ...missing];
}
