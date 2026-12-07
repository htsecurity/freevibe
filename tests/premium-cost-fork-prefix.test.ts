/**
 * Premium cost recheck R4-1: the no-tools requests (the automatic summary at 0.7 L, /compactar, the step-cap
 * and stuck wrap-ups) left out the tools block. Anthropic caches the prompt as a prefix in the order tools ->
 * system -> messages, so such a request read nothing from the cache and wrote the whole prompt at 1.25x input
 * (the summary was the most expensive request of a write-heavy Opus session). Every fork now sends the parent's
 * system, tools and (absent) tool_choice unchanged and appends its instruction as the last user message. A fork
 * the model answers with a tool call anyway runs no tool: its text is taken, else it is asked once more with a
 * firmer note, else it falls back to the old request without tools. Rendered as the direct-Anthropic body
 * (cache markers stripped), like the reviewer's probe. Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SUMMARY_INSTRUCTION } from "../src/agent/context.js";
import { FORK_NO_TOOLS_NOTE, REPEAT_WRAP_UP_NOTE, SKIPPED_RESULT, WRAP_UP_NOTE } from "../src/agent/guards.js";
import { SPANISH_REPLY_REMINDER } from "../src/agent/reply-language.js";
import type { ChatRequest } from "../src/agent/types.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
/** An Opus-class cost window at the default $0.50 step cost. */
const WINDOW = 122_324;

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "cache_control").map(([key, inner]) => [key, strip(inner)]));
}

/** The rendered blocks in Anthropic's cache order: tools, system, then every message block (markers stripped). */
function blocks(request: ChatRequest): readonly string[] {
  const body = strip(toAnthropicBody(request as unknown as Record<string, unknown>, "claude-opus-4-5")) as { system?: unknown; tools?: unknown; messages: { role: string; content: unknown[] }[] };
  return [JSON.stringify(body.tools ?? null), JSON.stringify(body.system ?? null), ...body.messages.flatMap((m) => m.content.map((block) => `${m.role}:${JSON.stringify(block)}`))];
}

const isPrefix = (previous: readonly string[], current: readonly string[]): boolean =>
  previous.length <= current.length && previous.every((block, i) => current[i] === block);

/** The characters of `current` the cache reads after `previous` (the longest common run of whole blocks from the start). */
function cachedChars(previous: readonly string[], current: readonly string[]): number {
  const mismatch = current.findIndex((block, i) => previous[i] !== block);
  const shared = mismatch === -1 ? current.length : mismatch;
  return current.slice(0, shared).reduce((sum, block) => sum + block.length, 0);
}
const totalChars = (rendered: readonly string[]): number => rendered.reduce((sum, block) => sum + block.length, 0);

const lastUserText = (request: ChatRequest): string => {
  const last = request.messages.at(-1);
  return last?.role === "user" && typeof last.content === "string" ? last.content : "";
};
const isSummary = (request: ChatRequest): boolean => request.messages.some((message) => message.role === "user" && message.content === SUMMARY_INSTRUCTION);
const isWrapUp = (request: ChatRequest): boolean => request.messages.some((message) => message.role === "user" && (message.content === WRAP_UP_NOTE || message.content === REPEAT_WRAP_UP_NOTE));
const hasTools = (request: ChatRequest): boolean => (request.tools?.length ?? 0) > 0;

/** The fixtures report 100 prompt tokens, which would calibrate the estimates down: no usage keeps them raw. */
const withoutUsage = (answer: ScriptAnswer): ScriptAnswer => ({
  ...answer,
  events: answer.events.map((event) => (event.type === "finish" ? { type: "finish", reason: event.reason, text: event.text, toolCalls: event.toolCalls } : event)),
});

const content = (n: number): string => Array.from({ length: 400 }, (_, line) => `// ${n}-${line} ${"z".repeat(40)}`).join("\n");

/** Opus at the repo's table price: input $15, cache reads $1.50, cache writes $18.75 per million. */
const PRICE = { read: 1.5, write: 18.75 };
const modelledInputUsd = (cached: number, total: number): number => ((cached / 4) * PRICE.read + ((total - cached) / 4) * PRICE.write) / 1_000_000;

