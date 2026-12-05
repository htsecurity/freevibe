import { errorFrame, inBandError, isRateLimitError, type StreamFailure, type StreamTranslator } from "./responses-relay.js";
import { classifyStatus } from "./retry.js";
import {
  contentText,
  isCustomTool,
  messageItem,
  newId,
  responseObject,
  statusFor,
  toolCallItem,
  toResponseUsage,
  type OutputItem,
  type ResponseMeta,
  type ResponseUsage,
} from "./responses-output.js";
import type { ToolBindings } from "./responses-tools.js";

/**
 * Translates a chat-completions SSE stream into Responses API events:
 * response.created → response.in_progress → per item: output_item.added, (content_part.added,
 * output_text.delta…, output_text.done, content_part.done | function_call_arguments.delta…,
 * function_call_arguments.done), output_item.done → response.completed (or response.failed).
 * A stream that ends with neither `[DONE]` nor a finish_reason was cut off, so it fails, and so
 * does an SSE `event: error` frame whatever its data looks like, and an answer with no text and
 * no tool call (unless it was cut at the length limit, which is `incomplete`).
 * Every event carries a growing sequence_number. Codex needs output_item.added before text
 * deltas, the full item in output_item.done, and a final response.completed.
 */

interface TextState {
  itemId: string;
  index: number;
  text: string;
}

interface ToolState {
  index: number;
  itemId: string;
  callId: string;
  /** True when callId came from the provider (not generated here). */
  providerId: boolean;
  chatName: string;
  args: string;
  added: boolean;
}

interface ChunkToolCall {
  index?: unknown;
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

const PART = { type: "output_text", text: "", annotations: [] } as const;

export class ResponsesStream implements StreamTranslator {
  private readonly meta: ResponseMeta;
  private readonly bindings: ToolBindings;
  private sequence = 0;
  private started = false;
  private ended = false;
  private pending = "";
  private nextIndex = 0;
  private readonly items = new Map<number, OutputItem>();
  private text: TextState | undefined;
  /** Tool calls by slot, in arrival order. */
  private readonly tools = new Map<string, ToolState>();
  /** Provider index (or id) → the slot of the call currently using it. */
  private readonly slots = new Map<string, string>();
  private lastToolKey: string | undefined;
  private usage: ResponseUsage | undefined;
  private finishReason: unknown;
  private failed: StreamFailure | undefined;
  /** The `event:` name of the SSE frame being read; frames end at a blank line. */
  private frameEvent: string | undefined;
  /** Cleans provider error text (keys) before the client sees it in response.failed. */
  private readonly redact: (text: string) => string;

  constructor(meta: ResponseMeta, bindings: ToolBindings, redact: (text: string) => string) {
    this.meta = meta;
    this.bindings = bindings;
    this.redact = redact;
  }

  get finished(): boolean {
    return this.ended;
  }

  get failure(): StreamFailure | undefined {
    return this.failed;
  }

  push(text: string): string {
    if (this.ended) return "";
    const out = [this.start()];
    const lines = (this.pending + text).split(/\r?\n/);
    this.pending = lines.pop() ?? "";
    for (const line of lines) {
      out.push(this.line(line));
      if (this.ended) break;
    }
    return out.join("");
  }

  finish(error?: string): string {
    if (this.ended) return "";
    const out = [this.start()];
    if (this.pending.length > 0) out.push(this.line(this.pending));
    this.pending = "";
    if (this.ended) return out.join("");
    const failure = error !== undefined ? { kind: "network" as const, message: error } : this.truncation();
    out.push(failure ? this.fail(failure) : this.complete());
    return out.join("");
  }

  /** Without `[DONE]`, only a finish_reason shows the provider finished the answer. */
  private truncation(): StreamFailure | undefined {
    if (this.finishReason !== undefined && this.finishReason !== null) return undefined;
    return { kind: "network", message: "the provider ended the stream before the answer was finished" };
  }

