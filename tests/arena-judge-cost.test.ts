import { afterEach, describe, expect, it } from "vitest";
import { estimateTokens } from "../src/agent/context.js";
import {
  estimateJudgeCost, judgeFailureMessage, judgeFitsCap, judgeFloorCost, judgeModelProblem, judgeOutputTokens, judgeRun, pickJudgeModel, prepareJudge, sendJudge,
  JUDGE_DEFAULT_MAX_USD, JUDGE_MAX_OUTPUT_TOKENS, JUDGE_MIN_OUTPUT_TOKENS, type JudgeRunInput, type RunRecord,
} from "../src/arena/index.js";
import { judgeContextFits, judgePromptTokens, judgeRequestUsd, validJudgeCap, JUDGE_REPAIR_EXTRA_CHARS, JUDGE_TIER_MARGIN } from "../src/arena/judge-model.js";
import { modelCostProfile } from "../src/agent/orchestrator/pricing.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { messageChars } from "../src/arena/judge-prompt.js";
import { chatJson, replyJson, startMockUpstream } from "./helpers/fixtures.js";
import { ALPHA, arenaRig, BETA, finishedRace, judgeAnswerFor, judging, entryLetters, LIVE, liveModel, openRouterGateway, writeStep, type ArenaRig } from "./helpers/arena-fixtures.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function judgedRace(): Promise<{ readonly made: ArenaRig; readonly record: RunRecord }> {
  const made = await arenaRig({ "readme.md": "hi\n" });
  cleanup.push(made.close);
  const record = await finishedRace(made, [writeStep("index.html", "<h1>One</h1>\n")], [writeStep("index.html", "<h1>Two</h1>\n")]);
  return { made, record };
}

function judgeInput(made: ArenaRig, record: RunRecord, over: Partial<JudgeRunInput> = {}): JudgeRunInput {
  return { record, model: ALPHA, gateway: made.gateway, liveModels: LIVE, lang: "en", signal: new AbortController().signal, now: () => 42, ...over };
}

const MODEL_OF = (body: Record<string, unknown>): string => (typeof body.model === "string" ? body.model : "mock");

it("no repair request when the first answer already cost more than the cap leaves room for", async () => {
  const { made, record } = await judgedRace();
  const before = made.beta.requests.length;
  // The provider bills far more prompt tokens than the 3-characters-per-token estimate.
  made.beta.setHandler(({ body }, res) => replyJson(res, 200, { ...chatJson("not json at all", MODEL_OF(body)), usage: { prompt_tokens: 1_000_000, completion_tokens: 3, total_tokens: 1_000_003 } }));
  const result = await judgeRun(judgeInput(made, record, { model: BETA, maxCostUsd: 100 }));
  expect(made.beta.requests.length).toBe(before + 1);
  expect(result).toMatchObject({ ok: false, reason: "invalid-answer" });
  expect(!result.ok && result.detail).toContain("not retried");
  expect(!result.ok && result.costUsd).toBeCloseTo(1_000.003, 6);
});

