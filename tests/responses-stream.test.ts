import { describe, expect, it } from "vitest";
import { ResponsesStream } from "../src/gateway/responses-stream.js";
import { newResponseMeta } from "../src/gateway/responses-output.js";
import { completionToSse } from "../src/gateway/router.js";
import { translateTools } from "../src/gateway/responses-tools.js";

interface Event {
  type: string;
  sequence_number: number;
  [key: string]: unknown;
}

const { bindings } = translateTools([
  { type: "function", name: "exec_command" },
  { type: "custom", name: "apply_patch", format: { type: "grammar", syntax: "lark", definition: "start: x" } },
]);

const keep = (text: string): string => text;

function chunk(delta: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta, ...extra }] })}\n\n`;
}

function parseEvents(text: string): Event[] {
  return text
    .split("\n\n")
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      const lines = block.split("\n");
      const type = lines.find((line) => line.startsWith("event: "))?.slice(7);
      const data = JSON.parse(lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "{}") as Event;
      expect(data.type).toBe(type);
      return data;
    });
}

function run(input: string, options: { byteByByte?: boolean; error?: string; stream?: ResponsesStream } = {}): Event[] {
  const stream = options.stream ?? new ResponsesStream(newResponseMeta("coder"), bindings, keep);
  const pieces = options.byteByByte ? [...input] : [input];
  const out = pieces.map((piece) => stream.push(piece)).join("") + stream.finish(options.error);
  const events = parseEvents(out);
  expect(events.map((event) => event.sequence_number)).toEqual(events.map((_, index) => index));
  return events;
}

const TEXT_STREAM = `: keep-alive\n\n${chunk({ role: "assistant", content: "" })}${chunk({ reasoning: "hmm" })}${chunk({ content: "Hel" })}${chunk({ content: "lo" })}${chunk({}, { finish_reason: "stop" })}data: {"id":"c","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\ndata: [DONE]\n\n`;

describe("chat SSE → Responses events", () => {
  it("streams text with the full event sequence and usage", () => {
    const events = run(TEXT_STREAM);
    expect(events.map((event) => event.type)).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(events[4]).toMatchObject({ delta: "Hel", output_index: 0, content_index: 0 });
    expect(events[6]).toMatchObject({ text: "Hello" });
    const itemId = (events[2]?.item as { id: string }).id;
    expect(events[4]?.item_id).toBe(itemId);
    expect(events[8]?.item).toMatchObject({ id: itemId, type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello" }] });
    expect(events[9]?.response).toMatchObject({ status: "completed", usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } });
    expect(JSON.stringify(events)).not.toContain("hmm");
  });

  it("gives the same events when the input arrives one character at a time, with CRLF and data: without a space", () => {
    const crlf = TEXT_STREAM.replace(/\n/g, "\r\n").replace(/data: /g, "data:");
    const types = (events: Event[]): string[] => events.map((event) => event.type);
    expect(types(run(crlf, { byteByByte: true }))).toEqual(types(run(TEXT_STREAM)));
  });

  it("streams tool calls with argument deltas after the text item is closed", () => {
    const input =
      chunk({ content: "Running." }) +
      chunk({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "exec_command", arguments: "" } }] }) +
      chunk({ tool_calls: [{ index: 0, function: { arguments: '{"cmd":' } }] }) +
      chunk({ tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] }) +
      chunk({ tool_calls: [{ index: 1, id: "call_2", type: "function", function: { name: "apply_patch", arguments: '{"input":"*** Begin' } }] }) +
      chunk({ tool_calls: [{ index: 1, function: { arguments: ' Patch"}' } }] }) +
      chunk({}, { finish_reason: "tool_calls" }) +
      "data: [DONE]\n\n";
    const events = run(input);
    expect(events.map((event) => event.type)).toEqual([
      "response.created",
      "response.in_progress",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.output_item.added",
      "response.function_call_arguments.delta",
      "response.function_call_arguments.delta",
      "response.output_item.added",
      "response.function_call_arguments.done",
      "response.output_item.done",
      "response.custom_tool_call_input.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(events[8]).toMatchObject({ output_index: 1, item: { type: "function_call", call_id: "call_1", name: "exec_command", status: "in_progress" } });
    expect(events[13]?.item).toMatchObject({ type: "function_call", call_id: "call_1", arguments: '{"cmd":"ls"}', status: "completed" });
    expect(events[15]).toMatchObject({ output_index: 2, item: { type: "custom_tool_call", call_id: "call_2", name: "apply_patch", input: "*** Begin Patch" } });
    const output = (events[16]?.response as { output: Array<{ type: string }> }).output;
    expect(output.map((item) => item.type)).toEqual(["message", "function_call", "custom_tool_call"]);
  });

  it("turns a whole completion re-wrapped as SSE into a correct event stream", () => {
    const sse = completionToSse({
      id: "x",
      choices: [{ index: 0, message: { role: "assistant", content: "hi", tool_calls: [{ id: "call_9", type: "function", function: { name: "exec_command", arguments: "{}" } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    const events = run(sse);
    const done = events.filter((event) => event.type === "response.output_item.done").map((event) => (event.item as { type: string }).type);
    expect(done).toEqual(["message", "function_call"]);
    expect(events.at(-1)).toMatchObject({ type: "response.completed", response: { usage: { total_tokens: 2 } } });
  });

  it("ends with response.failed when the provider breaks off or sends an error mid-stream", () => {
    const broken = run(chunk({ content: "par" }), { error: "alpha/m stopped answering mid-stream" });
    expect(broken.at(-1)).toMatchObject({ type: "response.failed", response: { status: "failed", error: { code: "server_error", message: "alpha/m stopped answering mid-stream" } } });

    const limited = run(`${chunk({ content: "par" })}data: {"error":{"code":429,"message":"slow down"}}\n\n${chunk({ content: "ignored" })}`);
    expect(limited.at(-1)).toMatchObject({ type: "response.failed", response: { error: { code: "rate_limit_exceeded", message: "slow down" } } });
    expect(limited.filter((event) => event.type === "response.failed")).toHaveLength(1);
    expect(JSON.stringify(limited)).not.toContain("ignored");
  });

  it("completes a stream that ends without [DONE], and marks a length cut as incomplete", () => {
    const events = run(chunk({ content: "cut" }, { finish_reason: "length" }));
    expect(events.at(-1)).toMatchObject({ type: "response.completed", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } });
  });

  it("fails a stream that ends with neither finish_reason nor [DONE] (truncated)", () => {
    const stream = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    const events = run(chunk({ content: "half an ans" }), { stream });
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { status: "failed", error: { code: "server_error" } } });
    expect(events.some((event) => event.type === "response.completed")).toBe(false);
    expect(stream.failure).toMatchObject({ kind: "network" });
    // [DONE] alone (no finish_reason) and finish_reason alone (no [DONE]) still complete.
    expect(run(`${chunk({ content: "ok" })}data: [DONE]`).at(-1)).toMatchObject({ type: "response.completed" });
    expect(run(chunk({ content: "ok" }, { finish_reason: "stop" })).at(-1)).toMatchObject({ type: "response.completed", response: { status: "completed" } });
  });

  it("fails on an SSE error event whose data has no error key (Anthropic style)", () => {
    const stream = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    const events = run(`${chunk({ content: "par" })}event: error\ndata: {"type":"overloaded_error","message":"overloaded"}\n\n${chunk({ content: "ignored" })}`, { stream });
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { error: { code: "server_error", message: "overloaded" } } });
    expect(stream.failure).toMatchObject({ kind: "upstream", message: "overloaded" });
    expect(JSON.stringify(events)).not.toContain("ignored");

    const limited = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    run(`${chunk({ content: "par" })}event:error\ndata: {"message":"slow down","code":429}\n\n`, { stream: limited });
    expect(limited.failure).toMatchObject({ kind: "rate_limited", status: 429 });

    const plain = run(`${chunk({ content: "par" })}event: error\ndata: upstream overloaded\n\n`);
    expect(plain.at(-1)).toMatchObject({ type: "response.failed", response: { error: { message: "upstream overloaded" } } });

    // Other event names, and data after the error event's frame ended, are ordinary chunks.
    const named = run(`event: message\n${chunk({ content: "fine" })}event: ping\n\n${chunk({ content: "!" })}data: [DONE]\n\n`);
    expect(named.at(-1)).toMatchObject({ type: "response.completed" });
    expect(named.find((event) => event.type === "response.output_text.done")).toMatchObject({ text: "fine!" });
  });

  it("fails an answer with no text and no tool call, unless it was cut at the length limit", () => {
    const role = chunk({ role: "assistant", content: "" });
    const bare = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    const events = run(`${role}data: [DONE]\n\n`, { stream: bare });
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { status: "failed", output: [], error: { code: "server_error" } } });
    expect(events.some((event) => event.type === "response.completed")).toBe(false);
    expect(bare.failure).toMatchObject({ kind: "empty" });

    const stopped = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    run(`${role}${chunk({ reasoning: "hmm" })}${chunk({}, { finish_reason: "stop" })}data: [DONE]\n\n`, { stream: stopped });
    expect(stopped.failure).toMatchObject({ kind: "empty" });

    const cut = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    const cutEvents = run(`${role}${chunk({ reasoning: "hmm" })}${chunk({}, { finish_reason: "length" })}data: [DONE]\n\n`, { stream: cut });
    expect(cutEvents.at(-1)).toMatchObject({ type: "response.completed", response: { status: "incomplete", output: [] } });
    expect(cut.failure).toBeUndefined();

    // A refusal alone has nothing the translator shows yet, so it counts as empty too.
    const refused = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    run(`${role}${chunk({ refusal: "I can't help with that." })}${chunk({}, { finish_reason: "stop" })}data: [DONE]\n\n`, { stream: refused });
    expect(refused.failure).toMatchObject({ kind: "empty" });
  });

  it("ends an error event's frame at the blank line, even when the frame had no data", () => {
    const events = run(`event: error\n\n${chunk({ content: "fine" })}data: [DONE]\n\n`);
    expect(events.at(-1)).toMatchObject({ type: "response.completed", response: { status: "completed" } });
  });

  it("passes the failure message given to the client through the redactor", () => {
    const stream = new ResponsesStream(newResponseMeta("coder"), bindings, (text) => text.replace("sk-secret-1234", "[redacted]"));
    const events = run(`${chunk({ content: "par" })}data: {"error":{"code":500,"message":"bad key sk-secret-1234"}}\n\n`, { stream });
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { error: { message: "bad key [redacted]" } } });
    expect(JSON.stringify(events)).not.toContain("sk-secret-1234");
  });

  it("fails on OpenRouter's documented mid-stream error (error next to choices, finish_reason error)", () => {
    const stream = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    const orError = {
      id: "cmpl-abc123",
      object: "chat.completion.chunk",
      created: 1,
      model: "m",
      provider: "openai",
      error: { code: "server_error", message: "Provider disconnected unexpectedly" },
      choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }],
    };
    const events = run(`${chunk({ content: "Here is half of the ans" })}data: ${JSON.stringify(orError)}\n\ndata: [DONE]\n\n`, { stream });
    expect(events.at(-1)).toMatchObject({ type: "response.failed", response: { status: "failed", error: { code: "server_error", message: "Provider disconnected unexpectedly" } } });
    expect(events.some((event) => event.type === "response.completed")).toBe(false);
    expect(stream.failure).toMatchObject({ kind: "upstream", message: "Provider disconnected unexpectedly" });

    const bare = run(`${chunk({ content: "half" })}${chunk({}, { finish_reason: "error" })}data: [DONE]\n\n`);
    expect(bare.at(-1)).toMatchObject({ type: "response.failed" });
  });

  it("reports what a failed stream ended with: rate limit, provider error or a break", () => {
    const limited = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    run(`${chunk({ content: "par" })}data: {"error":{"code":429,"message":"slow down"}}\n\n`, { stream: limited });
    expect(limited.failure).toMatchObject({ kind: "rate_limited", status: 429, message: "slow down" });
    const broken = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    run(chunk({ content: "par" }), { stream: broken, error: "alpha/m stopped answering mid-stream" });
    expect(broken.failure).toMatchObject({ kind: "network" });
    const fine = new ResponsesStream(newResponseMeta("coder"), bindings, keep);
    run(TEXT_STREAM, { stream: fine });
    expect(fine.failure).toBeUndefined();
  });

  it("streams text given as an array of content parts", () => {
    const events = run(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: [{ type: "text", text: "array text" }] }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    expect(events.find((event) => event.type === "response.output_text.delta")).toMatchObject({ delta: "array text" });
    expect((events.at(-1)?.response as { output: unknown[] }).output).toEqual([expect.objectContaining({ type: "message", content: [expect.objectContaining({ text: "array text" })] })]);
  });

  const toolChunk = (calls: unknown[]): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: calls } }] })}\n\n`;
  const finalCalls = (events: Event[]): Array<Record<string, unknown>> => (events.at(-1)?.response as { output: Array<Record<string, unknown>> }).output;

  it("keeps two calls apart when they share an index but have different ids", () => {
    const events = run(
      toolChunk([{ index: 0, id: "a", type: "function", function: { name: "exec_command", arguments: '{"cmd":"ls"}' } }]) +
        toolChunk([{ index: 0, id: "b", type: "function", function: { name: "exec_command", arguments: '{"cmd":"pwd"}' } }]) +
        "data: [DONE]\n\n",
    );
    expect(finalCalls(events).map((item) => [item.call_id, item.name, item.arguments])).toEqual([
      ["a", "exec_command", '{"cmd":"ls"}'],
      ["b", "exec_command", '{"cmd":"pwd"}'],
    ]);
    const added = events.filter((event) => event.type === "response.output_item.added").map((event) => event.output_index);
    expect(added).toEqual([0, 1]);
  });

  it("does not double a name the provider repeats in every chunk", () => {
    const events = run(
      toolChunk([{ index: 0, id: "a", function: { name: "exec_command", arguments: '{"cmd":' } }]) +
        toolChunk([{ index: 0, id: "a", function: { name: "exec_command", arguments: '"ls"}' } }]) +
        "data: [DONE]\n\n",
    );
    expect(finalCalls(events)).toEqual([expect.objectContaining({ call_id: "a", name: "exec_command", arguments: '{"cmd":"ls"}' })]);
  });

  it("announces a call whose name is split across chunks only once the name is whole", () => {
    const events = run(
      toolChunk([{ index: 0, id: "c1", function: { name: "apply_", arguments: "" } }]) +
        toolChunk([{ index: 0, function: { name: "patch", arguments: '{"input":"x"}' } }]) +
        "data: [DONE]\n\n",
    );
    const added = events.find((event) => event.type === "response.output_item.added")?.item as Record<string, unknown>;
    const done = events.find((event) => event.type === "response.output_item.done")?.item as Record<string, unknown>;
    expect(added).toMatchObject({ type: "custom_tool_call", name: "apply_patch" });
    expect(String(added.id)).toMatch(/^ctc_/);
    expect(done).toMatchObject({ type: "custom_tool_call", name: "apply_patch", input: "x", id: added.id });
  });

  it("names a call that never got arguments by its final type", () => {
    const events = run(toolChunk([{ index: 0, id: "c1", function: { name: "apply_patch" } }]) + "data: [DONE]\n\n");
    const added = events.find((event) => event.type === "response.output_item.added")?.item as Record<string, unknown>;
    expect(String(added.id)).toMatch(/^ctc_/);
  });
});
