/**
 * Premium cost recheck R-2: planRequest re-plans the whole stored history before every request, so once
 * step 2 (dropping whole groups) fired it dropped one more group on every request and the prompt's start
 * changed every time (no cache read, ~$2 a request at Opus prices). Step 2 now drops in steps of
 * DROP_STEP_SHARE x target: the first kept group stays the same while the history grows by less than a step,
 * and the kept part runs from about 0.65 of the target up to the target. Paid requests only (round 3 F4:
 * PlanInput.stepDrops; the loop's session here is paid). Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { budgetFor, DROP_STEP_SHARE, dropFitLevel, OMITTED_TOOL_RESULT, planRequest } from "../src/agent/context.js";
import type { ChatRequest, HistoryEntry } from "../src/agent/types.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
/** An Opus-class cost window at the default $0.50 step cost. */
const WINDOW = 122_324;
const origin = { provider: "alpha", model: "m" };

/** A write_file step: the content is in the call's arguments, which step 1 never omits. */
const writeStep = (n: number): readonly HistoryEntry[] => [
  { role: "assistant", text: "", toolCalls: [{ id: `c${n}`, name: "write_file", args: JSON.stringify({ path: `w${n}.ts`, content: "z".repeat(20_000) }) }], origin },
  { role: "tool", callId: `c${n}`, name: "write_file", content: `Wrote w${n}.ts` },
];
const writeHistory = (steps: number): readonly HistoryEntry[] => [{ role: "user", text: "write all the files" }, ...Array.from({ length: steps }, (_, n) => writeStep(n)).flat()];

/** The entries a plan dropped, as the index of the first original step it still sends. */
function firstKeptStep(history: readonly HistoryEntry[]): number {
  const kept = history.find((entry) => entry.role === "assistant" && entry.toolCalls.length > 0);
  return kept?.role === "assistant" ? Number(kept.toolCalls[0]?.id.slice(1)) : -1;
}

describe("R-2: step 2 drops with hysteresis", () => {
  const budget = budgetFor(WINDOW);
  const plans = Array.from({ length: 40 }, (_, i) => planRequest({ system: "s", history: writeHistory(20 + i), budget, stepDrops: true }));
  const sent = plans.flatMap((plan) => (plan.kind === "send" && plan.dropped > 0 ? [plan] : []));

  it("the fit level is the target minus whole steps, constant while the estimate grows by less than one step", () => {
    const target = 100_000;
    const step = Math.floor(DROP_STEP_SHARE * target);
    expect(dropFitLevel(target + 1, target)).toBe(target + 1 - step);
    expect(dropFitLevel(target + step, target)).toBe(target);
    expect(dropFitLevel(target + step + 1, target)).toBe(target + 1 - step);
    // The amount to drop is the same whole number of steps across the band.
    expect((target + 10) - dropFitLevel(target + 10, target)).toBe(step);
    expect((target + step) - dropFitLevel(target + step, target)).toBe(step);
  });

  it("a write-heavy history: the first kept group moves once every several requests, not on every one", () => {
    expect(sent.length).toBeGreaterThan(20);
    const firsts = sent.map((plan) => firstKeptStep(plan.history));
    const moves = firsts.slice(1).filter((first, i) => first !== firsts[i]).length;
    // ~5k tokens per step against a step of 0.35 x L (~40k tokens): a move every ~7 requests.
    expect(moves).toBeLessThanOrEqual(Math.ceil(sent.length / 5));
    for (const plan of sent) expect(plan.estimate).toBeLessThanOrEqual(budget.limit);
  });

  it("after a move the kept part is about 0.65 of the target, then grows back up to it", () => {
    const estimates = sent.map((plan) => plan.estimate);
    expect(Math.min(...estimates)).toBeLessThan(0.75 * budget.limit);
    expect(Math.max(...estimates)).toBeGreaterThan(0.9 * budget.limit);
  });

  it("a calibration ratio that wobbles between requests (real usage) does not move the boundary back and forth", () => {
    const wobbly = Array.from({ length: 40 }, (_, i) => planRequest({ system: "s", history: writeHistory(40 + i), budget, ratio: 0.9 * (i % 2 === 0 ? 1.03 : 0.97), stepDrops: true }));
    const firsts = wobbly.flatMap((plan) => (plan.kind === "send" && plan.dropped > 0 ? [firstKeptStep(plan.history)] : []));
    expect(firsts.length).toBeGreaterThan(30);
    const backwards = firsts.slice(1).filter((first, i) => first < (firsts[i] ?? 0)).length;
    const moves = firsts.slice(1).filter((first, i) => first !== firsts[i]).length;
    expect(backwards).toBeLessThanOrEqual(2);
    expect(moves).toBeLessThanOrEqual(Math.ceil(firsts.length / 4));
    for (const plan of wobbly) if (plan.kind === "send") expect(plan.estimate).toBeLessThanOrEqual(budget.limit);
  });

  it("hard pruning still drops to exactly its target", () => {
    const plan = planRequest({ system: "s", history: writeHistory(40), budget, hard: true, stepDrops: true });
    expect(plan.kind).toBe("send");
    if (plan.kind === "send") expect(plan.estimate).toBeGreaterThan(0.5 * budget.limit - 6_000);
  });
});

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "cache_control").map(([key, inner]) => [key, strip(inner)]));
}

