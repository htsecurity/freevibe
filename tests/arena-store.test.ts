import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { judgeRun, leaderboard, leaderboardOf, listRuns, loadRun, saveJudge, saveVote, startArena, type JudgeVerdict, type LaneResult, type RunRecord } from "../src/arena/index.js";
import { writeRunRecord } from "../src/arena/store.js";
import { ALPHA, arenaRig, BETA, judgeAnswerFor, judging, LIVE, scripted, type ArenaRig } from "./helpers/arena-fixtures.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(): Promise<ArenaRig> {
  const made = await arenaRig({ "a.txt": "a\n" });
  cleanup.push(made.close);
  return made;
}

async function runOnce(made: ArenaRig, alphaWrites = false): Promise<string> {
  made.alpha.setHandler(scripted(alphaWrites ? [{ tool: "write_file", args: { path: "a2.txt", content: "a\n" } }, { text: "Done." }] : [{ text: "Done." }]));
  made.beta.setHandler(scripted([{ tool: "write_file", args: { path: "b.txt", content: "b\n" } }, { text: "Done." }]));
  const started = await startArena({ task: "Do it.", models: [ALPHA, BETA], projectRoot: made.project.root }, { gateway: made.gateway, liveModels: LIVE, lang: "en" });
  if (!started.ok) throw new Error("refused");
  return (await started.handle.done).runId;
}

it("saves the run, lists it, takes a vote and ranks the models", async () => {
  const made = await rig();
  const first = await runOnce(made);
  const second = await runOnce(made);
  const saved = await loadRun(first);
  expect(saved?.result?.lanes.map((lane) => lane.model)).toEqual([ALPHA, BETA]);
  expect(saved?.spec.task).toBe("Do it.");
  expect(saved?.lanes.every((lane) => lane.status === "finished")).toBe(true);
  expect((await listRuns()).map((run) => run.runId).sort()).toEqual([first, second].sort());

  expect(await saveVote(first, 2)).toMatchObject({ ok: true });
  expect(await saveVote(second, 2)).toMatchObject({ ok: true });
  expect(await saveVote(second, 9)).toEqual({ ok: false, reason: "no-lane" });
  expect(await saveVote("../../etc", 1)).toEqual({ ok: false, reason: "no-run" });
  expect((await loadRun(first))?.vote?.lane).toBe(2);

  const board = await leaderboard();
  expect(board.map((row) => row.model)).toEqual([BETA, ALPHA]);
  expect(board[0]).toMatchObject({ model: BETA, runs: 2, wins: 2, finished: 2, finishRate: 1 });
  expect(board[0]?.medianCostUsd).toBeCloseTo(0.02, 6);
  expect(board[1]).toMatchObject({ model: ALPHA, runs: 2, wins: 0, medianCostUsd: 0 });
});

it("skips corrupt or foreign folders and refuses malformed run ids", async () => {
  const made = await rig();
  const runId = await runOnce(made);
  const meta = join(made.project.home, "arena");
  await mkdir(join(meta, "20990101-000000-abcdef"));
  await writeFile(join(meta, "20990101-000000-abcdef", "run.json"), "{ not json");
  await mkdir(join(meta, "not-a-run"));
  expect((await listRuns()).map((run) => run.runId)).toEqual([runId]);
  expect(await loadRun("../arena")).toBeUndefined();
  expect(await loadRun("20990101-000000-abcdef")).toBeUndefined();
  expect((await readdir(join(meta, runId))).sort()).toEqual(["diff-1.json", "diff-2.json", "lane-1.jsonl", "lane-2.jsonl", "run.json"]);
});

const lane = (laneNo: number, model: string, over: Partial<LaneResult>): LaneResult => ({
  lane: laneNo, model, provider: model.split("/")[0] ?? "", status: "finished", stopReason: "done", costUsd: 0, promptTokens: 0, completionTokens: 0, requests: 1,
  ms: 1000, servedBy: [model], mismatch: false, files: [], filesTruncated: false, reportedFiles: [], copyPath: "/tmp/x", refused: [], ...over,
});

