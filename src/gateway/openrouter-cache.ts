/**
 * OpenRouter prompt caching and sticky routing (premium cost fix, item 1).
 * - anthropic/*: top-level `cache_control` (automatic caching: OpenRouter moves the breakpoint forward).
 * - qwen/*: explicit `cache_control` on the last text part of the last user, system or tool message that
 *   has text (Qwen caches explicit blocks only). A string content becomes one text part.
 * - Every request: `session_id` (at most 256 chars) so the same provider, and its cache, serves a session.
 * Other models cache by themselves (OpenAI, DeepSeek, Gemini 2.5+, Grok, Kimi, Z.ai) and get only the id.
 * A client's own `session_id` or `cache_control` (top-level, on its messages or on its tools) is never overwritten
 * or added to; a null `cache_control` marks nothing.
 */

/** The internal body field the agent's transport carries the session id in; never sent upstream. */
export const SESSION_FIELD = "freevibe_session";
/** OpenRouter's limit for `session_id`. */
export const MAX_SESSION_ID_CHARS = 256;

const EPHEMERAL = { type: "ephemeral" } as const;
/** Roles whose content may be a parts array with a cache marker. Assistant turns (tool calls, null content) are skipped. */
const MARKABLE_ROLES: ReadonlySet<string> = new Set(["user", "system", "tool"]);

type JsonRecord = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is JsonRecord => typeof value === "object" && value !== null && !Array.isArray(value);

const isTextPart = (part: unknown): part is JsonRecord & { readonly text: string } =>
  isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.trim() !== "";

/** A `cache_control` value that marks something; null (or absent) marks nothing. */
const isMarker = (value: unknown): boolean => value !== undefined && value !== null;

function hasMarker(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasMarker);
  if (!isRecord(value)) return false;
  return isMarker(value.cache_control) || Object.values(value).some(hasMarker);
}

/** The message with a cache marker on its last text, or undefined when it has no text to mark. */
function markedMessage(message: unknown): JsonRecord | undefined {
  if (!isRecord(message) || typeof message.role !== "string" || !MARKABLE_ROLES.has(message.role)) return undefined;
  const { content } = message;
  if (typeof content === "string") {
    return content.trim() === "" ? undefined : { ...message, content: [{ type: "text", text: content, cache_control: EPHEMERAL }] };
  }
  if (!Array.isArray(content)) return undefined;
  const at = content.findLastIndex(isTextPart);
  if (at === -1) return undefined;
  const part: unknown = content[at];
  return { ...message, content: content.map((item: unknown, index) => (index === at && isRecord(part) ? { ...part, cache_control: EPHEMERAL } : item)) };
}

/** qwen/*: the messages with one explicit breakpoint on the last markable text; unchanged when there is none. */
function withLastTextBreakpoint(messages: readonly unknown[]): readonly unknown[] {
  if (hasMarker(messages)) return messages;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const marked = markedMessage(messages[index]);
    if (marked !== undefined) return messages.map((message, at) => (at === index ? marked : message));
  }
  return messages;
}

/** The OpenRouter-only fields for `model`, merged over `body` (which no longer carries SESSION_FIELD). */
export function openRouterCacheFields(body: JsonRecord, model: string, sessionId: unknown): Record<string, unknown> {
  const session = typeof sessionId === "string" && sessionId !== "" && body.session_id === undefined
    ? { session_id: sessionId.slice(0, MAX_SESSION_ID_CHARS) }
    : {};
  if (model.startsWith("anthropic/")) {
    // The top-level breakpoint takes one of Anthropic's 4 slots and must match the last block's TTL:
    // a client that placed its own markers (on messages or tool definitions) keeps them alone.
    const clientMarked = isMarker(body.cache_control) || hasMarker(body.messages) || hasMarker(body.tools);
    return { ...session, ...(clientMarked ? {} : { cache_control: EPHEMERAL }) };
  }
  if (model.startsWith("qwen/") && Array.isArray(body.messages)) {
    return { ...session, messages: withLastTextBreakpoint(body.messages) };
  }
  return session;
}
