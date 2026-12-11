/** The Arena engine's public API, shared by `freevibe arena` and the web app's `#/arena`. */
export { startArena, DEFAULT_THROTTLE_MS, type ArenaDeps } from "./run.js";
export { listRuns, loadRun, saveVote, saveJudge, leaderboard, leaderboardOf, loadLaneDiffs, type JudgeSaveResult, type LeaderboardRow, type VoteResult } from "./store.js";
export { startPreviewServer, type PreviewServer, type PreviewOptions } from "./preview.js";
export { parseArenaSpec, pickDefaultModels, defaultArenaModels, arenaPickerOrder, estimateWorstCase, arenaCapable, modelProblems, DEFAULT_LANES, MIN_DEFAULT_LANES, type CostEstimate, type DefaultLaneOptions, type LaneEstimate, type ParsedSpec } from "./models.js";
export { arenaCopiesRoot, arenaMetaRoot, isRunId } from "./paths.js";
export {
  judgeEntriesRoom, judgeRun, judgeFailureMessage, judgeFailureText, prepareJudge, sendJudge,
  type FailureTextOptions, type JudgePrepareInput, type JudgeTaskInput, type JudgeRunInput, type JudgeRunResult, type JudgeFailure, type JudgeFailureReason, type PreparedJudge,
} from "./judge.js";
export {
  estimateJudgeCost, judgeBudget, judgeContextFits, judgeFitsCap, judgeFloorCost, judgeModelProblem, judgeOutputTokens, judgeView, localWithoutTools, pickJudgeModel, validJudgeCap,
  JUDGE_DEFAULT_MAX_USD, JUDGE_MAX_OUTPUT_TOKENS, JUDGE_MIN_OUTPUT_TOKENS,
  type JudgeBudget, type JudgeEstimate, type JudgeEstimateInput, type JudgeModelProblem,
} from "./judge-model.js";
export { hasJudgeableWork, type JudgeLetter } from "./judge-input.js";
export * from "./types.js";
