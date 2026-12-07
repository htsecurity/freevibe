/**
 * Premium cost recheck R-1: /compactar (and the automatic summary) sent the whole stored history, unpruned.
 * After one summary per turn, chunked pruning keeps every normal request under the window W while the stored
 * history keeps growing, so a later /compactar sent 1.7x to 2.45x W in one request ($3 to $4.40 at Opus
 * prices), more than a 200k model's context. The summary request now goes through the same planning as a
 * normal request (planRequest with the session's budget), so it never sends more than W. Scripted
 * transport, priced at $15/M input: no network, nothing paid.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSpendMeter, type CallUsage } from "../src/agent/spend.js";
import type { ChatRequest } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
const FILES = 60;
/** An Opus-class cost window at the default $0.50 step cost. */
const WINDOW = 122_324;

const isSummary = (request: ChatRequest): boolean => {
  const last = request.messages.at(-1);
  return typeof last?.content === "string" && last.content.startsWith("Summarize the conversation so far");
};

/** The fixtures report 100 prompt tokens, which would calibrate the estimates down: no usage keeps them raw. */
const withoutUsage = (answer: ScriptAnswer): ScriptAnswer => ({
  ...answer,
  events: answer.events.map((event) => (event.type === "finish" ? { type: "finish", reason: event.reason, text: event.text, toolCalls: event.toolCalls } : event)),
});

/** Tokens a request carries, at 4 characters per token of its messages. */
const tokensOf = (request: ChatRequest): number => Math.round(JSON.stringify(request.messages).length / 4);

describe("R-1: the summary request is planned like any request", () => {
  let project: TempProject;
  beforeEach(async () => {
    const file = (n: number): string => Array.from({ length: 100 + ((n * 137) % 600) }, (_, line) => `${n}-${line} ${"y".repeat(36)}`).join("\n");
    project = await createTempProject(Object.fromEntries(Array.from({ length: FILES }, (_, n) => [`f${n}.txt`, file(n)])));
  });
  afterEach(async () => {
    await project.cleanup();
  });

  /** A 60-step read_file turn, then /compactar; the automatic summary answers `autoSummary`. */
  async function compactAfterLongLoop(autoSummary: string): Promise<{ readonly request: ChatRequest; readonly billed: CallUsage; readonly ok: boolean }> {
    let step = 0;
    let summaries = 0;
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isSummary(request)) {
        summaries += 1;
        return withoutUsage(textAnswer("alpha", summaries === 1 ? autoSummary : "Objective: read files. Work state: done."));
      }
      step += 1;
      if (step > FILES) return withoutUsage(textAnswer("alpha", "done"));
      return withoutUsage(toolAnswer("alpha", [{ name: "read_file", args: { path: `f${step - 1}.txt` }, id: `c${step}` }]));
    });
    let priced: readonly CallUsage[] = [];
    const costOf = (usage: CallUsage): number => {
      priced = [...priced, usage];
      return (usage.promptTokens * 15) / 1_000_000;
    };
    const session = await hostSession(project.root, transport, recordingHost(), { window: () => WINDOW, stepCap: 200, spend: createSpendMeter(), costOf });
    await session.runTurn("read every file", signal());
    const ok = await session.compact(signal());
    const request = transport.requests().at(-1) as ChatRequest;
    return { request, billed: priced.at(-1) as CallUsage, ok };
  }

  it("/compactar after a long loop (the automatic summary succeeded) sends no more than W", async () => {
    const { request, billed, ok } = await compactAfterLongLoop("Objective: read files. Work state: reading.");
    expect(isSummary(request)).toBe(true);
    expect(ok).toBe(true);
    // Before: ~205k tokens sent and 199k billed.
    expect(tokensOf(request)).toBeLessThanOrEqual(WINDOW);
    expect(billed.promptTokens).toBeLessThanOrEqual(WINDOW);
  });

  it("/compactar after a long loop (the automatic summary came back empty) sends no more than W", async () => {
    const { request, billed } = await compactAfterLongLoop("");
    expect(isSummary(request)).toBe(true);
    // Before: ~300k tokens sent and 292k billed.
    expect(tokensOf(request)).toBeLessThanOrEqual(WINDOW);
    expect(billed.promptTokens).toBeLessThanOrEqual(WINDOW);
  });
});

describe("R-1: the summary keeps the user's current request", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("a second turn that drops old groups: /compactar still sends that turn's request", async () => {
    const REQUEST = "SECOND TURN: write the generated modules";
    let step = 0;
    const content = (n: number): string => Array.from({ length: 400 }, (_, line) => `// ${n}-${line} ${"z".repeat(40)}`).join("\n");
    const transport = scriptedTransport([withoutUsage(textAnswer("alpha", "hello"))], (request): ScriptAnswer => {
      if (isSummary(request)) return withoutUsage(textAnswer("alpha", ""));
      step += 1;
      if (step > 45) return withoutUsage(textAnswer("alpha", "done"));
      return withoutUsage(toolAnswer("alpha", [{ name: "write_file", args: { path: `w${step}.ts`, content: content(step) }, id: `c${step}` }]));
    });
    const host = recordingHost({ answer: () => ({ kind: "continue" }), permission: () => ({ kind: "allow" }) });
    const session = await hostSession(project.root, transport, host, { window: () => WINDOW, stepCap: 200, costOf: () => 0, mode: "auto-edit" });
    await session.runTurn("first turn", signal());
    await session.runTurn(REQUEST, signal());
    expect(host.notices().some((notice) => notice.kind === "pruned")).toBe(true);
    await session.compact(signal());
    const summary = transport.requests().at(-1) as ChatRequest;
    expect(isSummary(summary)).toBe(true);
    expect(summary.messages.some((message) => message.role === "user" && message.content === REQUEST)).toBe(true);
    expect(tokensOf(summary)).toBeLessThanOrEqual(WINDOW);
  });
});

describe("R-1: a summary that cannot fit is not sent", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("a last message over L even after hard pruning: /compactar sends nothing and reports failure", async () => {
    const transport = scriptedTransport([withoutUsage(textAnswer("alpha", "ok"))], withoutUsage(textAnswer("alpha", "summary")));
    // W = 8k: L = 6,144 tokens; the user message alone is ~7,500 tokens, so the turn's own request is too big too.
    const session = await hostSession(project.root, transport, recordingHost(), { window: () => 8_192, costOf: () => 0 });
    await session.runTurn("x".repeat(30_000), signal());
    const sentBefore = transport.requests().length;
    expect(await session.compact(signal())).toBe(false);
    expect(transport.requests()).toHaveLength(sentBefore);
  });
});
