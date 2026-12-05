import { describe, expect, it } from "vitest";
import { translateRequest, type ChatMessage } from "../src/gateway/responses-request.js";
import { completionFailure, completionToResponse, newResponseMeta } from "../src/gateway/responses-output.js";
import { translateTools } from "../src/gateway/responses-tools.js";

function translated(body: Record<string, unknown>): { chat: Record<string, unknown>; messages: ChatMessage[]; notes: string[] } {
  const result = translateRequest(body);
  if (!result.ok) throw new Error(result.message);
  return { chat: result.value.chat, messages: result.value.chat.messages as ChatMessage[], notes: result.value.notes };
}

const CUSTOM_PATCH = {
  type: "custom",
  name: "apply_patch",
  description: "Apply a patch.",
  format: { type: "grammar", syntax: "lark", definition: 'start: "*** Begin Patch"' },
};

describe("Responses request → chat request", () => {
  it("turns string input and instructions into system + user messages", () => {
    const { chat, messages } = translated({ model: "coder", instructions: "Be brief.", input: "hi", max_output_tokens: 50, temperature: 0.1, top_p: 0.9, stream: true });
    expect(messages).toEqual([
      { role: "system", content: "Be brief." },
      { role: "user", content: "hi" },
    ]);
    expect(chat).toMatchObject({ model: "coder", stream: true, max_tokens: 50, temperature: 0.1, top_p: 0.9 });
    expect(chat).not.toHaveProperty("max_output_tokens");
  });

  it("merges leading developer messages into one system message and keeps parts as text", () => {
    const { messages } = translated({
      input: [
        { type: "message", role: "developer", content: [{ type: "input_text", text: "rule 1" }, { type: "input_text", text: "rule 2" }] },
        { type: "message", role: "system", content: "rule 3" },
        { role: "user", content: [{ type: "input_text", text: "do it" }] },
        { type: "message", role: "developer", content: "late note" },
      ],
    });
    expect(messages).toEqual([
      { role: "system", content: "rule 1\nrule 2\n\nrule 3" },
      { role: "user", content: "do it" },
      { role: "system", content: "late note" },
    ]);
  });

  it("maps a multi-turn conversation with tool calls and their outputs", () => {
    const { messages } = translated({
      input: [
        { type: "message", role: "user", content: "list files" },
        { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "xyz" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Looking." }] },
        { type: "function_call", id: "fc_1", call_id: "call_1", name: "exec_command", arguments: '{"cmd":"ls"}' },
        { type: "function_call", call_id: "call_2", name: "close_agent", namespace: "multi_agent_v1", arguments: '{"target":"a"}' },
        { type: "function_call_output", call_id: "call_1", output: "a.txt" },
        { type: "function_call_output", call_id: "call_2", output: [{ type: "input_text", text: "closed" }, { type: "input_image", image_url: "data:image/png;base64,AA" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] },
      ],
    });
    expect(messages).toEqual([
      { role: "user", content: "list files" },
      {
        role: "assistant",
        content: "Looking.",
        tool_calls: [
          { id: "call_1", type: "function", function: { name: "exec_command", arguments: '{"cmd":"ls"}' } },
          { id: "call_2", type: "function", function: { name: "multi_agent_v1__close_agent", arguments: '{"target":"a"}' } },
        ],
      },
      { role: "tool", tool_call_id: "call_1", content: "a.txt" },
      { role: "tool", tool_call_id: "call_2", content: "closed\n[image omitted]" },
      { role: "assistant", content: "Done." },
    ]);
  });

  it("adds a placeholder for a tool call that never got an output, and keeps orphan outputs as text", () => {
    const { messages } = translated({
      input: [
        { type: "message", role: "user", content: "go" },
        { type: "function_call", call_id: "call_1", name: "exec_command", arguments: "{}" },
        { type: "message", role: "user", content: "stop" },
        { type: "function_call_output", call_id: "call_gone", output: "late" },
      ],
    });
    expect(messages[2]).toEqual({ role: "tool", tool_call_id: "call_1", content: expect.stringContaining("interrupted") });
    expect(messages[4]).toEqual({ role: "user", content: "Output of tool call call_gone:\nlate" });
  });

  it("moves a tool output up to its call when a user message was sent while the tool ran", () => {
    const { messages } = translated({
      input: [
        { role: "user", content: "go" },
        { type: "function_call", call_id: "A", name: "exec_command", arguments: "{}" },
        { type: "function_call", call_id: "B", name: "exec_command", arguments: '{"cmd":"pwd"}' },
        { role: "user", content: "steer: also do X" },
        { type: "function_call_output", call_id: "B", output: "/tmp" },
        { type: "function_call_output", call_id: "A", output: "done" },
        { type: "function_call_output", call_id: "A", output: "again" },
      ],
    });
    expect(messages).toEqual([
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "A", type: "function", function: { name: "exec_command", arguments: "{}" } },
          { id: "B", type: "function", function: { name: "exec_command", arguments: '{"cmd":"pwd"}' } },
        ],
      },
      { role: "tool", tool_call_id: "A", content: "done" },
      { role: "tool", tool_call_id: "B", content: "/tmp" },
      { role: "user", content: "steer: also do X" },
      { role: "user", content: "Output of tool call A:\nagain" },
    ]);
    expect(JSON.stringify(messages)).not.toContain("interrupted");
  });

  it("pairs each output with the latest call when a call_id is reused in a later turn", () => {
    const { messages } = translated({
      input: [
        { role: "user", content: "go" },
        { type: "function_call", call_id: "X", name: "exec_command", arguments: '{"cmd":"ls"}' },
        { type: "function_call_output", call_id: "X", output: "o1" },
        { type: "function_call", call_id: "X", name: "exec_command", arguments: '{"cmd":"pwd"}' },
        { type: "function_call_output", call_id: "X", output: "o2" },
      ],
    });
    expect(messages.map((message) => (message.role === "tool" ? `tool:${message.content}` : message.role))).toEqual(["user", "assistant", "tool:o1", "assistant", "tool:o2"]);
  });

  it("sends images as image_url parts", () => {
    const { messages } = translated({
      input: [{ role: "user", content: [{ type: "input_text", text: "what is this?" }, { type: "input_image", image_url: "https://example.com/a.png", detail: "low" }] }],
    });
    expect(messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this?" },
          { type: "image_url", image_url: { url: "https://example.com/a.png", detail: "low" } },
        ],
      },
    ]);
  });

  it("maps tools: functions, custom (freeform) tools, namespaces; drops the rest with a note", () => {
    const { chat, notes } = translated({
      input: "hi",
      tool_choice: "auto",
      parallel_tool_calls: true,
      tools: [
        { type: "function", name: "exec_command", description: "Run", strict: false, parameters: { type: "object", properties: { cmd: { type: "string" } } } },
        CUSTOM_PATCH,
        { type: "namespace", name: "multi_agent_v1", description: "Agents", tools: [{ type: "function", name: "wait_agent", parameters: { type: "object" } }] },
        { type: "web_search", external_web_access: false },
      ],
    });
    const tools = chat.tools as Array<{ function: { name: string; description?: string; parameters: Record<string, unknown>; strict?: boolean } }>;
    expect(tools.map((tool) => tool.function.name)).toEqual(["exec_command", "apply_patch", "multi_agent_v1__wait_agent"]);
    expect(tools[0]?.function).not.toHaveProperty("strict");
    expect(tools[1]?.function.parameters).toMatchObject({ required: ["input"], properties: { input: { type: "string" } } });
    expect(tools[1]?.function.description).toContain("*** Begin Patch");
    expect(chat).toMatchObject({ tool_choice: "auto", parallel_tool_calls: true });
    expect(notes).toEqual(['dropped tool type "web_search" (chat providers cannot run it)']);
  });

  it("maps a named tool_choice and leaves tool fields out when no tool survives", () => {
    const named = translated({ input: "hi", tools: [CUSTOM_PATCH], tool_choice: { type: "custom", name: "apply_patch" } });
    expect(named.chat.tool_choice).toEqual({ type: "function", function: { name: "apply_patch" } });
    const none = translated({ input: "hi", tools: [{ type: "web_search" }], tool_choice: "required", parallel_tool_calls: true });
    expect(none.chat).not.toHaveProperty("tools");
    expect(none.chat).not.toHaveProperty("tool_choice");
    expect(none.chat).not.toHaveProperty("parallel_tool_calls");
  });

  it("round-trips a custom tool call as a JSON-wrapped function call", () => {
    const { messages } = translated({
      tools: [CUSTOM_PATCH],
      input: [
        { role: "user", content: "patch it" },
        { type: "custom_tool_call", call_id: "call_p", name: "apply_patch", input: "*** Begin Patch\n*** End Patch" },
        { type: "custom_tool_call_output", call_id: "call_p", output: "Success" },
      ],
    });
    expect(messages[1]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_p", type: "function", function: { name: "apply_patch", arguments: JSON.stringify({ input: "*** Begin Patch\n*** End Patch" }) } }],
    });
    expect(messages[2]).toEqual({ role: "tool", tool_call_id: "call_p", content: "Success" });
  });

  it("accepts and ignores stateless-safe fields, but rejects previous_response_id", () => {
    const ok = translateRequest({ input: "hi", store: false, include: ["reasoning.encrypted_content"], reasoning: { summary: "auto" }, text: { verbosity: "low" }, metadata: {}, prompt_cache_key: "k" });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(Object.keys(ok.value.chat).sort()).toEqual(["messages"]);
    const stateful = translateRequest({ input: "hi", previous_response_id: "resp_1" });
    expect(stateful).toMatchObject({ ok: false, code: "previous_response_not_supported" });
    if (!stateful.ok) expect(stateful.message).toContain("previous_response_id");
  });

  it("rejects a body without input and notes unknown item types instead of failing", () => {
    expect(translateRequest({ model: "coder" })).toMatchObject({ ok: false, code: "invalid_request" });
    expect(translateRequest({ input: [] })).toMatchObject({ ok: false, code: "empty_input" });
    const { notes } = translated({ input: [{ type: "compaction_summary", encrypted_content: "x" }, { role: "user", content: "hi" }] });
    expect(notes).toEqual(['ignored input item "compaction_summary"']);
  });
});

