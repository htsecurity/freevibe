import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultArenaModels, estimateWorstCase, parseArenaSpec, pickDefaultModels, startArena } from "../src/arena/index.js";
import { LIMIT_EXIT_CODE, type HeadlessResult } from "../src/agent/headless.js";
import type { TurnSummary } from "../src/agent/types.js";
import { stopReasonOf } from "../src/arena/lane.js";
import { modelProblems } from "../src/arena/models.js";
import { ALPHA, arenaRig, BETA, LIVE, liveModel, type ArenaRig } from "./helpers/arena-fixtures.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(): Promise<ArenaRig> {
  const made = await arenaRig({ "a.txt": "a\n" });
  cleanup.push(made.close);
  return made;
}

it("parseArenaSpec fills the default caps and splits the cost cap evenly", () => {
  const parsed = parseArenaSpec({ task: "Build it", models: ["a/x", "b/y", "c/z"] });
  expect(parsed).toMatchObject({ ok: true, spec: { caps: { maxCostUsd: 1, maxRequests: 40, minutes: 10, checkSeconds: 120 } } });
  if (parsed.ok) expect(parsed.spec.caps.maxCostPerLaneUsd).toBeCloseTo(1 / 3, 5);
  expect(parseArenaSpec({ task: "x", models: ["a/x"], caps: { maxCostUsd: 2, maxCostPerLaneUsd: 0.5 } })).toMatchObject({ ok: true, spec: { caps: { maxCostUsd: 2, maxCostPerLaneUsd: 0.5 } } });
});

it("parseArenaSpec refuses bad input by field name only", () => {
  const bad = parseArenaSpec({ task: "", models: ["a/x", "a/x"], extra: 1, caps: { maxCostUsd: -1 } });
  expect(bad.ok).toBe(false);
  if (!bad.ok && bad.error.code === "invalid-spec") expect([...bad.error.fields].sort()).toEqual(["(root)", "caps.maxCostUsd", "models", "task"]);
  expect(parseArenaSpec({ task: "x", models: Array.from({ length: 7 }, (_, i) => `p/m${i}`) }).ok).toBe(false);
  expect(parseArenaSpec({ task: "x", models: ["nomodel"] }).ok).toBe(false);
});

it("modelProblems: unknown, not tool-capable or ineligible models, and names that route to more than one model", () => {
  const live = [liveModel("a/x"), liveModel("a/notools", { supportsTools: false }), liveModel("a/old", { eligible: false })];
  const self = (ref: string): readonly string[] => [ref];
  expect(modelProblems(["a/x"], live, self)).toBeUndefined();
  expect(modelProblems(["a/x", "a/notools", "a/old", "z/q"], live, self)).toMatchObject({ code: "unknown-model", models: ["a/notools", "a/old", "z/q"] });
  expect(modelProblems(["a/x"], live, () => ["a/x", "b/y"])).toMatchObject({ code: "not-pinnable", models: ["a/x"] });
});

it("pickDefaultModels: one per provider, free first, best coder first", () => {
  const live = [
    liveModel("a/weak-free", { coding: 10 }),
    liveModel("a/strong-free", { coding: 50 }),
    liveModel("b/paid", { isFree: false, coding: 90 }),
    liveModel("c/free", { coding: 30 }),
    liveModel("d/local", { keyState: "local", coding: 99 }),
    liveModel("e/notools", { supportsTools: false, coding: 99 }),
  ];
  expect(pickDefaultModels(live)).toEqual(["a/strong-free", "c/free", "b/paid"]);
  expect(pickDefaultModels(live, 1)).toEqual(["a/strong-free"]);
});

describe("defaultArenaModels: the lanes a race starts with when no models are named", () => {
  const cli = { minLanes: 2, fillFromLocal: false, fillWithPaid: false } as const;

  it("one model per provider when two or more providers are ready (pickDefaultModels)", () => {
    const live = [liveModel("a/x", { coding: 50 }), liveModel("a/y", { coding: 40 }), liveModel("b/z", { coding: 10 })];
    expect(defaultArenaModels(live, cli)).toEqual(["a/x", "b/z"]);
  });

  it("fills to two distinct models from one provider, free first, never a local, ineligible or tool-less model", () => {
    const live = [
      liveModel("kilo/paid", { isFree: false, coding: 90 }),
      liveModel("kilo/weak-free", { coding: 10 }),
      liveModel("kilo/strong-free", { coding: 50 }),
      liveModel("ollama/loc", { keyState: "local", coding: 99 }),
      liveModel("kilo/notools", { supportsTools: false, coding: 99 }),
      liveModel("kilo/old", { eligible: false, coding: 99 }),
    ];
    expect(defaultArenaModels(live, cli)).toEqual(["kilo/strong-free", "kilo/weak-free"]);
  });

  it("never fills with a paid model: one free plus paid ones from one provider gives the free one alone (the web still fills)", () => {
    const live = [liveModel("openrouter/free-one", { coding: 20 }), liveModel("openrouter/paid-big", { isFree: false, coding: 90 })];
    expect(defaultArenaModels(live, cli)).toEqual(["openrouter/free-one"]);
    expect(defaultArenaModels(live, { minLanes: 2, fillFromLocal: true, fillWithPaid: true })).toEqual(["openrouter/free-one", "openrouter/paid-big"]);
  });

  it("keeps a paid base pick as it is and adds no second paid model (one provider with paid models only)", () => {
    const live = [liveModel("anthropic/big", { isFree: false, coding: 90 }), liveModel("anthropic/small", { isFree: false, coding: 60 })];
    expect(defaultArenaModels(live, cli)).toEqual(["anthropic/big"]);
  });

  it("keeps one lane when only one model can race, and none when nothing can", () => {
    expect(defaultArenaModels([liveModel("kilo/only"), liveModel("ollama/loc", { keyState: "local" })], cli)).toEqual(["kilo/only"]);
    expect(defaultArenaModels([], cli)).toEqual([]);
  });

  it("with fillFromLocal, the fill ranks every capable model as the web picker does (shown name breaks ties)", () => {
    const web = { minLanes: 2, fillFromLocal: true, fillWithPaid: true } as const;
    expect(defaultArenaModels([liveModel("kilo/a", { coding: 40 }), liveModel("kilo/b", { coding: 30 }), liveModel("ollama/loc", { keyState: "local", coding: 99 })], web)).toEqual(["ollama/loc", "kilo/a"]);
    expect(defaultArenaModels([liveModel("kilo/z-ref", { displayName: "Able" }), liveModel("kilo/a-ref", { displayName: "Zed" })], web)).toEqual(["kilo/z-ref", "kilo/a-ref"]);
  });
});

