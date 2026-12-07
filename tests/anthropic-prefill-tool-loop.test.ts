/**
 * R5-3 and R5-4 (Anthropic request shape):
 * - R5-3: a trailing assistant message (prefill) is dropped where the model forbids it OR thinking is on;
 *   on OpenRouter, reasoning is "on" also when the client itself sent `reasoning` or `reasoning_effort`.
 * - R5-4: on budget-thinking models (before 4.6) thinking is left out in the middle of a tool loop (the last
 *   assistant message has tool calls), since freevibe does not send the signed thinking blocks back; on
 *   OpenRouter it stays when the last assistant message replays them (reasoning_details with a signature).
 * One "thinking on" per request decides max_tokens, tool_choice, temperature and prefill. No network.
 */
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import type { Target } from "../src/gateway/targets.js";
import { upstreamBody } from "../src/gateway/upstream.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());
const openrouter = bundled.providers.find((p) => p.id === "openrouter");
if (openrouter === undefined) throw new Error("missing openrouter");
const target = (model: string): Target => ({ provider: openrouter, model, baseUrl: openrouter.baseUrl, apiKey: "k" });
const allEfforts = (): readonly string[] => ["low", "medium", "high"];

const user = { role: "user", content: "fix it" };
const toolCall = { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "read", arguments: "{\"path\":\"a.ts\"}" } }] };
const toolResult = { role: "tool", tool_call_id: "call-1", content: "x" };
const prefill = { role: "assistant", content: "{" };
const tools = [{ type: "function", function: { name: "read", description: "read", parameters: { type: "object" } } }];

interface AnthropicBody {
  readonly thinking?: unknown;
  readonly max_tokens: number;
  readonly temperature?: number;
  readonly tool_choice?: { readonly type: string };
  readonly messages: ReadonlyArray<{ readonly role: string; readonly content: unknown }>;
}

const direct = (model: string, messages: readonly unknown[], effort = "high"): AnthropicBody =>
  toAnthropicBody({ messages, tools, tool_choice: "required", temperature: 0.2, max_tokens: 1000, freevibe_effort: effort }, model) as unknown as AnthropicBody;

describe("R5-3 direct Anthropic: no prefill with thinking on", () => {
  it("a budget model at high drops a trailing assistant message (thinking is on)", () => {
    const body = direct("claude-haiku-4-5", [user, prefill]);
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 5_000 });
    expect(body.messages.at(-1)?.role).toBe("user");
  });

  it("a budget model at the default effort keeps the prefill (thinking off, the model takes it)", () => {
    const body = toAnthropicBody({ messages: [user, prefill] }, "claude-haiku-4-5") as unknown as AnthropicBody;
    expect(body.thinking).toBeUndefined();
    expect(body.messages.at(-1)?.role).toBe("assistant");
  });
});

describe("R5-4 direct Anthropic: budget thinking left out mid tool loop", () => {
  it("first request of a turn: thinking on", () => {
    expect(direct("claude-haiku-4-5", [user]).thinking).toEqual({ type: "enabled", budget_tokens: 5_000 });
  });

  it("after a tool call: no thinking, and what thinking forbade comes back (temperature, forced tool_choice, no raised max_tokens)", () => {
    const body = direct("claude-haiku-4-5", [user, toolCall, toolResult]);
    expect(body.thinking).toBeUndefined();
    expect(body.max_tokens).toBe(1000);
    expect(body.temperature).toBe(0.2);
    expect(body.tool_choice).toEqual({ type: "any" });
  });

  it("after a tool call with a prefill: no thinking, and the prefill the model takes stays", () => {
    const body = direct("claude-3-7-sonnet-latest", [user, toolCall, toolResult, prefill]);
    expect(body.thinking).toBeUndefined();
    expect(body.messages.at(-1)).toEqual({ role: "assistant", content: [{ type: "text", text: "{", cache_control: { type: "ephemeral" } }] });
  });

  it("adaptive models keep thinking mid loop", () => {
    expect(direct("claude-opus-4-6", [user, toolCall, toolResult]).thinking).toEqual({ type: "adaptive" });
    expect(direct("claude-opus-5-5", [user, toolCall, toolResult]).thinking).toEqual({ type: "adaptive" });
  });
});

describe("R5-3 OpenRouter anthropic/*: a client's own reasoning counts as thinking on", () => {
  it.each([{ reasoning: { effort: "high" } }, { reasoning_effort: "high" }])("%o: no temperature, no forced tool_choice, no prefill", (fields) => {
    const body = upstreamBody({ messages: [user, prefill], tools, tool_choice: "required", temperature: 0.2, ...fields }, target("anthropic/claude-3.7-sonnet"));
    expect(body).not.toHaveProperty("temperature");
    expect(body.tool_choice).toBe("auto");
    expect((body.messages as readonly { readonly role: string }[]).at(-1)?.role).toBe("user");
  });

  it("without reasoning a pre-4.6 model keeps temperature and its prefill", () => {
    const body = upstreamBody({ messages: [user, prefill], temperature: 0.2 }, target("anthropic/claude-3.7-sonnet"));
    expect(body.temperature).toBe(0.2);
    expect((body.messages as readonly { readonly role: string }[]).at(-1)?.role).toBe("assistant");
  });
});

describe("R5-4 OpenRouter anthropic/*: budget reasoning mid tool loop", () => {
  it("without replayed signatures: no reasoning field at all (ours or the client's)", () => {
    const body = upstreamBody({ messages: [user, toolCall, toolResult], reasoning: { max_tokens: 4000 }, freevibe_effort: "high", temperature: 0.2 }, target("anthropic/claude-3.7-sonnet"), allEfforts);
    expect(body).not.toHaveProperty("reasoning");
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(body.temperature).toBe(0.2);
  });

  it("with the signed thinking replayed on the last assistant message: reasoning stays", () => {
    const signed = { ...toolCall, reasoning_details: [{ type: "reasoning.text", text: "plan", signature: "sig-1", format: "anthropic-claude-v1", index: 0 }] };
    const body = upstreamBody({ messages: [user, signed, toolResult], freevibe_effort: "high" }, target("anthropic/claude-3.7-sonnet"), allEfforts);
    expect(body.reasoning).toEqual({ effort: "high" });
  });

  it("an unsigned reasoning_details is not a replay", () => {
    const unsigned = { ...toolCall, reasoning_details: [{ type: "reasoning.text", text: "plan", index: 0 }] };
    const body = upstreamBody({ messages: [user, unsigned, toolResult], freevibe_effort: "high" }, target("anthropic/claude-3.7-sonnet"), allEfforts);
    expect(body).not.toHaveProperty("reasoning");
  });

  it("first request of a turn and adaptive models keep reasoning", () => {
    expect(upstreamBody({ messages: [user], freevibe_effort: "high" }, target("anthropic/claude-3.7-sonnet"), allEfforts).reasoning).toEqual({ effort: "high" });
    expect(upstreamBody({ messages: [user, toolCall, toolResult], freevibe_effort: "high" }, target("anthropic/claude-opus-4.6"), allEfforts).reasoning).toEqual({ effort: "high" });
  });
});
