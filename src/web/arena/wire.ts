/**
 * Engine values → arena wire values (protocol-arena.ts). Copies are shown as `~/…`, an error keeps its
 * code and Localized message (its detail stays in run.json), and a lane with an entry page gets its
 * preview URL only when the preview server runs. Callers redact the result before sending it.
 */
import path from "node:path";
import type { ArenaSnapshot, JudgeVerdict, LaneError, LaneResult, LaneState, LeaderboardRow, RunRecord } from "../../arena/index.js";
import { displayFolder } from "../fs-browse.js";
import type {
  ArenaJudgeWire, ArenaLaneErrorWire, ArenaLaneResultWire, ArenaLaneWire, ArenaLeaderRowWire, ArenaResultWire, ArenaRunSummaryWire, ArenaRunWire,
} from "../protocol-arena.js";

/** Builds a lane's preview URL (the preview server's `url`), absent while no preview server runs. */
export type PreviewUrl = ((runId: string, lane: number, entry: string) => string) | undefined;

function errorWire(error: LaneError | undefined): { readonly error?: ArenaLaneErrorWire } {
  return error === undefined ? {} : { error: { code: error.code, message: { en: error.message.en, es: error.message.es } } };
}

export function laneWire(lane: LaneState): ArenaLaneWire {
  return {
    lane: lane.lane, model: lane.model, provider: lane.provider, status: lane.status, costUsd: lane.costUsd,
    promptTokens: lane.promptTokens, completionTokens: lane.completionTokens, requests: lane.requests,
    ...(lane.startedAt !== undefined ? { startedAt: lane.startedAt } : {}),
    elapsedMs: lane.elapsedMs, activity: lane.activity, servedBy: lane.servedBy, mismatch: lane.mismatch,
    copyPath: displayFolder(lane.copyPath), ...errorWire(lane.error),
  };
}

export function laneResultWire(runId: string, lane: LaneResult, previewUrl: PreviewUrl): ArenaLaneResultWire {
  const url = lane.preview !== undefined && previewUrl !== undefined ? previewUrl(runId, lane.lane, lane.preview) : undefined;
  return {
    lane: lane.lane, model: lane.model, provider: lane.provider, status: lane.status, stopReason: lane.stopReason,
    costUsd: lane.costUsd, promptTokens: lane.promptTokens, completionTokens: lane.completionTokens, requests: lane.requests,
    ms: lane.ms, servedBy: lane.servedBy, mismatch: lane.mismatch, files: lane.files.map((file) => ({ path: file.path, change: file.change, added: file.added, removed: file.removed, binary: file.binary })), filesTruncated: lane.filesTruncated,
    ...(lane.check !== undefined ? { check: lane.check } : {}),
    ...(lane.preview !== undefined ? { preview: lane.preview } : {}),
    ...(url !== undefined ? { previewUrl: url } : {}),
    copyPath: displayFolder(lane.copyPath), refused: lane.refused, ...errorWire(lane.error),
  };
}

/** An AI judge's saved verdict, field by field (a field added to run.json later is not sent unasked). */
export function judgeWire(verdict: JudgeVerdict): ArenaJudgeWire {
  return {
    model: verdict.model, servedBy: verdict.servedBy, at: verdict.at, lang: verdict.lang, costUsd: verdict.costUsd,
    promptTokens: verdict.promptTokens, completionTokens: verdict.completionTokens, truncated: verdict.truncated,
    ...(verdict.winner !== undefined ? { winner: verdict.winner } : {}),
    summary: verdict.summary,
    lanes: verdict.lanes.map((lane) => ({ lane: lane.lane, letter: lane.letter, score: lane.score, verdict: lane.verdict, strengths: lane.strengths, problems: lane.problems })),
  };
}

/** What run.json keeps beside the engine's own state: the user's vote and the AI judge's verdict. */
export type SavedPicks = Pick<RunRecord, "vote" | "judge">;

interface RunBase extends SavedPicks {
  readonly runId: string;
  readonly spec: RunRecord["spec"];
  readonly lanes: readonly LaneState[];
  readonly result?: RunRecord["result"];
}

