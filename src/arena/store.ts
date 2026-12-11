/**
 * Arena history on disk: FREEVIBE_HOME/arena/<runId>/run.json (spec, lanes, results, vote, zod-checked on
 * every read and written atomically), diff-<n>.json (each lane's line diffs) and lane-<n>.jsonl (the raw,
 * redacted agent events). Run ids and lane numbers are validated before any path is built from them.
 */
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { FileDiff } from "../agent/types.js";
import { arenaMetaRoot, isRunId, runMetaDir } from "./paths.js";
import { judgeVerdictSchema, runRecordSchema, type JudgeVerdict, type LaneResult, type RunRecord } from "./types.js";

const RUN_FILE = "run.json";
let temporaryCount = 0;

async function writeAtomic(file: string, text: string): Promise<void> {
  temporaryCount += 1;
  const temporary = `${file}.${process.pid}.${temporaryCount}.tmp`;
  await writeFile(temporary, text, { mode: 0o600 });
  await rename(temporary, file);
}

export async function writeRunRecord(record: RunRecord): Promise<void> {
  const dir = runMetaDir(record.runId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeAtomic(path.join(dir, RUN_FILE), `${JSON.stringify(runRecordSchema.parse(record), null, 2)}\n`);
}

/** The saved run, or undefined when the id is malformed, missing or its file does not parse. */
export async function loadRun(runId: string): Promise<RunRecord | undefined> {
  if (!isRunId(runId)) return undefined;
  try {
    const parsed = runRecordSchema.safeParse(JSON.parse(await readFile(path.join(runMetaDir(runId), RUN_FILE), "utf8")));
    return parsed.success && parsed.data.runId === runId ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Every readable run, newest first; corrupt or foreign folders are skipped. */
export async function listRuns(): Promise<readonly RunRecord[]> {
  const names = await readdir(arenaMetaRoot()).catch(() => [] as string[]);
  const runs = await Promise.all(names.filter(isRunId).map((name) => loadRun(name)));
  return runs.filter((run): run is RunRecord => run !== undefined).sort((a, b) => b.createdAt - a.createdAt);
}

/** The tail of each run's queue of run.json read-modify-writes in this process. */
const updating = new Map<string, Promise<unknown>>();

/**
 * Runs `update` (a read of run.json, a change, a write) after every earlier update of the same run in
 * this process. Without it a vote and a verdict saved at the same moment both read the old file, and
 * the second write drops the first one's change while both report ok. A failed update does not block
 * the ones after it; an idle run leaves no entry behind.
 */
function serialised<T>(runId: string, update: () => Promise<T>): Promise<T> {
  const before = updating.get(runId) ?? Promise.resolve();
  const run = before.then(update);
  const tail = run.catch(() => undefined);
  updating.set(runId, tail);
  void tail.then(() => {
    if (updating.get(runId) === tail) updating.delete(runId);
  });
  return run;
}

export type VoteResult =
  | { readonly ok: true; readonly record: RunRecord }
  | { readonly ok: false; readonly reason: "no-run" | "no-lane" | "running" };

/** Picks `lane` as the run's winner (a later vote replaces it). */
export function saveVote(runId: string, lane: number, now: number = Date.now()): Promise<VoteResult> {
  return serialised(runId, () => writeVote(runId, lane, now));
}

async function writeVote(runId: string, lane: number, now: number): Promise<VoteResult> {
  const record = await loadRun(runId);
  if (record === undefined) return { ok: false, reason: "no-run" };
  if (record.result === undefined) return { ok: false, reason: "running" };
  if (!Number.isInteger(lane) || !record.result.lanes.some((result) => result.lane === lane)) return { ok: false, reason: "no-lane" };
  const next: RunRecord = { ...record, vote: { lane, at: now } };
  await writeRunRecord(next);
  return { ok: true, record: next };
}

export type JudgeSaveResult =
  | { readonly ok: true; readonly record: RunRecord }
  | { readonly ok: false; readonly reason: "no-run" | "running" | "no-lane" | "invalid" };

/**
 * Saves an AI judge's verdict (a later one replaces it). run.json is read again here, at write time,
 * and only `judge` is set: a judge takes seconds to a minute, and a vote cast meanwhile must survive.
 * The read and the write are queued with saveVote's, so a vote saved at the same moment survives too.
 */
export async function saveJudge(runId: string, verdict: JudgeVerdict): Promise<JudgeSaveResult> {
  const parsed = judgeVerdictSchema.safeParse(verdict);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  return serialised(runId, () => writeJudge(runId, parsed.data));
}

async function writeJudge(runId: string, verdict: JudgeVerdict): Promise<JudgeSaveResult> {
  const record = await loadRun(runId);
  if (record === undefined) return { ok: false, reason: "no-run" };
  if (record.result === undefined) return { ok: false, reason: "running" };
  const lanes = new Set(record.result.lanes.map((result) => result.lane));
  if (!verdict.lanes.every((lane) => lanes.has(lane.lane))) return { ok: false, reason: "no-lane" };
  const next: RunRecord = { ...record, judge: verdict };
  await writeRunRecord(next);
  return { ok: true, record: next };
}

const laneFile = (runId: string, prefix: string, lane: number, extension: string): string => {
  if (!Number.isInteger(lane) || lane < 1 || lane > 99) throw new Error("Invalid arena lane.");
  return path.join(runMetaDir(runId), `${prefix}-${lane}.${extension}`);
};

export async function writeLaneDiffs(runId: string, lane: number, diffs: readonly FileDiff[]): Promise<void> {
  await writeAtomic(laneFile(runId, "diff", lane, "json"), JSON.stringify(diffs));
}

const diffLineSchema = z.object({ kind: z.enum(["context", "add", "remove"]), line: z.number(), text: z.string() });
const fileDiffSchema = z.object({ path: z.string(), added: z.number(), removed: z.number(), isNewFile: z.boolean(), lines: z.array(diffLineSchema) });

/** A finished lane's line diffs (empty when none were saved). */
export async function loadLaneDiffs(runId: string, lane: number): Promise<readonly FileDiff[]> {
  if (!isRunId(runId) || !Number.isInteger(lane) || lane < 1 || lane > 99) return [];
  try {
    const parsed = z.array(fileDiffSchema).safeParse(JSON.parse(await readFile(laneFile(runId, "diff", lane, "json"), "utf8")));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** Appends lines to lane-<n>.jsonl in order: each append waits for the one before. */
export function createEventLog(runId: string, lane: number): { readonly add: (line: string) => void; readonly flush: () => Promise<void> } {
  const file = laneFile(runId, "lane", lane, "jsonl");
  let buffer: string[] = [];
  let queue: Promise<void> = Promise.resolve();
  const flush = (): Promise<void> => {
    if (buffer.length > 0) {
      const text = `${buffer.join("\n")}\n`;
      buffer = [];
      queue = queue.then(() => appendFile(file, text, { mode: 0o600 })).catch(() => undefined);
    }
    return queue;
  };
  return { add: (line) => { buffer = [...buffer, line]; }, flush };
}

export interface LeaderboardRow {
  readonly model: string;
  readonly runs: number;
  /** Runs the user voted this model's lane the winner. */
  readonly wins: number;
  /**
   * Runs whose saved AI judge verdict picked this model's lane (never counted as a vote), among the lanes
   * `runs` counts: the judge never changes runs, finish rate or the medians.
   */
  readonly judgeWins: number;
  readonly finished: number;
  /** finished / runs, 0..1. */
  readonly finishRate: number;
  readonly medianCostUsd: number;
  readonly medianMs: number;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] ?? 0 : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * Whether a lane says something about its model: a lane the user stopped, or one that never ran because
 * of freevibe itself (its copy failed, it crashed), is left out, unless the user voted it the winner.
 * The AI judge's pick never brings a lane in: the user's figures stay the user's (design "Non-goals").
 */
function countsForModel(lane: LaneResult, voted: boolean): boolean {
  if (voted) return true;
  return lane.status !== "stopped" && lane.stopReason !== "crashed" && lane.error?.code !== "copy-failed";
}

/**
 * Per model over every finished run: wins (votes), judge wins (the saved AI verdicts' picks, kept apart:
 * wins come from the user's votes), runs, finish rate, and the median cost and time of its finished
 * lanes only (a lane that failed at once would look cheapest and fastest). `finished` is 0 when there is
 * no median to show.
 */
export function leaderboardOf(runs: readonly RunRecord[]): readonly LeaderboardRow[] {
  const byModel = new Map<string, { runs: number; wins: number; judgeWins: number; finished: number; costs: number[]; times: number[] }>();
  for (const run of runs) {
    if (run.result === undefined) continue;
    for (const lane of run.result.lanes) {
      const won = run.vote?.lane === lane.lane;
      const judged = run.judge?.winner === lane.lane;
      if (!countsForModel(lane, won)) continue;
      const row = byModel.get(lane.model) ?? { runs: 0, wins: 0, judgeWins: 0, finished: 0, costs: [], times: [] };
      const finished = lane.status === "finished";
      byModel.set(lane.model, {
        runs: row.runs + 1,
        wins: row.wins + (won ? 1 : 0),
        judgeWins: row.judgeWins + (judged ? 1 : 0),
        finished: row.finished + (finished ? 1 : 0),
        costs: finished ? [...row.costs, lane.costUsd] : row.costs,
        times: finished ? [...row.times, lane.ms] : row.times,
      });
    }
  }
  return [...byModel].map(([model, row]) => ({
    model,
    runs: row.runs,
    wins: row.wins,
    judgeWins: row.judgeWins,
    finished: row.finished,
    finishRate: row.runs > 0 ? row.finished / row.runs : 0,
    medianCostUsd: median(row.costs),
    medianMs: median(row.times),
  })).sort((a, b) => b.wins - a.wins || b.finishRate - a.finishRate || b.finished - a.finished
    || a.medianCostUsd - b.medianCostUsd || a.medianMs - b.medianMs || (a.model < b.model ? -1 : 1));
}

export async function leaderboard(): Promise<readonly LeaderboardRow[]> {
  return leaderboardOf(await listRuns());
}
