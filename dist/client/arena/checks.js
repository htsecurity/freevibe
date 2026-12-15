import { isRecord, localizedOf, num, str } from "../project/wire-check.js";
const STATUSES = new Set(["starting", "running", "finished", "failed", "stopped", "budget", "limit"]);
const REASONS = new Set(["done", "arena-cap", "lane-cap", "requests", "time", "user", "error", "quota", "stuck", "crashed"]);
const PLAIN_ACTIVITY = new Set(["starting", "thinking", "browsing", "checking", "done"]);
const RUN_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/u;
const PID = /^[0-9a-f]{16}$/u;
const PREVIEW = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\//u;
/** Every element checked; one bad element drops the whole list. */
function listOf(value, check) {
    if (!Array.isArray(value))
        return undefined;
    const items = value.map(check);
    return items.every((item) => item !== undefined) ? items : undefined;
}
const strings = (value) => listOf(value, str);
const statusOf = (value) => (typeof value === "string" && STATUSES.has(value) ? value : undefined);
const reasonOf = (value) => (typeof value === "string" && REASONS.has(value) ? value : undefined);
const stopOf = (value) => (value === "cap" || value === "user" ? value : undefined);
function activityOf(value) {
    if (!isRecord(value) || typeof value.kind !== "string")
        return undefined;
    const kind = value.kind;
    if (PLAIN_ACTIVITY.has(kind))
        return { kind: kind };
    if ((kind === "writing" || kind === "reading") && typeof value.path === "string")
        return { kind, path: value.path };
    if (kind === "running" && typeof value.command === "string")
        return { kind, command: value.command };
    if (kind === "tool" && typeof value.name === "string")
        return { kind, name: value.name };
    if (kind === "waiting" && num(value.seconds) !== undefined)
        return { kind, seconds: value.seconds };
    const reason = reasonOf(value.reason);
    return kind === "stopped" && reason !== undefined ? { kind, reason } : undefined;
}
function errorOf(value) {
    if (value === undefined)
        return {};
    const message = isRecord(value) ? localizedOf(value.message) : undefined;
    if (!isRecord(value) || message === undefined || (value.code !== "copy-failed" && value.code !== "crashed" && value.code !== "upstream"))
        return undefined;
    return { error: { code: value.code, message } };
}
function figuresOf(value) {
    const [lane, costUsd, promptTokens, completionTokens, requests] = [num(value.lane), num(value.costUsd), num(value.promptTokens), num(value.completionTokens), num(value.requests)];
    const [model, provider, copyPath] = [str(value.model), str(value.provider), str(value.copyPath)];
    const status = statusOf(value.status);
    const servedBy = strings(value.servedBy);
    if (lane === undefined || costUsd === undefined || promptTokens === undefined || completionTokens === undefined || requests === undefined)
        return undefined;
    if (model === undefined || provider === undefined || copyPath === undefined || status === undefined || servedBy === undefined || typeof value.mismatch !== "boolean")
        return undefined;
    return { lane, model, provider, status, costUsd, promptTokens, completionTokens, requests, servedBy, mismatch: value.mismatch, copyPath };
}
export function laneOf(value) {
    if (!isRecord(value))
        return undefined;
    const figures = figuresOf(value);
    const activity = activityOf(value.activity);
    const elapsedMs = num(value.elapsedMs);
    const error = errorOf(value.error);
    if (figures === undefined || activity === undefined || elapsedMs === undefined || error === undefined)
        return undefined;
    const startedAt = num(value.startedAt);
    return { ...figures, elapsedMs, activity, ...(startedAt !== undefined ? { startedAt } : {}), ...error };
}
function fileOf(value) {
    if (!isRecord(value) || typeof value.path !== "string" || typeof value.binary !== "boolean")
        return undefined;
    const [added, removed] = [num(value.added), num(value.removed)];
    if (added === undefined || removed === undefined || (value.change !== "added" && value.change !== "modified" && value.change !== "deleted"))
        return undefined;
    return { path: value.path, change: value.change, added, removed, binary: value.binary };
}
function checkOf(value) {
    if (value === undefined)
        return {};
    if (!isRecord(value) || typeof value.command !== "string" || typeof value.outputTail !== "string" || num(value.ms) === undefined)
        return undefined;
    const status = value.status;
    if (status !== "passed" && status !== "failed" && status !== "timeout" && status !== "skipped")
        return undefined;
    const exitCode = value.exitCode === null ? null : num(value.exitCode);
    if (exitCode === undefined)
        return undefined;
    return { check: { command: value.command, status, exitCode, ms: value.ms, outputTail: value.outputTail } };
}
function laneResultOf(value) {
    if (!isRecord(value))
        return undefined;
    const figures = figuresOf(value);
    const [stopReason, ms, files, refused] = [reasonOf(value.stopReason), num(value.ms), listOf(value.files, fileOf), strings(value.refused)];
    const [check, error] = [checkOf(value.check), errorOf(value.error)];
    if (figures === undefined || stopReason === undefined || ms === undefined || files === undefined || refused === undefined || check === undefined || error === undefined)
        return undefined;
    if (typeof value.filesTruncated !== "boolean")
        return undefined;
    const preview = str(value.preview);
    const previewUrl = typeof value.previewUrl === "string" && PREVIEW.test(value.previewUrl) ? value.previewUrl : undefined;
    return {
        ...figures, stopReason, ms, files, filesTruncated: value.filesTruncated, refused, ...check, ...error,
        ...(preview !== undefined ? { preview } : {}), ...(previewUrl !== undefined ? { previewUrl } : {}),
    };
}
function capsOf(value) {
    if (!isRecord(value))
        return undefined;
    const [maxCostUsd, maxCostPerLaneUsd, maxRequests, minutes] = [num(value.maxCostUsd), num(value.maxCostPerLaneUsd), num(value.maxRequests), num(value.minutes)];
    return maxCostUsd !== undefined && maxCostPerLaneUsd !== undefined && maxRequests !== undefined && minutes !== undefined ? { maxCostUsd, maxCostPerLaneUsd, maxRequests, minutes } : undefined;
}
function resultOf(value) {
    if (value === undefined)
        return {};
    if (!isRecord(value))
        return undefined;
    const [startedAt, endedAt, totalCostUsd, capUsd, lanes] = [num(value.startedAt), num(value.endedAt), num(value.totalCostUsd), num(value.capUsd), listOf(value.lanes, laneResultOf)];
    if (startedAt === undefined || endedAt === undefined || totalCostUsd === undefined || capUsd === undefined || lanes === undefined)
        return undefined;
    const stoppedBy = stopOf(value.stoppedBy);
    return { result: { startedAt, endedAt, totalCostUsd, capUsd, lanes, ...(stoppedBy !== undefined ? { stoppedBy } : {}) } };
}
const LETTER = /^[A-F]$/u;
const MAX_SCORE = 10;
function judgeLaneOf(value) {
    if (!isRecord(value) || typeof value.verdict !== "string" || typeof value.letter !== "string" || !LETTER.test(value.letter))
        return undefined;
    const [lane, score, strengths, problems] = [num(value.lane), num(value.score), strings(value.strengths), strings(value.problems)];
    if (lane === undefined || score === undefined || !Number.isInteger(score) || score < 0 || score > MAX_SCORE || strengths === undefined || problems === undefined)
        return undefined;
    return { lane, letter: value.letter, score, verdict: value.verdict, strengths, problems };
}
/**
 * An AI judge's verdict, field by field. Malformed: undefined, and the run is kept without it (a bad
 * verdict never hides the results). A winner must be one of the judged lanes; letters and lanes are unique.
 */
