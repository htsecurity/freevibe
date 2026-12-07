/**
 * Premium cost fix, items 1 and 2: prompt caching on the requests that leave the machine.
 * - Direct Anthropic: a rolling breakpoint on the last message, besides the system prompt and the tools
 *   (at most 4 breakpoints per request).
 * - OpenRouter: top-level `cache_control` for anthropic/* (OpenRouter moves the breakpoint), an explicit
 *   one on the last text part for qwen/*, and `session_id` for sticky routing. No other provider gets them.
 */
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import type { Target } from "../src/gateway/targets.js";
import { upstreamBody } from "../src/gateway/upstream.js";

const EPHEMERAL = { type: "ephemeral" };

/** Every cache_control marker anywhere in a body. */
function breakpoints(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((n: number, item) => n + breakpoints(item), 0);
  if (typeof value !== "object" || value === null) return 0;
  return Object.entries(value).reduce((n, [key, item]) => n + (key === "cache_control" ? 1 : breakpoints(item)), 0);
}

const tool = (name: string) => ({ type: "function", function: { name, description: name, parameters: { type: "object" } } });

describe("direct Anthropic: rolling breakpoint", () => {
  const body = {
    messages: [
      { role: "system", content: "You are freevibe." },
      { role: "user", content: "read it" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "read_file", arguments: "{\"path\":\"a\"}" } }] },
      { role: "tool", tool_call_id: "c1", content: "file text" },
    ],
    tools: [tool("read_file"), tool("write_file")],
  };

  it("marks the last block of the last message, besides system and the last tool", () => {
    const out = toAnthropicBody(body, "claude-sonnet-4-6");
    const messages = out.messages as { content: Record<string, unknown>[] }[];
    expect(messages.at(-1)?.content.at(-1)).toEqual({ type: "tool_result", tool_use_id: "c1", content: "file text", cache_control: EPHEMERAL });
    expect(messages[0]?.content.at(-1)?.cache_control).toBeUndefined();
    expect(breakpoints(out)).toBe(3);
  });

  it("never more than 4 breakpoints, and the input is not changed", () => {
    const frozen = JSON.parse(JSON.stringify(body)) as typeof body;
    const out = toAnthropicBody(body, "claude-sonnet-4-6");
    expect(breakpoints(out)).toBeLessThanOrEqual(4);
    expect(body).toEqual(frozen);
  });

  it("a single user message gets the breakpoint; the whitespace filler block does not", () => {
    expect((toAnthropicBody({ messages: [{ role: "user", content: "hola" }] }, "m").messages as { content: unknown[] }[])[0]?.content)
      .toEqual([{ type: "text", text: "hola", cache_control: EPHEMERAL }]);
    expect(breakpoints(toAnthropicBody({ messages: [{ role: "user", content: "" }] }, "m"))).toBe(0);
  });
});