function runWire(run: RunBase, figures: { readonly startedAt: number; readonly capUsd: number; readonly totalCostUsd: number; readonly live: boolean; readonly stoppedBy?: "cap" | "user" }, previewUrl: PreviewUrl): ArenaRunWire {
  const { spec, result } = run;
  const resultWire: ArenaResultWire | undefined = result === undefined ? undefined : {
    startedAt: result.startedAt, endedAt: result.endedAt, totalCostUsd: result.totalCostUsd, capUsd: result.capUsd,
    ...(result.stoppedBy !== undefined ? { stoppedBy: result.stoppedBy } : {}),
    lanes: result.lanes.map((lane) => laneResultWire(run.runId, lane, previewUrl)),
  };
  return {
    runId: run.runId, task: spec.task, models: spec.models,
    caps: { maxCostUsd: spec.caps.maxCostUsd, maxCostPerLaneUsd: spec.caps.maxCostPerLaneUsd, maxRequests: spec.caps.maxRequests, minutes: spec.caps.minutes },
    ...(spec.check !== undefined ? { check: spec.check } : {}),
    ...(spec.projectRoot !== undefined ? { project: path.basename(spec.projectRoot) || spec.projectRoot } : {}),
    startedAt: figures.startedAt, capUsd: figures.capUsd, totalCostUsd: figures.totalCostUsd, live: figures.live,
    lanes: run.lanes.map(laneWire),
    ...(figures.stoppedBy !== undefined ? { stoppedBy: figures.stoppedBy } : {}),
    ...(resultWire !== undefined ? { result: resultWire } : {}),
    ...(run.vote !== undefined ? { vote: run.vote } : {}),
    ...(run.judge !== undefined ? { judge: judgeWire(run.judge) } : {}),
  };
}

/** A run going on in this process (or just finished in it): its live snapshot. */
export function snapshotWire(snapshot: ArenaSnapshot, previewUrl: PreviewUrl, saved: SavedPicks = {}): ArenaRunWire {
  return runWire(
    {
      runId: snapshot.runId, spec: snapshot.spec, lanes: snapshot.lanes, ...(snapshot.result !== undefined ? { result: snapshot.result } : {}),
      ...(saved.vote !== undefined ? { vote: saved.vote } : {}), ...(saved.judge !== undefined ? { judge: saved.judge } : {}),
    },
    { startedAt: snapshot.startedAt, capUsd: snapshot.capUsd, totalCostUsd: snapshot.totalCostUsd, live: snapshot.result === undefined, ...(snapshot.stoppedBy !== undefined ? { stoppedBy: snapshot.stoppedBy } : {}) },
    previewUrl,
  );
}

const laneTotal = (lanes: readonly { readonly costUsd: number }[]): number => lanes.reduce((sum, lane) => sum + lane.costUsd, 0);

/** A run read back from run.json (finished, or left without a result by a process that died). */
export function recordWire(record: RunRecord, previewUrl: PreviewUrl): ArenaRunWire {
  const { result } = record;
  return runWire(record, {
    startedAt: result?.startedAt ?? record.createdAt,
    capUsd: result?.capUsd ?? record.spec.caps.maxCostUsd,
    totalCostUsd: result?.totalCostUsd ?? laneTotal(record.lanes),
    live: false,
    ...(result?.stoppedBy !== undefined ? { stoppedBy: result.stoppedBy } : {}),
  }, previewUrl);
}

/** A judged run's verdict in the history: the judge's model and the model of the lane it picked. */
function judgePickWire(record: RunRecord): ArenaRunSummaryWire["judge"] {
  const verdict = record.judge;
  if (verdict === undefined) return undefined;
  const pick = verdict.winner === undefined ? undefined : record.lanes.find((lane) => lane.lane === verdict.winner)?.model;
  return { model: verdict.model, ...(pick !== undefined ? { pick } : {}) };
}

export function summaryWire(record: RunRecord, live = false): ArenaRunSummaryWire {
  const voted = record.vote?.lane;
  const winner = voted === undefined ? undefined : record.lanes.find((lane) => lane.lane === voted)?.model;
  const judge = judgePickWire(record);
  return {
    runId: record.runId, createdAt: record.createdAt, task: record.spec.task, models: record.spec.models,
    done: record.result !== undefined, ...(live && record.result === undefined ? { live: true as const } : {}), totalCostUsd: record.result?.totalCostUsd ?? laneTotal(record.lanes),
    ...(winner !== undefined ? { winner } : {}),
    ...(judge !== undefined ? { judge } : {}),
  };
}

export function leaderWire(row: LeaderboardRow): ArenaLeaderRowWire {
  return { model: row.model, runs: row.runs, wins: row.wins, judgeWins: row.judgeWins, finished: row.finished, finishRate: row.finishRate, medianCostUsd: row.medianCostUsd, medianMs: row.medianMs };
}