export function judgeOf(value) {
    if (!isRecord(value) || typeof value.truncated !== "boolean" || (value.lang !== "es" && value.lang !== "en"))
        return undefined;
    const [model, servedBy, summary] = [str(value.model), str(value.servedBy), str(value.summary)];
    const [at, costUsd, promptTokens, completionTokens] = [num(value.at), num(value.costUsd), num(value.promptTokens), num(value.completionTokens)];
    const lanes = listOf(value.lanes, judgeLaneOf);
    if (model === undefined || servedBy === undefined || summary === undefined || lanes === undefined || lanes.length === 0)
        return undefined;
    if (at === undefined || costUsd === undefined || costUsd < 0 || promptTokens === undefined || completionTokens === undefined)
        return undefined;
    if (new Set(lanes.map((lane) => lane.lane)).size !== lanes.length || new Set(lanes.map((lane) => lane.letter)).size !== lanes.length)
        return undefined;
    const winner = value.winner === undefined ? undefined : num(value.winner);
    if ((value.winner !== undefined && winner === undefined) || (winner !== undefined && !lanes.some((lane) => lane.lane === winner)))
        return undefined;
    return { model, servedBy, at, lang: value.lang, costUsd, promptTokens, completionTokens, truncated: value.truncated, summary, lanes, ...(winner !== undefined ? { winner } : {}) };
}
export function runOf(value) {
    if (!isRecord(value) || typeof value.runId !== "string" || !RUN_ID.test(value.runId) || typeof value.task !== "string" || typeof value.live !== "boolean")
        return undefined;
    const [models, caps, lanes, result] = [strings(value.models), capsOf(value.caps), listOf(value.lanes, laneOf), resultOf(value.result)];
    const [startedAt, capUsd, totalCostUsd] = [num(value.startedAt), num(value.capUsd), num(value.totalCostUsd)];
    if (models === undefined || caps === undefined || lanes === undefined || result === undefined || startedAt === undefined || capUsd === undefined || totalCostUsd === undefined)
        return undefined;
    const vote = isRecord(value.vote) && num(value.vote.lane) !== undefined && num(value.vote.at) !== undefined ? { lane: value.vote.lane, at: value.vote.at } : undefined;
    const [check, project, stoppedBy, judge] = [str(value.check), str(value.project), stopOf(value.stoppedBy), judgeOf(value.judge)];
    return {
        runId: value.runId, task: value.task, models, caps, startedAt, capUsd, totalCostUsd, live: value.live, lanes, ...result,
        ...(check !== undefined ? { check } : {}), ...(project !== undefined ? { project } : {}), ...(stoppedBy !== undefined ? { stoppedBy } : {}), ...(vote !== undefined ? { vote } : {}),
        ...(judge !== undefined ? { judge } : {}),
    };
}
export function eventOf(value) {
    if (!isRecord(value))
        return undefined;
    const total = num(value.totalCostUsd);
    switch (value.type) {
        case "snapshot":
        case "arena-done": {
            const run = runOf(value.run);
            return run === undefined ? undefined : { type: value.type, run };
        }
        case "lane-update":
        case "lane-done": {
            const lane = laneOf(value.lane);
            return lane === undefined || total === undefined ? undefined : { type: value.type, lane, totalCostUsd: total };
        }
        case "arena-stop": {
            const reason = stopOf(value.reason);
            return reason === undefined || total === undefined ? undefined : { type: "arena-stop", reason, totalCostUsd: total };
        }
        default: return undefined;
    }
}
function modelOf(value) {
    if (!isRecord(value) || typeof value.free !== "boolean")
        return undefined;
    const [ref, name, provider, providerName] = [str(value.ref), str(value.name), str(value.provider), str(value.providerName)];
    const [inPer1M, outPer1M, score] = [num(value.inPer1M), num(value.outPer1M), num(value.score)];
    if (ref === undefined || name === undefined || provider === undefined || providerName === undefined || inPer1M === undefined || outPer1M === undefined)
        return undefined;
    const account = value.account;
    if (value.premium !== undefined && (value.premium !== true || value.free))
        return undefined;
    if (account !== undefined && ((account !== "claude" && account !== "codex") || value.free || value.premium
        || !ref.startsWith(`account/${account}/`) || provider !== account || !/^[a-z0-9][a-z0-9._-]{0,89}$/u.test(ref.split("/")[2] ?? "")
        || /^(?:auto|default|latest|opus|sonnet|haiku|best|recommended)$/u.test(ref.split("/")[2] ?? "")
        || ref.split("/").length !== 3 || inPer1M !== 0 || outPer1M !== 0))
        return undefined;
    if (!account && ref.startsWith("account/"))
        return undefined;
    return { ref, name, provider, providerName, free: value.free, inPer1M, outPer1M, ...(score !== undefined ? { score } : {}),
        ...(account ? { account } : {}), ...(value.premium === true && !value.free ? { premium: true } : {}) };
}
export function accountModelsOf(value) {
    if (!isRecord(value))
        return undefined;
    const rows = listOf(value.models, modelOf);
    if (!rows || rows.some(row => !row.account) || new Set(rows.map(row => row.ref)).size !== rows.length)
        return undefined;
    return rows;
}
function judgeModelOf(value) {
    if (!isRecord(value) || typeof value.free !== "boolean")
        return undefined;
    const [ref, name, providerName, worstCaseUsd, floorUsd] = [str(value.ref), str(value.name), str(value.providerName), num(value.worstCaseUsd), num(value.floorUsd)];
    if (ref === undefined || name === undefined || providerName === undefined || worstCaseUsd === undefined || worstCaseUsd < 0 || floorUsd === undefined || floorUsd < 0)
        return undefined;
    return { ref, name, providerName, free: value.free, worstCaseUsd, floorUsd, ...(value.auto === true ? { auto: true } : {}) };
}
/** The judge's part of the models answer; a malformed one is left out and the race form still works. */
function judgeChoicesOf(value) {
    const [judges, capUsd] = [listOf(value.judges, judgeModelOf), num(value.judgeCapUsd)];
    if (judges === undefined || capUsd === undefined || capUsd < 0)
        return {};
    const judgeDefault = str(value.judgeDefault);
    return { judges, judgeCapUsd: capUsd, ...(judgeDefault !== undefined && judges.some((model) => model.ref === judgeDefault) ? { judgeDefault } : {}) };
}
export function modelsOf(value) {
    if (!isRecord(value) || typeof value.checkAllowed !== "boolean")
        return undefined;
    const [models, defaults, caps] = [listOf(value.models, modelOf), strings(value.defaults), capsOf(value.caps)];
    const projects = listOf(value.projects, (item) => (isRecord(item) && typeof item.pid === "string" && PID.test(item.pid) && typeof item.name === "string" ? { pid: item.pid, name: item.name } : undefined));
    const [minLanes, maxLanes] = [num(value.minLanes), num(value.maxLanes)];
    if (models === undefined || models.some(row => row.account) || defaults === undefined || caps === undefined || projects === undefined || minLanes === undefined || maxLanes === undefined)
        return undefined;
    return { models, defaults, caps, projects, minLanes, maxLanes, checkAllowed: value.checkAllowed, ...judgeChoicesOf(value) };
}
function summaryOf(value) {
    if (!isRecord(value) || typeof value.runId !== "string" || !RUN_ID.test(value.runId) || typeof value.task !== "string" || typeof value.done !== "boolean")
        return undefined;
    const [models, createdAt, totalCostUsd, winner] = [strings(value.models), num(value.createdAt), num(value.totalCostUsd), str(value.winner)];
    if (models === undefined || createdAt === undefined || totalCostUsd === undefined)
        return undefined;
    const judge = judgePickOf(value.judge);
    return {
        runId: value.runId, task: value.task, done: value.done, ...(value.live === true ? { live: true } : {}), models, createdAt, totalCostUsd,
        ...(winner !== undefined ? { winner } : {}), ...(judge !== undefined ? { judge } : {}),
    };
}
/** A history row's AI judge: its model and the picked lane's model; malformed, it is left out (the run stays). */
function judgePickOf(value) {
    if (!isRecord(value))
        return undefined;
    const [model, pick] = [str(value.model), str(value.pick)];
    if (model === undefined || (value.pick !== undefined && pick === undefined))
        return undefined;
    return { model, ...(pick !== undefined ? { pick } : {}) };
}
function leaderOf(value) {
    if (!isRecord(value) || typeof value.model !== "string")
        return undefined;
    const values = [num(value.runs), num(value.wins), num(value.finished), num(value.finishRate), num(value.medianCostUsd), num(value.medianMs), num(value.judgeWins)];
    if (values.some((item) => item === undefined))
        return undefined;
    const [runs, wins, finished, finishRate, medianCostUsd, medianMs, judgeWins] = values;
    return { model: value.model, runs: runs ?? 0, wins: wins ?? 0, judgeWins: judgeWins ?? 0, finished: finished ?? 0, finishRate: finishRate ?? 0, medianCostUsd: medianCostUsd ?? 0, medianMs: medianMs ?? 0 };
}
export function historyOf(value) {
    if (!isRecord(value))
        return undefined;
    const [runs, leaderboard] = [listOf(value.runs, summaryOf), listOf(value.leaderboard, leaderOf)];
    return runs === undefined || leaderboard === undefined ? undefined : { runs, leaderboard };
}
function diffLineOf(value) {
    if (!isRecord(value) || typeof value.text !== "string" || num(value.line) === undefined)
        return undefined;
    return value.kind === "context" || value.kind === "add" || value.kind === "remove" ? { kind: value.kind, line: value.line, text: value.text } : undefined;
}
function fileDiffOf(value) {
    if (!isRecord(value) || typeof value.path !== "string" || typeof value.isNewFile !== "boolean")
        return undefined;
    const [added, removed, lines] = [num(value.added), num(value.removed), listOf(value.lines, diffLineOf)];
    return added === undefined || removed === undefined || lines === undefined ? undefined : { path: value.path, added, removed, isNewFile: value.isNewFile, lines };
}
export function diffsOf(value) {
    const files = isRecord(value) ? listOf(value.files, fileDiffOf) : undefined;
    return files === undefined ? undefined : { files };
}
export const startOf = (value) => isRecord(value) && typeof value.runId === "string" && RUN_ID.test(value.runId) ? { runId: value.runId } : undefined;
export const previewOf = (value) => isRecord(value) && typeof value.origin === "string" && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/u.test(value.origin) ? { origin: value.origin } : undefined;
export const voteOf = (value) => (isRecord(value) && num(value.lane) !== undefined ? { lane: value.lane } : undefined);
export const isRunId = (value) => RUN_ID.test(value);