const run = (runId: string, lanes: readonly LaneResult[], vote?: number): RunRecord => ({
  v: 1, runId, createdAt: 1, copiesDir: "/tmp", lanes: [],
  spec: { task: "t", models: lanes.map((item) => item.model), caps: { maxCostUsd: 1, maxCostPerLaneUsd: 0.5, maxRequests: 40, minutes: 10, checkSeconds: 120 } },
  result: { runId, startedAt: 1, endedAt: 2, totalCostUsd: 0, capUsd: 1, lanes: [...lanes] },
  ...(vote === undefined ? {} : { vote: { lane: vote, at: 3 } }),
});

it("leaderboardOf: finish rate per model, medians over finished lanes only, wins first", () => {
  const rows = leaderboardOf([
    run("20261210-000001-aaaaaa", [lane(1, "a/x", { costUsd: 0.1, ms: 100 }), lane(2, "b/y", { costUsd: 0.4, ms: 50, status: "failed" })], 2),
    run("20261210-000002-aaaaaa", [lane(1, "a/x", { costUsd: 0.3, ms: 300 }), lane(2, "b/y", { costUsd: 0.2, ms: 70 })]),
    run("20261210-000003-aaaaaa", [lane(1, "a/x", { costUsd: 0.2, ms: 200, status: "budget" })]),
  ]);
  expect(rows).toEqual([
    { model: "b/y", runs: 2, wins: 1, judgeWins: 0, finished: 1, finishRate: 0.5, medianCostUsd: 0.2, medianMs: 70 },
    { model: "a/x", runs: 3, wins: 0, judgeWins: 0, finished: 2, finishRate: 2 / 3, medianCostUsd: 0.2, medianMs: 200 },
  ]);
});

it("leaderboardOf leaves out lanes the user stopped and lanes freevibe itself broke; a crashed $0 lane never looks cheapest", () => {
  const rows = leaderboardOf([
    run("20261210-000001-aaaaaa", [lane(1, "good/m", { costUsd: 0.3, ms: 3000 }), lane(2, "crashy/m", { costUsd: 0, ms: 50, status: "failed", stopReason: "error", requests: 0 })]),
    run("20261210-000002-aaaaaa", [lane(1, "good/m", { costUsd: 0.1, ms: 900, status: "stopped", stopReason: "user" }), lane(2, "crashy/m", { status: "failed", stopReason: "crashed", requests: 0 })]),
  ]);
  expect(rows).toEqual([
    { model: "good/m", runs: 1, wins: 0, judgeWins: 0, finished: 1, finishRate: 1, medianCostUsd: 0.3, medianMs: 3000 },
    { model: "crashy/m", runs: 1, wins: 0, judgeWins: 0, finished: 0, finishRate: 0, medianCostUsd: 0, medianMs: 0 },
  ]);
});

const verdict = (over: Partial<JudgeVerdict> = {}): JudgeVerdict => ({
  model: ALPHA, servedBy: ALPHA, at: 5, lang: "es", costUsd: 0, promptTokens: 10, completionTokens: 5, truncated: false, winner: 2,
  summary: "[B] hace lo que pide la tarea.",
  lanes: [
    { lane: 1, letter: "B", score: 4, verdict: "Le falta la mitad.", strengths: [], problems: ["Sin título"] },
    { lane: 2, letter: "A", score: 9, verdict: "Completo.", strengths: ["Ordenado"], problems: [] },
  ],
  ...over,
});