it("estimateWorstCase: free lanes cost nothing, paid lanes up to their cap, never above the arena cap", () => {
  const parsed = parseArenaSpec({ task: "x", models: [ALPHA, BETA], caps: { maxCostUsd: 1 } });
  if (!parsed.ok) throw new Error("bad spec");
  const estimate = estimateWorstCase(parsed.spec, LIVE);
  expect(estimate).toMatchObject({ worstCaseUsd: 0.5, needsConfirmation: true });
  expect(estimate.lanes.map((lane) => [lane.model, lane.isFree, lane.capUsd])).toEqual([[ALPHA, true, 0], [BETA, false, 0.5]]);
  const free = parseArenaSpec({ task: "x", models: [ALPHA] });
  if (!free.ok) throw new Error("bad spec");
  expect(estimateWorstCase(free.spec, LIVE)).toMatchObject({ worstCaseUsd: 0, needsConfirmation: false });
});

it("startArena refuses before spending anything: unknown model, a route alias, a bad folder or copies folder", async () => {
  const made = await rig();
  const deps = { gateway: made.gateway, liveModels: LIVE, lang: "en" as const };
  const unknown = await startArena({ task: "x", models: [ALPHA, "alpha/ghost"] }, deps);
  expect(unknown).toMatchObject({ ok: false, error: { code: "unknown-model", models: ["alpha/ghost"] } });
  // freevibe/coder is a route over several providers: even listed as live, it is not one pinned model.
  const alias = await startArena({ task: "x", models: ["freevibe/coder"] }, { ...deps, liveModels: [...LIVE, liveModel("freevibe/coder")] });
  expect(alias).toMatchObject({ ok: false, error: { code: "not-pinnable" } });
  expect(await startArena({ task: "x", models: [ALPHA], projectRoot: join(made.project.base, "missing") }, deps)).toMatchObject({ ok: false, error: { code: "folder" } });
  expect(await startArena({ task: "x", models: [ALPHA], projectRoot: made.project.home }, deps)).toMatchObject({ ok: false, error: { code: "folder" } });
  process.env.FREEVIBE_ARENA_DIR = join(made.project.home, "copies");
  expect(await startArena({ task: "x", models: [ALPHA] }, deps)).toMatchObject({ ok: false, error: { code: "copies-folder" } });
  process.env.FREEVIBE_ARENA_DIR = join(made.project.root, "copies");
  expect(await startArena({ task: "x", models: [ALPHA], projectRoot: made.project.root }, deps)).toMatchObject({ ok: false, error: { code: "copies-folder" } });
  expect(made.alpha.requests).toHaveLength(0);
  expect(made.beta.requests).toHaveLength(0);
});

it("stopReasonOf: a finished turn is done, else the arena's reason wins, then what runHeadless reported", () => {
  const ran = (stoppedBy: TurnSummary["stoppedBy"], code = 1): HeadlessResult => ({
    code, refusedProjectTask: false, refusedActions: [], summary: { requests: 1, byProvider: {}, filesChanged: [], commandsRun: 0, ms: 1, ...(stoppedBy === undefined ? {} : { stoppedBy }) },
  });
  expect(stopReasonOf("arena-cap", ran("done", 0))).toBe("done");
  expect(stopReasonOf("arena-cap", ran("user"))).toBe("arena-cap");
  expect(stopReasonOf("user", undefined)).toBe("user");
  expect(stopReasonOf(undefined, undefined)).toBe("crashed");
  expect(stopReasonOf(undefined, ran("done", 3))).toBe("done");
  expect(stopReasonOf(undefined, ran("budget"))).toBe("lane-cap");
  expect(stopReasonOf(undefined, ran("step-cap", LIMIT_EXIT_CODE))).toBe("requests");
  expect(stopReasonOf(undefined, ran("user", LIMIT_EXIT_CODE))).toBe("time");
  expect(stopReasonOf(undefined, ran("quota", 4))).toBe("quota");
  expect(stopReasonOf(undefined, ran("error"))).toBe("error");
});