describe("R4-1: the summary and wrap-up forks keep the cached prefix", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  async function writeLoop(turnText: string, summary: (request: ChatRequest, index: number) => ScriptAnswer): Promise<{ readonly requests: readonly ChatRequest[]; readonly notices: () => readonly { readonly kind: string }[] }> {
    let step = 0;
    let summaries = 0;
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isSummary(request)) {
        summaries += 1;
        return withoutUsage(summary(request, summaries));
      }
      step += 1;
      if (step > 30) return withoutUsage(textAnswer("alpha", "listo"));
      return withoutUsage(toolAnswer("alpha", [{ name: "write_file", args: { path: `w${step}.ts`, content: content(step) }, id: `c${step}` }]));
    });
    const host = recordingHost({ answer: () => ({ kind: "continue" }), permission: () => ({ kind: "allow" }) });
    const session = await hostSession(project.root, transport, host, { window: () => WINDOW, stepCap: 200, costOf: () => 0.01, mode: "auto-edit" });
    await session.runTurn(turnText, signal());
    return { requests: transport.requests(), notices: host.notices };
  }

  it("the automatic summary extends the last loop request byte for byte (tools, system, history) and bills mostly cache reads", async () => {
    const { requests } = await writeLoop("write all the files, one by one", () => textAnswer("alpha", "Objective: write files. Work state: in progress."));
    const at = requests.findIndex(isSummary);
    expect(at).toBeGreaterThan(0);
    const summary = requests[at] as ChatRequest;
    const previous = requests[at - 1] as ChatRequest;
    expect(hasTools(summary)).toBe(true);
    expect(summary.tools).toEqual(previous.tools);
    expect(summary.messages[0]).toEqual(previous.messages[0]);
    expect(summary).not.toHaveProperty("tool_choice");
    expect(lastUserText(summary)).toBe(SUMMARY_INSTRUCTION);
    expect(isPrefix(blocks(previous), blocks(summary))).toBe(true);
    // Modelled bill: the summary reads the previous request from the cache and writes only its tail.
    const rendered = blocks(summary);
    const cached = cachedChars(blocks(previous), rendered);
    expect(cached / totalChars(rendered)).toBeGreaterThan(0.9);
    expect(modelledInputUsd(cached, totalChars(rendered))).toBeLessThan(0.25 * modelledInputUsd(0, totalChars(rendered)));
  });

  it("a Spanish turn: the summary carries the same reply reminder as the loop, so the prefix still matches", async () => {
    const { requests } = await writeLoop("escribe todos los archivos, uno a uno, por favor", () => textAnswer("alpha", "Objetivo: escribir archivos."));
    const at = requests.findIndex(isSummary);
    expect(at).toBeGreaterThan(0);
    const previous = requests[at - 1] as ChatRequest;
    expect(previous.messages.some((message) => typeof message.content === "string" && message.content.includes(SPANISH_REPLY_REMINDER))).toBe(true);
    expect(isPrefix(blocks(previous), blocks(requests[at] as ChatRequest))).toBe(true);
  });

  it("a summary answered with a tool call only is asked once more, same prefix, with a firmer note; its text then counts", async () => {
    const { requests, notices } = await writeLoop("write all the files, one by one", (_request, index) => (index === 1
      ? toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: "s1" }])
      : textAnswer("alpha", "Objective: write files.")));
    const summaries = requests.filter(isSummary);
    expect(summaries).toHaveLength(2);
    const [first, second] = summaries as [ChatRequest, ChatRequest];
    expect(hasTools(second)).toBe(true);
    expect(lastUserText(second)).toBe(FORK_NO_TOOLS_NOTE);
    expect(isPrefix(blocks(first), blocks(second))).toBe(true);
    expect(notices().filter((notice) => notice.kind === "fork-tool-call")).toHaveLength(1);
    // The summary replaced the history: the next loop request starts with it.
    const after = requests[requests.indexOf(second) + 1] as ChatRequest;
    expect(String(after.messages[1]?.content)).toContain("Objective: write files.");
  });

  it("a summary with text and a tool call is not taken (the text would replace the history): asked once more", async () => {
    const { requests } = await writeLoop("write all the files, one by one", (_request, index) => (index === 1
      ? toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: "s1" }], { text: "Let me check a.txt first." })
      : textAnswer("alpha", "Objective: write files.")));
    const summaries = requests.filter(isSummary);
    expect(summaries).toHaveLength(2);
    const after = requests[requests.indexOf(summaries[1] as ChatRequest) + 1] as ChatRequest;
    expect(String(after.messages[1]?.content)).toContain("Objective: write files.");
    expect(JSON.stringify(after.messages)).not.toContain("Let me check a.txt first.");
  });

  it("a summary answered with tool calls twice falls back to the request without tools", async () => {
    const { requests } = await writeLoop("write all the files, one by one", (_request, index) => (index < 3
      ? toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: `s${index}` }])
      : textAnswer("alpha", "Objective: write files.")));
    const summaries = requests.filter(isSummary);
    expect(summaries.map(hasTools)).toEqual([true, true, false]);
  });

  it("/compactar after a turn extends that turn's last request", async () => {
    let step = 0;
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isSummary(request)) return withoutUsage(textAnswer("alpha", "Objective: write files."));
      step += 1;
      if (step > 8) return withoutUsage(textAnswer("alpha", "listo"));
      return withoutUsage(toolAnswer("alpha", [{ name: "write_file", args: { path: `w${step}.ts`, content: content(step) }, id: `c${step}` }]));
    });
    const host = recordingHost({ permission: () => ({ kind: "allow" }) });
    const session = await hostSession(project.root, transport, host, { window: () => WINDOW, stepCap: 200, costOf: () => 0.01, mode: "auto-edit" });
    await session.runTurn("escribe los archivos, uno a uno, por favor", signal());
    expect(await session.compact(signal())).toBe(true);
    const requests = transport.requests();
    const summary = requests.at(-1) as ChatRequest;
    expect(isSummary(summary)).toBe(true);
    expect(hasTools(summary)).toBe(true);
    expect(isPrefix(blocks(requests.at(-2) as ChatRequest), blocks(summary))).toBe(true);
  });
});

