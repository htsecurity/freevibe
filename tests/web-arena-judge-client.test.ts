/**
 * The arena AI judge's pure client modules (judge-design "Web"): the wire checks for a verdict (a malformed
 * verdict is dropped, never the run), the models answer's judge part (malformed: left out, the race form
 * keeps working), and the panel's figures (the remembered judge only while it is offered, the cost shown,
 * the lane order, the judge's `[A]` letters turned into model names). The DOM itself has no unit test
 * (vitest runs in node, as for the rest of the arena page).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ArenaJudgeWire, ArenaRunWire } from "../src/web/protocol-arena.js";
import { historyOf, judgeOf, modelsOf, runOf } from "../web/arena/checks.js";
import { initialJudge, judgeCost, judgeLaneOf, judgeLaneOrder, laneModelName, namedText, type JudgeChoices } from "../web/arena/judge-format.js";
import { ARENA_EN, ARENA_ES } from "../web/i18n-arena.js";
import { usdUpTo } from "../web/arena/model.js";
import type { EmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { judgeModelProblem, pickJudgeModel, JUDGE_DEFAULT_MAX_USD } from "../src/arena/index.js";
import { judgeChoices, usdUpToText } from "../src/web/arena/judge-route.js";
import { liveModel } from "./helpers/arena-fixtures.js";

const RUN_ID = "20261210-194700-a1b2c3";

const VERDICT: ArenaJudgeWire = {
  model: "alpha/alpha-coder", servedBy: "alpha/alpha-coder", at: 1_765_000_000_000, lang: "es", costUsd: 0, promptTokens: 1200, completionTokens: 300,
  truncated: false, winner: 2, summary: "[A] hace lo que pide la tarea; [B] no tiene título.",
  lanes: [
    { lane: 1, letter: "B", score: 4, verdict: "Le falta el título.", strengths: ["Ordenado"], problems: ["Sin <h1>"] },
    { lane: 2, letter: "A", score: 9, verdict: "Completo.", strengths: ["Accesible"], problems: [] },
  ],
};

const RUN = {
  runId: RUN_ID, task: "Haz una página.", models: ["alpha/alpha-coder", "beta/beta-coder"], caps: { maxCostUsd: 1, maxCostPerLaneUsd: 0.5, maxRequests: 40, minutes: 10 },
  startedAt: 1, capUsd: 1, totalCostUsd: 0, live: false, lanes: [],
};

const MODELS = {
  models: [{ ref: "alpha/a", name: "a", provider: "alpha", providerName: "ALPHA", free: true, inPer1M: 0, outPer1M: 0 }],
  defaults: ["alpha/a"], minLanes: 2, maxLanes: 6, caps: { maxCostUsd: 1, maxCostPerLaneUsd: 1, maxRequests: 40, minutes: 10 }, projects: [], checkAllowed: true,
};

describe("judgeOf", () => {
  it("keeps a well-formed verdict field by field and drops unknown fields", () => {
    expect(judgeOf({ ...VERDICT, extra: "x" })).toEqual(VERDICT);
    const noWinner = { ...VERDICT, winner: undefined };
    expect(judgeOf(JSON.parse(JSON.stringify(noWinner)))?.winner).toBeUndefined();
  });

  it("refuses a malformed verdict", () => {
    const lane = VERDICT.lanes[0];
    const bad: unknown[] = [
      null, "verdict", { ...VERDICT, lanes: [] }, { ...VERDICT, winner: 3 }, { ...VERDICT, winner: "2" }, { ...VERDICT, lang: "fr" },
      { ...VERDICT, costUsd: -1 }, { ...VERDICT, truncated: "no" }, { ...VERDICT, summary: 5 }, { ...VERDICT, model: undefined },
      { ...VERDICT, lanes: [{ ...lane, score: 11 }] }, { ...VERDICT, lanes: [{ ...lane, score: 4.5 }] }, { ...VERDICT, lanes: [{ ...lane, letter: "G" }] },
      { ...VERDICT, lanes: [{ ...lane, letter: "AB" }] }, { ...VERDICT, lanes: [{ ...lane, problems: [1] }] }, { ...VERDICT, lanes: [lane, { ...lane, letter: "C" }] },
      { ...VERDICT, lanes: [lane, { ...lane, lane: 2 }] },
    ];
    for (const value of bad) expect(judgeOf(value), JSON.stringify(value)).toBeUndefined();
  });

  it("a run keeps its verdict, and a malformed verdict is dropped without dropping the run", () => {
    expect(runOf({ ...RUN, judge: VERDICT })?.judge).toEqual(VERDICT);
    const run: ArenaRunWire | undefined = runOf({ ...RUN, judge: { ...VERDICT, winner: 7 } });
    expect(run?.runId).toBe(RUN_ID);
    expect(run?.judge).toBeUndefined();
  });
});

describe("modelsOf and the judge models", () => {
  const judges = [
    { ref: "alpha/a", name: "a", providerName: "ALPHA", free: true, worstCaseUsd: 0, floorUsd: 0 },
    { ref: "beta/b", name: "b", providerName: "BETA", free: false, worstCaseUsd: 1.5, floorUsd: 0.2 },
  ];

  it("keeps the judge list, the default and the cap", () => {
    expect(modelsOf({ ...MODELS, judges, judgeDefault: "alpha/a", judgeCapUsd: 0.25 })).toMatchObject({ judges, judgeDefault: "alpha/a", judgeCapUsd: 0.25 });
  });

  it("a malformed judge part is left out and the race form still gets its models; a default not offered is dropped", () => {
    for (const extra of [{ judges: "x", judgeCapUsd: 0.25 }, { judges: [{ ...judges[0], worstCaseUsd: null }], judgeCapUsd: 0.25 }, { judges: [{ ...judges[0], floorUsd: undefined }], judgeCapUsd: 0.25 }, { judges }, { judges, judgeCapUsd: -1 }]) {
      const wire = modelsOf({ ...MODELS, ...extra });
      expect(wire?.models.length, JSON.stringify(extra)).toBe(1);
      expect(wire?.judges).toBeUndefined();
    }
    expect(modelsOf({ ...MODELS, judges, judgeDefault: "gamma/c", judgeCapUsd: 0.25 })?.judgeDefault).toBeUndefined();
    expect(modelsOf(MODELS)?.judges).toBeUndefined();
  });
});

describe("the judge panel's figures", () => {
  const choices: JudgeChoices = {
    judges: [
      { ref: "beta/b", name: "b", providerName: "BETA", free: false, worstCaseUsd: 1.5, floorUsd: 0.2 },
      { ref: "alpha/a", name: "a", providerName: "ALPHA", free: true, worstCaseUsd: 0, floorUsd: 0 },
      { ref: "gamma/c", name: "c", providerName: "GAMMA", free: false, worstCaseUsd: 0.04, floorUsd: 0.01 },
      { ref: "delta/d", name: "d", providerName: "DELTA", free: false, worstCaseUsd: 30, floorUsd: 4 },
    ],
    judgeDefault: "alpha/a", capUsd: 0.25,
  };

  it("starts on the remembered judge only while it is offered and fits the cap, else the default, else the first that fits", () => {
    expect(initialJudge(choices, "gamma/c")).toBe("gamma/c");
    expect(initialJudge(choices, "gone/model")).toBe("alpha/a");
    expect(initialJudge(choices, "delta/d")).toBe("alpha/a");
    expect(initialJudge(choices, null)).toBe("alpha/a");
    expect(initialJudge({ judges: choices.judges, capUsd: 0.25 }, "<script>")).toBe("beta/b");
    expect(initialJudge({ judges: choices.judges.slice(3), capUsd: 0.25 }, "delta/d")).toBeUndefined();
    expect(initialJudge({ judges: [], capUsd: 0.25 }, "alpha/a")).toBeUndefined();
  });

  it("without a remembered judge, prefers an `auto` model that did not race in this run, as the engine's pick does", () => {
    const marked: JudgeChoices = {
      judges: choices.judges.map((model) => (model.ref === "beta/b" || model.ref === "gamma/c" ? { ...model, auto: true as const } : model)),
      judgeDefault: "beta/b", capUsd: 0.25,
    };
    expect(initialJudge(marked, null, [])).toBe("beta/b");
    expect(initialJudge(marked, null, ["beta/b", "alpha/a"])).toBe("gamma/c");
    // Every `auto` model raced: the strongest of them still beats a model `auto` would never pick.
    expect(initialJudge(marked, null, ["beta/b", "gamma/c"])).toBe("beta/b");
    // A remembered choice still wins while it is offered and fits.
    expect(initialJudge(marked, "alpha/a", ["beta/b"])).toBe("alpha/a");
    // No `auto` model at all: the first that fits and did not race.
    expect(initialJudge({ judges: choices.judges, capUsd: 0.25 }, null, ["beta/b"])).toBe("alpha/a");
  });

  it("starts on the same judge the engine's `auto` picks, from the server's real list, whoever raced", () => {
    const live = [
      liveModel("free/weak", { coding: 40, general: 40 }),
      liveModel("free/strong", { coding: 80, general: 70 }),
      liveModel("free/also-strong", { coding: 80, general: 70 }),
      liveModel("cheap/strongest", { coding: 95, general: 90, isFree: false, inputPer1M: 0.01, outputPer1M: 0.01 }),
      liveModel("pricey/top", { coding: 99, general: 99, isFree: false, inputPer1M: 100, outputPer1M: 100 }),
      liveModel("local/model", { coding: 99, keyState: "local", supportsTools: true }),
    ];
    const gateway = { localWindow: () => undefined } as unknown as EmbeddedGateway;
    const targets = (ref: string): readonly string[] => [ref];
    const wire = judgeChoices({ gateway, live, targets });
    const choices: JudgeChoices = { judges: wire.judges ?? [], capUsd: wire.judgeCapUsd ?? 0, ...(wire.judgeDefault !== undefined ? { judgeDefault: wire.judgeDefault } : {}) };
    const pinnable = (ref: string): boolean => judgeModelProblem(ref, live, targets) === undefined;
    for (const racing of [[], ["cheap/strongest"], ["cheap/strongest", "free/strong"], ["cheap/strongest", "free/strong", "free/also-strong", "free/weak"]]) {
      const picked = pickJudgeModel(live, racing, JUDGE_DEFAULT_MAX_USD, undefined, pinnable);
      expect(picked).toBeDefined();
      expect(initialJudge(choices, null, racing), racing.join(",")).toBe(picked);
    }
  });

  it("shows a judge as free, or up to its worst case and never more than the cap", () => {
    const [beta, alpha, gamma, delta] = choices.judges;
    if (beta === undefined || alpha === undefined || gamma === undefined || delta === undefined) throw new Error("missing judges");
    expect(judgeCost(alpha, 0.25)).toEqual({ kind: "free" });
    expect(judgeCost(gamma, 0.25)).toEqual({ kind: "paid", upToUsd: 0.04 });
    expect(judgeCost(beta, 0.25)).toEqual({ kind: "paid", upToUsd: 0.25 });
    // Its answers alone could pass the cap: the server would refuse it, so the page says so.
    expect(judgeCost(delta, 0.25)).toEqual({ kind: "over-cap", capUsd: 0.25 });
  });

  it("lists the winner first, then the best score, and finds a lane's line", () => {
    const three: ArenaJudgeWire = { ...VERDICT, winner: 1, lanes: [...VERDICT.lanes, { lane: 3, letter: "C", score: 9, verdict: "Bien.", strengths: [], problems: [] }] };
    expect(judgeLaneOrder(three).map((lane) => lane.lane)).toEqual([1, 2, 3]);
    expect(judgeLaneOrder(VERDICT).map((lane) => lane.lane)).toEqual([2, 1]);
    expect(judgeLaneOf(VERDICT, 2)?.score).toBe(9);
    expect(judgeLaneOf(VERDICT, 5)).toBeUndefined();
    expect(judgeLaneOf(undefined, 1)).toBeUndefined();
  });

  it("turns the judge's entry letters into the models' names, as plain text", () => {
    const modelOf = (lane: number): string | undefined => ({ 1: "alpha/alpha-coder", 2: "beta/<b>coder" } as Record<number, string>)[lane];
    expect(namedText(VERDICT.summary, VERDICT, modelOf)).toBe("<b>coder hace lo que pide la tarea; alpha-coder no tiene título.");
    expect(namedText("[C] y [a] y [AB]", VERDICT, modelOf)).toBe("[C] y [a] y [AB]");
  });

  it("also names a bare \"Entry B\" or \"la entrada A\" the judge slipped into, never a lone lowercase letter", () => {
    const modelOf = (lane: number): string | undefined => ({ 1: "alpha/alpha-coder", 2: "beta/beta-coder" } as Record<number, string>)[lane];
    expect(namedText("Entry B lacks a title; ENTRY A is complete.", VERDICT, modelOf)).toBe("alpha-coder lacks a title; beta-coder is complete.");
    expect(namedText("La entrada A gana a la entrada B.", VERDICT, modelOf)).toBe("La beta-coder gana a la alpha-coder.");
    expect(namedText("una entrada a medias; entry Bx", VERDICT, modelOf)).toBe("una entrada a medias; entry Bx");
  });

  it("adds the provider when two lanes show the same short name, so praise and blame never read alike", () => {
    const twins = ["groq/gpt-oss-120b", "cerebras/gpt-oss-120b", "alpha/alpha-coder"];
    expect(laneModelName("groq/gpt-oss-120b", twins)).toBe("gpt-oss-120b · groq");
    expect(laneModelName("alpha/alpha-coder", twins)).toBe("alpha-coder");
    const modelOf = (lane: number): string | undefined => ({ 1: "groq/gpt-oss-120b", 2: "cerebras/gpt-oss-120b" } as Record<number, string>)[lane];
    expect(namedText(VERDICT.summary, VERDICT, modelOf)).toBe("gpt-oss-120b · cerebras hace lo que pide la tarea; gpt-oss-120b · groq no tiene título.");
  });
});

describe("the history's AI judge", () => {
  const run = { runId: RUN_ID, task: "t", done: true, models: ["alpha/a", "beta/b"], createdAt: 1, totalCostUsd: 0.1, winner: "alpha/a" };
  const row = { model: "alpha/a", runs: 2, wins: 1, judgeWins: 2, finished: 2, finishRate: 1, medianCostUsd: 0.05, medianMs: 1000 };

  it("keeps each run's judge pick and the leaderboard's judge wins apart from the votes", () => {
    const history = historyOf({ runs: [{ ...run, judge: { model: "gamma/c", pick: "beta/b" } }, { ...run, runId: "20261210-194701-a1b2c4", judge: { model: "gamma/c" } }], leaderboard: [row] });
    expect(history?.runs[0]?.judge).toEqual({ model: "gamma/c", pick: "beta/b" });
    expect(history?.runs[0]?.winner).toBe("alpha/a");
    expect(history?.runs[1]?.judge).toEqual({ model: "gamma/c" });
    expect(history?.leaderboard[0]).toMatchObject({ wins: 1, judgeWins: 2 });
  });

  it("drops a malformed judge pick but keeps the run; a leaderboard row needs its judge wins", () => {
    expect(historyOf({ runs: [{ ...run, judge: { model: 3 } }], leaderboard: [] })?.runs[0]?.judge).toBeUndefined();
    expect(historyOf({ runs: [{ ...run, judge: { model: "g/c", pick: 1 } }], leaderboard: [] })?.runs[0]).toBeDefined();
    expect(historyOf({ runs: [], leaderboard: [{ ...row, judgeWins: undefined }] })).toBeUndefined();
  });

  it("the leaderboard says that wins come from your votes, and its judge column is named", () => {
    expect(ARENA_ES.arLeaderboardNote).toContain("tus votos");
    expect(ARENA_EN.arLeaderboardNote).toContain("your votes");
    expect(ARENA_EN.arLbJudge).toBe("AI judge");
  });
});

describe("the judge's words and styles", () => {
  it("every judge string exists in es and en", () => {
    const keys = Object.keys(ARENA_ES).filter((key) => key.startsWith("arJudge"));
    expect(keys.length).toBeGreaterThan(20);
    for (const key of keys) expect(ARENA_EN[key as keyof typeof ARENA_EN].trim(), key).not.toBe("");
    expect(ARENA_ES.arJudgeAsk).toBe("Que lo juzgue una IA");
    expect(ARENA_ES.arJudgeBusy).toBe("Leyendo lo que hizo cada modelo…");
  });

  it("the panel's styles use theme tokens, stop the spinner for reduced motion and fit a phone", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "web", "styles", "arena.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).toContain(".ar-judge {");
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain(".ar-spinner { animation: none;");
    const phone = css.slice(css.indexOf("@media (max-width: 899px)"), css.indexOf("@media (prefers-reduced-motion"));
    expect(phone).toContain(".ar-judge-field");
  });
});

describe("the worst case the user says yes to", () => {
  it("is rounded up, never down, so the judge never stays within more than the figure shown", () => {
    expect(usdUpTo(0.0149)).toBe("$0.02");
    expect(usdUpTo(0.0249)).toBe("$0.03");
    expect(usdUpTo(0.1149)).toBe("$0.12");
    expect(usdUpTo(0.0117)).toBe("$0.02");
    // Exact cents stay as they are (0.07 * 100 is 7.000000000000001 in floating point).
    expect(usdUpTo(0.07)).toBe("$0.07");
    expect(usdUpTo(0.14)).toBe("$0.14");
    expect(usdUpTo(0.25)).toBe("$0.25");
    expect(usdUpTo(1.1)).toBe("$1.10");
    // Under a cent: four decimals, also rounded up.
    expect(usdUpTo(0.00991)).toBe("$0.0100");
    expect(usdUpTo(0.00123456)).toBe("$0.0013");
    expect(usdUpTo(0)).toBe("$0.00");
    expect(usdUpTo(Number.NaN)).toBe("$0.00");
    // The server's own confirmPaid figure rounds the same way.
    for (const value of [0.0149, 0.0249, 0.07, 0.25, 0.00991, 0.00123456, 18.499]) expect(usdUpToText(value)).toBe(usdUpTo(value));
    for (let cents = 1; cents < 2_600; cents += 7) {
      const value = cents / 10_000 + 0.00003;
      expect(Number(usdUpTo(value).slice(1))).toBeGreaterThanOrEqual(value);
    }
  });
});