it("a judge served by OpenRouter is billed what its usage.cost reports", async () => {
  const { made, record } = await judgedRace();
  const upstream = await startMockUpstream(({ body }, res) => {
    const answer = JSON.stringify(judgeAnswerFor(entryLetters(body)));
    replyJson(res, 200, { ...chatJson(answer, MODEL_OF(body)), usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, cost: 0.0123 } });
  });
  const gateway = await openRouterGateway(made, upstream);
  cleanup.push(async () => {
    await gateway.close();
    await upstream.close();
  });
  const judge = "openrouter/vendor/judge-model";
  const liveModels = [...LIVE, liveModel(judge, { isFree: false, inputPer1M: 1, outputPer1M: 1 })];
  const result = await judgeRun(judgeInput(made, record, { model: judge, gateway, liveModels }));
  if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ""}`);
  expect(upstream.requests).toHaveLength(1);
  // $1/$1 per million: the whole room fits the default cap many times over.
  expect(upstream.requests[0]?.body).toMatchObject({ model: "vendor/judge-model", max_tokens: JUDGE_MAX_OUTPUT_TOKENS });
  expect(result.verdict).toMatchObject({ model: judge, costUsd: 0.0123, promptTokens: 7, completionTokens: 3 });
});

it("an answer with no usage is billed from the estimate at the model's price", async () => {
  const { made, record } = await judgedRace();
  let answer = "";
  made.beta.setHandler(({ body }, res) => {
    answer = JSON.stringify(judgeAnswerFor(entryLetters(body)));
    const json = chatJson(answer, MODEL_OF(body));
    replyJson(res, 200, Object.fromEntries(Object.entries(json).filter(([key]) => key !== "usage")));
  });
  const result = await judgeRun(judgeInput(made, record, { model: BETA, maxCostUsd: 1_000 }));
  if (!result.ok) throw new Error(result.reason);
  const messages = (made.beta.requests.at(-1)?.body.messages ?? []) as Array<{ role: "system" | "user"; content: string }>;
  const promptTokens = judgePromptTokens(messageChars(messages));
  const completionTokens = estimateTokens(answer.length);
  expect(result.verdict).toMatchObject({ promptTokens, completionTokens });
  // BETA's registered price: $1000 per million tokens, in and out.
  expect(result.verdict.costUsd).toBeCloseTo(((promptTokens + completionTokens) * 1_000) / 1_000_000, 9);
});

it("a cap that is not a finite number of dollars, 0 or more, is refused before anything is sent", async () => {
  const { made, record } = await judgedRace();
  const before = made.alpha.requests.length;
  for (const cap of [Number.POSITIVE_INFINITY, Number.NaN, -1]) {
    const refused = await judgeRun(judgeInput(made, record, { maxCostUsd: cap }));
    expect(refused).toMatchObject({ ok: false, reason: "over-cap" });
    if (refused.ok) throw new Error("not refused");
    expect(judgeFailureMessage(refused).en).toBe("The judge's cost cap must be a number of dollars, 0 or more.");
    expect(judgeFailureMessage(refused).es).toBe("El tope de coste del juez tiene que ser una cantidad en dólares, 0 o más.");
  }
  expect(made.alpha.requests.length).toBe(before);

  const unknown = estimateJudgeCost(liveModel("u/m", { isFree: false, priceUnknown: true }), { capUsd: JUDGE_DEFAULT_MAX_USD });
  const free = estimateJudgeCost(liveModel("f/m"), { capUsd: JUDGE_DEFAULT_MAX_USD });
  expect(judgeFitsCap(unknown, Number.POSITIVE_INFINITY)).toBe(false);
  expect(judgeFitsCap(free, Number.POSITIVE_INFINITY)).toBe(false);
  expect(judgeFitsCap(free, 0)).toBe(true);
  expect(validJudgeCap(0.25)).toBe(true);
  expect(pickJudgeModel([liveModel("f/m")], [], Number.POSITIVE_INFINITY)).toBeUndefined();
  expect(pickJudgeModel([liveModel("f/m")], [], 0)).toBe("f/m");
});

it("a context window too small for the judge's minimum prompt and its answer is refused and never picked", () => {
  expect(judgeContextFits({ contextLength: 4_096 })).toBe(false);
  expect(judgeContextFits({ contextLength: 8_000 })).toBe(true);
  expect(judgeContextFits({ contextLength: 128_000 })).toBe(true);
  expect(judgeContextFits({})).toBe(true);
  const small = liveModel("s/small", { contextLength: 4_096, coding: 99 });
  const problem = judgeModelProblem("s/small", [small], (ref) => [ref]);
  expect(problem?.reason).toBe("unknown-model");
  expect(problem?.message.es).toContain("ventana de contexto demasiado pequeña");
  expect(pickJudgeModel([small, liveModel("b/big", { coding: 10 })], [], 1)).toBe("b/big");
});

it("the repair request is still sent when it fits under the cap after the first answer's real cost", async () => {
  const { made, record } = await judgedRace();
  const before = made.beta.requests.length;
  made.beta.setHandler(judging([() => "no json", (letters) => judgeAnswerFor(letters)]));
  const result = await judgeRun(judgeInput(made, record, { model: BETA, maxCostUsd: 1_000 }));
  expect(result.ok).toBe(true);
  expect(made.beta.requests.length).toBe(before + 2);
});

describe("the judge's output room: the most max_tokens in [8,000, 24,000] whose worst case fits the cap", () => {
  const REPAIR_TOKENS = judgePromptTokens(JUDGE_REPAIR_EXTRA_CHARS);
  /** The judge's worst case at `maxTokens`, written out: the first request plus the repair, each answering in full. */
  const worstAt = (model: LiveModelInfo, promptTokens: number, maxTokens: number): number =>
    judgeRequestUsd(model, promptTokens, maxTokens) + judgeRequestUsd(model, promptTokens + REPAIR_TOKENS, maxTokens);
  const cheap = liveModel("c/cheap", { isFree: false, inputPer1M: 0.1, outputPer1M: 0.4, contextLength: 1_000_000 });
  const sonnetLike = liveModel("s/sonnet-like", { isFree: false, inputPer1M: 3, outputPer1M: 15, contextLength: 200_000 });

  it("a cheap model gets the whole room, a free one too; a small window keeps its share at any cap", () => {
    expect(JUDGE_MIN_OUTPUT_TOKENS).toBe(8_000);
    expect(JUDGE_MAX_OUTPUT_TOKENS).toBe(24_000);
    expect(estimateJudgeCost(cheap, { capUsd: JUDGE_DEFAULT_MAX_USD }).maxTokens).toBe(24_000);
    expect(judgeOutputTokens(liveModel("f/free"), 80_000, 0)).toBe(24_000);
    // 0.3 of the window: 15,000 on 50,000 tokens, 6,000 on 20,000 (below the minimum: the window wins), 2,400 on 8,000.
    expect(judgeOutputTokens(liveModel("f/free", { contextLength: 50_000 }), 1_000, 0)).toBe(15_000);
    expect(judgeOutputTokens({ ...cheap, contextLength: 50_000 }, 1_000, 1_000)).toBe(15_000);
    expect(judgeOutputTokens({ ...cheap, contextLength: 20_000 }, 1_000, 1_000)).toBe(6_000);
    expect(judgeOutputTokens({ ...sonnetLike, contextLength: 20_000 }, 1_000, 0.0001)).toBe(6_000);
    expect(judgeOutputTokens({ ...cheap, contextLength: 8_000 }, 1_000, 1_000)).toBe(2_400);
    // A window that is not listed is budgeted as 32,000 tokens: 9,600.
    expect(judgeOutputTokens({ ...cheap, contextLength: undefined }, 1_000, 1_000)).toBe(9_600);
  });

  it("a $3/$15 model under the $0.25 default gets the most that fits, at least 8,000", () => {
    const promptTokens = 1_000;
    const room = judgeOutputTokens(sonnetLike, promptTokens, JUDGE_DEFAULT_MAX_USD);
    expect(room).toBeGreaterThanOrEqual(JUDGE_MIN_OUTPUT_TOKENS);
    expect(room).toBeLessThan(JUDGE_MAX_OUTPUT_TOKENS);
    expect(worstAt(sonnetLike, promptTokens, room)).toBeLessThanOrEqual(JUDGE_DEFAULT_MAX_USD);
    expect(worstAt(sonnetLike, promptTokens, room + 1)).toBeGreaterThan(JUDGE_DEFAULT_MAX_USD);
    const estimate = estimateJudgeCost(sonnetLike, { capUsd: JUDGE_DEFAULT_MAX_USD, promptChars: promptTokens * 3 });
    expect(estimate.maxTokens).toBe(room);
    expect(estimate.worstCaseUsd).toBe(worstAt(sonnetLike, promptTokens, room));
    expect(judgeFitsCap(estimate, JUDGE_DEFAULT_MAX_USD)).toBe(true);
    // Its floor (an empty prompt at 8,000) fits the default cap, so auto may pick it and a race may name it.
    expect(judgeFitsCap(judgeFloorCost(sonnetLike), JUDGE_DEFAULT_MAX_USD)).toBe(true);
    expect(judgeFloorCost(sonnetLike).maxTokens).toBe(JUDGE_MIN_OUTPUT_TOKENS);
  });

  it("the boundaries: exactly 8,000 fits, a sliver less refuses; exactly 24,000 fits, a sliver less gives less", () => {
    const promptTokens = 2_000;
    const atMin = worstAt(sonnetLike, promptTokens, JUDGE_MIN_OUTPUT_TOKENS);
    expect(judgeOutputTokens(sonnetLike, promptTokens, atMin)).toBe(JUDGE_MIN_OUTPUT_TOKENS);
    expect(judgeFitsCap(estimateJudgeCost(sonnetLike, { capUsd: atMin, promptChars: promptTokens * 3 }), atMin)).toBe(true);
    // A sliver under it: nothing fits. The minimum stays, with its worst case, so the refusal names the cap that would pass.
    const under = estimateJudgeCost(sonnetLike, { capUsd: atMin - 1e-9, promptChars: promptTokens * 3 });
    expect(under.maxTokens).toBe(JUDGE_MIN_OUTPUT_TOKENS);
    expect(under.worstCaseUsd).toBe(atMin);
    expect(judgeFitsCap(under, atMin - 1e-9)).toBe(false);
    const atMax = worstAt(sonnetLike, promptTokens, JUDGE_MAX_OUTPUT_TOKENS);
    expect(judgeOutputTokens(sonnetLike, promptTokens, atMax)).toBe(JUDGE_MAX_OUTPUT_TOKENS);
    expect(judgeOutputTokens(sonnetLike, promptTokens, atMax * 10)).toBe(JUDGE_MAX_OUTPUT_TOKENS);
    expect(judgeOutputTokens(sonnetLike, promptTokens, atMax - 1e-9)).toBe(JUDGE_MAX_OUTPUT_TOKENS - 1);
  });

  it("a model that cannot fit 8,000 under the cap is refused, and auto skips it", () => {
    // An empty prompt at 8,000 tokens already costs 2 × 8,000 × $15 / 1M = $0.24 plus the repair's echo: over $0.20.
    const floor = judgeFloorCost(sonnetLike);
    expect(judgeFitsCap(floor, 0.2)).toBe(false);
    const estimate = estimateJudgeCost(sonnetLike, { capUsd: 0.2, promptChars: 3_000 });
    expect(estimate.maxTokens).toBe(JUDGE_MIN_OUTPUT_TOKENS);
    expect(judgeFitsCap(estimate, 0.2)).toBe(false);
    expect(pickJudgeModel([sonnetLike], [], 0.2)).toBeUndefined();
    expect(pickJudgeModel([sonnetLike, cheap], [], 0.2)).toBe(cheap.ref);
    // An unknown price never fits, whatever the room.
    const unknown = estimateJudgeCost(liveModel("u/m", { isFree: false, priceUnknown: true }), { capUsd: 1_000 });
    expect(unknown).toMatchObject({ priceKnown: false, maxTokens: JUDGE_MIN_OUTPUT_TOKENS, worstCaseUsd: Number.POSITIVE_INFINITY });
  });

  it("prices a long-prompt tier only the repair crosses", () => {
    const HAIKU = "anthropic/claude-haiku-5-5";
    const profile = modelCostProfile(HAIKU);
    const long = profile.longPrompt;
    if (long === undefined) throw new Error("Claude Haiku 5.5 has a long-prompt tier");
    const haiku = liveModel(HAIKU, { isFree: false, inputPer1M: profile.inputPer1M, outputPer1M: profile.outputPer1M, contextLength: 200_000 });
    // The first prompt stays under the tier (× JUDGE_TIER_MARGIN), the repair's passes it.
    const promptTokens = Math.floor(long.abovePromptTokens / JUDGE_TIER_MARGIN);
    expect((promptTokens + REPAIR_TOKENS) * JUDGE_TIER_MARGIN).toBeGreaterThan(long.abovePromptTokens);
    const handWorst = (maxTokens: number): number =>
      (promptTokens * profile.inputPer1M + maxTokens * profile.outputPer1M
        + (promptTokens + REPAIR_TOKENS) * long.inputPer1M + maxTokens * long.outputPer1M) / 1_000_000;
    const capUsd = (handWorst(JUDGE_MIN_OUTPUT_TOKENS) + handWorst(JUDGE_MAX_OUTPUT_TOKENS)) / 2;
    const room = judgeOutputTokens(haiku, promptTokens, capUsd);
    expect(room).toBeGreaterThan(JUDGE_MIN_OUTPUT_TOKENS);
    expect(room).toBeLessThan(JUDGE_MAX_OUTPUT_TOKENS);
    expect(handWorst(room)).toBeLessThanOrEqual(capUsd + 1e-12);
    expect(handWorst(room + 1)).toBeGreaterThan(capUsd);
  });

  it("the first request and the repair both carry the max_tokens the confirmed worst case was priced with", async () => {
    const { made, record } = await judgedRace();
    const live = LIVE.map((model) => (model.ref === BETA ? { ...model, inputPer1M: 3, outputPer1M: 15, contextLength: 200_000 } : model));
    const ready = await prepareJudge({ record, model: BETA, gateway: made.gateway, liveModels: live, lang: "en", maxCostUsd: 0.3 });
    if (!ready.ok) throw new Error(ready.reason);
    // Fitted between the bounds by the $0.30 cap: neither constant.
    expect(ready.maxTokens).toBe(ready.estimate.maxTokens);
    expect(ready.maxTokens).toBeGreaterThan(JUDGE_MIN_OUTPUT_TOKENS);
    expect(ready.maxTokens).toBeLessThan(JUDGE_MAX_OUTPUT_TOKENS);
    expect(ready.estimate.worstCaseUsd).toBeLessThanOrEqual(0.3);
    const before = made.beta.requests.length;
    made.beta.setHandler(judging([() => "no json", (letters) => judgeAnswerFor(letters)]));
    const result = await sendJudge({ ...judgeInput(made, record, { model: BETA, liveModels: live, maxCostUsd: 0.3 }) }, ready);
    expect(result.ok).toBe(true);
    const sent = made.beta.requests.slice(before).map((request) => request.body.max_tokens);
    expect(sent).toEqual([ready.maxTokens, ready.maxTokens]);
  });
});
