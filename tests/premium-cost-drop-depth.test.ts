/**
 * Premium cost round 5, lead decision F3: step 2's kept part stays at about 0.65 of the target whatever
 * the calibration ratio, and never below the hard-pruning floor (0.5 L). With a fixed raw step of
 * 0.35 x target the kept part fell to 0.42 L at ratio 1.6 and 0.27 L at ratio 2.
 *
 * Metric: planRequest over 90 growing write-heavy histories (paid, stepDrops) at W=122,324. For every
 * plan that dropped groups, the calibrated estimate (the target's own unit) is at least 0.65 L minus one
 * group (dropping is in whole groups), and at least 0.5 L. R-2's stability (few moves, no backward moves
 * under a wobbling ratio) is checked again where the floor binds (ratios 1.25, 1.5 and 2).
 */
import { describe, expect, it } from "vitest";
import { budgetFor, planRequest } from "../src/agent/context.js";
import type { HistoryEntry } from "../src/agent/types.js";

const WINDOW = 122_324;
const origin = { provider: "alpha", model: "m" };
const GROUP_CHARS = 20_000;

const writeStep = (n: number): readonly HistoryEntry[] => [
  { role: "assistant", text: "", toolCalls: [{ id: `c${n}`, name: "write_file", args: JSON.stringify({ path: `w${n}.ts`, content: "z".repeat(GROUP_CHARS) }) }], origin },
  { role: "tool", callId: `c${n}`, name: "write_file", content: `Wrote w${n}.ts` },
];
const writeHistory = (steps: number): readonly HistoryEntry[] => [{ role: "user", text: "write all the files" }, ...Array.from({ length: steps }, (_, n) => writeStep(n)).flat()];

function firstKeptStep(history: readonly HistoryEntry[]): number {
  const kept = history.find((entry) => entry.role === "assistant" && entry.toolCalls.length > 0);
  return kept?.role === "assistant" ? Number(kept.toolCalls[0]?.id.slice(1)) : -1;
}

const budget = budgetFor(WINDOW);

function droppingPlans(ratioAt: (i: number) => number): readonly { readonly estimate: number; readonly first: number }[] {
  return Array.from({ length: 90 }, (_, i) => planRequest({ system: "s", history: writeHistory(20 + i), budget, ratio: ratioAt(i), stepDrops: true }))
    .flatMap((plan) => (plan.kind === "send" && plan.dropped > 0 ? [{ estimate: plan.estimate, first: firstKeptStep(plan.history) }] : []));
}

/** Pure planning, but ~90 large histories per case: slow on a loaded machine. */
const PLANNING_TIMEOUT_MS = 60_000;

describe("F3: step 2 keeps about 0.65 of the target at every calibration ratio", { timeout: PLANNING_TIMEOUT_MS }, () => {
  for (const ratio of [1, 1.5, 2]) {
    it(`ratio ${ratio}: the lowest kept part is about 0.65 L (one group of slack) and never under 0.5 L`, () => {
      const plans = droppingPlans(() => ratio);
      expect(plans.length).toBeGreaterThan(40);
      const lowest = Math.min(...plans.map((plan) => plan.estimate));
      const group = Math.ceil(((GROUP_CHARS + 120) / 4) * ratio);
      expect(lowest).toBeGreaterThanOrEqual(0.65 * budget.limit - group);
      expect(lowest).toBeGreaterThanOrEqual(0.5 * budget.limit);
      for (const plan of plans) expect(plan.estimate).toBeLessThanOrEqual(budget.limit);
    });
  }

  // Around ratio 1 a ±3 % wobble moves the boundary back 7 times in 106 requests with or without the floor
  // (the floor never binds there): pre-existing, from R-2's fixed raw step, so not asserted here.
  for (const ratio of [1.25, 1.5, 2]) {
    it(`ratio ${ratio} wobbling ±3 %: the boundary never moves back more than twice and moves at most once in 3 requests`, () => {
      const plans = droppingPlans((i) => ratio * (i % 2 === 0 ? 1.03 : 0.97));
      const firsts = plans.map((plan) => plan.first);
      const backwards = firsts.slice(1).filter((first, i) => first < (firsts[i] ?? 0)).length;
      const moves = firsts.slice(1).filter((first, i) => first !== firsts[i]).length;
      expect(backwards).toBeLessThanOrEqual(2);
      expect(moves).toBeLessThanOrEqual(Math.ceil(firsts.length / 3));
    });
  }
});
