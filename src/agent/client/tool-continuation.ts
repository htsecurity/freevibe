import type { ToolCall } from "../types.js";

// Some OpenAI-compatible endpoints attach an opaque continuation to a tool call.
// Never put it in a tool argument, a persisted transcript or a UI event. Only the
// live original call and its canonical copy can carry this provider-owned value.
const continuations = new WeakMap<ToolCall, string>();
export function signatureOf(extra: unknown): string | undefined {
  if (!extra || typeof extra !== "object" || !("google" in extra)) return;
  const google = extra.google;
  if (!google || typeof google !== "object" || !("thought_signature" in google)) return;
  const value = google.thought_signature;
  return typeof value === "string" && value.length <= 65_536 && /^[a-z0-9+/_=-]+$/iu.test(value) ? value : undefined;
}
export function attachContinuation(call: ToolCall, value: string | undefined): ToolCall {
  if (value) continuations.set(call, value);
  return call;
}
export const continuationOf = (call: ToolCall): string | undefined => continuations.get(call);