it("saveJudge stores the verdict next to the vote, replaces it on a re-judge, and refuses bad input", async () => {
  const made = await rig();
  const runId = await runOnce(made, true);
  expect(await saveVote(runId, 1)).toMatchObject({ ok: true });
  expect(await saveJudge(runId, verdict())).toMatchObject({ ok: true });
  let saved = await loadRun(runId);
  expect(saved?.judge?.winner).toBe(2);
  expect(saved?.vote?.lane).toBe(1);
  expect(await saveJudge(runId, verdict({ winner: 1, at: 6 }))).toMatchObject({ ok: true });
  saved = await loadRun(runId);
  expect(saved?.judge).toMatchObject({ winner: 1, at: 6 });
  // A vote after a judge keeps the judge.
  expect(await saveVote(runId, 2)).toMatchObject({ ok: true });
  expect((await loadRun(runId))?.judge?.winner).toBe(1);

  expect(await saveJudge("20990101-000000-abcdef", verdict())).toEqual({ ok: false, reason: "no-run" });
  expect(await saveJudge(runId, verdict({ lanes: [{ lane: 7, letter: "A", score: 1, verdict: "x", strengths: [], problems: [] }], winner: 7 }))).toEqual({ ok: false, reason: "no-lane" });
  expect(await saveJudge(runId, verdict({ summary: "two\nlines" }))).toEqual({ ok: false, reason: "invalid" });
  expect(await saveJudge(runId, verdict({ summary: "x".repeat(1_201) }))).toEqual({ ok: false, reason: "invalid" });
  expect(await saveJudge(runId, verdict({ winner: 3 }))).toEqual({ ok: false, reason: "invalid" });
  expect((await loadRun(runId))?.judge?.at).toBe(6);

  const record = await loadRun(runId);
  if (record === undefined) throw new Error("no run");
  await writeRunRecord({ ...record, result: undefined, judge: undefined, vote: undefined });
  expect(await saveJudge(runId, verdict())).toEqual({ ok: false, reason: "running" });
});

it("a vote cast while the judge was thinking survives saving the verdict", async () => {
  const made = await rig();
  const runId = await runOnce(made, true);
  const record = await loadRun(runId);
  if (record === undefined) throw new Error("no run");
  const answer = judging([(letters) => judgeAnswerFor(letters)]);
  made.alpha.setHandler(async (req, res) => {
    // The user votes while the judge's request is out.
    expect(await saveVote(runId, 2)).toMatchObject({ ok: true });
    answer(req, res);
  });
  const judged = await judgeRun({ record, model: ALPHA, gateway: made.gateway, liveModels: LIVE, lang: "es", signal: new AbortController().signal });
  if (!judged.ok) throw new Error(judged.reason);
  expect(await saveJudge(runId, judged.verdict)).toMatchObject({ ok: true });
  const saved = await loadRun(runId);
  expect(saved?.vote?.lane).toBe(2);
  expect(saved?.judge?.lang).toBe("es");
  expect(saved?.judge?.lanes).toHaveLength(2);
});

it("a judge answer with line breaks, invisible characters and emoji is saved and read back", async () => {
  const made = await rig();
  const runId = await runOnce(made, true);
  const record = await loadRun(runId);
  if (record === undefined) throw new Error("no run");
  made.alpha.setHandler(judging([(letters) => ({
    ...judgeAnswerFor(letters),
    summary: "Primera línea\nsegunda\u200b línea 👩\u200d💻\u202e",
    entries: letters.map((id) => ({ id, score: 5, verdict: "Bien\thecho\r\n", strengths: ["Rápido\u2028y claro"], problems: ["\u0000"] })),
  })]));
  const judged = await judgeRun({ record, model: ALPHA, gateway: made.gateway, liveModels: LIVE, lang: "es", signal: new AbortController().signal });
  if (!judged.ok) throw new Error(judged.reason);
  expect(await saveJudge(runId, judged.verdict)).toMatchObject({ ok: true });
  const saved = await loadRun(runId);
  expect(saved?.judge?.summary).toBe("Primera línea segunda línea 👩💻");
  expect(saved?.judge?.lanes[0]).toMatchObject({ verdict: "Bien hecho", strengths: ["Rápido y claro"], problems: [] });
});

it("a run.json written before the judge existed still loads", async () => {
  const made = await rig();
  const runId = await runOnce(made, true);
  const file = join(made.project.home, "arena", runId, "run.json");
  const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  expect(raw).not.toHaveProperty("judge");
  expect(raw.v).toBe(1);
  await writeFile(file, JSON.stringify(raw));
  const loaded = await loadRun(runId);
  expect(loaded?.runId).toBe(runId);
  expect(loaded?.judge).toBeUndefined();
});

