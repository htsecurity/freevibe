/**
 * Premium cost round 4 (N1): in read-heavy paid sessions step 1's chunk move (omitting 6 more old results)
 * brought the estimate under the target, so step 2 stopped dropping and every dropped group came back; the
 * next growth dropped them again: two full cache rewrites per chunk instead of R-2's "the same oldest groups
 * go". Now step 1 omits further chunks before any group is dropped, and step 2's boundary comes from a size
 * that does not shrink at step 1's chunk moves (the lowest step 1 level, exactly that many results kept), and
 * applies even when step 1 alone fits. Paid requests only (stepDrops). Planner only: no network.
 */
import { describe, expect, it } from "vitest";
import { budgetFor, OMITTED_TOOL_RESULT, planRequest } from "../src/agent/context.js";
import type { HistoryEntry } from "../src/agent/types.js";
import { HEAVY_TEST_TIMEOUT_MS } from "./helpers/timing.js";

const origin = { provider: "alpha", model: "m" };
/** An Opus-class cost window at the default $0.50 step cost, and the premium windows' floor. */
const OPUS_WINDOW = 122_324;
const MIN_PREMIUM_WINDOW = 64_000;
const SYSTEM = "s".repeat(8_000);

const readStep = (n: number, size: number, text = ""): readonly HistoryEntry[] => [
  { role: "assistant", text, toolCalls: [{ id: `c${n}`, name: "read_file", args: JSON.stringify({ path: `f${n}.ts` }) }], origin },
  { role: "tool", callId: `c${n}`, name: "read_file", content: `${n}:${"y".repeat(size)}` },
];
const writeStep = (n: number, size: number): readonly HistoryEntry[] => [
  { role: "assistant", text: "", toolCalls: [{ id: `c${n}`, name: "write_file", args: JSON.stringify({ path: `w${n}.ts`, content: "z".repeat(size) }) }], origin },
  { role: "tool", callId: `c${n}`, name: "write_file", content: `Created w${n}.ts (80 lines).` },
];

/** The stored history before each request of a growing session (one step per request). */
function growing(steps: number, step: (n: number) => readonly HistoryEntry[]): readonly (readonly HistoryEntry[])[] {
  return Array.from({ length: steps }, (_, i) => [{ role: "user", text: "read everything" } as const, ...Array.from({ length: i + 1 }, (_, n) => step(n + 1)).flat()]);
}

/** What each request sent (planRequest as the loop calls it for a paid model). */
function sentHistories(window: number, ratio: number, histories: readonly (readonly HistoryEntry[])[]): readonly (readonly HistoryEntry[])[] {
  return histories.flatMap((history) => {
    const plan = planRequest({ system: SYSTEM, history, budget: budgetFor(window), ratio, stepDrops: true });
    return plan.kind === "send" ? [plan.history] : [];
  });
}

const callIds = (history: readonly HistoryEntry[]): readonly number[] =>
  history.flatMap((entry) => (entry.role === "assistant" ? entry.toolCalls.map((call) => Number(call.id.slice(1))) : []));
const omittedIds = (history: readonly HistoryEntry[]): ReadonlySet<string> =>
  new Set(history.flatMap((entry) => (entry.role === "tool" && entry.content === OMITTED_TOOL_RESULT ? [entry.callId] : [])));

/** Requests that sent again a group the previous one dropped, or in full a result it had omitted. */
function backwardMoves(sent: readonly (readonly HistoryEntry[])[]): readonly number[] {
  return sent.flatMap((current, i) => {
    const previous = sent[i - 1];
    if (previous === undefined) return [];
    const before = new Set(callIds(previous));
    const newestBefore = Math.max(...before);
    const restoredGroup = callIds(current).some((id) => id <= newestBefore && !before.has(id));
    const omittedNow = omittedIds(current);
    const restoredResult = [...omittedIds(previous)].some((id) => callIds(current).includes(Number(id.slice(1))) && !omittedNow.has(id));
    return restoredGroup || restoredResult ? [i] : [];
  });
}

/** Requests whose sent history is not an extension of the previous one (the provider's cache is rewritten). */
function prefixBreaks(sent: readonly (readonly HistoryEntry[])[]): number {
  return sent.filter((current, i) => {
    const previous = sent[i - 1];
    if (previous === undefined) return false;
    return previous.length > current.length || previous.some((entry, j) => JSON.stringify(entry) !== JSON.stringify(current[j]));
  }).length;
}

