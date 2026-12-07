import { describe, expect, it } from "vitest";
import {
  applyChunk,
  completionToChunk,
  EMPTY_ANSWER,
  endAnswer,
  finishEvent,
  parseFrame,
  type AnswerState,
  type StreamChunk,
} from "../src/agent/client/accumulate.js";
import type { ChatEvent } from "../src/agent/types.js";

interface Folded {
  readonly state: AnswerState;
  readonly events: readonly ChatEvent[];
}

function chunkOf(payload: unknown): StreamChunk {
  const frame = parseFrame(JSON.stringify(payload));
  if (frame.kind !== "chunk") throw new Error(`expected a chunk, got ${frame.kind}`);
  return frame.chunk;
}

function fold(payloads: readonly unknown[]): Folded {
  let state = EMPTY_ANSWER;
  const events: ChatEvent[] = [];
  for (const payload of payloads) {
    const out = applyChunk(state, chunkOf(payload));
    state = out.state;
    events.push(...out.events);
  }
  const end = endAnswer(state);
  return { state: end.state, events: [...events, ...end.events, finishEvent(end.state)] };
}

const delta = (value: Record<string, unknown>, finish: string | null = null): unknown => ({
  choices: [{ index: 0, delta: value, finish_reason: finish }],
});

const call = (index: number | undefined, fields: Record<string, unknown>): unknown =>
  delta({ tool_calls: [{ ...(index === undefined ? {} : { index }), ...fields }] });

function finishOf(folded: Folded): Extract<ChatEvent, { type: "finish" }> {
  const last = folded.events.at(-1);
  if (last?.type !== "finish") throw new Error("no finish");
  return last;
}

describe("frame parsing", () => {
  it("reads an in-band error object as an error frame", () => {
    expect(parseFrame('{"error":{"message":"upstream exploded","code":502}}')).toEqual({ kind: "error", message: "upstream exploded" });
    expect(parseFrame('{"error":"plain"}')).toEqual({ kind: "error", message: "plain" });
  });

  it("skips empty data and JSON that is not an object", () => {
    expect(parseFrame("").kind).toBe("skip");
    expect(parseFrame("  \n ").kind).toBe("skip");
    expect(parseFrame("42").kind).toBe("skip");
  });

  it("reads a non-empty payload that is not JSON as an error frame, never as nothing", () => {
    expect(parseFrame("not json").kind).toBe("error");
    expect(parseFrame('{"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"line2').kind).toBe("error");
  });

  it("reads OpenRouter's mid-stream error (error next to choices, finish_reason error) as an error frame", () => {
    const openRouter = { error: { code: "server_error", message: "Provider disconnected unexpectedly" }, choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }] };
    expect(parseFrame(JSON.stringify(openRouter))).toEqual({ kind: "error", message: "Provider disconnected unexpectedly" });
    expect(parseFrame(JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "error" }] })).kind).toBe("error");
    expect(parseFrame(JSON.stringify({ error: null, choices: [{ index: 0, delta: { content: "ok" } }] })).kind).toBe("chunk");
  });

  it("a completion that carries an error is not a completion", () => {
    expect(completionToChunk({ error: { message: "x" }, choices: [{ index: 0, message: { content: "hi" }, finish_reason: "stop" }] })).toBeUndefined();
    expect(completionToChunk({ choices: [{ index: 0, message: { content: "hi" }, finish_reason: "error" }] })).toBeUndefined();
  });

  it("degrades wrongly typed fields instead of failing the chunk", () => {
    const chunk = chunkOf({ choices: [{ delta: { content: 5, reasoning: "r" }, finish_reason: 7 }], usage: { prompt_tokens: "x" } });
    expect(chunk.content).toBeUndefined();
    expect(chunk.reasoning).toBe("r");
    expect(chunk.finishReason).toBeUndefined();
  });
});

