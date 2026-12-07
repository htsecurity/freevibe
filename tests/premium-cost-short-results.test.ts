/**
 * Premium cost round 3 (F1): step 1 swapped short tool results ("Created w1.ts (80 lines).", 26 chars) for
 * the omitted marker (61 chars), so the prompt grew while its start changed: in a write-heavy loop every
 * chunk move rewrote ~90k cached tokens for nothing. Results of at most OMIT_MIN_CHARS are now neither
 * omitted nor counted in the keep/chunk boundary, so step 1 only ever shrinks the prompt. Pure planner: no
 * transport, no network.
 */
import { describe, expect, it } from "vitest";
import { budgetFor, estimateChars, estimateTokens, OMIT_MIN_CHARS, OMITTED_TOOL_RESULT, omitOldToolResults, planRequest } from "../src/agent/context.js";
import type { HistoryEntry } from "../src/agent/types.js";

const origin = { provider: "alpha", model: "m" };
/** An Opus-class cost window at the default $0.50 step cost. */
const WINDOW = 122_324;

/** A write_file step: ~20k chars of content in the call's arguments, a short result. */
const writeStep = (n: number): readonly HistoryEntry[] => [
  { role: "assistant", text: "", toolCalls: [{ id: `c${n}`, name: "write_file", args: JSON.stringify({ path: `w${n}.ts`, content: "z".repeat(20_000) }) }], origin },
  { role: "tool", callId: `c${n}`, name: "write_file", content: `Created w${n}.ts (80 lines).` },
];
const writeHistory = (steps: number): readonly HistoryEntry[] => [{ role: "user", text: "write all the files" }, ...Array.from({ length: steps }, (_, n) => writeStep(n)).flat()];

const rawOf = (history: readonly HistoryEntry[]): number => estimateTokens(estimateChars({ system: "s", history }));
const omittedIn = (history: readonly HistoryEntry[]): number => history.filter((entry) => entry.role === "tool" && entry.content === OMITTED_TOOL_RESULT).length;

describe("F1: step 1 never swaps a short result for the longer marker", () => {
  it("the floor is above the marker, so an omitted result always shrinks the prompt", () => {
    expect(OMIT_MIN_CHARS).toBeGreaterThan(OMITTED_TOOL_RESULT.length);
  });

  it("short results are left as they are and do not count towards the kept results", () => {
    const long = (n: number): readonly HistoryEntry[] => [
      { role: "assistant", text: "", toolCalls: [{ id: `r${n}`, name: "read_file", args: "{}" }], origin },
      { role: "tool", callId: `r${n}`, name: "read_file", content: `${n} ${"y".repeat(OMIT_MIN_CHARS)}` },
    ];
    // 20 short write results interleaved with 13 long read results: only the long ones count.
    const history = Array.from({ length: 20 }, (_, n) => [...writeStep(n), ...(n < 13 ? long(n) : [])]).flat();
    const result = omitOldToolResults(history, 12, 6);
    expect(result.omitted).toBe(6);
    const omittedIds = result.history.flatMap((entry) => (entry.role === "tool" && entry.content === OMITTED_TOOL_RESULT ? [entry.callId] : []));
    expect(omittedIds).toEqual(["r0", "r1", "r2", "r3", "r4", "r5"]);
  });

  it("a write-heavy history past 0.8 L: the sent raw estimate is never larger than the input's", () => {
    const budget = budgetFor(WINDOW);
    for (let steps = 10; steps <= 80; steps += 1) {
      const history = writeHistory(steps);
      const plan = planRequest({ system: "s", history, budget });
      if (plan.kind !== "send") continue;
      expect(plan.rawEstimate).toBeLessThanOrEqual(rawOf(history));
      expect(omittedIn(plan.history)).toBe(0);
      expect(plan.omitted).toBe(0);
    }
  });

  it("while no group is dropped, the request is the stored history unchanged (the cached prefix holds)", () => {
    const budget = budgetFor(WINDOW);
    const undropped = Array.from({ length: 30 }, (_, i) => writeHistory(10 + i))
      .map((history) => ({ history, plan: planRequest({ system: "s", history, budget }) }))
      .filter(({ plan }) => plan.kind === "send" && plan.dropped === 0);
    expect(undropped.length).toBeGreaterThan(5);
    for (const { history, plan } of undropped) expect(plan.kind === "send" ? plan.history : undefined).toEqual(history);
  });
});
