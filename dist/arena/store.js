/**
 * Arena history on disk: FREEVIBE_HOME/arena/<runId>/run.json (spec, lanes, results, vote, zod-checked on
 * every read and written atomically), diff-<n>.json (each lane's line diffs) and lane-<n>.jsonl (the raw,
 * redacted agent events). Run ids and lane numbers are validated before any path is built from them.
 */
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { arenaMetaRoot, isRunId, runMetaDir } from "./paths.js";
import { judgeVerdictSchema, runRecordSchema } from "./types.js";
const RUN_FILE = "run.json";
let temporaryCount = 0;
async function writeAtomic(file, text) {
    temporaryCount += 1;
    const temporary = `${file}.${process.pid}.${temporaryCount}.tmp`;
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, file);
}
export async function writeRunRecord(record) {
    const dir = runMetaDir(record.runId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeAtomic(path.join(dir, RUN_FILE), `${JSON.stringify(runRecordSchema.parse(record), null, 2)}\n`);
}
/** The saved run, or undefined when the id is malformed, missing or its file does not parse. */
export async function loadRun(runId) {
    if (!isRunId(runId))
        return undefined;
    try {
        const parsed = runRecordSchema.safeParse(JSON.parse(await readFile(path.join(runMetaDir(runId), RUN_FILE), "utf8")));
        return parsed.success && parsed.data.runId === runId ? parsed.data : undefined;
    }
    catch {
        return undefined;
    }
}
/** Every readable run, newest first; corrupt or foreign folders are skipped. */
export async function listRuns() {
    const names = await readdir(arenaMetaRoot()).catch(() => []);
    const runs = await Promise.all(names.filter(isRunId).map((name) => loadRun(name)));
    return runs.filter((run) => run !== undefined).sort((a, b) => b.createdAt - a.createdAt);
}
/** The tail of each run's queue of run.json read-modify-writes in this process. */
const updating = new Map();
/**
 * Runs `update` (a read of run.json, a change, a write) after every earlier update of the same run in
 * this process. Without it a vote and a verdict saved at the same moment both read the old file, and
 * the second write drops the first one's change while both report ok. A failed update does not block
 * the ones after it; an idle run leaves no entry behind.
 */
function serialised(runId, update) {
    const before = updating.get(runId) ?? Promise.resolve();
    const run = before.then(update);
    const tail = run.catch(() => undefined);
    updating.set(runId, tail);
    void tail.then(() => {
        if (updating.get(runId) === tail)
            updating.delete(runId);
    });
    return run;
}
/** Picks `lane` as the run's winner (a later vote replaces it). */
export function saveVote(runId, lane, now = Date.now()) {
    return serialised(runId, () => writeVote(runId, lane, now));
}
async function writeVote(runId, lane, now) {
    const record = await loadRun(runId);
    if (record === undefined)
        return { ok: false, reason: "no-run" };
    if (record.result === undefined)
        return { ok: false, reason: "running" };
    if (!Number.isInteger(lane) || !record.result.lanes.some((result) => result.lane === lane))
        return { ok: false, reason: "no-lane" };
    const next = { ...record, vote: { lane, at: now } };
    await writeRunRecord(next);
    return { ok: true, record: next };
}
/**
 * Saves an AI judge's verdict (a later one replaces it). run.json is read again here, at write time,
 * and only `judge` is set: a judge takes seconds to a minute, and a vote cast meanwhile must survive.
 * The read and the write are queued with saveVote's, so a vote saved at the same moment survives too.
 */
export async function saveJudge(runId, verdict) {
    const parsed = judgeVerdictSchema.safeParse(verdict);
    if (!parsed.success)
        return { ok: false, reason: "invalid" };
    return serialised(runId, () => writeJudge(runId, parsed.data));
}
async function writeJudge(runId, verdict) {
    const record = await loadRun(runId);
    if (record === undefined)
        return { ok: false, reason: "no-run" };
    if (record.result === undefined)
        return { ok: false, reason: "running" };
    const lanes = new Set(record.result.lanes.map((result) => result.lane));
    if (!verdict.lanes.every((lane) => lanes.has(lane.lane)))
        return { ok: false, reason: "no-lane" };
    const next = { ...record, judge: verdict };
    await writeRunRecord(next);
    return { ok: true, record: next };
}
const laneFile = (runId, prefix, lane, extension) => {
    if (!Number.isInteger(lane) || lane < 1 || lane > 99)
        throw new Error("Invalid arena lane.");
    return path.join(runMetaDir(runId), `${prefix}-${lane}.${extension}`);
};
export async function writeLaneDiffs(runId, lane, diffs) {
    await writeAtomic(laneFile(runId, "diff", lane, "json"), JSON.stringify(diffs));
}
const diffLineSchema = z.object({ kind: z.enum(["context", "add", "remove"]), line: z.number(), text: z.string() });
const fileDiffSchema = z.object({ path: z.string(), added: z.number(), removed: z.number(), isNewFile: z.boolean(), lines: z.array(diffLineSchema) });
/** A finished lane's line diffs (empty when none were saved). */
export async function loadLaneDiffs(runId, lane) {
    if (!isRunId(runId) || !Number.isInteger(lane) || lane < 1 || lane > 99)
        return [];
    try {
        const parsed = z.array(fileDiffSchema).safeParse(JSON.parse(await readFile(laneFile(runId, "diff", lane, "json"), "utf8")));
        return parsed.success ? parsed.data : [];
    }
    catch {
        return [];
    }
}
/** Appends lines to lane-<n>.jsonl in order: each append waits for the one before. */
export function createEventLog(runId, lane) {
    const file = laneFile(runId, "lane", lane, "jsonl");
    let buffer = [];
    let queue = Promise.resolve();
    const flush = () => {
        if (buffer.length > 0) {
            const text = `${buffer.join("\n")}\n`;
            buffer = [];
            queue = queue.then(() => appendFile(file, text, { mode: 0o600 })).catch(() => undefined);
        }
        return queue;
    };
    return { add: (line) => { buffer = [...buffer, line]; }, flush };
}
function median(values) {
    if (values.length === 0)
        return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle] ?? 0 : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}
/**
 * Whether a lane says something about its model: a lane the user stopped, or one that never ran because
 * of freevibe itself (its copy failed, it crashed), is left out, unless the user voted it the winner.
 * The AI judge's pick never brings a lane in: the user's figures stay the user's (design "Non-goals").
 */
function countsForModel(lane, voted) {
    if (voted)
        return true;
    return lane.status !== "stopped" && lane.stopReason !== "crashed" && lane.error?.code !== "copy-failed";
}
/**
 * Per model over every finished run: wins (votes), judge wins (the saved AI verdicts' picks, kept apart:
 * wins come from the user's votes), runs, finish rate, and the median cost and time of its finished
 * lanes only (a lane that failed at once would look cheapest and fastest). `finished` is 0 when there is
 * no median to show.
 */
export function leaderboardOf(runs) {
    const byModel = new Map();
    for (const run of runs) {
        if (run.result === undefined)
            continue;
        for (const lane of run.result.lanes) {
            const won = run.vote?.lane === lane.lane;
            const judged = run.judge?.winner === lane.lane;
            if (!countsForModel(lane, won))
                continue;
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
export async function leaderboard() {
    return leaderboardOf(await listRuns());
}
