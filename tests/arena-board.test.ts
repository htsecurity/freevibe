import { afterAll, describe, expect, it } from "vitest";
import type { ArenaEvent, ArenaResult, LaneResult, LaneState } from "../src/arena/types.js";
import { arenaBoardLines, type BoardModel } from "../src/app/views/arena-board.js";
import { cheapestLanes, fitModel, rankLanes } from "../src/app/views/arena-format.js";
import { arenaHistoryLines } from "../src/app/views/arena-history.js";
import { createPlainPrinter } from "../src/app/views/arena-plain.js";
import { arenaResultLines } from "../src/app/views/arena-results.js";
import type { ViewContext } from "../src/app/views/format.js";
import { leaderboardOf } from "../src/arena/store.js";
import { getLang, setLang, type Lang } from "../src/lib/lang.js";
import { createTheme } from "../src/tui/theme.js";
import { frame, overflowing, plain } from "./app-views-fixtures.js";

/**
 * The arena board, results, history and plain lines (design "Terminal"): frames as a real terminal of 80
 * and 120 columns shows them (@xterm/headless), for a race in progress and a finished one. Every row is
 * first checked to fit the width the view was given.
 */

const NOW = Date.UTC(2026, 11, 10, 15, 31, 12);
const STARTED = NOW - 72_000;
const lang = getLang();
afterAll(() => setLang(lang));

function ctx(columns: number, language: Lang = "en", ascii = false, color = true): ViewContext {
  setLang(language);
  return { theme: createTheme({ color, ascii }), width: columns - 1, now: NOW, timeZone: "Europe/Madrid" };
}

function lane(n: number, model: string, over: Partial<LaneState> = {}): LaneState {
  return {
    lane: n, model, provider: model.split("/")[0] ?? "x", status: "running", costUsd: 0, promptTokens: 0, completionTokens: 0, requests: 0,
    startedAt: STARTED + 2_000, elapsedMs: 30_000, activity: { kind: "thinking" }, servedBy: [model], mismatch: false,
    copyPath: `/Users/ana/freevibe-arena/20261210-153000-a1b2c3/${n}-lane`, ...over,
  };
}

const RACE: readonly LaneState[] = [
  lane(1, "openrouter/qwen/qwen3-coder:free", { requests: 6, promptTokens: 41_200, completionTokens: 3_100, activity: { kind: "writing", path: "index.html" } }),
  lane(2, "anthropic/claude-sonnet-4-6", { costUsd: 0.0512, requests: 4, promptTokens: 22_000, completionTokens: 2_000, activity: { kind: "running", command: "npm test" } }),
  lane(3, "groq/openai/gpt-oss-120b", { costUsd: 0.0122, requests: 9, promptTokens: 52_000, completionTokens: 4_400, status: "finished", elapsedMs: 51_000, activity: { kind: "done" } }),
];

function board(lanes: readonly LaneState[], over: Partial<BoardModel> = {}): BoardModel {
  return { task: "Build a landing page for a bakery with a contact form", startedAt: STARTED, capUsd: 1, totalCostUsd: lanes.reduce((sum, item) => sum + item.costUsd, 0), lanes, done: false, stopping: false, ...over };
}

function result(n: number, model: string, over: Partial<LaneResult> = {}): LaneResult {
  return {
    lane: n, model, provider: model.split("/")[0] ?? "x", status: "finished", stopReason: "done", costUsd: 0, promptTokens: 12_000, completionTokens: 1_500, requests: 5, ms: 41_000,
    servedBy: [model], mismatch: false, files: [{ path: "index.html", change: "added", added: 40, removed: 0, binary: false }], filesTruncated: false, reportedFiles: [],
    copyPath: `/Users/ana/freevibe-arena/20261210-153000-a1b2c3/${n}-lane`, refused: [], ...over,
  };
}

const PASSED = { command: "npm test", status: "passed", exitCode: 0, ms: 900, outputTail: "" } as const;

const FINISHED: ArenaResult = {
  runId: "20261210-153000-a1b2c3", startedAt: STARTED, endedAt: STARTED + 95_000, totalCostUsd: 0.0634, capUsd: 1,
  lanes: [
    result(1, "openrouter/qwen/qwen3-coder:free", { preview: "index.html", check: PASSED }),
    result(2, "anthropic/claude-sonnet-4-6", { costUsd: 0.0512, ms: 61_000, preview: "index.html", check: PASSED }),
    result(3, "groq/openai/gpt-oss-120b", { costUsd: 0.0122, status: "limit", stopReason: "requests", mismatch: true, servedBy: ["groq/openai/gpt-oss-20b"], check: { ...PASSED, status: "failed", exitCode: 1 } }),
  ],
};

