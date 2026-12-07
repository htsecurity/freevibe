/**
 * S9 (§6.3, §12.1 "history / guards / context"): window, budget, estimate and calibration, pruning
 * (never splitting a tool pair), the silent-truncation detector, summaries and overflow errors.
 */
import { describe, expect, it } from "vitest";
import {
  ASSUMED_WINDOW,
  EMPTY_CALIBRATION,
  KEEP_TOOL_RESULTS,
  OMIT_MIN_CHARS,
  OMITTED_TOOL_RESULT,
  SUMMARY_INSTRUCTION,
  budgetFor,
  calibrationRatio,
  compactedHistory,
  detectSilentTruncation,
  dropOldGroups,
  estimateChars,
  estimateTokens,
  groupHistory,
  isCompactProfile,
  isContextOverflow,
  omitOldToolResults,
  planRequest,
  recordUsage,
  resolveWindow,
  shouldAutoSummarize,
  summaryRequestHistory,
  type UsageSample,
} from "../src/agent/context.js";
import type { HistoryEntry } from "../src/agent/types.js";

const origin = { provider: "kilo", model: "m" };
const user = (text: string): HistoryEntry => ({ role: "user", text });
const call = (id: string, text = ""): HistoryEntry => ({
  role: "assistant",
  text,
  toolCalls: [{ id, name: "read_file", args: `{"path":"${id}.ts"}` }],
  origin,
});
const result = (id: string, size: number): HistoryEntry => ({ role: "tool", callId: id, name: "read_file", content: "r".repeat(size) });
const answer = (text: string): HistoryEntry => ({ role: "assistant", text, toolCalls: [], origin });

/** Every tool entry directly follows its assistant message (or another result of the same message). */
function pairsIntact(history: readonly HistoryEntry[]): boolean {
  let open = new Set<string>();
  for (const entry of history) {
    if (entry.role === "assistant") open = new Set(entry.toolCalls.map((c) => c.id));
    else if (entry.role === "tool") {
      if (!open.has(entry.callId)) return false;
    } else open = new Set();
  }
  return history.every((entry) => entry.role !== "assistant" || entry.toolCalls.every((c) => history.some((e) => e.role === "tool" && e.callId === c.id)));
}

describe("window and budget (§6.3)", () => {
  it("prefers num_ctx, then /api/ps (which wins on disagreement), then the catalog minimum", () => {
    expect(resolveWindow({ numCtx: 16_384 })).toEqual({ window: 16_384, source: "num_ctx" });
    expect(resolveWindow({ numCtx: 16_384, psContextLength: 16_384 })).toEqual({ window: 16_384, source: "ps" });
    expect(resolveWindow({ numCtx: 16_384, psContextLength: 4_096 })).toEqual({ window: 4_096, source: "ps" });
    expect(resolveWindow({ psContextLength: 4_096 })).toEqual({ window: 4_096, source: "ps" });
    expect(resolveWindow({ candidateContexts: [131_072, 32_768] })).toEqual({ window: 32_768, source: "catalog" });
  });

  it("is unknown when any ready candidate has no sourced context (R5: today, every cloud route)", () => {
    expect(resolveWindow({ candidateContexts: [131_072, undefined] })).toEqual({ source: "unknown" });
    expect(resolveWindow({})).toEqual({ source: "unknown" });
  });

  it("R = clamp(0.25 W, 1,024, 8,192) and L = W − R", () => {
    expect(budgetFor(16_384)).toMatchObject({ reserve: 4_096, limit: 12_288, known: true, compact: false });
    expect(budgetFor(2_048)).toMatchObject({ reserve: 1_024, limit: 1_024, compact: true });
    expect(budgetFor(200_000)).toMatchObject({ reserve: 8_192, limit: 191_808 });
  });

  it("unknown W: soft budget of the assumed 32k, not known, not compact", () => {
    const budget = budgetFor(undefined);
    expect(budget).toMatchObject({ known: false, effectiveWindow: ASSUMED_WINDOW, reserve: 8_192, limit: ASSUMED_WINDOW - 8_192, compact: false });
    expect(budget.window).toBeUndefined();
  });

  it("compact profile is W ≤ 8,192 and only when known", () => {
    expect(isCompactProfile(8_192)).toBe(true);
    expect(isCompactProfile(8_193)).toBe(false);
    expect(isCompactProfile(undefined)).toBe(false);
  });
});

