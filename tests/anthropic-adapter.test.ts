import { describe, expect, it } from "vitest";
import { adaptAnthropicResponse, anthropicHeaders, anthropicMessagesUrl, toAnthropicBody } from "../src/gateway/anthropic.js";
import type { Target } from "../src/gateway/targets.js";
import type { Provider } from "../src/catalog/schema.js";

const mockProvider: Provider = {
  id: "anthropic",
  name: "Anthropic (Claude)",
  kind: "cloud",
  protocol: "anthropic",
  tier: "paid",
  billing: "possible",
  baseUrl: "https://api.anthropic.com/v1",
  keyEnv: "ANTHROPIC_API_KEY",
  keyOptional: false,
  extraEnv: [],
  urls: {
    signup: "https://console.anthropic.com",
    keys: "https://console.anthropic.com/settings/keys",
    docs: "https://docs.anthropic.com/en/api/messages",
  },
  modelsPath: "/models",
  freeFilter: "all",
  rateLimitScope: "provider",
  headers: {},
  dropParams: [],
  models: [],
  quotas: [],
  liveUsage: {},
  summary: { en: "Anthropic", es: "Anthropic" },
  limits: { en: "Paid", es: "Pago" },
  requiresCard: "yes",
  requiresPhone: "no",
  privacy: { trainsOnFreeTier: "no", note: { en: "No training", es: "No entrena" } },
  rank: 10,
  sources: ["https://docs.anthropic.com"],
  verifiedAt: "2026-12-06",
  confidence: "high",
};

const target: Target = {
  provider: mockProvider,
  model: "claude-haiku-4-5",
  baseUrl: "https://api.anthropic.com/v1",
  apiKey: "sk-ant-test-1234",
};

describe("native Anthropic adapter", () => {
  it("builds /messages URL and Anthropic headers", () => {
    expect(anthropicMessagesUrl("https://api.anthropic.com/v1/")).toBe("https://api.anthropic.com/v1/messages");
    expect(anthropicHeaders(target, true)).toMatchObject({
      "x-api-key": "sk-ant-test-1234",
      "anthropic-version": "2023-06-01",
      accept: "text/event-stream",
    });
  });

  it("translates OpenAI messages and tool calls into Anthropic format", () => {
    const body = toAnthropicBody({
      stream: true,
      messages: [
        { role: "system", content: "Be concise." },
        { role: "user", content: "Check package.json" },
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"package.json"}' } }],
        },
        { role: "tool", tool_call_id: "c1", content: '{"name":"demo"}' },
      ],
      tools: [{ type: "function", function: { name: "read_file", description: "Read", parameters: { type: "object" } } }],
    }, "claude-haiku-4-5");

    expect(body.system).toEqual([{ type: "text", text: "Be concise.", cache_control: { type: "ephemeral" } }]);
    expect(body.model).toBe("claude-haiku-4-5");
    expect(body.stream).toBe(true);
    expect(body.tools).toEqual([{ name: "read_file", description: "Read", input_schema: { type: "object" }, cache_control: { type: "ephemeral" } }]);
    expect(body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Check package.json" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "read_file", input: { path: "package.json" } }] },
      // The rolling cache breakpoint (premium cost fix item 2) sits on the last block of the last message.
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: '{"name":"demo"}', cache_control: { type: "ephemeral" } }] },
    ]);
  });

  it("adapts a non-streaming Anthropic response into OpenAI chat.completion JSON", async () => {
    const raw = new Response(JSON.stringify({
      id: "msg_1",
      model: "claude-haiku-4-5",
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "Let me read it." },
        { type: "tool_use", id: "tu_1", name: "read_file", input: { path: "README.md" } },
      ],
      usage: { input_tokens: 120, output_tokens: 45 },
    }), { status: 200, headers: { "content-type": "application/json" } });

    const adapted = await adaptAnthropicResponse(raw, "claude-haiku-4-5", false);
    const json = await adapted.json() as Record<string, unknown>;
    expect(json.object).toBe("chat.completion");
    const choice = (json.choices as Array<Record<string, unknown>>)[0];
    expect(choice?.finish_reason).toBe("tool_calls");
    const msg = choice?.message as Record<string, unknown>;
    expect(msg.content).toBe("Let me read it.");
    expect(msg.tool_calls).toEqual([
      { id: "tu_1", type: "function", function: { name: "read_file", arguments: '{"path":"README.md"}' } },
    ]);
  });

  it("adapts streaming Anthropic SSE into OpenAI SSE chunks", async () => {
    const events = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_s","model":"claude-haiku-4-5","usage":{"input_tokens":10}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hola"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_9","name":"list_files"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\".\\"}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":15}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ].join("");

    const raw = new Response(events, { status: 200, headers: { "content-type": "text/event-stream" } });
    const adapted = await adaptAnthropicResponse(raw, "claude-haiku-4-5", true);
    const body = await adapted.text();
    expect(body).toContain('"content":"Hola"');
    expect(body).toContain('"name":"list_files"');
    expect(body).toContain('"finish_reason":"tool_calls"');
    expect(body).toContain("data: [DONE]");
  });
});