describe("chat completion → Response object", () => {
  const keep = (text: string): string => text;
  const { bindings } = translateTools([
    CUSTOM_PATCH,
    { type: "namespace", name: "multi_agent_v1", tools: [{ type: "function", name: "wait_agent" }] },
    { type: "function", name: "exec_command" },
  ]);

  it("maps text, function calls, custom calls, namespaces and usage", () => {
    const response = completionToResponse(
      {
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: "On it.",
              reasoning_content: "thinking…",
              tool_calls: [
                { id: "call_1", type: "function", function: { name: "exec_command", arguments: '{"cmd":"ls"}' } },
                { id: "call_2", type: "function", function: { name: "apply_patch", arguments: '{"input":"*** Begin Patch"}' } },
                { id: "call_3", type: "function", function: { name: "multi_agent_v1__wait_agent", arguments: "{}" } },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      },
      newResponseMeta("coder", 1_700_000_000_000),
      bindings,
      keep,
    );
    expect(response).toMatchObject({ object: "response", status: "completed", model: "coder", created_at: 1_700_000_000 });
    expect(response.usage).toEqual({ input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 });
    const output = response.output as Array<Record<string, unknown>>;
    expect(output[0]).toMatchObject({ type: "message", role: "assistant", content: [{ type: "output_text", text: "On it." }] });
    expect(output[1]).toMatchObject({ type: "function_call", call_id: "call_1", name: "exec_command", arguments: '{"cmd":"ls"}' });
    expect(output[2]).toMatchObject({ type: "custom_tool_call", call_id: "call_2", name: "apply_patch", input: "*** Begin Patch" });
    expect(output[3]).toMatchObject({ type: "function_call", call_id: "call_3", name: "wait_agent", namespace: "multi_agent_v1" });
    expect(String(output[0]?.id)).toMatch(/^msg_/);
    expect(JSON.stringify(response)).not.toContain("thinking");
  });

  it("marks an answer cut at max tokens as incomplete", () => {
    const response = completionToResponse({ choices: [{ message: { content: "partial" }, finish_reason: "length" }] }, newResponseMeta("coder"), bindings, keep);
    expect(response).toMatchObject({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, usage: null });
  });

  it("marks an answer that reports an error as failed, even next to choices (OpenRouter style), with the text redacted", () => {
    const redact = (text: string): string => text.replace("sk-secret-1234", "[redacted]");
    const response = completionToResponse({ choices: [{ message: { content: "partial" }, finish_reason: "error" }], error: { message: "boom sk-secret-1234" } }, newResponseMeta("coder"), bindings, redact);
    expect(response).toMatchObject({ status: "failed", error: { code: "server_error", message: "boom [redacted]" } });
    const bare = completionToResponse({ choices: [{ message: { content: "partial" }, finish_reason: "error" }] }, newResponseMeta("coder"), bindings, keep);
    expect(bare).toMatchObject({ status: "failed" });
  });

  it("tells the router which answers to fall back on: errors and empty answers, not a length cut", () => {
    expect(completionFailure({ choices: [] })).toMatchObject({ kind: "empty" });
    expect(completionFailure({ choices: [{ message: null, finish_reason: "stop" }] })).toMatchObject({ kind: "empty" });
    expect(completionFailure({ choices: [{ message: { content: null, refusal: "I can't help with that." }, finish_reason: "stop" }] })).toMatchObject({ kind: "empty" });
    expect(completionFailure({ choices: [{ message: { content: "", reasoning_content: "hmm" }, finish_reason: "length" }] })).toBeUndefined();
    expect(completionFailure({ choices: [{ message: { content: "" }, finish_reason: "length" }], error: { code: 429, message: "slow down" } })).toMatchObject({ kind: "rate_limited" });
    expect(completionFailure({ choices: [{ message: { content: "hi" }, finish_reason: "stop" }] })).toBeUndefined();
  });

  it("joins text from content given as an array of parts", () => {
    const response = completionToResponse({ choices: [{ message: { content: [{ type: "text", text: "array " }, { type: "text", text: "answer" }] }, finish_reason: "stop" }] }, newResponseMeta("coder"), bindings, keep);
    expect(response.output).toEqual([expect.objectContaining({ type: "message", content: [expect.objectContaining({ text: "array answer" })] })]);
  });
});
