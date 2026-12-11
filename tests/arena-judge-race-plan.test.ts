/**
 * The race's judge, checked before the race and retried after it, and the worst case a Claude judge is
 * confirmed at, on the real engine with the offline mock providers (nothing reaches a real model): a
 * task too long for the judge's context refuses the race before it starts (and `auto` skips such a
 * model), the command printed after an over-cap refusal names the race's own model and a cap that holds
 * the real prompt, and the first request alone stays within the confirmed worst case even when the
 * provider counts the prompt up to twice as dense as the estimate (the long-prompt tier, the cache write).
 */
import { afterEach, describe, expect, it } from "vitest";
import { estimateCallCostUsdCached, modelCostProfile } from "../src/agent/orchestrator/pricing.js";
import { prepareJudge, JUDGE_DEFAULT_MAX_USD } from "../src/arena/index.js";
import { estimateJudgeCost } from "../src/arena/judge-model.js";
import type { ArenaIo } from "../src/commands/arena-io.js";
import { judgeAfterRace, raceJudgePlan } from "../src/commands/arena-judge.js";
import { setLang } from "../src/lib/lang.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createTheme } from "../src/tui/theme.js";
import { ALPHA, arenaRig, BETA, finishedRace, LIVE, liveModel, writeStep, type ArenaRig } from "./helpers/arena-fixtures.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(): Promise<ArenaRig> {
  const made = await arenaRig({ "readme.md": "hi\n" });
  cleanup.push(made.close);
  return made;
}

/** About 11,000 characters: well under the task limit, too long for an 8k-context judge with two entries. */
const LONG_TASK = "Build a landing page for a bakery. ".repeat(320);
const withAlpha = (over: Partial<LiveModelInfo>): readonly LiveModelInfo[] => LIVE.map((model) => (model.ref === ALPHA ? { ...model, ...over } : model));

describe("a task too long for the judge's context", () => {
  it("refuses the race before it starts, and the same judge with a short task is fine", async () => {
    setLang("en");
    const made = await rig();
    const small = withAlpha({ contextLength: 8_192 });
    const refused = raceJudgePlan(ALPHA, 0.25, small, made.gateway, { task: LONG_TASK, models: [ALPHA, BETA] });
    expect(refused.ok).toBe(false);
    if (refused.ok) throw new Error("not refused");
    expect(refused.message.en).toContain("The task is too long for this judge's context");
    expect(refused.message.es).toContain("La tarea es demasiado larga para el contexto de este juez");
    expect(raceJudgePlan(ALPHA, 0.25, small, made.gateway, { task: "Build a landing page.", models: [ALPHA, BETA] }).ok).toBe(true);
    // The same long task fits a large context.
    expect(raceJudgePlan(ALPHA, 0.25, LIVE, made.gateway, { task: LONG_TASK, models: [ALPHA, BETA] }).ok).toBe(true);
    expect(made.alpha.requests).toHaveLength(0);
  });

  it("is the arithmetic prepareJudge uses after the race (the two never disagree)", async () => {
    const made = await rig();
    const record = await finishedRace(made, [writeStep("index.html", "<h1>One</h1>\n")], [writeStep("index.html", "<h1>Two</h1>\n")], { task: LONG_TASK });
    const small = withAlpha({ contextLength: 8_192 });
    const after = await prepareJudge({ record, model: ALPHA, gateway: made.gateway, liveModels: small, lang: "en" });
    expect(after).toMatchObject({ ok: false, reason: "task-too-long" });
    expect(raceJudgePlan(ALPHA, 0.25, small, made.gateway, { task: LONG_TASK, models: record.spec.models }).ok).toBe(false);
  });

  it("auto skips a model whose context the task would fill, and says so when no model has room", async () => {
    setLang("en");
    const made = await rig();
    // Alpha codes better but has a small context; beta (free here) has room.
    const live = [liveModel(ALPHA, { contextLength: 8_192, coding: 90 }), liveModel(BETA, { contextLength: 128_000, coding: 40 })];
    const short = raceJudgePlan("auto", 0.25, live, made.gateway, { task: "Build a landing page.", models: [ALPHA, BETA] });
    expect(short.ok && short.plan.model).toBe(ALPHA);
    const long = raceJudgePlan("auto", 0.25, live, made.gateway, { task: LONG_TASK, models: [ALPHA, BETA] });
    expect(long.ok && long.plan.model).toBe(BETA);
    const none = raceJudgePlan("auto", 0.25, [live[0] ?? liveModel(ALPHA)], made.gateway, { task: LONG_TASK, models: [ALPHA, BETA] });
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.message.en).toContain("The task is too long for this judge's context");
  });
});

interface Captured {
  readonly io: ArenaIo;
  readonly out: string[];
  readonly err: string[];
}

function captureIo(): Captured {
  const out: string[] = [];
  const err: string[] = [];
  const io = {
    stdout: { write: (text: string) => { out.push(text); return true; }, isTTY: false, columns: 100 },
    stderr: { write: (text: string) => { err.push(text); return true; } },
    env: {}, platform: process.platform, onInterrupt: () => () => undefined, now: () => 42, interactive: () => false,
  } as unknown as ArenaIo;
  return { io, out, err };
}

