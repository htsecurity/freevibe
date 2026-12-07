/**
 * Premium cost review B-3: provider prompt caches reuse the longest unchanged prefix of the previous
 * request. Once the context passes 0.8 L, step 1 turns old tool results into the omitted marker. When the
 * "keep the newest N" boundary moved one result per request, every request rewrote the N kept results
 * (cache writes at 1.25x input) instead of reading them. The boundary now moves in chunks of N/2, so most
 * requests start with the previous request unchanged. Rendered as the direct-Anthropic body (cache markers
 * stripped), like the reviewer's probe. Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepToolResultsFor, OMIT_MIN_CHARS, omitOldToolResults, OMITTED_TOOL_RESULT, pruneChunkFor } from "../src/agent/context.js";
import type { ChatRequest, HistoryEntry } from "../src/agent/types.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
const FILES = 40;
const WINDOW = 128_000;

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "cache_control").map(([key, inner]) => [key, strip(inner)]));
}

/** The rendered blocks in order: system, tools, then every message block. */
function blocks(request: ChatRequest): readonly string[] {
  const body = strip(toAnthropicBody(request as unknown as Record<string, unknown>, "claude-x")) as { system?: unknown; tools?: unknown; messages: { role: string; content: unknown[] }[] };
  return [JSON.stringify(body.system ?? null), JSON.stringify(body.tools ?? null), ...body.messages.flatMap((m) => m.content.map((block) => `${m.role}:${JSON.stringify(block)}`))];
}

const isPrefix = (previous: readonly string[], current: readonly string[]): boolean =>
  previous.length <= current.length && previous.every((block, i) => current[i] === block);

const isSummary = (request: ChatRequest): boolean => {
  const last = request.messages.at(-1);
  return typeof last?.content === "string" && last.content.startsWith("Summarize the conversation so far");
};

/** The fixtures report 100 prompt tokens, which would calibrate the estimates down to half: no usage keeps them raw. */
const withoutUsage = (answer: ScriptAnswer): ScriptAnswer => ({
  ...answer,
  events: answer.events.map((event) => (event.type === "finish" ? { type: "finish", reason: event.reason, text: event.text, toolCalls: event.toolCalls } : event)),
});

const pruned = (request: ChatRequest): boolean => request.messages.some((message) => message.role === "tool" && message.content === OMITTED_TOOL_RESULT);

describe("B-3: pruning keeps the cached prefix", () => {
  let project: TempProject;
  beforeEach(async () => {
    const file = (n: number): string => Array.from({ length: 400 }, (_, line) => `${n}-${line} ${"y".repeat(36)}`).join("\n");
    project = await createTempProject(Object.fromEntries(Array.from({ length: FILES }, (_, n) => [`f${n}.txt`, file(n)])));
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("a long read_file loop past 0.8 L: the previous request is a prefix of the next on most pruned steps", async () => {
    let step = 0;
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isSummary(request)) return textAnswer("alpha", "");
      step += 1;
      if (step > FILES) return textAnswer("alpha", "done");
      return withoutUsage(toolAnswer("alpha", [{ name: "read_file", args: { path: `f${step - 1}.txt` }, id: `c${step}` }]));
    });
    const session = await hostSession(project.root, transport, recordingHost(), { window: () => WINDOW, stepCap: 100, costOf: () => 0 });
    await session.runTurn("read every file, one by one", signal());
    const requests = transport.requests().filter((request) => !isSummary(request));
    const pairs = requests.slice(1).map((request, i) => ({ request, previous: requests[i] as ChatRequest }));
    const prunedPairs = pairs.filter(({ previous }) => pruned(previous));
    const breaks = prunedPairs.filter(({ previous, request }) => !isPrefix(blocks(previous), blocks(request))).length;
    const chunk = pruneChunkFor(keepToolResultsFor(WINDOW));
    expect(chunk).toBe(6);
    expect(prunedPairs.length).toBeGreaterThan(2 * chunk);
    // The boundary moves once per chunk of new results, not on every request.
    expect(breaks).toBeLessThanOrEqual(Math.ceil(prunedPairs.length / chunk) + 1);
  });
});

describe("omitOldToolResults in chunks", () => {
  const history = (results: number): readonly HistoryEntry[] => Array.from({ length: results }, (_, n): readonly HistoryEntry[] => [
    { role: "assistant", text: "", toolCalls: [{ id: `c${n}`, name: "read_file", args: "{}" }], origin: { provider: "alpha", model: "m" } },
    { role: "tool", callId: `c${n}`, name: "read_file", content: `result ${n} ${"r".repeat(OMIT_MIN_CHARS)}` },
  ]).flat();

  it("omits a multiple of the chunk, keeping between keep - chunk + 1 and keep results", () => {
    const omitted = (results: number): number => omitOldToolResults(history(results), 12, 6).omitted;
    expect(omitted(12)).toBe(0);
    expect(omitted(13)).toBe(6);
    expect(omitted(18)).toBe(6);
    expect(omitted(19)).toBe(12);
    expect(omitted(24)).toBe(12);
  });

  it("chunk 1 (the default, and hard pruning) keeps exactly `keep`", () => {
    expect(omitOldToolResults(history(13), 12).omitted).toBe(1);
    expect(omitOldToolResults(history(19), 12).omitted).toBe(7);
  });

  it("the chunk is half the kept results, at least 1", () => {
    expect(pruneChunkFor(12)).toBe(6);
    expect(pruneChunkFor(3)).toBe(1);
    expect(pruneChunkFor(1)).toBe(1);
  });
});
