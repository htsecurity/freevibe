import { describe, expect, it } from "vitest";
import { applyChunk, EMPTY_ANSWER, endAnswer, finishEvent, parseFrame } from "../src/agent/client/accumulate.js";
import type { ToolCall } from "../src/agent/types.js";

/**
 * Tool-call deltas with neither index nor id, one per streamed chunk. A delta continues the last
 * call while that call has no arguments yet (its name may still be arriving in pieces); once the
 * arguments have started, a delta naming a different tool starts a new call.
 */

function callsOf(toolCallDeltas: readonly Record<string, unknown>[]): readonly ToolCall[] {
  const state = toolCallDeltas.reduce((current, toolCall) => {
    const frame = parseFrame(JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [toolCall] } }] }));
    if (frame.kind !== "chunk") throw new Error(`expected a chunk, got ${frame.kind}`);
    return applyChunk(current, frame.chunk).state;
  }, EMPTY_ANSWER);
  return finishEvent(endAnswer(state).state).toolCalls;
}

const named = (name: string): Record<string, unknown> => ({ function: { name } });
const args = (text: string): Record<string, unknown> => ({ function: { arguments: text } });
const both = (name: string, text: string): Record<string, unknown> => ({ function: { name, arguments: text } });

describe("tool-call names streamed in pieces with neither index nor id", () => {
  it("joins name pieces into one call (probe Q8)", () => {
    const calls = callsOf([named("read_"), named("file"), args('{"path":'), args('"a"}')]);
    expect(calls.map((call) => [call.name, call.args])).toEqual([["read_file", '{"path":"a"}']]);
  });

  it("joins a name piece that arrives with empty arguments", () => {
    const calls = callsOf([both("read_", ""), both("file", '{"path":"a"}')]);
    expect(calls.map((call) => [call.name, call.args])).toEqual([["read_file", '{"path":"a"}']]);
  });

  it("splits two calls to different tools once the first one's arguments have started", () => {
    const calls = callsOf([both("list_files", '{"path":"."}'), both("read_file", '{"path":"package.json"}')]);
    expect(calls.map((call) => [call.name, call.args])).toEqual([
      ["list_files", '{"path":"."}'],
      ["read_file", '{"path":"package.json"}'],
    ]);
    expect(new Set(calls.map((call) => call.id)).size).toBe(2);
  });

  it("splits after a call whose name came in pieces and whose arguments started", () => {
    const calls = callsOf([named("read_"), named("file"), args('{"path":"a"}'), named("grep"), args('{"pattern":"x"}')]);
    expect(calls.map((call) => [call.name, call.args])).toEqual([
      ["read_file", '{"path":"a"}'],
      ["grep", '{"pattern":"x"}'],
    ]);
  });

  it("gives a call whose arguments came before any name the name that follows", () => {
    const calls = callsOf([args('{"pattern":"x"}'), named("grep")]);
    expect(calls.map((call) => [call.name, call.args])).toEqual([["grep", '{"pattern":"x"}']]);
  });

  it("keeps one call when every delta resends the same name", () => {
    const calls = callsOf([both("grep", '{"pattern":'), both("grep", '"x"}')]);
    expect(calls.map((call) => [call.name, call.args])).toEqual([["grep", '{"pattern":"x"}']]);
  });
});