async function shown(lines: ReturnType<typeof arenaBoardLines>, columns: number): Promise<string> {
  expect(overflowing(lines, columns - 1)).toEqual([]);
  return (await frame(lines, columns)).join("\n");
}

describe("the live board", () => {
  for (const columns of [80, 120]) {
    it(`draws a race in progress at ${columns} columns`, async () => {
      const lines = arenaBoardLines(board(RACE), ctx(columns), { frame: 3, rows: 40 });
      const text = await shown(lines, columns);
      expect(text).toMatchSnapshot();
      expect(text).toContain("$0.0634");
      expect(text).toContain("of $1.00 cap");
      expect(text).toContain("1:12");
      // Free lane 1 is still working below finished lane 3, so which lane ends cheapest is not settled yet.
      expect(text).not.toContain("cheapest");
    });

    it(`draws the finished board at ${columns} columns`, async () => {
      const done = RACE.map((item) => ({ ...item, status: "finished" as const, activity: { kind: "done" as const } }));
      const lines = arenaBoardLines(board(done, { done: true, endedAt: STARTED + 95_000 }), ctx(columns), { frame: 0, rows: 40 });
      const text = await shown(lines, columns);
      expect(text).toMatchSnapshot();
      expect(text).toContain("1:35");
      expect(text).toContain("Every lane is done.");
    });
  }

  it("uses big three-row $ counters on a wide, tall Unicode terminal, and one-row counters otherwise", () => {
    const wide = plain(arenaBoardLines(board(RACE), ctx(120), { frame: 0, rows: 40 }));
    expect(wide.some((row) => row.includes("█▀█"))).toBe(true);
    const ascii = plain(arenaBoardLines(board(RACE), ctx(120, "en", true), { frame: 0, rows: 40 }));
    expect(ascii.some((row) => row.includes("█") || row.includes("▀"))).toBe(false);
    expect(ascii.some((row) => row.includes("$0.0512"))).toBe(true);
    const short = plain(arenaBoardLines(board(RACE), ctx(120), { frame: 0, rows: 14 }));
    expect(short.some((row) => row.includes("▀"))).toBe(false);
  });

  it("starts the big counters at exactly 100 columns", () => {
    expect(plain(arenaBoardLines(board(RACE), ctx(100), { frame: 0, rows: 40 })).some((row) => row.includes("█▀█"))).toBe(true);
    expect(plain(arenaBoardLines(board(RACE), ctx(99), { frame: 0, rows: 40 })).some((row) => row.includes("█▀█"))).toBe(false);
  });

  it("shortens model names only while they stay unique across lanes", () => {
    const twins = [lane(1, "groq/openai/gpt-oss-120b-long-name"), lane(2, "openrouter/openai/gpt-oss-120b-long-name")];
    const rows = plain(arenaBoardLines(board(twins), ctx(80), { frame: 0, rows: 30 }));
    expect(rows.some((row) => row.includes("● 1 groq/"))).toBe(true);
    expect(rows.some((row) => row.includes("● 2 openrouter/"))).toBe(true);
  });

  it("fits six lanes in a 24-row terminal", () => {
    const six = Array.from({ length: 6 }, (_, index) => lane(index + 1, `provider${index + 1}/model-${index + 1}`, { costUsd: index * 0.01, requests: index + 1 }));
    for (const columns of [80, 120]) {
      const lines = arenaBoardLines(board(six), ctx(columns), { frame: 0, rows: 24 });
      expect(lines.length).toBeLessThanOrEqual(23);
      expect(overflowing(lines, columns - 1)).toEqual([]);
    }
  });

  it("shows an all-free race without dividing by zero and marks no lane cheapest", async () => {
    const free = [lane(1, "alpha/alpha-coder", { requests: 3 }), lane(2, "kilo/kilo-auto/free", { requests: 2 })];
    expect(cheapestLanes(free).size).toBe(0);
    const lines = arenaBoardLines(board(free, { capUsd: 0, totalCostUsd: 0 }), ctx(80), { frame: 1, rows: 30 });
    const text = await shown(lines, 80);
    expect(text).toMatchSnapshot();
    expect(text).toContain("cap $0: free models only");
    expect(text).not.toContain("cheapest");
    expect(text).not.toContain("NaN");
  });

  it("never hides another model answering, nor an error, nor the cap stop", () => {
    const lanes = [
      lane(1, "groq/openai/gpt-oss-120b", { mismatch: true, servedBy: ["groq/openai/gpt-oss-20b"], requests: 2 }),
      lane(2, "beta/beta-coder", { status: "failed", error: { code: "upstream", message: { en: "The provider refused the key.", es: "El proveedor rechazó la clave." } }, activity: { kind: "stopped", reason: "error" } }),
    ];
    const rows = plain(arenaBoardLines(board(lanes, { stoppedBy: "cap" }), ctx(120), { frame: 0, rows: 40 }));
    expect(rows.some((row) => row.includes("answered by another model: groq/openai/gpt-oss-20b"))).toBe(true);
    expect(rows.some((row) => row.includes("The provider refused the key."))).toBe(true);
    expect(rows.some((row) => row.includes("cap reached: every lane stopped"))).toBe(true);
  });

  it("speaks Spanish", async () => {
    const text = await shown(arenaBoardLines(board(RACE, { stopping: true }), ctx(80, "es"), { frame: 2, rows: 40 }), 80);
    expect(text).toMatchSnapshot();
    expect(text).toContain("de $1.00 de tope");
    expect(text).toContain("Parando");
    expect(text).not.toMatch(/\b(running|finished|cheapest)\b/u);
  });

  it("marks a lane cheapest only once its cost is final and every other lane has spent more", () => {
    const at = (costs: readonly [number, LaneState["status"]][]): number[] =>
      [...cheapestLanes(costs.map(([costUsd, status], index) => lane(index + 1, `alpha/m${index + 1}`, { costUsd, status, requests: 1 })))];
    // Lane 2 is lowest so far but still working: it can only spend more, so nothing is marked.
    expect(at([[0.004, "finished"], [0.001, "running"], [0.004, "finished"]])).toEqual([]);
    // Lane 1 finished at $0.002 and the working lane 2 is already above it: lane 1 is the cheapest.
    expect(at([[0.002, "finished"], [0.003, "running"], [0.004, "finished"]])).toEqual([1]);
    // A lane stopped by a cap has a final cost too.
    expect(at([[0.004, "finished"], [0.001, "budget"], [0.004, "running"]])).toEqual([2]);
    // Every lane still working: nothing is settled.
    expect(at([[0.001, "running"], [0.003, "running"]])).toEqual([]);
    // A lane still on its first request may answer for less, so it holds the mark back too.
    const waiting = [
      lane(1, "alpha/m1", { costUsd: 0.002, status: "finished", requests: 1 }),
      lane(2, "alpha/m2", { costUsd: 0, status: "running", requests: 0 }),
      lane(3, "alpha/m3", { costUsd: 0.004, status: "finished", requests: 2 }),
    ];
    expect([...cheapestLanes(waiting)]).toEqual([]);
    // A lane that stopped before answering is out of the race and holds nothing back.
    expect([...cheapestLanes(waiting.map((item) => (item.lane === 2 ? { ...item, status: "stopped" as const } : item)))]).toEqual([1]);
  });

  it("cleans model-supplied text before drawing it", () => {
    const evil = [lane(1, "alpha/alpha-coder", { activity: { kind: "writing", path: "a\u001b[2Jb.html" } })];
    const rows = arenaBoardLines(board(evil), ctx(120), { frame: 0, rows: 40 });
    expect(rows.join("\n")).not.toContain("\u001b[2J");
  });
});