/** The rendered blocks in order: system, tools, then every message block (direct-Anthropic body, markers stripped). */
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

/** The fixtures report 100 prompt tokens, which would calibrate the estimates down: no usage keeps them raw. */
const withoutUsage = (answer: ScriptAnswer): ScriptAnswer => ({
  ...answer,
  events: answer.events.map((event) => (event.type === "finish" ? { type: "finish", reason: event.reason, text: event.text, toolCalls: event.toolCalls } : event)),
});

/** The id of the first tool call a request still sends (moves when step 2 drops more groups). */
const firstCallId = (request: ChatRequest): string | undefined => request.messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []) : []))[0]?.id;
/** How many tool results a request sends as the omitted marker (moves when step 1 omits another chunk). */
const omittedCount = (request: ChatRequest): number => request.messages.filter((message) => message.role === "tool" && message.content === OMITTED_TOOL_RESULT).length;

describe("R-2: a write-heavy loop keeps the cached prefix between drops", () => {
  const STEPS = 45;
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("45 write_file calls of ~20k chars past one summary: few prefix breaks once groups are dropped", async () => {
    let step = 0;
    const content = (n: number): string => Array.from({ length: 400 }, (_, line) => `// ${n}-${line} ${"z".repeat(40)}`).join("\n");
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isSummary(request)) return withoutUsage(textAnswer("alpha", "Objective: write files. Work state: in progress."));
      step += 1;
      if (step > STEPS) return withoutUsage(textAnswer("alpha", "done"));
      return withoutUsage(toolAnswer("alpha", [{ name: "write_file", args: { path: `w${step}.ts`, content: content(step) }, id: `c${step}` }]));
    });
    const host = recordingHost({ answer: () => ({ kind: "continue" }), permission: () => ({ kind: "allow" }) });
    const session = await hostSession(project.root, transport, host, { window: () => WINDOW, stepCap: 200, costOf: () => 0.01, mode: "auto-edit" });
    await session.runTurn("write all the files", signal());
    const requests = transport.requests().filter((request) => !isSummary(request));
    const last20 = requests.slice(-21);
    const breaks = last20.slice(1).filter((request, i) => !isPrefix(blocks(last20[i] as ChatRequest), blocks(request))).length;
    const dropping = host.notices().filter((notice) => notice.kind === "pruned").length;
    expect(dropping).toBeGreaterThan(0);
    // Before: 9 breaks in the last 20 requests and a pruned notice on each of the last 8.
    expect(breaks).toBeLessThanOrEqual(5);
    // Between moves of either boundary (step 2's first kept call, step 1's omitted count) the start is byte-identical.
    const steady = last20.slice(1).filter((request, i) => {
      const previous = last20[i] as ChatRequest;
      return firstCallId(previous) === firstCallId(request) && omittedCount(previous) === omittedCount(request);
    });
    expect(steady.length).toBeGreaterThanOrEqual(12);
    for (const request of steady) {
      const previous = last20[last20.indexOf(request) - 1] as ChatRequest;
      expect(isPrefix(blocks(previous), blocks(request))).toBe(true);
    }
  });
});