describe("estimate and calibration (§6.3)", () => {
  it("characters ÷ 4 over the system prompt, schemas and history", () => {
    const parts = { system: "s".repeat(400), history: [user("u".repeat(400))] };
    const chars = estimateChars(parts);
    expect(chars).toBeGreaterThanOrEqual(800);
    expect(estimateTokens(chars)).toBe(Math.ceil(chars / 4));
    const withTools = estimateChars({ ...parts, tools: [{ type: "function", function: { name: "x", description: "d", parameters: {} } }] });
    expect(withTools).toBeGreaterThan(chars);
  });

  it("calibrates per provider from prompt_tokens and leaves others alone", () => {
    const one = recordUsage(EMPTY_CALIBRATION, { provider: "groq", estimate: 1_000, promptTokens: 1_200, window: 131_072, ratio: 1 });
    expect(calibrationRatio(one, "groq")).toBeCloseTo(1.2);
    expect(calibrationRatio(one, "kilo")).toBe(1);
    expect(calibrationRatio(EMPTY_CALIBRATION, "groq")).toBe(1);
    const two = recordUsage(one, { provider: "groq", estimate: 1_000, promptTokens: 1_000, window: 131_072, ratio: 1 });
    expect(calibrationRatio(two, "groq")).toBeCloseTo(1.1);
    expect(calibrationRatio(one, "groq")).toBeCloseTo(1.2); // not mutated
    expect(estimateTokens(4_000, 1.1)).toBe(1_100);
  });

  it("clamps the ratio to 0.5–2", () => {
    const high = recordUsage(EMPTY_CALIBRATION, { provider: "p", estimate: 100, promptTokens: 1_000, ratio: 1 });
    expect(calibrationRatio(high, "p")).toBe(2);
  });

  it("ignores non-finite samples and never yields an unusable ratio", () => {
    expect(recordUsage(EMPTY_CALIBRATION, { provider: "p", estimate: 1_000, promptTokens: Number.NaN, ratio: 1 })).toBe(EMPTY_CALIBRATION);
    expect(recordUsage(EMPTY_CALIBRATION, { provider: "p", estimate: Number.POSITIVE_INFINITY, promptTokens: 10, ratio: 1 })).toBe(EMPTY_CALIBRATION);
    expect(calibrationRatio({ ratios: { p: Number.NaN } }, "p")).toBe(1);
    expect(calibrationRatio({ ratios: { p: 0 } }, "p")).toBe(1);
  });

  it("a sample the detector flags never feeds the calibration", () => {
    const flagged = recordUsage(EMPTY_CALIBRATION, { provider: "local", estimate: 15_000, promptTokens: 45, window: 16_384, ratio: 1 });
    expect(flagged).toBe(EMPTY_CALIBRATION);
    expect(calibrationRatio(flagged, "local")).toBe(1);
  });
});

