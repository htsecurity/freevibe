import { z } from "zod";

/**
 * Outgoing quirks (spec §2.2 job 2, §6.5). The loop tags each assistant message with the provider
 * that produced it (`freevibe_origin`). Before a request leaves the machine:
 * - `freevibe_origin` is removed from every message;
 * - `reasoning`, `reasoning_content`, `reasoning_details` and `extra_content` (on the message and on
 *   each tool call) are removed from assistant messages, unless they came from the target provider.
 * The quirk table for Gemini dummy thought signatures stays empty until it is verified with a key (§14).
 */

const ORIGIN = "freevibe_origin";
const VENDOR_MESSAGE_FIELDS: ReadonlySet<string> = new Set(["reasoning", "reasoning_content", "reasoning_details", "extra_content"]);
const VENDOR_CALL_FIELDS: ReadonlySet<string> = new Set(["extra_content"]);

const record = z.record(z.string(), z.unknown());
type JsonRecord = z.infer<typeof record>;
const chatBodySchema = z.looseObject({ messages: z.array(z.unknown()) });

function without(value: JsonRecord, drop: ReadonlySet<string>): JsonRecord {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !drop.has(key)));
}

function stripCalls(calls: unknown): unknown {
  if (!Array.isArray(calls)) return calls;
  return calls.map((call) => {
    const parsed = record.safeParse(call);
    return parsed.success ? without(parsed.data, VENDOR_CALL_FIELDS) : call;
  });
}

function stripMessage(message: unknown, providerId: string): unknown {
  const parsed = record.safeParse(message);
  if (!parsed.success) return message;
  const sameOrigin = parsed.data[ORIGIN] === providerId;
  const base = without(parsed.data, new Set([ORIGIN]));
  if (base.role !== "assistant" || sameOrigin) return base;
  const stripped = without(base, VENDOR_MESSAGE_FIELDS);
  return "tool_calls" in stripped ? { ...stripped, tool_calls: stripCalls(stripped.tool_calls) } : stripped;
}

/** A copy of a chat body fit for `providerId`; the input is not changed. */
export function stripForProvider<T extends { readonly messages: readonly unknown[] }>(body: T, providerId: string): T {
  return { ...body, messages: body.messages.map((message) => stripMessage(message, providerId)) };
}

/** Applies the quirks to the JSON string body `sendChat` produces. Anything else passes unchanged. */
export function applyOutgoingQuirks(body: string, providerId: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  const chat = chatBodySchema.safeParse(parsed);
  if (!chat.success) return body;
  return JSON.stringify(stripForProvider(chat.data, providerId));
}