it("leaderboardOf counts the judge's picks apart from the user's votes", () => {
  const judged = (record: RunRecord, winner: number | undefined): RunRecord => ({ ...record, judge: verdict({ winner, lanes: verdict().lanes }) });
  const rows = leaderboardOf([
    judged(run("20261210-000001-aaaaaa", [lane(1, "a/x", {}), lane(2, "b/y", {})], 1), 2),
    judged(run("20261210-000002-aaaaaa", [lane(1, "a/x", {}), lane(2, "b/y", { status: "stopped", stopReason: "user" })]), 2),
    judged(run("20261210-000003-aaaaaa", [lane(1, "a/x", {}), lane(2, "b/y", {})]), undefined),
  ]);
  // The stopped lane the judge picked stays out: the judge never changes runs, finish rate or medians.
  expect(rows.map((row) => [row.model, row.wins, row.judgeWins, row.runs])).toEqual([["a/x", 1, 0, 3], ["b/y", 0, 1, 2]]);
  const userFigures = (list: typeof rows): unknown => list.map((row) => ({ ...row, judgeWins: 0 }));
  const unjudged = leaderboardOf([
    run("20261210-000001-aaaaaa", [lane(1, "a/x", {}), lane(2, "b/y", {})], 1),
    run("20261210-000002-aaaaaa", [lane(1, "a/x", {}), lane(2, "b/y", { status: "stopped", stopReason: "user" })]),
    run("20261210-000003-aaaaaa", [lane(1, "a/x", {}), lane(2, "b/y", {})]),
  ]);
  expect(userFigures(rows)).toEqual(userFigures(unjudged));
});

it("a verdict and a vote saved at the same moment both survive", async () => {
  const made = await rig();
  const runId = await runOnce(made, true);
  const record = await loadRun(runId);
  if (record === undefined) throw new Error("no run");
  for (let round = 0; round < 10; round += 1) {
    await writeRunRecord({ ...record, vote: undefined, judge: undefined });
    const [judged, voted] = await Promise.all([saveJudge(runId, verdict({ at: round })), saveVote(runId, 1, 1_000 + round)]);
    expect(judged.ok && voted.ok).toBe(true);
    const saved = await loadRun(runId);
    expect(saved?.judge?.at).toBe(round);
    expect(saved?.vote).toEqual({ lane: 1, at: 1_000 + round });
  }
  // A refused update does not block the queue.
  const [missing, after] = await Promise.all([saveVote(runId, 9), saveVote(runId, 2, 5)]);
  expect(missing).toEqual({ ok: false, reason: "no-lane" });
  expect(after).toMatchObject({ ok: true });
});

it("a hand-written run.json from before the judge existed loads, ranks and takes a verdict", async () => {
  const made = await rig();
  const runId = "20261201-090000-abc123";
  const old = {
    v: 1, runId, createdAt: 1_764_579_600_000, copiesDir: "/tmp/freevibe-arena/20261201-090000-abc123", lanes: [],
    spec: { task: "Haz una landing.", models: ["a/x", "b/y"], caps: { maxCostUsd: 1, maxCostPerLaneUsd: 0.5, maxRequests: 40, minutes: 10, checkSeconds: 120 } },
    result: {
      runId, startedAt: 1_764_579_600_000, endedAt: 1_764_579_660_000, totalCostUsd: 0.02, capUsd: 1,
      lanes: [1, 2].map((number) => ({
        lane: number, model: number === 1 ? "a/x" : "b/y", provider: number === 1 ? "a" : "b", status: "finished", stopReason: "done", costUsd: 0.01,
        promptTokens: 100, completionTokens: 50, requests: 2, ms: 30_000, servedBy: [number === 1 ? "a/x" : "b/y"], mismatch: false,
        files: [{ path: "index.html", change: "added", added: 1, removed: 0, binary: false }], filesTruncated: false, reportedFiles: [],
        copyPath: `/tmp/freevibe-arena/20261201-090000-abc123/${number}-model`, refused: [],
      })),
    },
    vote: { lane: 2, at: 1_764_579_700_000 },
  };
  const dir = join(made.project.home, "arena", runId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "run.json"), JSON.stringify(old, null, 2));
  const loaded = await loadRun(runId);
  expect(loaded?.judge).toBeUndefined();
  expect(loaded?.vote?.lane).toBe(2);
  expect(leaderboardOf(loaded === undefined ? [] : [loaded]).map((row) => [row.model, row.wins, row.judgeWins])).toEqual([["b/y", 1, 0], ["a/x", 0, 0]]);
  expect(await saveJudge(runId, verdict())).toMatchObject({ ok: true });
  expect((await loadRun(runId))?.vote?.lane).toBe(2);
});
