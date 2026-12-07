/**
 * Where an OpenAI-shaped request stands in a tool loop, for Anthropic's budget-thinking rule (R5-4): with
 * `thinking: {type: "enabled"}` the last assistant turn of a tool loop must start with its signed thinking
 * block. freevibe's direct adapter never sends thinking blocks back, and on OpenRouter they come back only as
 * `reasoning_details` with a signature (text) or encrypted data (redacted thinking).
 */

interface LoopMessage {
  readonly role?: unknown;
  readonly tool_calls?: unknown;
  readonly reasoning_details?: unknown;
}

const asMessages = (messages: unknown): readonly LoopMessage[] =>
  Array.isArray(messages) ? messages.filter((m): m is LoopMessage => typeof m === "object" && m !== null) : [];

const hasToolCalls = (message: LoopMessage): boolean => Array.isArray(message.tool_calls) && message.tool_calls.length > 0;

/** The last assistant message, a trailing one without tool calls (the client's prefill) aside. */
function lastAssistant(messages: unknown): LoopMessage | undefined {
  const list = asMessages(messages);
  const last = list.at(-1);
  const body = last !== undefined && last.role === "assistant" && !hasToolCalls(last) ? list.slice(0, -1) : list;
  return [...body].reverse().find((message) => message.role === "assistant");
}

/** The request continues a tool loop: the last assistant message (prefill aside) asked for tools. */
export function inToolLoop(messages: unknown): boolean {
  const assistant = lastAssistant(messages);
  return assistant !== undefined && hasToolCalls(assistant);
}

function signedDetail(detail: unknown): boolean {
  if (typeof detail !== "object" || detail === null) return false;
  const { type, signature, data } = detail as { readonly type?: unknown; readonly signature?: unknown; readonly data?: unknown };
  if (type === "reasoning.text") return typeof signature === "string" && signature.length > 0;
  return type === "reasoning.encrypted" && typeof data === "string" && data.length > 0;
}

/** The last assistant message (prefill aside) carries its thinking back signed; any other shape is not a replay. */
export function replaysSignedThinking(messages: unknown): boolean {
  const details = lastAssistant(messages)?.reasoning_details;
  return Array.isArray(details) && details.some(signedDetail);
}