describe("R4-1: the step-cap wrap-up", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  async function capped(wrapUp: (request: ChatRequest, index: number) => ScriptAnswer, overrides: { readonly stepCapHard?: boolean } = {}): Promise<{ readonly requests: readonly ChatRequest[]; readonly host: ReturnType<typeof recordingHost>; readonly result: Awaited<ReturnType<Awaited<ReturnType<typeof hostSession>>["runTurn"]>> }> {
    let wrapUps = 0;
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isWrapUp(request)) {
        wrapUps += 1;
        return wrapUp(request, wrapUps);
      }
      return toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: `r${transport.requests().length}` }]);
    });
    const host = recordingHost({ permission: () => ({ kind: "allow" }) });
    const session = await hostSession(project.root, transport, host, { stepCap: 3, costOf: () => 0.01, ...overrides });
    const result = await session.runTurn("read a.txt again and again", signal());
    return { requests: transport.requests(), host, result };
  }

  it("the wrap-up sends the loop's tools and extends its last request", async () => {
    const { requests, result } = await capped(() => textAnswer("alpha", "Done: read a.txt. Next: continue."));
    expect(requests).toHaveLength(3);
    const [, second, wrap] = requests as [ChatRequest, ChatRequest, ChatRequest];
    expect(hasTools(wrap)).toBe(true);
    expect(wrap.tools).toEqual(second.tools);
    expect(lastUserText(wrap)).toBe(WRAP_UP_NOTE);
    expect(isPrefix(blocks(second), blocks(wrap))).toBe(true);
    expect(result.stoppedBy).toBe("step-cap");
  });

  it("a wrap-up with text and a tool call: the text is kept, the call never runs, nothing more is sent", async () => {
    const { requests, host } = await capped(() => toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: "w1" }], { text: "Done: read a.txt." }));
    expect(requests).toHaveLength(3);
    const ran = host.events().filter((event) => event.type === "tool-end");
    expect(ran).toHaveLength(2);
    expect(host.notices().filter((notice) => notice.kind === "fork-tool-call")).toHaveLength(1);
  });

  it("a wrap-up with only a tool call is asked once more with the firmer note, tools and prefix unchanged", async () => {
    const { requests, host } = await capped((_request, index) => (index === 1
      ? toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: "w1" }])
      : textAnswer("alpha", "Done: read a.txt.")));
    expect(requests).toHaveLength(4);
    const [, , first, second] = requests as [ChatRequest, ChatRequest, ChatRequest, ChatRequest];
    expect(hasTools(second)).toBe(true);
    expect(lastUserText(second)).toBe(FORK_NO_TOOLS_NOTE);
    expect(isPrefix(blocks(first), blocks(second))).toBe(true);
    expect(host.events().filter((event) => event.type === "tool-end")).toHaveLength(2);
  });

  it("tool calls twice: the third request is the old one without tools", async () => {
    const { requests } = await capped((_request, index) => (index < 3
      ? toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: `w${index}` }])
      : textAnswer("alpha", "Done.")));
    expect(requests).toHaveLength(5);
    expect(requests.slice(2).map(hasTools)).toEqual([true, true, false]);
  });

  it("a hard cap (--max-requests) sends no extra request: the call is answered as not run, as before", async () => {
    const { requests, host } = await capped(() => toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: "w1" }]), { stepCapHard: true });
    expect(requests).toHaveLength(3);
    const ends = host.events().flatMap((event) => (event.type === "tool-end" ? [event.result.content] : []));
    expect(ends).toHaveLength(3);
    expect(ends.at(-1)).toBe(SKIPPED_RESULT);
  });
});