describe("the results", () => {
  for (const columns of [80, 120]) {
    it(`prints the podium, the table, the copies and the next commands at ${columns} columns`, async () => {
      const lines = arenaResultLines(FINISHED, ctx(columns));
      const text = await shown(lines, columns);
      expect(text).toMatchSnapshot();
      expect(text).toContain("★ 1st ★");
      expect(text).toContain("freevibe arena vote 20261210-153000-a1b2c3 1");
      expect(text).toContain("~/freevibe-arena/20261210-153000-a1b2c3/2-lane");
      expect(text).toContain("answered by another model: groq/openai/gpt-oss-20b");
    });
  }

  it("ranks finished lanes first, then a passed check, then the cheapest, then the fastest", () => {
    const order = rankLanes([
      result(1, "a/a", { status: "failed", costUsd: 0 }),
      result(2, "b/b", { costUsd: 0.02, check: PASSED }),
      result(3, "c/c", { costUsd: 0.01 }),
      result(4, "d/d", { costUsd: 0.02, check: PASSED, ms: 10_000 }),
    ]).map((item) => item.lane);
    expect(order).toEqual([4, 2, 3, 1]);
  });

  it("ranks lanes that worked above a crashed $0 lane, and prints no podium when no lane finished", () => {
    const order = rankLanes([
      result(1, "a/a", { status: "budget", stopReason: "lane-cap", costUsd: 0.04, requests: 4 }),
      result(2, "b/b", { status: "failed", stopReason: "crashed", costUsd: 0, requests: 0 }),
      result(3, "c/c", { status: "failed", stopReason: "error", costUsd: 0, requests: 0 }),
    ]).map((item) => item.lane);
    expect(order).toEqual([1, 2, 3]);
    const none: ArenaResult = {
      runId: "20261210-160000-abcdef", startedAt: STARTED, endedAt: STARTED + 60_000, totalCostUsd: 0.04, capUsd: 1, stoppedBy: "user",
      lanes: [
        result(1, "a/a", { status: "budget", stopReason: "lane-cap", costUsd: 0.04, requests: 4 }),
        result(2, "b/b", { status: "failed", stopReason: "crashed", costUsd: 0, requests: 0 }),
      ],
    };
    for (const plainMode of [false, true]) {
      const rows = plain(arenaResultLines(none, { theme: createTheme({ color: false, ascii: true, plain: plainMode }), width: 99, now: NOW, timeZone: "UTC" }));
      expect(rows.some((row) => row.includes("No lane finished: there is no winner."))).toBe(true);
      expect(rows.some((row) => /\b1st\b/u.test(row))).toBe(false);
      expect(rows.some((row) => row.includes("freevibe arena open") || row.includes("freevibe arena vote"))).toBe(false);
      expect(rows.some((row) => row.includes("freevibe arena history"))).toBe(true);
    }
    const stopped = [lane(1, "a/a", { status: "budget", costUsd: 0.04 }), lane(2, "b/b", { status: "stopped" })];
    const footer = plain(arenaBoardLines(board(stopped, { done: true, stoppedBy: "user", endedAt: STARTED + 60_000 }), ctx(100), { frame: 0, rows: 40 }));
    expect(footer.some((row) => row.includes("Stopped: the results are saved."))).toBe(true);
  });

  it("ranks a failed check and a missing check (a crashed lane) the same, then by cost", () => {
    const failedCheck = { ...PASSED, status: "failed", exitCode: 1 } as const;
    const order = rankLanes([
      result(1, "a/a", { status: "budget", stopReason: "lane-cap", costUsd: 0.03, check: failedCheck }),
      result(2, "b/b", { status: "failed", stopReason: "crashed", costUsd: 0.05 }),
      result(3, "c/c", { status: "budget", stopReason: "lane-cap", costUsd: 0.01, check: failedCheck }),
    ]).map((item) => item.lane);
    expect(order).toEqual([3, 1, 2]);
  });

  it("is a ranked list without box art in line mode", () => {
    setLang("en");
    const rows = plain(arenaResultLines(FINISHED, { theme: createTheme({ color: false, ascii: true, plain: true }), width: 79, now: NOW, timeZone: "UTC" }));
    expect(rows).toContain("   1st lane 1 openrouter/qwen/qwen3-coder:free · + finished · $0.0000 · 0:41 · + check passed");
    expect(rows.some((row) => row.includes("#"))).toBe(false);
  });
});