describe("silent truncation detector (§6.3, §12.1 fixture)", () => {
  it("fires for prompt_tokens 45 against an estimate of ~15k on a 16k window", () => {
    expect(detectSilentTruncation({ estimate: 15_000, promptTokens: 45, window: 16_384, ratio: 1 })).toBe(true);
  });

  it("does not fire below 0.8 L or when the count is plausible", () => {
    expect(detectSilentTruncation({ estimate: 9_000, promptTokens: 45, window: 16_384, ratio: 1 })).toBe(false); // 0.8 L = 9,830
    expect(detectSilentTruncation({ estimate: 15_000, promptTokens: 9_500, window: 16_384, ratio: 1 })).toBe(false);
  });

  it("prompt_tokens 0 means not reported, never truncation", () => {
    expect(detectSilentTruncation({ estimate: 15_000, promptTokens: 0, window: 16_384, ratio: 1 })).toBe(false);
  });

  it("with W unknown it judges against the assumed 32k window's L (0.8 L = 19,661)", () => {
    expect(detectSilentTruncation({ estimate: 15_000, promptTokens: 45, ratio: 1 })).toBe(false);
    expect(detectSilentTruncation({ estimate: 20_000, promptTokens: 4_000, ratio: 1 })).toBe(true);
  });

  it("the calibration ratio scales the estimate it judges", () => {
    expect(detectSilentTruncation({ estimate: 9_000, promptTokens: 45, window: 16_384, ratio: 1.2 })).toBe(true);
    expect(detectSilentTruncation({ estimate: 12_000, promptTokens: 4_000, window: 16_384, ratio: 0.5 })).toBe(false);
  });

  it("a sample must carry the ratio it was planned with (omitting it would judge and calibrate at 1)", () => {
    // @ts-expect-error ratio is required: without it a truncated 1.5-ratio request passes as healthy.
    const missing: UsageSample = { provider: "p", estimate: 16_384, promptTokens: 4_000 };
    // @ts-expect-error the detector needs it too.
    const unflagged = detectSilentTruncation({ estimate: 16_384, promptTokens: 4_000 });
    expect([missing.provider, unflagged]).toEqual(["p", false]);
    expect(detectSilentTruncation({ estimate: 16_384, promptTokens: 4_000, ratio: 1.5 })).toBe(true);
  });

  it("non-finite counts never fire", () => {
    expect(detectSilentTruncation({ estimate: Number.NaN, promptTokens: 45, window: 16_384, ratio: 1 })).toBe(false);
    expect(detectSilentTruncation({ estimate: 15_000, promptTokens: Number.NaN, window: 16_384, ratio: 1 })).toBe(false);
  });

  /** The largest history planRequest still sends: grows a single user message until the plan turns too-big. */
  function largestSent(window: number | undefined, ratio: number): { readonly rawEstimate: number; readonly estimate: number } {
    const budget = budgetFor(window);
    let low = 1;
    let high = budget.limit * 8;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      const plan = planRequest({ system: "s", history: [user("x".repeat(mid))], budget, ratio });
      if (plan.kind === "send") low = mid;
      else high = mid;
    }
    const plan = planRequest({ system: "s", history: [user("x".repeat(low))], budget, ratio });
    if (plan.kind !== "send") throw new Error("expected a sendable plan");
    return plan;
  }

  it("fires on the largest request planRequest actually sends (W 4k–32k and unknown, any ratio)", () => {
    for (const window of [4_096, 8_192, 16_384, 32_768, undefined]) {
      for (const ratio of [0.5, 1, 1.5, 2]) {
        const sent = largestSent(window, ratio);
        expect(sent.estimate).toBeLessThanOrEqual(budgetFor(window).limit);
        expect(detectSilentTruncation({ estimate: sent.rawEstimate, promptTokens: 1, window, ratio })).toBe(true);
      }
    }
  });
});

