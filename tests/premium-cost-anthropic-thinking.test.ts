/**
 * Premium cost round 4 (N2): the direct Anthropic (BYOK) stream adapter dropped `thinking_delta` frames, so
 * nothing reached the agent while the model thought: F2 billed 0 output for the thinking of a stream that then
 * broke, and the idle watchdog (which only events reset) saw silence. Now each thinking delta becomes an
 * OpenAI-shaped `delta.reasoning` chunk. Adapter driven with an in-memory upstream body; no network.
 */
import { describe, expect, it } from "vitest";
import { applyChunk, EMPTY_ANSWER, parseFrame } from "../src/agent/client/accumulate.js";
import { estimateTokens } from "../src/agent/context.js";
import { createSpendMeter, type CallUsage } from "../src/agent/spend.js";
import { consultAdvisor } from "../src/agent/tools/advisor.js";
import type { ChatEvent } from "../src/agent/types.js";
import { adaptAnthropicResponse, toAnthropicBody } from "../src/gateway/anthropic.js";
import { scriptedTransport, servedEvent } from "./helpers/agent-fixtures.js";

const frame = (type: string, data: Record<string, unknown>): string => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const DELTAS = 400;
const DELTA_CHARS = 120;

const thinkingStream = (): string =>
  frame("message_start", { message: { id: "m1", model: "claude-opus-4-6", usage: { input_tokens: 50_000, output_tokens: 1 } } })
  + frame("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "" } })
  + frame("ping", {})
  + Array.from({ length: DELTAS }, () => frame("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "x".repeat(DELTA_CHARS) } })).join("")
  + frame("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "c2lnbmF0dXJl" } });

/** Runs `sse` (cut where it ends: no message_stop) through the adapter and the client's chunk parser. */
async function eventsThroughAdapter(sse: string): Promise<readonly ChatEvent[]> {
  const upstream = new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(sse)); controller.close(); } }), { headers: { "content-type": "text/event-stream" } });
  const text = await (await adaptAnthropicResponse(upstream, "claude-opus-4-6", true)).text();
  const frames = text.split("\n").filter((line) => line.startsWith("data:")).map((line) => parseFrame(line.slice(5).trim()));
  return frames.reduce<{ readonly state: typeof EMPTY_ANSWER; readonly events: readonly ChatEvent[] }>((acc, parsed) => {
    if (parsed.kind !== "chunk") return acc;
    const step = applyChunk(acc.state, parsed.chunk);
    return { state: step.state, events: [...acc.events, ...step.events] };
  }, { state: EMPTY_ANSWER, events: [] }).events;
}

const reasoningChars = (events: readonly ChatEvent[]): number => events.reduce((n, event) => n + (event.type === "reasoning" ? event.chars : 0), 0);

describe("N2: direct Anthropic thinking reaches the agent", () => {
  it("every thinking delta becomes a reasoning event (one per delta, so each resets the stall watchdog)", async () => {
    const events = await eventsThroughAdapter(thinkingStream());
    expect(reasoningChars(events)).toBe(DELTAS * DELTA_CHARS);
    expect(events.filter((event) => event.type === "reasoning")).toHaveLength(DELTAS);
    // The signature and the ping are not text the model generated.
    expect(events.some((event) => event.type === "text")).toBe(false);
  });

  it("thinking, then a break: the consult bills the thinking as output (> 0)", async () => {
    const thought = await eventsThroughAdapter(thinkingStream());
    let calls: readonly CallUsage[] = [];
    const costOf = (usage: CallUsage): number => {
      if (usage.promptTokens !== 1) calls = [...calls, usage];
      return 1;
    };
    const events: readonly ChatEvent[] = [servedEvent("anthropic", "claude-opus-4-6"), ...thought, { type: "error", error: { kind: "stream_broken", partialText: "" } }];
    await consultAdvisor({ transport: scriptedTransport([{ events: [...events] }]), model: "anthropic/claude-opus-4-6", question: "why?", signal: new AbortController().signal, billing: { meter: createSpendMeter(), costOf } });
    expect(calls[0]?.completionTokens).toBe(estimateTokens(DELTAS * DELTA_CHARS));
  });

  it("the reasoning is not echoed upstream: an assistant message with reasoning sends only its text", () => {
    const body = toAnthropicBody({ model: "claude-opus-4-6", messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "ok", reasoning: "x".repeat(50) }, { role: "user", content: "go" }] }, "claude-opus-4-6");
    expect(JSON.stringify(body.messages)).not.toContain("x".repeat(50));
  });
});