describe("answer accumulation", () => {
  it("collects text deltas and emits them as they come", () => {
    const folded = fold([delta({ role: "assistant" }), delta({ content: "Hola, " }), delta({ content: "mundo" }, "stop")]);
    expect(folded.events.filter((event) => event.type === "text")).toEqual([
      { type: "text", text: "Hola, " },
      { type: "text", text: "mundo" },
    ]);
    expect(finishOf(folded)).toMatchObject({ reason: "stop", text: "Hola, mundo", toolCalls: [] });
  });

  it("assembles streamed tool calls by index from partial JSON arguments", () => {
    const folded = fold([
      call(0, { id: "a", type: "function", function: { name: "read_file", arguments: "" } }),
      call(1, { id: "b", type: "function", function: { name: "grep", arguments: '{"pat' } }),
      call(0, { function: { arguments: '{"path": "src/' } }),
      call(1, { function: { arguments: 'tern":"x"}' } }),
      call(0, { function: { arguments: 'ñ.ts"}' } }),
      delta({}, "tool_calls"),
    ]);
    expect(finishOf(folded)).toMatchObject({
      reason: "tool_calls",
      toolCalls: [
        { id: "a", name: "read_file", args: '{"path": "src/ñ.ts"}' },
        { id: "b", name: "grep", args: '{"pattern":"x"}' },
      ],
    });
  });

  it("gives calls with no id a unique non-empty id", () => {
    const folded = fold([call(0, { function: { name: "read_file", arguments: "{}" } }), call(1, { function: { name: "grep", arguments: "{}" } })]);
    const ids = finishOf(folded).toolCalls.map((item) => item.id);
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  it("starts a new call when an index is reused with a different id", () => {
    const folded = fold([
      call(0, { id: "first", function: { name: "read_file", arguments: '{"path":"a"}' } }),
      call(0, { id: "second", function: { name: "read_file", arguments: '{"path":"b"}' } }),
      call(0, { id: "second", function: { arguments: "" } }),
    ]);
    expect(finishOf(folded).toolCalls).toEqual([
      { id: "first", name: "read_file", args: '{"path":"a"}' },
      { id: "second", name: "read_file", args: '{"path":"b"}' },
    ]);
  });

  it("continues the last call when a delta has neither index nor id", () => {
    const folded = fold([call(undefined, { id: "x", function: { name: "grep", arguments: '{"a":' } }), call(undefined, { function: { arguments: "1}" } })]);
    expect(finishOf(folded).toolCalls).toEqual([{ id: "x", name: "grep", args: '{"a":1}' }]);
  });

  it("splits one streamed chunk with two complete calls and no index or id into two calls", () => {
    const both = delta({
      tool_calls: [
        { function: { name: "list_files", arguments: '{"path":"."}' } },
        { function: { name: "read_file", arguments: '{"path":"package.json"}' } },
      ],
    });
    const calls = finishOf(fold([both, delta({}, "tool_calls")])).toolCalls;
    expect(calls.map((item) => [item.name, item.args])).toEqual([
      ["list_files", '{"path":"."}'],
      ["read_file", '{"path":"package.json"}'],
    ]);
    expect(new Set(calls.map((item) => item.id)).size).toBe(2);
  });

  it("splits two calls to the same tool streamed in one chunk with no index or id", () => {
    const both = delta({
      tool_calls: [
        { function: { name: "read_file", arguments: '{"path":"a"}' } },
        { function: { name: "read_file", arguments: '{"path":"b"}' } },
      ],
    });
    expect(finishOf(fold([both, delta({}, "tool_calls")])).toolCalls.map((item) => item.args)).toEqual(['{"path":"a"}', '{"path":"b"}']);
  });

  it("starts a new call when a delta with no index and an empty id names a different tool", () => {
    const folded = fold([
      call(undefined, { id: "", function: { name: "list_files", arguments: '{"path":"."}' } }),
      call(undefined, { id: "", function: { name: "read_file", arguments: '{"path":"package.json"}' } }),
      delta({}, "tool_calls"),
    ]);
    expect(finishOf(folded).toolCalls.map((item) => [item.name, item.args])).toEqual([
      ["list_files", '{"path":"."}'],
      ["read_file", '{"path":"package.json"}'],
    ]);
  });

  it("returns the calls in index order, whatever order they arrived in", () => {
    const folded = fold([
      call(1, { id: "g", function: { name: "grep", arguments: '{"pattern":"a"}' } }),
      call(0, { id: "r", function: { name: "read_file", arguments: '{"path":"a"}' } }),
      delta({}, "tool_calls"),
    ]);
    expect(finishOf(folded).toolCalls.map((item) => item.name)).toEqual(["read_file", "grep"]);
  });

  it("does not repeat a name that every delta resends", () => {
    const folded = fold([call(0, { id: "x", function: { name: "grep", arguments: "{" } }), call(0, { function: { name: "grep", arguments: "}" } })]);
    expect(finishOf(folded).toolCalls[0]?.name).toBe("grep");
  });

  it("stringifies arguments sent as an object and keeps args as raw text otherwise", () => {
    const folded = fold([call(0, { id: "x", function: { name: "grep", arguments: { pattern: "a" } } }), call(1, { id: "y", function: { name: "grep", arguments: "{broken" } })]);
    expect(finishOf(folded).toolCalls.map((item) => item.args)).toEqual(['{"pattern":"a"}', "{broken"]);
  });

  it("keeps usage that arrives in a later chunk with no choices", () => {
    const folded = fold([delta({ content: "x" }, "stop"), { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }]);
    expect(finishOf(folded)).toMatchObject({ reason: "stop", usage: { prompt: 12, completion: 3 } });
  });

  it("normalizes finish reasons", () => {
    const reasons = ["stop", "end_turn", "tool_calls", "function_call", "length", "max_tokens", "content_filter", "STOP", "weird"];
    const mapped = reasons.map((reason) => finishOf(fold([delta({}, reason)])).reason);
    expect(mapped).toEqual(["stop", "stop", "tool_calls", "tool_calls", "length", "length", "content_filter", "stop", "unknown"]);
    expect(finishOf(fold([delta({ content: "x" })])).reason).toBe("unknown");
  });

  it("carries reasoning text for the UI and merges reasoning_details by index", () => {
    const folded = fold([
      delta({ reasoning: "The", reasoning_details: [{ type: "reasoning.text", text: "The", format: "unknown", index: 0 }] }),
      delta({ reasoning_content: " plan", reasoning_details: [{ type: "reasoning.text", text: " plan", format: "unknown", index: 0 }] }),
      delta({ content: "ok" }, "stop"),
    ]);
    expect(folded.events.filter((event) => event.type === "reasoning")).toEqual([
      { type: "reasoning", chars: 3, text: "The" },
      { type: "reasoning", chars: 5, text: " plan" },
    ]);
    const finish = finishOf(folded);
    expect(finish.text).toBe("ok");
    expect(finish.vendor).toEqual({ reasoning_details: [{ type: "reasoning.text", text: "The plan", format: "unknown", index: 0 }] });
  });

  it("moves a leaked <think> block into reasoning and out of the final text", () => {
    const folded = fold([delta({ content: "<thi" }), delta({ content: "nk>hmm</th" }), delta({ content: "ink>Listo." }, "stop")]);
    const texts = folded.events.filter((event) => event.type === "text").map((event) => (event.type === "text" ? event.text : ""));
    expect(texts.join("")).toBe("Listo.");
    expect(finishOf(folded).text).toBe("Listo.");
    expect(folded.events.some((event) => event.type === "reasoning" && event.chars === 3)).toBe(true);
  });

  it("final text always equals the concatenated text events", () => {
    const folded = fold([delta({ content: "a <" }), delta({ content: "b" }), delta({ content: "<thin" })]);
    const texts = folded.events.flatMap((event) => (event.type === "text" ? [event.text] : []));
    expect(texts.join("")).toBe(finishOf(folded).text);
    expect(finishOf(folded).text).toBe("a <b<thin");
  });

  it("does not mutate the state it is given", () => {
    const first = applyChunk(EMPTY_ANSWER, chunkOf(call(0, { id: "a", function: { name: "grep", arguments: "{" } }))).state;
    const snapshot = JSON.stringify(first);
    applyChunk(first, chunkOf(call(0, { function: { arguments: "}" } })));
    expect(JSON.stringify(first)).toBe(snapshot);
    expect(JSON.stringify(EMPTY_ANSWER)).toBe(JSON.stringify(applyChunk(EMPTY_ANSWER, chunkOf(delta({}))).state));
  });
});

describe("non-streaming completion", () => {
  it("turns a chat.completion into one chunk with indexed tool calls", () => {
    const chunk = completionToChunk({
      choices: [
        {
          message: {
            role: "assistant",
            content: "Voy.",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } },
              { id: "c2", type: "function", function: { name: "grep", arguments: '{"pattern":"b"}' } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    });
    expect(chunk).toBeDefined();
    if (!chunk) return;
    const folded = applyChunk(EMPTY_ANSWER, chunk);
    const end = endAnswer(folded.state);
    expect(finishEvent(end.state)).toMatchObject({
      reason: "tool_calls",
      text: "Voy.",
      usage: { prompt: 5, completion: 2 },
      toolCalls: [
        { id: "c1", name: "read_file", args: '{"path":"a"}' },
        { id: "c2", name: "grep", args: '{"pattern":"b"}' },
      ],
    });
  });

  it("returns undefined for a body that is not a completion", () => {
    expect(completionToChunk({ error: { message: "x" } })).toBeUndefined();
    expect(completionToChunk("x")).toBeUndefined();
  });
});

describe("tool-call progress (live write status)", () => {
  type Progress = Extract<ChatEvent, { type: "tool-progress" }>;
  const progress = (folded: Folded): readonly Progress[] => folded.events.filter((event): event is Progress => event.type === "tool-progress");
  const argsDelta = (args: string): unknown => delta({ tool_calls: [{ index: 0, function: { arguments: args } }] });
  const opening = (name: string, args: string): unknown => delta({ tool_calls: [{ index: 0, id: "c1", function: { name, arguments: args } }] });

  it("names the path as soon as its string closes, even when it arrives in pieces", () => {
    const folded = fold([opening("write_file", '{"pa'), argsDelta('th":"src/a'), argsDelta('pp.ts","content":"'), argsDelta("x")]);
    const events = progress(folded);
    expect(events[0]).toEqual({ type: "tool-progress", index: 0, name: "write_file", chars: 4 });
    expect(events.find((event) => event.path !== undefined)).toEqual({ type: "tool-progress", index: 0, name: "write_file", chars: 32, path: "src/app.ts" });
    expect(events.filter((event) => event.chars <= 20).every((event) => event.path === undefined)).toBe(true);
  });

  it("decodes JSON escapes in the path and accepts the coerce aliases (file_path, filename, file)", () => {
    expect(progress(fold([opening("write_file", '{"file_path":"src/\\u00e1rbol \\"x\\".ts","content":""}')])).at(-1)?.path).toBe('src/árbol "x".ts');
    expect(progress(fold([opening("edit_file", '{"filename":"b.ts"}')])).at(-1)?.path).toBe("b.ts");
    expect(progress(fold([opening("write_file", '{ "file" : "c.ts" }')])).at(-1)?.path).toBe("c.ts");
  });

  it("finds a path sent after the content, and never takes \"path\" text inside the content", () => {
    const content = `${'{\\"path\\":\\"wrong.ts\\"} '.repeat(10)}${"y".repeat(3_000)}`;
    const folded = fold([opening("write_file", '{"content":"'), argsDelta(content), argsDelta('","path":"right.ts"}')]);
    const paths = progress(folded).flatMap((event) => (event.path ? [event.path] : []));
    expect(paths).toContain("right.ts");
    expect(paths).not.toContain("wrong.ts");
  });

  it("reports at most one event per 100 characters of arguments, plus one when the path is known", () => {
    const pieces = Array.from({ length: 200 }, () => argsDelta("z"));
    const folded = fold([opening("write_file", '{"path":"a.ts","content":"'), ...pieces]);
    const events = progress(folded);
    expect(events.length).toBeLessThanOrEqual(4);
    expect(events.at(-1)?.chars).toBeGreaterThanOrEqual(200);
    expect(events.every((event) => event.path === "a.ts")).toBe(true);
  });

  it("keeps the finished call unchanged (progress never leaks into the tool call)", () => {
    const folded = fold([opening("write_file", '{"path":"a.ts",'), argsDelta('"content":"hi"}'), delta({}, "tool_calls")]);
    const finish = folded.events.at(-1);
    expect(finish).toMatchObject({ type: "finish", toolCalls: [{ id: "c1", name: "write_file", args: '{"path":"a.ts","content":"hi"}' }] });
  });
});
