import { afterAll, describe, expect, it } from "vitest";
import type { JudgeVerdict, LaneResult, RunRecord } from "../src/arena/types.js";
import { estimateJudgeCost } from "../src/arena/judge-model.js";
import { leaderboardOf } from "../src/arena/store.js";
import { arenaHistoryLines } from "../src/app/views/arena-history.js";
import { arenaJudgeLines, judgePlanLines, raceJudgePlanLines } from "../src/app/views/arena-judge.js";
import type { ViewContext } from "../src/app/views/format.js";
import { getLang, setLang, type Lang } from "../src/lib/lang.js";
import { createTheme } from "../src/tui/theme.js";
import { frame, overflowing, plain } from "./app-views-fixtures.js";
import { liveModel } from "./helpers/arena-fixtures.js";

/**
 * The AI judge's terminal view (design "Terminal"): the verdict as a real terminal of 80 and 120 columns
 * shows it, line mode for --plain and pipes, the plan lines, the judge's columns in the history, and
 * model-written text that tries to drive the terminal.
 */

const NOW = Date.UTC(2026, 11, 10, 15, 31, 12);
const RUN_ID = "20261210-153000-a1b2c3";
const lang = getLang();
afterAll(() => setLang(lang));

function ctx(columns: number, language: Lang = "en", plainMode = false): ViewContext {
  setLang(language);
  return { theme: createTheme({ color: !plainMode, ascii: false, plain: plainMode }), width: columns - 1, now: NOW, timeZone: "Europe/Madrid" };
}

function result(n: number, model: string): LaneResult {
  return {
    lane: n, model, provider: model.split("/")[0] ?? "x", status: "finished", stopReason: "done", costUsd: 0.01 * n, promptTokens: 12_000, completionTokens: 1_500, requests: 5, ms: 41_000,
    servedBy: [model], mismatch: false, files: [{ path: "index.html", change: "added", added: 40, removed: 0, binary: false }], filesTruncated: false, reportedFiles: [],
    copyPath: `/Users/ana/freevibe-arena/${RUN_ID}/${n}-lane`, refused: [],
  };
}

const MODELS = ["openrouter/qwen/qwen3-coder:free", "anthropic/claude-sonnet-4-6", "groq/openai/gpt-oss-120b"];

const VERDICT: JudgeVerdict = {
  model: "openrouter/google/gemini-3.8-flash", servedBy: "openrouter/google/gemini-3.8-flash", at: NOW, lang: "en", costUsd: 0.0123, promptTokens: 9_000, completionTokens: 700, truncated: false,
  winner: 2,
  summary: "[B] does everything the task asks, with a working form and tidy markup; [A] forgets the form and [C] breaks the layout.",
  lanes: [
    { lane: 1, letter: "A", score: 5, verdict: "A plain page without the contact form.", strengths: ["Fast to load"], problems: ["No contact form", "Headings skip levels"] },
    { lane: 2, letter: "B", score: 9, verdict: "Complete, accessible and tidy.", strengths: ["Working contact form with labels", "Semantic HTML"], problems: [] },
    { lane: 3, letter: "C", score: 3, verdict: "The layout breaks on small screens.", strengths: [], problems: ["The CSS grid has no fallback", "The button has no text"] },
  ],
};

function run(over: Partial<RunRecord> = {}): RunRecord {
  const lanes = MODELS.map((model, index) => result(index + 1, model));
  return {
    v: 1, runId: RUN_ID, createdAt: NOW - 120_000, copiesDir: "/x", lanes: [],
    spec: { task: "Build a landing page for a bakery with a contact form", models: MODELS, caps: { maxCostUsd: 1, maxCostPerLaneUsd: 0.33, maxRequests: 40, minutes: 10, checkSeconds: 120 } },
    result: { runId: RUN_ID, startedAt: NOW - 120_000, endedAt: NOW - 20_000, totalCostUsd: 0.06, capUsd: 1, lanes },
    judge: VERDICT,
    ...over,
  };
}

async function shown(lines: readonly ReturnType<typeof arenaJudgeLines>[number][], columns: number): Promise<string> {
  expect(overflowing(lines, columns - 1)).toEqual([]);
  return (await frame(lines, columns)).join("\n");
}