describe("plain lines", () => {
  it("prints one line per change, never the same lane state twice", () => {
    setLang("en");
    const printer = createPlainPrinter(STARTED, createTheme({ color: false, ascii: false, plain: true }));
    const running = lane(2, "beta/beta-coder", { costUsd: 0.01, requests: 1, promptTokens: 7, completionTokens: 3, activity: { kind: "writing", path: "a.txt" } });
    const events: ArenaEvent[] = [
      { type: "lane-update", runId: FINISHED.runId, lane: running, totalCostUsd: 0.01 },
      { type: "lane-update", runId: FINISHED.runId, lane: { ...running, elapsedMs: 31_000 }, totalCostUsd: 0.01 },
      { type: "lane-update", runId: FINISHED.runId, lane: { ...running, requests: 2, costUsd: 0.02 }, totalCostUsd: 0.02 },
      { type: "arena-stop", runId: FINISHED.runId, reason: "cap", totalCostUsd: 1.01 },
      { type: "arena-done", runId: FINISHED.runId, result: FINISHED },
    ];
    const lines = events.flatMap((event, index) => plain(printer.lines(event, STARTED + 12_000 + index * 1_000)));
    expect(lines).toEqual([
      "[0:12] ● 2 beta/beta-coder · ⠋ running · $0.0100 · 1 req · 7 in / 3 out · ✎ writing a.txt",
      "[0:14] ● 2 beta/beta-coder · ⠋ running · $0.0200 · 2 req · 7 in / 3 out · ✎ writing a.txt",
      "[0:15] ! the arena cap was reached ($1.0100 spent): stopping every lane",
      "[0:16] ✓ arena done: $0.0634 in total",
    ]);
  });
});