/** About 6,000 characters per lane: enough for a $3/$15 judge's real prompt to pass a $0.25 cap its floor fits. */
const PAGE = `${Array.from({ length: 120 }, (_, index) => `<p class="row-${index}">line ${index} of the page</p>`).join("\n")}\n`;

describe("the command printed after a race's judge was refused as over the cap", () => {
  async function overCapRace(auto: boolean): Promise<{ readonly runId: string; readonly err: string; readonly json: Record<string, unknown>; readonly live: readonly LiveModelInfo[]; readonly made: ArenaRig }> {
    setLang("en");
    const made = await rig();
    const record = await finishedRace(made, [writeStep("index.html", PAGE)], [writeStep("index.html", PAGE.replaceAll("line", "row"))]);
    const live = LIVE.map((model) => (model.ref === BETA ? { ...model, inputPer1M: 3, outputPer1M: 15, contextLength: 200_000 } : model));
    const pre = raceJudgePlan(BETA, 0.25, live, made.gateway, record.spec);
    if (!pre.ok || record.result === undefined) throw new Error("the floor should fit the cap");
    const text = captureIo();
    await judgeAfterRace({ io: text.io, plan: pre.plan, result: record.result, stopped: false, json: false, auto, theme: createTheme({ color: false, ascii: true, plain: true }), gateway: made.gateway, live });
    const json = captureIo();
    await judgeAfterRace({ io: json.io, plan: pre.plan, result: record.result, stopped: false, json: true, auto, theme: createTheme({ color: false, ascii: true, plain: true }), gateway: made.gateway, live });
    const last: Record<string, unknown> = JSON.parse(json.out.join("").trim().split("\n").at(-1) ?? "{}");
    return { runId: record.runId, err: text.err.join(""), json: last, live, made };
  }

  it("names the race's judge and a cap that holds its real prompt; that command is then not refused", async () => {
    const { runId, err, json, live, made } = await overCapRace(false);
    expect(err).toContain("over its cap of $0.2500");
    const suggested = new RegExp(`Judge it now: freevibe arena judge ${runId} ${BETA} --max-cost (\\d+\\.\\d{2})`, "u").exec(err);
    expect(suggested).not.toBeNull();
    const cap = Number(suggested?.[1]);
    const worst = Number(/could cost up to \$(\d+\.\d+)/u.exec(err)?.[1]);
    expect(cap).toBeGreaterThanOrEqual(worst);
    expect(cap - worst).toBeLessThan(0.01);
    expect(json).toMatchObject({ type: "judge-failed", reason: "over-cap" });
    expect(String(json.message)).toContain(`${BETA} --max-cost ${suggested?.[1] ?? ""}`);
    // The suggested command, run: the same prompt fits that cap.
    const record = await import("../src/arena/index.js").then(({ loadRun }) => loadRun(runId));
    if (record === undefined) throw new Error("no record");
    expect((await prepareJudge({ record, model: BETA, gateway: made.gateway, liveModels: live, lang: "en", maxCostUsd: cap })).ok).toBe(true);
    expect(made.beta.requests.filter((request) => JSON.stringify(request.body).includes("<entry"))).toHaveLength(0);
  });

  it("with --judge auto it names no model (auto picks again within the cap)", async () => {
    const { runId, err } = await overCapRace(true);
    expect(err).toMatch(new RegExp(`Judge it now: freevibe arena judge ${runId} --max-cost \\d+\\.\\d{2}`, "u"));
  });
});

describe("a Claude judge's confirmed worst case and its first request", () => {
  const HAIKU = "anthropic/claude-haiku-5-5";
  const profile = modelCostProfile(HAIKU);
  const haiku = liveModel(HAIKU, { isFree: false, inputPer1M: profile.inputPer1M, outputPer1M: profile.outputPer1M, contextLength: 200_000 });

  it("holds the first request even when the provider counts the prompt up to twice as dense, cache write included", () => {
    // The default cap fits max_tokens to the prompt; a large one gives the most room.
    for (const capUsd of [JUDGE_DEFAULT_MAX_USD, 1_000]) {
      for (const chars of [30_000, 120_000, 150_000, 180_000, 195_000, 240_000]) {
        const estimate = estimateJudgeCost(haiku, { capUsd, promptChars: chars });
        for (const density of [1, 1.25, 1.6, 2]) {
          const tokens = Math.ceil(estimate.promptTokens * density);
          // The whole prompt written to the cache, the whole answer at max_tokens: the most one request bills.
          const first = estimateCallCostUsdCached(HAIKU, tokens, estimate.maxTokens, 0, tokens);
          expect(first, `${chars} chars at ${density}x, cap ${capUsd}`).toBeLessThanOrEqual(estimate.worstCaseUsd);
        }
      }
    }
  });
});