describe("the verdict", () => {
  for (const columns of [80, 120]) {
    it(`shows the winner, the summary and every other lane best score first at ${columns} columns`, async () => {
      const text = await shown(arenaJudgeLines(run(), VERDICT, ctx(columns)), columns);
      expect(text).toMatchSnapshot();
      expect(text).toContain("AI judge · openrouter/google/gemini-3.8-flash");
      // The letter the judge knew the lane by stands beside it, so "Entry B" in its words can be traced.
      expect(text).toMatch(/★ Best: ● 2 anthropic\/claude-sonnet-4-6 \(B\) · 9\/10/u);
      // Letters become lanes; the judge never saw which model wrote what.
      expect(text).toContain("Lane 2 does everything the task asks");
      expect(text).not.toMatch(/\[[ABC]\]/u);
      expect(text.indexOf("● 1 ")).toBeLessThan(text.indexOf("● 3 "));
      expect(text).toContain("✓ Working contact form with labels");
      expect(text).toContain("✗ The CSS grid has no fallback");
      expect(text).toContain("did not see the page");
      expect(text).toContain("Judge cost: $0.0123");
      // The vote command is a placeholder: the judge's pick is never pre-filled as your vote.
      expect(text).toContain(`You pick the winner: freevibe arena vote ${RUN_ID} <lane>`);
    });
  }

  it("is one line per item in line mode, never wrapped", () => {
    const rows = plain(arenaJudgeLines(run(), VERDICT, ctx(60, "en", true)));
    expect(rows).toContain("   ★ Best: ● 2 anthropic/claude-sonnet-4-6 (B) · 9/10 · Complete, accessible and tidy.");
    expect(rows).toContain("     Lane 2 does everything the task asks, with a working form and tidy markup; lane 1 forgets the form and lane 3 breaks the layout.");
    expect(rows).toContain("   ● 1 openrouter/qwen/qwen3-coder:free (A) · 5/10 · A plain page without the contact form.");
    expect(rows).toContain("     ✗ No contact form");
    expect(rows).not.toContain("     ✓ Fast to load");
    expect(rows.join("\n")).not.toContain("\u001b");
  });

  it("speaks Spanish", () => {
    const rows = plain(arenaJudgeLines(run(), { ...VERDICT, lang: "es" }, ctx(120, "es")));
    const text = rows.join("\n");
    expect(text).toContain("Juez IA · openrouter/google/gemini-3.8-flash");
    expect(text).toContain("★ Mejor: ● 2");
    expect(text).toContain("Carril 2 does everything");
    expect(text).toContain("Coste del juez: $0.0123");
    expect(text).toContain(`Tú decides el ganador: freevibe arena vote ${RUN_ID} <carril>`);
  });

  it("says when no entry is usable, and lists every lane", () => {
    const none: JudgeVerdict = { ...VERDICT, winner: undefined, summary: "None of the entries works.", truncated: true };
    const text = plain(arenaJudgeLines(run({ judge: none }), none, ctx(100))).join("\n");
    expect(text).toContain("! No result is usable: the judge picked no winner.");
    expect(text).not.toContain("Best:");
    for (const n of [1, 2, 3]) expect(text).toContain(`● ${n} `);
    expect(text).toContain("the judge read them cut short");
    expect(text).toContain(`freevibe arena vote ${RUN_ID} <lane>`);
  });

  it("turns a bare \"Entry B\" the judge slipped into back into its lane, never a lowercase word", () => {
    const slipped: JudgeVerdict = { ...VERDICT, summary: "Entry B wins; entry A misses the form, an entry a reader would skip." };
    const text = plain(arenaJudgeLines(run({ judge: slipped }), slipped, ctx(120))).join("\n");
    expect(text).toContain("Lane 2 wins; lane 1 misses the form, an entry a reader would skip.");
  });

  it("strips escape sequences and control characters from every model-written text", () => {
    const evil = "\u001b[2J\u001b]0;pwned\u0007Clear\u001b[31m red\u0000\u009b";
    const verdict: JudgeVerdict = {
      ...VERDICT,
      servedBy: `openrouter/other${evil}`,
      summary: `Summary ${evil}`,
      lanes: VERDICT.lanes.map((lane) => ({ ...lane, verdict: `Verdict ${evil}`, strengths: [`Good ${evil}`], problems: [`Bad ${evil}`] })),
    };
    for (const theme of [ctx(120), ctx(120, "en", true)]) {
      const lines = arenaJudgeLines(run(), verdict, theme);
      const raw = lines.join("\n");
      expect(raw).not.toContain("\u001b[2J");
      expect(raw).not.toContain("\u001b]0;");
      expect(raw).not.toContain("\u0007");
      expect(raw).not.toContain("\u0000");
      expect(raw).not.toContain("\u009b");
      expect(plain(lines).join("\n")).toContain("answered by openrouter/other");
    }
  });
});

describe("the plan", () => {
  it("names the judge, what it reads and its worst case, or that it is free", () => {
    const paid = liveModel("beta/beta-coder", { isFree: false, inputPer1M: 1, outputPer1M: 2 });
    // $1/$2 per million: the whole 24,000-token room fits the cap, (2,000 + 2,667) × $1 + 2 × 24,000 × $2.
    const estimate = estimateJudgeCost(paid, { capUsd: 0.25, promptChars: 6_000 });
    const rows = plain(judgePlanLines({ model: paid.ref, estimate, capUsd: 0.25, entries: 3 }, ctx(120))).join("\n");
    expect(rows).toContain("AI judge: beta/beta-coder · reads 3 results, about 2,000 tokens · up to $0.1007 (cap $0.25)");
    const free = estimateJudgeCost(liveModel("alpha/alpha-coder"), { capUsd: 0.25, promptChars: 3_000 });
    expect(plain(judgePlanLines({ model: "alpha/alpha-coder", estimate: free, capUsd: 0.25, entries: 1 }, ctx(120, "es"))).join("\n")).toContain("Juez IA: alpha/alpha-coder · lee 1 resultado, unos 1000 tokens · gratis");
    // Before a race the whole prompt budget is the worst case, never more than the cap.
    const race = plain(raceJudgePlanLines({ model: paid.ref, estimate: estimateJudgeCost(paid, { capUsd: 0.1 }), capUsd: 0.1 }, ctx(120))).join("\n");
    expect(race).toContain("AI judge after the race: beta/beta-coder · up to $0.1000 (cap $0.10)");
  });
});

