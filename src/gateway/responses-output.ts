import { randomBytes } from "node:crypto";
import { inBandError, shapedFailure, type ShapedFailure } from "./responses-relay.js";
import type { ToolBindings } from "./responses-tools.js";

/**
 * Builds Responses API output (items, usage, the Response object) from chat-completion data.
 * Reasoning text some providers add (`reasoning` / `reasoning_content`) is dropped: Responses
 * reasoning items carry encrypted state a chat provider cannot produce, and Codex works without.
 */

export type OutputItem = Record<string, unknown>;

export interface ResponseUsage {
  input_tokens: number;
  input_tokens_details: { cached_tokens: number };
  output_tokens: number;
  output_tokens_details: { reasoning_tokens: number };
  total_tokens: number;
}

export interface ResponseMeta {
  id: string;
  createdAt: number;
  model: string;
}

export type ResponseStatus = "in_progress" | "completed" | "incomplete" | "failed";

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

export function newResponseMeta(model: string, now = Date.now()): ResponseMeta {
  return { id: newId("resp"), createdAt: Math.floor(now / 1000), model };
}

export function messageItem(id: string, text: string, status: "in_progress" | "completed" = "completed"): OutputItem {
  return {
    type: "message",
    id,
    status,
    role: "assistant",
    content: status === "completed" ? [{ type: "output_text", text, annotations: [] }] : [],
  };
}

/** Pulls the `input` string out of a freeform tool call; falls back to the raw text. */
export function customInput(args: string): string {
  try {
    const parsed: unknown = JSON.parse(args);
    if (typeof parsed === "object" && parsed !== null && typeof (parsed as { input?: unknown }).input === "string") {
      return (parsed as { input: string }).input;
    }
  } catch {
    // The model wrote the raw input instead of JSON: use it as-is.
  }
  return args;
}

export interface ToolCallData {
  itemId: string;
  callId: string;
  chatName: string;
  args: string;
}

export function isCustomTool(chatName: string, bindings: ToolBindings): boolean {
  return bindings.get(chatName)?.kind === "custom";
}

/** A finished tool call as a `function_call` or `custom_tool_call` item. */
export function toolCallItem(call: ToolCallData, bindings: ToolBindings, status: "in_progress" | "completed" = "completed"): OutputItem {
  const binding = bindings.get(call.chatName);
  const name = binding?.name ?? call.chatName;
  const namespace = binding?.namespace ? { namespace: binding.namespace } : {};
  const done = status === "completed";
  if (binding?.kind === "custom") {
    return { type: "custom_tool_call", id: call.itemId, status, call_id: call.callId, name, ...namespace, input: done ? customInput(call.args) : "" };
  }
  return { type: "function_call", id: call.itemId, status, call_id: call.callId, name, ...namespace, arguments: done ? call.args || "{}" : "" };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Chat `usage` → Responses `usage`; undefined when the provider sent none. */
export function toResponseUsage(usage: unknown): ResponseUsage | undefined {
  if (typeof usage !== "object" || usage === null) return undefined;
  const record = usage as Record<string, unknown>;
  const input = count(record.prompt_tokens);
  const output = count(record.completion_tokens);
  const promptDetails = (record.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const completionDetails = (record.completion_tokens_details ?? {}) as Record<string, unknown>;
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: count(promptDetails.cached_tokens) },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: count(completionDetails.reasoning_tokens) },
    total_tokens: count(record.total_tokens) || input + output,
  };
}

export interface ResponseFields {
  status: ResponseStatus;
  output: readonly OutputItem[];
  usage?: ResponseUsage | undefined;
  error?: { code: string; message: string };
}

/** The Response object used by the non-stream answer and by created/completed/failed events. */
export function responseObject(meta: ResponseMeta, fields: ResponseFields): Record<string, unknown> {
  return {
    id: meta.id,
    object: "response",
    created_at: meta.createdAt,
    status: fields.status,
    model: meta.model,
    output: fields.output,
    usage: fields.usage ?? null,
    error: fields.error ?? null,
    incomplete_details: fields.status === "incomplete" ? { reason: "max_output_tokens" } : null,
  };
}

/** A finish_reason of "length" means the answer was cut at max_tokens. */
export function statusFor(finishReason: unknown): "completed" | "incomplete" {
  return finishReason === "length" ? "incomplete" : "completed";
}

/** Text of a chat message or delta `content`: a string or an array of `{ text }` parts. */
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: unknown) => (typeof part === "object" && part !== null && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
    .join("");
}

interface ChatToolCallLike {
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

/**
 * Why a whole chat.completion must not become a Responses answer: an in-band error, or no text
 * and no tool call to show (e.g. `choices: []`; a refusal alone counts as empty too). A cut at
 * the length limit is an answer: it becomes `incomplete`, as in a stream. The chat path forwards
 * such answers unchanged.
 */
export function completionFailure(completion: unknown): ShapedFailure | undefined {
  const failed = shapedFailure(completion);
  if (failed) return failed;
  const choices = typeof completion === "object" && completion !== null ? (completion as { choices?: unknown }).choices : undefined;
  const choice: unknown = Array.isArray(choices) ? choices[0] : undefined;
  const { message, finish_reason: finishReason } = (typeof choice === "object" && choice !== null ? choice : {}) as { message?: unknown; finish_reason?: unknown };
  if (finishReason === "length") return undefined;
  const { content, tool_calls: calls } = (message ?? {}) as { content?: unknown; tool_calls?: unknown };
  const answered = contentText(content).length > 0 || (Array.isArray(calls) && calls.length > 0);
  return answered ? undefined : { kind: "empty", message: "the provider sent an empty answer" };
}

/**
 * A whole chat.completion → a Response object (non-stream /v1/responses). `redact` cleans
 * provider error text (keys) before the client sees it.
 */
export function completionToResponse(
  completion: Readonly<Record<string, unknown>>,
  meta: ResponseMeta,
  bindings: ToolBindings,
  redact: (text: string) => string,
): Record<string, unknown> {
  const choices = Array.isArray(completion.choices) ? (completion.choices as Array<Record<string, unknown>>) : [];
  const choice = choices[0] ?? {};
  const message = (choice.message ?? {}) as { content?: unknown; tool_calls?: unknown };
  const text = contentText(message.content);
  const calls = Array.isArray(message.tool_calls) ? (message.tool_calls as ChatToolCallLike[]) : [];
  const output: OutputItem[] = [
    ...(text.length > 0 ? [messageItem(newId("msg"), text)] : []),
    ...calls.map((call) => {
      const chatName = typeof call.function?.name === "string" ? call.function.name : "";
      const args = typeof call.function?.arguments === "string" ? call.function.arguments : JSON.stringify(call.function?.arguments ?? {});
      const callId = typeof call.id === "string" && call.id.length > 0 ? call.id : newId("call");
      const itemId = newId(isCustomTool(chatName, bindings) ? "ctc" : "fc");
      return toolCallItem({ itemId, callId, chatName, args }, bindings);
    }),
  ];
  const usage = toResponseUsage(completion.usage);
  // The router falls back on these before answering; this only guards direct callers.
  const error = inBandError(completion);
  if (error) return responseObject(meta, { status: "failed", output, usage, error: { code: "server_error", message: redact(error.message) } });
  return responseObject(meta, { status: statusFor(choice.finish_reason), output, usage });
}
