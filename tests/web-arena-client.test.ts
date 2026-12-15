/**
 * The Arena page's pure client modules (design "Web"): the figures (money, tokens, clock, podium order,
 * shares, bar scale, cheapest lane, the tween), the wire checks the page runs on every response and event
 * (a preview URL only on the preview server's loopback origin), the `#/arena` routes, the form's request,
 * the en+es catalogue, and the stylesheet (theme tokens only, loaded through pages.css).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ArenaLaneResultWire, ArenaLaneWire, ArenaModelsWire } from "../src/web/protocol-arena.js";
import { accountModelsOf, eventOf, historyOf, isRunId, laneOf, modelsOf, previewOf, runOf } from "../web/arena/checks.js";
import { apiPaid, initialForm, matchesModel, remainingPicks, requestOf, worstCase } from "../web/arena/form-model.js";
import { activityText, barScale, cheapestLanes, clock, hasWinner, perMillion, podiumOrder, REASON_KEY, shares, shortModel, STATUS_KEY, tokens, tween, usd, usdCap, TWEEN_MS } from "../web/arena/model.js";
import { cheapestLanes as terminalCheapest, rankLanes } from "../src/app/views/arena-format.js";
import type { LaneResult } from "../src/arena/types.js";
import { ARENA_EN, ARENA_ES } from "../web/i18n-arena.js";
import { EN, ES } from "../web/i18n-strings.js";
import { parseHash, routeHash } from "../web/route-parse.js";

const RUN_ID = "20261210-194700-a1b2c3";

const lane = (over: Partial<ArenaLaneWire> = {}): ArenaLaneWire => ({
  lane: 1, model: "alpha/alpha-coder", provider: "alpha", status: "running", costUsd: 0, promptTokens: 0, completionTokens: 0, requests: 0,
  elapsedMs: 0, activity: { kind: "thinking" }, servedBy: [], mismatch: false, copyPath: "~/freevibe-arena/x/lane-1", ...over,
});

const result = (over: Partial<ArenaLaneResultWire> = {}): ArenaLaneResultWire => ({
  lane: 1, model: "alpha/alpha-coder", provider: "alpha", status: "finished", stopReason: "done", costUsd: 0, promptTokens: 7, completionTokens: 3,
  requests: 1, ms: 1_000, files: [], filesTruncated: false, refused: [], servedBy: ["alpha/alpha-coder"], mismatch: false, copyPath: "/tmp/lane-1", ...over,
});

describe("arena figures", () => {
  it("formats money, tokens and time for the cards", () => {
    // One precision for every live figure (the terminal's): $0.0098 then $0.0100, never $0.01 beside $0.0068.
    expect(usd(0)).toBe("$0.0000");
    expect(usd(0.0046)).toBe("$0.0046");
    expect(usd(0.031)).toBe("$0.0310");
    expect(usd(12.345)).toBe("$12.35");
    expect(usd(-1)).toBe("$0.0000");
    expect(usd(Number.NaN)).toBe("$0.0000");
    expect(usdCap(1)).toBe("$1.00");
    expect(usdCap(0.005)).toBe("$0.0050");
    expect(perMillion(1.25)).toBe("1.25");
    expect(perMillion(15)).toBe("15");
    expect(tokens(950)).toBe("950");
    expect(tokens(1_234)).toBe("1.2k");
    expect(tokens(45_000)).toBe("45k");
    expect(clock(0)).toBe("0:00");
    expect(clock(75_000)).toBe("1:15");
    expect(shortModel("beta/beta-coder")).toBe("beta-coder");
    expect(shortModel("solo")).toBe("solo");
    expect(shortModel("account/claude/claude-sonnet-4-6")).toBe("Claude Code · Sonnet 4.6");
    expect(shortModel("account/codex/gpt-test")).toBe("Codex · GPT-test");
  });

  it("orders the podium: finished, then a passed check, then cheapest, then fastest", () => {
    const lanes = [
      result({ lane: 1, costUsd: 0.02, ms: 900, check: { command: "t", status: "passed", exitCode: 0, ms: 1, outputTail: "" } }),
      result({ lane: 2, costUsd: 0, ms: 500, check: { command: "t", status: "failed", exitCode: 1, ms: 1, outputTail: "" } }),
      result({ lane: 3, costUsd: 0.01, ms: 2_000, check: { command: "t", status: "passed", exitCode: 0, ms: 1, outputTail: "" } }),
      result({ lane: 4, status: "failed", stopReason: "error", costUsd: 0 }),
    ];
    expect(podiumOrder(lanes).map((item) => item.lane)).toEqual([3, 1, 2, 4]);
    expect(lanes.map((item) => item.lane)).toEqual([1, 2, 3, 4]);
  });

  it("orders a failed check and a missing check (a crashed lane) the same, then by cost, like the terminal", () => {
    const failedCheck = { command: "t", status: "failed", exitCode: 1, ms: 1, outputTail: "" } as const;
    const lanes = [
      result({ lane: 1, status: "budget", stopReason: "lane-cap", costUsd: 0.03, check: failedCheck }),
      result({ lane: 2, status: "failed", stopReason: "crashed", costUsd: 0.05 }),
      result({ lane: 3, status: "budget", stopReason: "lane-cap", costUsd: 0.01, check: failedCheck }),
    ];
    expect(podiumOrder(lanes).map((item) => item.lane)).toEqual([3, 1, 2]);
  });

  it("never puts a crashed $0 lane above lanes that did the work, and agrees with the terminal's order", () => {
    const lanes = [
      result({ lane: 1, status: "budget", stopReason: "lane-cap", costUsd: 0.04, requests: 4 }),
      result({ lane: 2, status: "failed", stopReason: "crashed", costUsd: 0, requests: 0 }),
      result({ lane: 3, status: "failed", stopReason: "quota", costUsd: 0, requests: 0 }),
      result({ lane: 4, status: "stopped", stopReason: "user", costUsd: 0, requests: 0 }),
    ];
    expect(podiumOrder(lanes).map((item) => item.lane)).toEqual([1, 2, 3, 4]);
    const terminal = rankLanes(lanes.map((item): LaneResult => ({ ...item, servedBy: [...item.servedBy], files: [...item.files], refused: [...item.refused], reportedFiles: [] }))).map((item) => item.lane);
    expect(terminal).toEqual(podiumOrder(lanes).map((item) => item.lane));
    // Nobody finished: no podium.
    expect(hasWinner(lanes)).toBe(false);
    expect(hasWinner([...lanes, result({ lane: 5 })])).toBe(true);
  });

  it("splits the share bar by cost, else by tokens, else nothing", () => {
    expect(shares([lane({ lane: 1, costUsd: 0.03 }), lane({ lane: 2, costUsd: 0.01 })]).parts.map((part) => part.fraction)).toEqual([0.75, 0.25]);
    const byTokens = shares([lane({ lane: 1, promptTokens: 30, completionTokens: 10 }), lane({ lane: 2, promptTokens: 10 })]);
    expect(byTokens.basis).toBe("tokens");
    expect(byTokens.parts.map((part) => part.fraction)).toEqual([0.8, 0.2]);
    expect(shares([lane(), lane({ lane: 2 })]).basis).toBe("none");
  });

  it("scales each cost bar against the most expensive lane and names a single cheapest lane", () => {
    const lanes = [lane({ lane: 1, costUsd: 0.04, requests: 2 }), lane({ lane: 2, costUsd: 0.01, requests: 1 }), lane({ lane: 3, costUsd: 0.02, requests: 1 })];
    expect(barScale(0.01, lanes)).toBe(0.25);
    expect(barScale(0.04, lanes)).toBe(1);
    expect(barScale(0, [lane()])).toBe(0);
    // Lane 2 is lowest but still working: it can only spend more, so nothing is marked yet.
    expect([...cheapestLanes(lanes)]).toEqual([]);
    const settled = lanes.map((item) => (item.lane === 2 ? { ...item, status: "finished" as const } : item));
    expect([...cheapestLanes(settled)]).toEqual([2]);
    // A lane still on its first request may answer for less, so it holds the mark back; a failed lane does not
    // compete; an all-free race marks none.
    expect([...cheapestLanes([...settled, lane({ lane: 4, requests: 0 })])]).toEqual([]);
    expect([...cheapestLanes([...settled, lane({ lane: 5, status: "failed", costUsd: 0.001, requests: 1 })])]).toEqual([2]);
    expect([...cheapestLanes([lane({ lane: 1, requests: 1, status: "finished" }), lane({ lane: 2, requests: 1, status: "finished" })])]).toEqual([]);
  });

  it("marks the same cheapest lanes as the terminal board (one failed at 0 requests, a failed lane that spent, ties)", () => {
    const cases = [
      [lane({ lane: 1, status: "failed", requests: 0 }), lane({ lane: 2, costUsd: 0, requests: 3, status: "finished" }), lane({ lane: 3, costUsd: 0.02, requests: 2 })],
      [lane({ lane: 1, status: "failed", costUsd: 0.001, requests: 1 }), lane({ lane: 2, costUsd: 0.02, requests: 2 }), lane({ lane: 3, costUsd: 0.03, requests: 2 })],
      [lane({ lane: 1, costUsd: 0, requests: 1, status: "finished" }), lane({ lane: 2, costUsd: 0, requests: 1, status: "limit" }), lane({ lane: 3, costUsd: 0.01, requests: 1 })],
      [lane({ lane: 1, costUsd: 0.01, requests: 1, status: "finished" }), lane({ lane: 2, costUsd: 0.002, requests: 1 }), lane({ lane: 3, costUsd: 0.03, requests: 1 })],
      [lane({ lane: 1, costUsd: 0.01, requests: 1, status: "finished" }), lane({ lane: 2, requests: 0 }), lane({ lane: 3, costUsd: 0.03, requests: 1, status: "finished" })],
      [lane({ lane: 1, costUsd: 0.01, requests: 1, status: "finished" }), lane({ lane: 2, requests: 0, status: "stopped" }), lane({ lane: 3, costUsd: 0.03, requests: 1, status: "finished" })],
    ];
    for (const lanes of cases) expect([...cheapestLanes(lanes)]).toEqual([...terminalCheapest(lanes)]);
    expect([...cheapestLanes(cases[0] ?? [])]).toEqual([2]);
    expect([...cheapestLanes(cases[2] ?? [])]).toEqual([1, 2]);
    expect([...cheapestLanes(cases[4] ?? [])]).toEqual([]);
    expect([...cheapestLanes(cases[5] ?? [])]).toEqual([1]);
  });

  it("tweens with an ease-out and lands on the target", () => {
    expect(tween(0, 1, 0)).toBe(0);
    expect(tween(0, 1, TWEEN_MS / 2)).toBeGreaterThan(0.5);
    expect(tween(0, 1, TWEEN_MS)).toBe(1);
    expect(tween(2, 1, 10_000)).toBe(1);
  });

  it("has a catalogue message for every status, stop reason and activity", () => {
    for (const key of [...Object.values(STATUS_KEY), ...Object.values(REASON_KEY)]) {
      expect(ES[key], key).toBeTypeOf("string");
      expect(EN[key], key).toBeTypeOf("string");
    }
    expect(activityText({ kind: "writing", path: "index.html" })).toEqual(["acWriting", { path: "index.html" }]);
    expect(activityText({ kind: "waiting", seconds: 4.6 })).toEqual(["acWaiting", { s: 5 }]);
  });
});

describe("arena wire checks", () => {
  it("accepts a lane and refuses a bad status or a missing figure", () => {
    expect(laneOf(lane())).toEqual(lane());
    expect(laneOf({ ...lane(), status: "winning" })).toBeUndefined();
    expect(laneOf({ ...lane(), costUsd: "0.1" })).toBeUndefined();
  });

  it("keeps a preview URL only on the loopback preview origin", () => {
    const run = {
      runId: RUN_ID, task: "t", models: ["alpha/alpha-coder"], caps: { maxCostUsd: 1, maxCostPerLaneUsd: 1, maxRequests: 40, minutes: 10 },
      startedAt: 1, capUsd: 1, totalCostUsd: 0, live: false, lanes: [lane({ status: "finished" })],
      result: {
        startedAt: 1, endedAt: 2, totalCostUsd: 0, capUsd: 1,
        lanes: [
          result({ lane: 1, preview: "index.html", previewUrl: "http://127.0.0.1:5123/r/1/index.html" }),
          result({ lane: 2, preview: "index.html", previewUrl: "https://evil.example/r/2/index.html" }),
        ],
      },
    };
    const checked = runOf(run);
    expect(checked?.result?.lanes[0]?.previewUrl).toBe("http://127.0.0.1:5123/r/1/index.html");
    expect(checked?.result?.lanes[1]?.previewUrl).toBeUndefined();
    expect(runOf({ ...run, runId: "../../etc" })).toBeUndefined();
    expect(eventOf({ type: "arena-done", run })?.type).toBe("arena-done");
    expect(eventOf({ type: "lane-update", lane: lane(), totalCostUsd: 0.1 })?.type).toBe("lane-update");
    expect(eventOf({ type: "lane-update", lane: lane() })).toBeUndefined();
    expect(eventOf({ type: "surprise" })).toBeUndefined();
  });

  it("checks the models, history and preview answers", () => {
    const models = {
      models: [{ ref: "alpha/alpha-coder", name: "alpha-coder", provider: "alpha", providerName: "ALPHA", free: true, inPer1M: 0, outPer1M: 0 }],
      defaults: ["alpha/alpha-coder"], minLanes: 2, maxLanes: 6, caps: { maxCostUsd: 1, maxCostPerLaneUsd: 1, maxRequests: 40, minutes: 10 },
      projects: [{ pid: "0123456789abcdef", name: "web" }], checkAllowed: true,
    };
    expect(modelsOf(models)?.models).toHaveLength(1);
    expect(modelsOf({ ...models, checkAllowed: "yes" })).toBeUndefined();
    expect(historyOf({ runs: [], leaderboard: [] })).toEqual({ runs: [], leaderboard: [] });
    expect(previewOf({ origin: "http://127.0.0.1:5123" })).toEqual({ origin: "http://127.0.0.1:5123" });
    expect(previewOf({ origin: "http://example.com" })).toBeUndefined();
    expect(isRunId(RUN_ID)).toBe(true);
    expect(isRunId("x")).toBe(false);
  });
});

describe("arena routes and form", () => {
  it("parses #/arena, its history and a run, and writes them back", () => {
    expect(parseHash("#/arena")).toEqual({ route: { name: "arena" } });
    expect(parseHash("#/arena/historial")).toEqual({ route: { name: "arena", history: true } });
    expect(parseHash(`#/arena/${RUN_ID}`)).toEqual({ route: { name: "arena", runId: RUN_ID } });
    expect(parseHash("#/arena/nope")).toEqual({ route: { name: "arena" }, redirect: "#/arena" });
    expect(routeHash({ name: "arena", runId: RUN_ID })).toBe(`#/arena/${RUN_ID}`);
    expect(routeHash({ name: "arena", history: true })).toBe("#/arena/historial");
    expect(routeHash({ name: "arena" })).toBe("#/arena");
  });

  it("builds the start request and the worst case from what was typed", () => {
    const models: ArenaModelsWire = {
      models: [
        { ref: "alpha/a", name: "a", provider: "alpha", providerName: "ALPHA", free: true, inPer1M: 0, outPer1M: 0 },
        { ref: "beta/b", name: "b", provider: "beta", providerName: "BETA", free: false, inPer1M: 1, outPer1M: 2 },
      ],
      defaults: ["alpha/a", "beta/b"], minLanes: 2, maxLanes: 6, caps: { maxCostUsd: 1, maxCostPerLaneUsd: 1, maxRequests: 40, minutes: 10 }, projects: [], checkAllowed: true,
    };
    const state = { ...initialForm(models), task: "  hola  ", check: " ", pid: "" };
    expect(requestOf(state)).toEqual({ task: "hola", models: ["alpha/a", "beta/b"], caps: { maxCostUsd: 1, maxRequests: 40, minutes: 10 } });
    expect(requestOf({ ...state, check: "npm test", pid: "0123456789abcdef" })).toMatchObject({ check: "npm test", pid: "0123456789abcdef" });
    expect(worstCase(state, models.models)).toBe(0.5);
    expect(worstCase({ ...state, picked: ["beta/b", "gamma/c", "alpha/a"] }, models.models)).toBe(0.666666);
    expect(worstCase({ ...state, picked: ["alpha/a"] }, models.models)).toBe(0);
  });
});

describe("Arena model sources", () => {
  const premium = { ref: "beta/b", name: "Beta", provider: "beta", providerName: "BÉTA", free: false, premium: true, inPer1M: 2, outPer1M: 8 } as const;
  const paid = { ...premium, ref: "beta/c", name: "Small", outPer1M: 2, premium: undefined };
  const free = { ...paid, ref: "beta/d", name: "Light", free: true, inPer1M: 0, outPer1M: 0 };
  const plan = { ...free, ref: "account/codex/gpt-test", name: "GPT Test", provider: "codex", providerName: "Codex", free: false, account: "codex" } as const;
  const rows = [premium, paid, free, plan];

  it("finds premium and paid APIs and keeps plan quota separate in both languages", () => {
    expect(rows.filter(row => matchesModel(row, "all", "PREMIUM beta"))).toEqual([premium]);
    expect(rows.filter(row => matchesModel(row, "paid", "de pago"))).toEqual([premium, paid]);
    expect(rows.filter(row => matchesModel(row, "premium", ""))).toEqual([premium]);
    expect(rows.filter(row => matchesModel(row, "free", ""))).toEqual([free]);
    expect(rows.filter(row => matchesModel(row, "account", "suscripción Codex"))).toEqual([plan]);
    expect(rows.filter(row => matchesModel(row, "all", "subscription gpt"))).toEqual([plan]);
    expect(rows.filter(row => apiPaid(row.ref, rows))).toEqual([premium, paid]);
    expect(apiPaid("unknown/ref", rows)).toBe(true);
  });

  it("only sends rates for paid API lanes and drops stale or duplicate picks", () => {
    const picked = remainingPicks([plan.ref, plan.ref, premium.ref, "old/model", free.ref], rows, 2);
    expect(picked).toEqual([plan.ref, premium.ref]);
    const state = { picked, task: "x", check: "", pid: "", maxCostUsd: 1, maxRequests: 20, minutes: 3, accounts: [plan] };
    expect(worstCase(state, rows)).toBe(0.5);
    expect(worstCase({ ...state, picked: [plan.ref, free.ref] }, rows)).toBe(0);
    expect(requestOf(state, rows).paidRates).toEqual([{ model: premium.ref, inputPer1M: 2, outputPer1M: 8 }]);
    expect(requestOf(state, rows)).not.toHaveProperty("accounts");
    expect(requestOf(state, rows)).not.toHaveProperty("confirmAccount");
  });

  it("does not mistake aliases, malformed identities or API prices for plan models", () => {
    expect(accountModelsOf({ models: [plan] })).toEqual([plan]);
    for (const bad of [premium, { ...plan, account: "claude" }, { ...plan, ref: "account/codex/auto" },
      { ...plan, ref: plan.ref + "/more" }, { ...plan, free: true }, { ...plan, outPer1M: 1 }, { ...plan, premium: true }]) {
      expect(accountModelsOf({ models: [bad] })).toBeUndefined();
    }
    expect(accountModelsOf({ models: [plan, plan] })).toBeUndefined();
  });
});

describe("arena catalogue and stylesheet", () => {
  it("has the same keys in es and en, none empty", () => {
    expect(Object.keys(ARENA_EN).sort()).toEqual(Object.keys(ARENA_ES).sort());
    for (const [key, text] of [...Object.entries(ARENA_ES), ...Object.entries(ARENA_EN)]) expect(text.trim(), key).not.toBe("");
  });

  it("takes every colour from the theme tokens and loads through pages.css", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "web", "styles", "arena.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(/:[^;{}]*(#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\()/.exec(css)?.[0]).toBeUndefined();
    expect(css).toContain("prefers-reduced-motion");
    expect(readFileSync(join(import.meta.dirname, "..", "web", "styles", "pages.css"), "utf8")).toMatch(/^[^{]*@import url\("arena\.css"\);/);
  });
});