  private event(type: string, data: Record<string, unknown>): string {
    const payload = { type, sequence_number: this.sequence, ...data };
    this.sequence += 1;
    return `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  private start(): string {
    if (this.started) return "";
    this.started = true;
    const response = responseObject(this.meta, { status: "in_progress", output: [] });
    return this.event("response.created", { response }) + this.event("response.in_progress", { response });
  }

  private line(raw: string): string {
    if (raw.length === 0) this.frameEvent = undefined;
    if (raw.startsWith("event:")) this.frameEvent = raw.slice(6).trim();
    if (!raw.startsWith("data:")) return "";
    const payload = raw.slice(5).trim();
    if (payload.length === 0) return "";
    if (this.frameEvent === "error") return this.fail(chunkFailure(errorFrame(payload)) ?? { kind: "upstream", message: payload });
    if (payload === "[DONE]") return this.complete();
    let chunk: unknown;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return "";
    }
    return typeof chunk === "object" && chunk !== null ? this.chunk(chunk as Record<string, unknown>) : "";
  }

  private chunk(chunk: Record<string, unknown>): string {
    const failure = chunkFailure(chunk);
    if (failure) return this.fail(failure);
    const usage = toResponseUsage(chunk.usage);
    if (usage) this.usage = usage;
    const choice = Array.isArray(chunk.choices) ? (chunk.choices[0] as Record<string, unknown> | undefined) : undefined;
    if (!choice) return "";
    if (choice.finish_reason) this.finishReason = choice.finish_reason;
    const delta = (choice.delta ?? choice.message ?? {}) as { content?: unknown; tool_calls?: unknown };
    const out: string[] = [];
    const text = contentText(delta.content);
    if (text.length > 0) out.push(this.textDelta(text));
    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls as ChunkToolCall[]) out.push(this.toolDelta(call));
    }
    return out.join("");
  }

  private textDelta(delta: string): string {
    const out: string[] = [];
    if (!this.text) {
      const text: TextState = { itemId: newId("msg"), index: this.nextIndex, text: "" };
      this.nextIndex += 1;
      this.text = text;
      out.push(this.event("response.output_item.added", { output_index: text.index, item: messageItem(text.itemId, "", "in_progress") }));
      out.push(this.event("response.content_part.added", { item_id: text.itemId, output_index: text.index, content_index: 0, part: PART }));
    }
    const text = this.text;
    this.text = { ...text, text: text.text + delta };
    out.push(this.event("response.output_text.delta", { item_id: text.itemId, output_index: text.index, content_index: 0, delta, logprobs: [] }));
    return out.join("");
  }

  private toolKey(call: ChunkToolCall): string {
    if (typeof call.index === "number") return `i${call.index}`;
    const id = typeof call.id === "string" && call.id.length > 0 ? call.id : undefined;
    if (id) return `id:${id}`;
    return this.lastToolKey ?? "i0";
  }

  /** The call a chunk continues; a new provider id on a used index starts a new call. */
  private toolSlot(call: ChunkToolCall): { slot: string; state: ToolState } {
    const key = this.toolKey(call);
    this.lastToolKey = key;
    const id = typeof call.id === "string" && call.id.length > 0 ? call.id : undefined;
    const slot = this.slots.get(key);
    const current = slot === undefined ? undefined : this.tools.get(slot);
    if (slot !== undefined && current && !(id && current.providerId && current.callId !== id)) {
      // A provider id that arrives after the first chunk replaces the generated one, if still unseen.
      const adopt = id !== undefined && !current.providerId && !current.added;
      return { slot, state: adopt ? { ...current, callId: id, providerId: true } : current };
    }
    const fresh = `t${this.tools.size}`;
    this.slots.set(key, fresh);
    return { slot: fresh, state: { index: -1, itemId: "", callId: id ?? newId("call"), providerId: id !== undefined, chatName: "", args: "", added: false } };
  }

  private toolDelta(call: ChunkToolCall): string {
    const out: string[] = [];
    // A tool call after text: the text item is finished.
    if (this.text) out.push(this.closeText());
    const { slot, state } = this.toolSlot(call);
    const name = typeof call.function?.name === "string" ? call.function.name : "";
    const rawArgs = call.function?.arguments;
    const argsDelta = typeof rawArgs === "string" ? rawArgs : typeof rawArgs === "object" && rawArgs !== null ? JSON.stringify(rawArgs) : "";
    // Some providers repeat the full name in every chunk; others split it.
    const chatName = name.length === 0 || name === state.chatName ? state.chatName : state.chatName + name;
    const next: ToolState = { ...state, chatName, args: state.args + argsDelta };
    // Wait for the arguments before announcing the item: by then the name is complete.
    if (!next.added && next.chatName.length > 0 && argsDelta.length > 0) {
      const added = this.announce(next);
      this.tools.set(slot, added);
      out.push(this.event("response.output_item.added", { output_index: added.index, item: toolCallItem(added, this.bindings, "in_progress") }));
      out.push(this.argsDelta(added, added.args));
      return out.join("");
    }
    this.tools.set(slot, next);
    if (next.added && argsDelta.length > 0) out.push(this.argsDelta(next, argsDelta));
    return out.join("");
  }

  /** Gives a tool call its output index and an item id that matches its final type. */
  private announce(tool: ToolState): ToolState {
    const index = this.nextIndex;
    this.nextIndex += 1;
    return { ...tool, added: true, index, itemId: newId(isCustomTool(tool.chatName, this.bindings) ? "ctc" : "fc") };
  }

  /** Freeform (custom) tool input is only known once the JSON wrapper is complete, so it has no deltas. */
  private argsDelta(tool: ToolState, delta: string): string {
    if (isCustomTool(tool.chatName, this.bindings)) return "";
    return this.event("response.function_call_arguments.delta", { item_id: tool.itemId, output_index: tool.index, delta });
  }

  private closeText(): string {
    const text = this.text;
    if (!text) return "";
    this.text = undefined;
    const item = messageItem(text.itemId, text.text);
    this.items.set(text.index, item);
    return [
      this.event("response.output_text.done", { item_id: text.itemId, output_index: text.index, content_index: 0, text: text.text, logprobs: [] }),
      this.event("response.content_part.done", { item_id: text.itemId, output_index: text.index, content_index: 0, part: { ...PART, text: text.text } }),
      this.event("response.output_item.done", { output_index: text.index, item }),
    ].join("");
  }

  private closeTool(tool: ToolState): string {
    const out: string[] = [];
    const ready: ToolState = tool.added ? tool : this.announce(tool);
    if (!tool.added) {
      out.push(this.event("response.output_item.added", { output_index: ready.index, item: toolCallItem(ready, this.bindings, "in_progress") }));
    }
    const item = toolCallItem(ready, this.bindings);
    this.items.set(ready.index, item);
    if (item.type === "custom_tool_call") {
      out.push(this.event("response.custom_tool_call_input.done", { item_id: ready.itemId, output_index: ready.index, input: item.input }));
    } else {
      out.push(this.event("response.function_call_arguments.done", { item_id: ready.itemId, output_index: ready.index, arguments: item.arguments }));
    }
    out.push(this.event("response.output_item.done", { output_index: ready.index, item }));
    return out.join("");
  }

  private output(): OutputItem[] {
    return [...this.items.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
  }

  /** Nothing to show: no text and no tool call. A length cut stays `incomplete`, as with JSON. */
  private empty(): boolean {
    return this.text === undefined && this.items.size === 0 && this.tools.size === 0 && this.finishReason !== "length";
  }

  private complete(): string {
    if (this.empty()) return this.fail({ kind: "empty", message: "the provider sent an empty answer" });
    const out = [this.closeText()];
    const tools = [...this.tools.values()].sort((a, b) => (a.added ? a.index : Infinity) - (b.added ? b.index : Infinity));
    for (const tool of tools) out.push(this.closeTool(tool));
    this.tools.clear();
    this.ended = true;
    const response = responseObject(this.meta, { status: statusFor(this.finishReason), output: this.output(), usage: this.usage });
    out.push(this.event("response.completed", { response }));
    return out.join("");
  }

  /** Ends the answer with response.failed. */
  private fail(failure: StreamFailure): string {
    this.ended = true;
    this.failed = failure;
    const code = failure.kind === "rate_limited" ? "rate_limit_exceeded" : "server_error";
    const error = { code, message: this.redact(failure.message) };
    const response = responseObject(this.meta, { status: "failed", output: this.output(), usage: this.usage, error });
    return this.event("response.failed", { response });
  }
}

/**
 * An error sent inside the stream: an `error` object (alone, or next to `choices` as OpenRouter
 * does) or `finish_reason: "error"`. Either way the answer failed and must not look complete.
 */
function chunkFailure(chunk: Record<string, unknown>): StreamFailure | undefined {
  const error = inBandError(chunk);
  if (!error) return undefined;
  const limited = isRateLimitError(chunk) || (error.status !== undefined && classifyStatus(error.status) === "rate_limited");
  return {
    kind: limited ? "rate_limited" : "upstream",
    message: error.message,
    ...(error.status !== undefined ? { status: error.status } : {}),
    ...(chunk.error !== undefined ? { detail: JSON.stringify(chunk.error) } : {}),
  };
}