describe("history", () => {
  it("gains a Judge column per run and in the leaderboard, beside your own wins", async () => {
    const judged = run({ vote: { lane: 1, at: NOW } });
    const older = run({ runId: "20261210-120000-bbbbbb", createdAt: NOW - 3_600_000, judge: undefined, vote: { lane: 1, at: NOW } });
    const runs = [judged, older];
    const text = await shown(arenaHistoryLines(runs, leaderboardOf(runs), ctx(140)), 140);
    expect(text).toMatchSnapshot();
    expect(text).toContain("Leaderboard (wins come from your votes)");
    expect(text).toMatch(/Model +Wins +Judge +Runs/u);
    expect(text).toMatch(/qwen3-coder:free +2 +0 +2/u);
    expect(text).toMatch(/claude-sonnet-4-6 +0 +1 +2/u);
    expect(text).toMatch(/Cost +Judge +Winner +Task/u);
    // The judge's pick is its lane marker alone, before the winner: the task keeps its room.
    expect(text).toMatch(/\$0\.0600 +● 2 +★ ● 1 \S+ +"Build a landing/u);
  });

  // A voted run and one with no vote (its "no vote · best: …" winner is the widest cell), like a real history.
  const mixed = (): RunRecord[] => [run({ vote: { lane: 1, at: NOW } }), run({ runId: "20261210-120000-bbbbbb", createdAt: NOW - 3_600_000, judge: undefined })];
  const headerOf = (text: string, word: string): string => text.split("\n").find((line) => line.includes(word) && !line.includes("Leaderboard") && !line.includes("Clasificación")) ?? "";
  /** The runs table as a terminal shows it (the hint line below it is wider than 80 and wraps, as before the judge). */
  const framed = async (lines: readonly ReturnType<typeof arenaHistoryLines>[number][], columns: number): Promise<string> => (await frame(lines, columns)).join("\n");
  /** Where the judged run's task starts in its row. */
  const taskAt = (text: string): number => text.split("\n").find((line) => line.includes(RUN_ID) && line.includes("$"))?.indexOf('"B') ?? -1;

  for (const language of ["en", "es"] as const) {
    const words = language === "en" ? { judge: "Judge", winner: "Winner", task: "Task" } : { judge: "Juez", winner: "Ganador", task: "Tarea" };

    it(`shows the judge's pick at 80 columns, before the winner (${language})`, async () => {
      const runs = mixed();
      const text = await framed(arenaHistoryLines(runs, leaderboardOf(runs), ctx(80, language)), 80);
      expect(text).toMatchSnapshot();
      const header = headerOf(text, words.winner);
      expect(header).toMatch(new RegExp(`${words.judge} +${words.winner}`, "u"));
      // The judged run's row shows its pick whole; the unjudged one a dash.
      expect(text).toMatch(/\$0\.0600 +● 2 +★ ● 1/u);
      expect(text).toMatch(/\$0\.0600 +- +\S/u);
    });

    it(`keeps the task where it was at 120 columns (${language}): the judge's column comes out of the winner's model name`, async () => {
      const runs = mixed();
      const text = await framed(arenaHistoryLines(runs, leaderboardOf(runs), ctx(120, language)), 120);
      expect(text).toMatchSnapshot();
      const unjudged = runs.map((item) => ({ ...item, judge: undefined }));
      const before = await framed(arenaHistoryLines(unjudged, leaderboardOf(unjudged), ctx(120, language)), 120);
      // The task's header is whole, and the task starts no further right than before the judge existed.
      expect(headerOf(text, words.winner)).toContain(` ${words.task} `);
      expect(taskAt(before)).toBeGreaterThan(0);
      expect(taskAt(text)).toBeGreaterThan(0);
      expect(taskAt(text)).toBeLessThanOrEqual(taskAt(before));
      expect(text).toMatch(/● 2 +★ ● 1 \S+ +"Build a l/u);
      expect(text).not.toContain("● 2 anthropic");
    });
  }

  it("at 140 columns names the winner's model whole (without its provider when that is unique)", () => {
    const runs = mixed();
    const text = plain(arenaHistoryLines(runs, leaderboardOf(runs), ctx(140))).join("\n");
    expect(text).toMatch(/no vote · best: ● 1 qwen\/qwen3-coder:free +"Build a landing page for a baker/u);
  });

  it("keeps the tables as they were while no run has a verdict", () => {
    const runs = [run({ judge: undefined })];
    const text = plain(arenaHistoryLines(runs, leaderboardOf(runs), ctx(140))).join("\n");
    expect(text).not.toContain("Judge");
  });
});