describe("pruning (§6.3)", () => {
  /** u1, then 6 read steps of `size` characters each, then a final answer. */
  const longTask = (size: number): HistoryEntry[] => [
    user("first request"),
    ...[1, 2, 3, 4, 5, 6].flatMap((n) => [call(`fv${n}`), result(`fv${n}`, size)]),
  ];

  it("under 0.8 L nothing changes", () => {
    const history = longTask(100);
    const plan = planRequest({ system: "s", history, budget: budgetFor(131_072) });
    expect(plan).toMatchObject({ kind: "send", omitted: 0, dropped: 0 });
    if (plan.kind === "send") expect(plan.history).toBe(history);
  });

  it("step 1: tool results older than the last 3 become the omitted marker; ids and pairs stay", () => {
    const history = longTask(10_000);
    const plan = planRequest({ system: "s", history, budget: budgetFor(16_384) });
    expect(plan.kind).toBe("send");
    if (plan.kind !== "send") return;
    expect(plan.omitted).toBe(3);
    expect(plan.dropped).toBe(0);
    const tools = plan.history.filter((e) => e.role === "tool");
    expect(tools.map((t) => t.role === "tool" && t.content === OMITTED_TOOL_RESULT)).toEqual([true, true, true, false, false, false]);
    expect(pairsIntact(plan.history)).toBe(true);
    expect(history.filter((e) => e.role === "tool" && e.content === OMITTED_TOOL_RESULT)).toHaveLength(0); // input untouched
  });

  it("step 2: drops the oldest whole groups, keeps the first and last user message and the last 2 groups", () => {
    const history: HistoryEntry[] = [
      user("first"),
      ...[1, 2, 3].flatMap((n) => [call(`a${n}`, "x".repeat(8_000)), result(`a${n}`, 50)]),
      user("latest request"),
      call("b1"),
      result("b1", 50),
      answer("done"),
    ];
    const plan = planRequest({ system: "s", history, budget: budgetFor(8_192) });
    expect(plan.kind).toBe("send");
    if (plan.kind !== "send") return;
    expect(plan.dropped).toBeGreaterThan(0);
    expect(plan.dropped % 2).toBe(0); // assistant + its result go together
    expect(plan.history[0]).toEqual(user("first"));
    expect(plan.history).toContainEqual(user("latest request"));
    expect(plan.history.slice(-3)).toEqual([call("b1"), result("b1", 50), answer("done")]);
    expect(pairsIntact(plan.history)).toBe(true);
    expect(plan.estimate).toBeLessThanOrEqual(budgetFor(8_192).limit);
  });

  it("step 2 never drops the last 2 groups: when they alone exceed L the plan is too-big", () => {
    const budget = budgetFor(4_096); // L = 3,072 tokens
    const history: HistoryEntry[] = [
      user("first"),
      ...[1, 2, 3, 4].map((n) => answer(`${n}`.repeat(7_000))),
    ];
    const plan = planRequest({ system: "s", history, budget });
    expect(plan.kind).toBe("too-big");
  });

  it("step 2 never drops the newest tool result, even when dropping it would fit", () => {
    const budget = budgetFor(4_096); // L = 3,072 tokens; the last two groups alone are ~3,520
    const history: HistoryEntry[] = [
      user("first"),
      call("old"),
      result("old", 50),
      user("latest"),
      call("big", "t".repeat(6_000)),
      result("big", 4_000),
      answer("a".repeat(4_000)),
    ];
    expect(planRequest({ system: "s", history, budget }).kind).toBe("too-big");
    const kept = dropOldGroups(history, (h) => estimateTokens(estimateChars({ system: "s", history: h })) <= budget.limit);
    expect(kept.history.slice(-3)).toEqual(history.slice(-3));
  });

  it("step 2 keeps the last user message even when dropping it is what would make it fit", () => {
    const budget = budgetFor(4_096); // L = 3,072 tokens ≈ 12,288 characters
    const latest = user(`latest ${"q".repeat(4_000)}`);
    const history: HistoryEntry[] = [
      user("first"),
      answer("o".repeat(3_000)),
      latest,
      answer("a".repeat(4_200)),
      answer("b".repeat(4_200)),
    ];
    const plan = planRequest({ system: "s", history, budget });
    expect(plan.kind).toBe("too-big"); // only `latest` could be dropped to fit, and it never is
    const kept = dropOldGroups(history, (h) => estimateTokens(estimateChars({ system: "s", history: h })) <= budget.limit);
    expect(kept.history).toContainEqual(latest);
    expect(kept.history[0]).toEqual(user("first"));
    expect(kept.history.slice(-2)).toEqual(history.slice(-2));
  });

  it("never separates a tool_calls message from its results, whatever the sizes", () => {
    for (const size of [200, 2_000, 6_000, 20_000]) {
      for (const window of [4_096, 8_192, 16_384]) {
        const history = [user("u"), ...[1, 2, 3, 4, 5].flatMap((n) => [call(`c${n}`, "t".repeat(size / 4)), result(`c${n}`, size)]), user("again"), call("z"), result("z", 10)];
        for (const hard of [false, true]) {
          const plan = planRequest({ system: "s".repeat(500), history, budget: budgetFor(window), hard });
          if (plan.kind === "send") expect(pairsIntact(plan.history)).toBe(true);
        }
      }
    }
  });

  it("step 3: one message alone over L is not sent", () => {
    const history = [user("first"), user("x".repeat(40_000))];
    const plan = planRequest({ system: "s", history, budget: budgetFor(8_192) });
    expect(plan).toMatchObject({ kind: "too-big", limit: budgetFor(8_192).limit });
  });

  it("a non-finite or non-positive ratio falls back to 1 (pruning still runs)", () => {
    const history = longTask(10_000);
    const budget = budgetFor(16_384);
    const reference = planRequest({ system: "s", history, budget });
    for (const ratio of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(planRequest({ system: "s", history, budget, ratio })).toEqual(reference);
    }
  });

  it("rawEstimate is the uncalibrated estimate of the history it sends", () => {
    const history = longTask(100);
    const plan = planRequest({ system: "s", history, budget: budgetFor(131_072), ratio: 2 });
    if (plan.kind !== "send") throw new Error("expected send");
    expect(plan.rawEstimate).toBe(estimateTokens(estimateChars({ system: "s", history: plan.history })));
    expect(plan.estimate).toBe(estimateTokens(estimateChars({ system: "s", history: plan.history }), 2));
  });

  it("hard pruning keeps only the newest tool result and aims for half of L", () => {
    const history = longTask(2_000);
    const normal = planRequest({ system: "s", history, budget: budgetFor(131_072) });
    const hard = planRequest({ system: "s", history, budget: budgetFor(131_072), hard: true });
    expect(normal).toMatchObject({ omitted: 0 });
    expect(hard).toMatchObject({ kind: "send", omitted: 5 });
  });

  it("the calibration ratio changes the decision", () => {
    const history = longTask(5_000);
    const budget = budgetFor(16_384);
    const base = planRequest({ system: "s", history, budget, ratio: 0.5 });
    const scaled = planRequest({ system: "s", history, budget, ratio: 1.5 });
    expect(base).toMatchObject({ omitted: 0 });
    expect(scaled.kind === "send" ? scaled.omitted : -1).toBeGreaterThan(0);
  });

  it("helpers: groups and omission count", () => {
    // Results above OMIT_MIN_CHARS: shorter ones are never omitted (premium cost F1).
    const history = longTask(OMIT_MIN_CHARS + 1);
    expect(groupHistory(history)).toHaveLength(7);
    expect(omitOldToolResults(history, KEEP_TOOL_RESULTS).omitted).toBe(3);
    expect(omitOldToolResults(omitOldToolResults(history, KEEP_TOOL_RESULTS).history, KEEP_TOOL_RESULTS).omitted).toBe(0);
    expect(dropOldGroups(history, () => true)).toEqual({ history, dropped: 0 });
  });
});