const bundled = await loadCatalogFrom(bundledCatalogDir());
const provider = (id: string) => {
  const found = bundled.providers.find((p) => p.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
};
const target = (id: string, model: string): Target => ({ provider: provider(id), model, baseUrl: provider(id).baseUrl, apiKey: "k" });

describe("OpenRouter request shaping", () => {
  const messages = [
    { role: "system", content: "sys" },
    { role: "user", content: "hola" },
  ];

  it("anthropic/* gets top-level cache_control and session_id; the internal field never leaves", () => {
    const out = upstreamBody({ model: "x", messages, freevibe_session: "s-1" }, target("openrouter", "anthropic/claude-sonnet-4.6"));
    expect(out.cache_control).toEqual(EPHEMERAL);
    expect(out.session_id).toBe("s-1");
    expect(out).not.toHaveProperty("freevibe_session");
    expect(out.messages).toEqual(messages);
  });

  it("session_id is cut to 256 characters", () => {
    const out = upstreamBody({ model: "x", messages, freevibe_session: "a".repeat(400) }, target("openrouter", "z-ai/glm-4.6"));
    expect(out.session_id).toBe("a".repeat(256));
    expect(out).not.toHaveProperty("cache_control");
  });

  it("a client's own session_id and cache_control are kept", () => {
    const out = upstreamBody({ model: "x", messages, session_id: "mine", cache_control: { type: "ephemeral", ttl: "1h" }, freevibe_session: "s-1" }, target("openrouter", "anthropic/claude-sonnet-4.6"));
    expect(out.session_id).toBe("mine");
    expect(out.cache_control).toEqual({ type: "ephemeral", ttl: "1h" });
  });

  it("anthropic/*: a client body with its own message markers gets no top-level breakpoint (4 slots, or a 1h TTL on the last block)", () => {
    const marked = (ttl?: string) => ({ type: "text", text: "t", cache_control: ttl === undefined ? EPHEMERAL : { type: "ephemeral", ttl } });
    const input = [
      { role: "system", content: [marked()] },
      { role: "user", content: [marked()] },
      { role: "assistant", content: [marked()] },
      { role: "user", content: [marked("1h")] },
    ];
    const out = upstreamBody({ model: "x", messages: input, freevibe_session: "s-1" }, target("openrouter", "anthropic/claude-sonnet-4.6"));
    expect(out).not.toHaveProperty("cache_control");
    expect(out.messages).toEqual(input);
    expect(out.session_id).toBe("s-1");
  });

  it("recheck R-6: anthropic/*: a client marker on a tool definition also skips the top-level breakpoint", () => {
    const tools = [{ type: "function", function: { name: "f", parameters: {} }, cache_control: { type: "ephemeral", ttl: "1h" } }];
    const out = upstreamBody({ model: "x", messages, tools, freevibe_session: "s-1" }, target("openrouter", "anthropic/claude-sonnet-4.6"));
    expect(out).not.toHaveProperty("cache_control");
    expect(out.tools).toEqual(tools);
    expect(out.session_id).toBe("s-1");
  });

  it("recheck R-6: a null cache_control is no marker (on tools, messages or the top level)", () => {
    const tools = [{ type: "function", function: { name: "f", parameters: {} }, cache_control: null }];
    const nullMessages = [{ role: "user", content: [{ type: "text", text: "hola", cache_control: null }] }];
    const anthropic = target("openrouter", "anthropic/claude-sonnet-4.6");
    expect(upstreamBody({ model: "x", messages, tools }, anthropic).cache_control).toEqual(EPHEMERAL);
    expect(upstreamBody({ model: "x", messages: nullMessages }, anthropic).cache_control).toEqual(EPHEMERAL);
    expect(upstreamBody({ model: "x", messages, cache_control: null }, anthropic).cache_control).toEqual(EPHEMERAL);
    // qwen/*: a null marker does not stop the explicit breakpoint either.
    const qwen = upstreamBody({ model: "x", messages: nullMessages }, target("openrouter", "qwen/qwen3-coder"));
    expect(qwen.messages).toEqual([{ role: "user", content: [{ type: "text", text: "hola", cache_control: EPHEMERAL }] }]);
  });

  it("qwen/*: string content of the last text message becomes one part with cache_control", () => {
    const out = upstreamBody({ model: "x", messages, freevibe_session: "s-1" }, target("openrouter", "qwen/qwen3-coder"));
    expect(out).not.toHaveProperty("cache_control");
    expect(out.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: [{ type: "text", text: "hola", cache_control: EPHEMERAL }] },
    ]);
  });

  it("qwen/*: parts content marks its last text part; null and empty content are skipped", () => {
    const input = [
      { role: "user", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }, { type: "image_url", image_url: { url: "data:," } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "" },
    ];
    const frozen = JSON.parse(JSON.stringify(input)) as unknown;
    const out = upstreamBody({ model: "x", messages: input }, target("openrouter", "qwen/qwen3-coder"));
    const sent = out.messages as { content: unknown }[];
    expect(sent[0]?.content).toEqual([{ type: "text", text: "a" }, { type: "text", text: "b", cache_control: EPHEMERAL }, { type: "image_url", image_url: { url: "data:," } }]);
    expect(sent.slice(1)).toEqual(input.slice(1));
    expect(input).toEqual(frozen);
    expect(breakpoints(out)).toBe(1);
  });

  it("qwen/*: a request that already carries a marker is left alone", () => {
    const input = [{ role: "user", content: [{ type: "text", text: "a", cache_control: EPHEMERAL }] }, { role: "user", content: "b" }];
    expect(upstreamBody({ model: "x", messages: input }, target("openrouter", "qwen/qwen3-coder")).messages).toEqual(input);
  });

  it("other providers get none of it, Kilo included", () => {
    for (const [id, model] of [["kilo", "anthropic/claude-sonnet-4.6"], ["groq", "qwen/qwen3-32b"], ["openai", "gpt-5"]] as const) {
      const out = upstreamBody({ model: "x", messages, freevibe_session: "s-1" }, target(id, model));
      expect(out).not.toHaveProperty("session_id");
      expect(out).not.toHaveProperty("cache_control");
      expect(out).not.toHaveProperty("freevibe_session");
      expect(out.messages).toEqual(messages);
    }
  });
});
