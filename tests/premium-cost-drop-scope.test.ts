/**
 * Premium cost round 3 (F4): step 2's cache-friendly steps (R-2) kept up to 36 % less history on free and
 * local requests (Groq, Kilo, Gemini, Ollama), where a broken cache costs nothing. Only a request that may
 * reach a paid model plans with the steps (PlanInput.stepDrops); a free one drops to exactly its target, as
 * before R-2. Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { budgetFor, planRequest } from "../src/agent/context.js";
import type { ChatRequest, HistoryEntry } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
const origin = { provider: "alpha", model: "m" };
/** A Groq-class free window. */
const FREE_WINDOW = 32_768;
/** One write step's size in tokens (~20k chars of arguments). */
const GROUP_TOKENS = 5_100;

const writeStep = (n: number): readonly HistoryEntry[] => [
  { role: "assistant", text: "", toolCalls: [{ id: `c${n}`, name: "write_file", args: JSON.stringify({ path: `w${n}.ts`, content: "z".repeat(20_000) }) }], origin },
  { role: "tool", callId: `c${n}`, name: "write_file", content: `Created w${n}.ts (80 lines).` },
];
const writeHistory = (steps: number): readonly HistoryEntry[] => [{ role: "user", text: "write all the files" }, ...Array.from({ length: steps }, (_, n) => writeStep(n)).flat()];

describe("F4: step 2's steps are for paid requests only", () => {
  const budget = budgetFor(FREE_WINDOW);
  const dropping = (stepDrops: boolean): readonly number[] => Array.from({ length: 30 }, (_, i) => planRequest({ system: "s", history: writeHistory(6 + i), budget, stepDrops }))
    .flatMap((plan) => (plan.kind === "send" && plan.dropped > 0 ? [plan.estimate] : []));

  it("a free request drops to its target: the kept part stays within one group of L", () => {
    const estimates = dropping(false);
    expect(estimates.length).toBeGreaterThan(20);
    for (const estimate of estimates) {
      expect(estimate).toBeLessThanOrEqual(budget.limit);
      expect(estimate).toBeGreaterThan(budget.limit - GROUP_TOKENS);
    }
  });

  it("without the flag planRequest drops to its target (the free default)", () => {
    const history = writeHistory(30);
    expect(planRequest({ system: "s", history, budget })).toEqual(planRequest({ system: "s", history, budget, stepDrops: false }));
  });

  it("a paid request drops in steps: it keeps less right after a move", () => {
    expect(Math.min(...dropping(true))).toBeLessThan(budget.limit - GROUP_TOKENS);
  });
});

const isSummary = (request: ChatRequest): boolean => {
  const last = request.messages.at(-1);
  return typeof last?.content === "string" && last.content.startsWith("Summarize the conversation so far");
};
/** The fixtures report 100 prompt tokens, which would calibrate the estimates down: no usage keeps them raw. */
const withoutUsage = (answer: ScriptAnswer): ScriptAnswer => ({
  ...answer,
  events: answer.events.map((event) => (event.type === "finish" ? { type: "finish", reason: event.reason, text: event.text, toolCalls: event.toolCalls } : event)),
});
const firstCallId = (request: ChatRequest): string | undefined => request.messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []) : []))[0]?.id;

describe("F4: the loop picks the drop mode from the request's price", () => {
  const STEPS = 30;
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  /** How often the first kept call moved over the last 12 requests of a write-heavy loop at the free window. */
  async function moves(costPerCall: number): Promise<number> {
    let step = 0;
    const content = (n: number): string => Array.from({ length: 400 }, (_, line) => `// ${n}-${line} ${"z".repeat(40)}`).join("\n");
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isSummary(request)) return withoutUsage(textAnswer("alpha", ""));
      step += 1;
      if (step > STEPS) return withoutUsage(textAnswer("alpha", "done"));
      return withoutUsage(toolAnswer("alpha", [{ name: "write_file", args: { path: `w${step}.ts`, content: content(step) }, id: `c${step}` }]));
    });
    const host = recordingHost({ answer: () => ({ kind: "continue" }), permission: () => ({ kind: "allow" }) });
    const session = await hostSession(project.root, transport, host, { window: () => FREE_WINDOW, stepCap: 200, costOf: () => costPerCall, mode: "auto-edit" });
    await session.runTurn("write all the files", signal());
    const last = transport.requests().filter((request) => !isSummary(request)).slice(-13, -1);
    return last.slice(1).filter((request, i) => firstCallId(request) !== firstCallId(last[i] as ChatRequest)).length;
  }

  it("a free session drops one group per request (keeps the most history)", async () => {
    expect(await moves(0)).toBeGreaterThanOrEqual(10);
  });

  it("a paid session drops in steps (keeps the cached prefix)", async () => {
    expect(await moves(0.01)).toBeLessThanOrEqual(7);
  });
});