describe("summaries (§6.3)", () => {
  const state = { summarizedThisTurn: false, failuresInRow: 0 };

  it("automatic: only with W known and estimate > 0.7 L, once per turn, off after 3 failures", () => {
    const known = budgetFor(16_384);
    expect(shouldAutoSummarize(known, 0.71 * known.limit, state)).toBe(true);
    expect(shouldAutoSummarize(known, 0.69 * known.limit, state)).toBe(false);
    expect(shouldAutoSummarize(budgetFor(undefined), 0.9 * budgetFor(undefined).limit, state)).toBe(false);
    expect(shouldAutoSummarize(known, 0.9 * known.limit, { ...state, summarizedThisTurn: true })).toBe(false);
    expect(shouldAutoSummarize(known, 0.9 * known.limit, { ...state, failuresInRow: 3 })).toBe(false);
    expect(shouldAutoSummarize(known, 0.9 * known.limit, { ...state, failuresInRow: 2 })).toBe(true);
  });

  it("/compactar: the template, then one user message holding the summary", () => {
    for (const section of ["Objective", "Requirements", "Decisions", "Work state", "Next move", "Relevant files (at most 15)", "Important context"]) {
      expect(SUMMARY_INSTRUCTION).toContain(section);
    }
    expect(SUMMARY_INSTRUCTION).toContain("Do not call tools. Preserve exact file paths.");
    const history = [user("u"), answer("a")];
    expect(summaryRequestHistory(history)).toEqual([...history, user(SUMMARY_INSTRUCTION)]);
    const compacted = compactedHistory("  Objective: ship it  ");
    expect(compacted).toEqual([user("[Summary of the earlier conversation]\nObjective: ship it")]);
  });
});

describe("context-overflow errors (§6.3)", () => {
  it("a 400 whose body talks about context, or any 413, is an overflow", () => {
    expect(isContextOverflow({ kind: "http", status: 400, message: "This model's maximum context length is 8192 tokens" })).toBe(true);
    expect(isContextOverflow({ kind: "http", status: 400, message: "prompt is too long" })).toBe(true);
    expect(isContextOverflow({ kind: "http", status: 413, message: "Payload Too Large" })).toBe(true);
    expect(isContextOverflow({ kind: "http", status: 400, message: "invalid tool schema" })).toBe(false);
    expect(isContextOverflow({ kind: "http", status: 500, message: "context" })).toBe(false);
    expect(isContextOverflow({ kind: "stall" })).toBe(false);
  });
});