// CPU-heavy simulated sessions: no wall-clock assertion, so a loaded machine gets more time (helpers/timing.ts).
describe("N1: dropped groups and omitted results never come back as the history grows", { timeout: HEAVY_TEST_TIMEOUT_MS }, () => {
  const cases: readonly { readonly name: string; readonly window: number; readonly ratio: number; readonly histories: readonly (readonly HistoryEntry[])[] }[] = [
    { name: "32k-char reads at ratio 1.25", window: OPUS_WINDOW, ratio: 1.25, histories: growing(100, (n) => readStep(n, 32_000)) },
    { name: "38k-char reads at ratio 1.25", window: OPUS_WINDOW, ratio: 1.25, histories: growing(100, (n) => readStep(n, 38_000)) },
    { name: "16k reads and 20k writes at ratio 1", window: OPUS_WINDOW, ratio: 1, histories: growing(150, (n) => (n % 2 === 0 ? readStep(n, 16_000) : writeStep(n, 20_000))) },
    { name: "reads of uneven sizes at ratio 1.25", window: OPUS_WINDOW, ratio: 1.25, histories: growing(120, (n) => readStep(n, 4_000 + ((n * 7_919) % 36_000))) },
    { name: "32k reads with 6k of text per step (step 2 at step 1's lowest level)", window: OPUS_WINDOW, ratio: 1, histories: growing(160, (n) => readStep(n, 32_000, "t".repeat(6_000))) },
    { name: "38k-char reads at the premium floor window", window: MIN_PREMIUM_WINDOW, ratio: 1, histories: growing(100, (n) => readStep(n, 38_000)) },
    { name: "16k reads and 20k writes at the premium floor window", window: MIN_PREMIUM_WINDOW, ratio: 1, histories: growing(150, (n) => (n % 2 === 0 ? readStep(n, 16_000) : writeStep(n, 20_000))) },
  ];

  for (const { name, window, ratio, histories } of cases) {
    it(name, () => {
      const sent = sentHistories(window, ratio, histories);
      expect(sent.length).toBe(histories.length);
      expect(backwardMoves(sent)).toEqual([]);
    });
  }

  it("uneven reads and writes: fewer resends, not none (the envelope moves with the newest results' sizes; was 6 in 150)", () => {
    const sent = sentHistories(OPUS_WINDOW, 1, growing(150, (n) => (n % 2 === 0 ? readStep(n, 4_000 + ((n * 7_919) % 36_000)) : writeStep(n, 2_000 + ((n * 104_729) % 30_000)))));
    expect(backwardMoves(sent).length).toBeLessThanOrEqual(3);
  });

  it("read-heavy at the Opus window: at most one cache rewrite per chunk of new results (was 29 in 100)", () => {
    const sent = sentHistories(OPUS_WINDOW, 1.25, growing(100, (n) => readStep(n, 32_000)));
    expect(prefixBreaks(sent)).toBeLessThanOrEqual(20);
  });

  it("step 1's lowest level still keeps the newest long result (keep 11, chunk 5 at this window)", () => {
    const histories = growing(150, (n) => (n % 2 === 0 ? readStep(n, 16_000) : writeStep(n, 20_000)));
    const newestRead = (history: readonly HistoryEntry[]): HistoryEntry | undefined => history.findLast((entry) => entry.role === "tool" && entry.name === "read_file");
    for (const sent of sentHistories(OPUS_WINDOW, 1, histories)) {
      const newest = newestRead(sent);
      expect(newest?.role === "tool" ? newest.content : "").not.toBe(OMITTED_TOOL_RESULT);
    }
  });

  it("every plan still fits the target", () => {
    const budget = budgetFor(OPUS_WINDOW);
    for (const history of growing(150, (n) => (n % 2 === 0 ? readStep(n, 16_000) : writeStep(n, 20_000)))) {
      const plan = planRequest({ system: SYSTEM, history, budget, ratio: 1, stepDrops: true });
      expect(plan.kind === "send" && plan.estimate <= budget.limit).toBe(true);
    }
  });
});