describe("history", () => {
  it("lists runs with their winner and the leaderboard from the votes", async () => {
    const spec = { task: "Build a page", models: FINISHED.lanes.map((item) => item.model), caps: { maxCostUsd: 1, maxCostPerLaneUsd: 0.33, maxRequests: 40, minutes: 10, checkSeconds: 120 } };
    const runs = [{ v: 1 as const, runId: FINISHED.runId, createdAt: STARTED, spec, copiesDir: "/x", lanes: [], result: FINISHED, vote: { lane: 2, at: NOW } }];
    const lines = arenaHistoryLines(runs, leaderboardOf(runs), ctx(120));
    const text = await shown(lines, 120);
    expect(text).toMatchSnapshot();
    expect(text).toMatch(/★ +anthropic\/claude-sonnet-4-6 +1 +1 +100%/u);
    expect(arenaHistoryLines([], [], ctx(80)).map(String).join("\n")).toContain('freevibe arena "your task"');
  });

  it("names every model alike in the leaderboard and the winners, dropping the provider when one does not fit", async () => {
    const models = ["openrouter/anthropic/claude-haiku-5.5", "openrouter/openai/gpt-6-luna", "openrouter/google/gemini-3.8-flash", "openrouter/qwen/qwen4-35b-a3b"];
    const lanes = models.map((model, index) => result(index + 1, model, { costUsd: 0.001 * (index + 1) }));
    const spec = { task: "Build a page", models, caps: { maxCostUsd: 1, maxCostPerLaneUsd: 0.25, maxRequests: 40, minutes: 10, checkSeconds: 120 } };
    const base = { v: 1 as const, createdAt: STARTED, spec, copiesDir: "/x", lanes: [] };
    const runs = [
      { ...base, runId: "20261210-204339-90c3e2", result: { ...FINISHED, runId: "20261210-204339-90c3e2", lanes }, vote: { lane: 2, at: NOW } },
      { ...base, runId: "20261210-203532-0481cf", result: { ...FINISHED, runId: "20261210-203532-0481cf", lanes } },
    ];
    const text = await shown(arenaHistoryLines(runs, leaderboardOf(runs), ctx(120)), 120);
    expect(text).not.toContain("openrouter/");
    expect(text).toMatch(/★ +openai\/gpt-6-luna +1 +2 +100%/u);
    expect(text).toMatch(/anthropic\/claude-haiku-5\.5 +0 +2/u);
    expect(text).toContain("★ ● 2 openai/gpt-6-luna");
    expect(text).toContain("● 1 anthropic/claude-haiku-5.5");
  });
});

describe("model names in one board", () => {
  const theme = createTheme({ color: false, ascii: true });
  const set = ["openrouter/anthropic/claude-haiku-5.5", "openrouter/openai/gpt-6-luna", "openrouter/qwen/qwen4-35b-a3b"];
  const names = (width: number): string[] => plain(set.map((model) => fitModel(model, width, theme, set)));

  it("drops the provider from every name when one of them does not fit, so the lanes read alike", () => {
    expect(names(30)).toEqual(["anthropic/claude-haiku-5.5", "openai/gpt-6-luna", "qwen/qwen4-35b-a3b"]);
  });

  it("keeps every full ref when they all fit", () => {
    expect(names(40)).toEqual(set);
  });

  it("keeps the provider when two lanes would read the same without it", () => {
    const twins = ["groq/openai/gpt-oss-120b", "openrouter/openai/gpt-oss-120b"];
    expect(plain(twins.map((model) => fitModel(model, 26, theme, twins)))).toEqual(["groq/openai/gpt-oss-120b", "openrouter/openai/gpt-o..."]);
  });
});
