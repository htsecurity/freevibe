/**
 * Arena types (design: docs/superpowers/specs/2026-12-10-arena-design.md, "Engine"). The spec a caller
 * sends, the live lane state the terminal board and the web lanes draw, the events they receive, and the
 * run record kept in FREEVIBE_HOME/arena/<runId>/run.json. Everything that crosses a boundary (a CLI flag,
 * a web body, a file read back from disk) is a zod schema here; the TypeScript types are inferred.
 */
import { z } from "zod";
import { localizedSchema } from "../catalog/schema.js";
import { hasInvisible } from "../lib/sanitize.js";

/** Most models one arena runs side by side. */
export const MAX_LANES = 6;
export const DEFAULT_MAX_COST_USD = 1;
export const DEFAULT_MAX_REQUESTS = 40;
export const DEFAULT_MINUTES = 10;
export const DEFAULT_CHECK_SECONDS = 120;
/** The host executor's own ceiling for one command (exec/host-executor.ts MAX_TIMEOUT_MS). */
export const MAX_CHECK_SECONDS = 600;
export const MAX_TASK_CHARS = 20_000;
export const MAX_COMMAND_CHARS = 1_000;

/** `20261210-153000-a1b2c3`: the UTC start time and 3 random bytes. Also the folder names on disk. */
export const RUN_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{6}$/u;
export const runIdSchema = z.string().regex(RUN_ID_PATTERN);

const plainText = (max: number) =>
  z.string().trim().min(1).max(max).refine((value) => !value.includes("\u0000") && !hasInvisible(value), { message: "invalid characters" });

/** A live model ref, `provider/modelId` (the model id may hold more slashes or a `:free` suffix). */
export const modelRefSchema = z.string().max(300).regex(/^[a-z0-9][a-z0-9._-]*\/\S+$/iu).refine((value) => !hasInvisible(value), { message: "invalid characters" });

const usd = z.number().finite().min(0).max(1_000);

export const arenaCapsInputSchema = z.object({
  maxCostUsd: usd.optional(),
  maxCostPerLaneUsd: usd.optional(),
  maxRequests: z.int().min(1).max(1_000).optional(),
  minutes: z.number().finite().min(1).max(12 * 60).optional(),
  checkSeconds: z.int().min(1).max(MAX_CHECK_SECONDS).optional(),
}).strict();

/** What a caller sends: caps are optional and filled with the defaults by parseArenaSpec. */
export const arenaSpecInputSchema = z.object({
  task: plainText(MAX_TASK_CHARS),
  models: z.array(modelRefSchema).min(1).max(MAX_LANES).refine((models) => new Set(models).size === models.length, { message: "duplicate model" }),
  /** The project to copy into every lane; absent: every lane starts from an empty folder. Never trimmed: a folder name may end in a space. */
  projectRoot: z.string().min(1).max(4_096).refine((value) => value.trim() !== "" && !value.includes("\u0000") && !hasInvisible(value), { message: "invalid characters" }).optional(),
  caps: arenaCapsInputSchema.optional(),
  /** Runs in each copy after its lane ends (and is the only command the models may run besides `allowCommands`). */
  check: plainText(MAX_COMMAND_CHARS).optional(),
  /** Exact commands the models may run (like `-p --allow-command`). */
  allowCommands: z.array(plainText(MAX_COMMAND_CHARS)).max(20).optional(),
}).strict();
export type ArenaSpecInput = z.input<typeof arenaSpecInputSchema>;

export const arenaCapsSchema = z.object({
  /** Arena-wide: once the lanes together reach it, every lane is stopped. */
  maxCostUsd: usd,
  /** Each lane's own budget (the run's /maxcost); default maxCostUsd / lanes. */
  maxCostPerLaneUsd: usd,
  maxRequests: z.int().min(1).max(1_000),
  minutes: z.number().finite().min(1).max(12 * 60),
  checkSeconds: z.int().min(1).max(MAX_CHECK_SECONDS),
}).strict();
export type ArenaCaps = z.infer<typeof arenaCapsSchema>;

export const arenaSpecSchema = z.object({
  task: z.string(),
  models: z.array(modelRefSchema).min(1).max(MAX_LANES),
  projectRoot: z.string().optional(),
  caps: arenaCapsSchema,
  check: z.string().optional(),
  allowCommands: z.array(z.string()).optional(),
}).strict();
/** A validated spec with every cap set. */
export type ArenaSpec = z.infer<typeof arenaSpecSchema>;

export const laneStatusSchema = z.enum(["starting", "running", "finished", "failed", "stopped", "budget", "limit"]);
/** starting: copying; running; then finished (the model said done), failed, stopped (by the user), budget (a cap), limit (requests or time). */
export type LaneStatus = z.infer<typeof laneStatusSchema>;

export const stopReasonSchema = z.enum(["done", "arena-cap", "lane-cap", "requests", "time", "user", "error", "quota", "stuck", "crashed"]);
export type StopReason = z.infer<typeof stopReasonSchema>;

/** What a lane is doing now. Paths and commands are the model's: already sanitized and redacted. */
export const laneActivitySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("starting") }).strict(),
  z.object({ kind: z.literal("thinking") }).strict(),
  z.object({ kind: z.literal("writing"), path: z.string() }).strict(),
  z.object({ kind: z.literal("reading"), path: z.string() }).strict(),
  z.object({ kind: z.literal("running"), command: z.string() }).strict(),
  z.object({ kind: z.literal("browsing") }).strict(),
  z.object({ kind: z.literal("tool"), name: z.string() }).strict(),
  z.object({ kind: z.literal("waiting"), seconds: z.number() }).strict(),
  z.object({ kind: z.literal("checking") }).strict(),
  z.object({ kind: z.literal("done") }).strict(),
  z.object({ kind: z.literal("stopped"), reason: stopReasonSchema }).strict(),
]);
export type LaneActivity = z.infer<typeof laneActivitySchema>;

export const laneErrorSchema = z.object({
  code: z.enum(["copy-failed", "crashed", "upstream"]),
  message: localizedSchema,
  /** Sanitized, redacted detail (an exception message, the provider's error kind). */
  detail: z.string().optional(),
}).strict();
export type LaneError = z.infer<typeof laneErrorSchema>;

export const laneStateSchema = z.object({
  /** 1-based lane number (the board's order). */
  lane: z.int().min(1),
  /** The pinned model, `provider/modelId`. */
  model: z.string(),
  provider: z.string(),
  status: laneStatusSchema,
  costUsd: z.number(),
  promptTokens: z.int(),
  completionTokens: z.int(),
  requests: z.int(),
  /** Epoch ms when the lane started working (absent while copying): a UI ticks its own timer from it. */
  startedAt: z.number().optional(),
  elapsedMs: z.number(),
  activity: laneActivitySchema,
  /** Every `provider/model` that actually answered (request-done origin, the served id when it differs). */
  servedBy: z.array(z.string()),
  /** An answer came from another provider or another model id than the lane's: shown, never hidden. */
  mismatch: z.boolean(),
  /** The lane's working copy (visible folder under the arena copies root). */
  copyPath: z.string(),
  error: laneErrorSchema.optional(),
}).strict();
export type LaneState = z.infer<typeof laneStateSchema>;

export const changedFileSchema = z.object({
  path: z.string(),
  change: z.enum(["added", "modified", "deleted"]),
  added: z.int(),
  removed: z.int(),
  binary: z.boolean(),
  /**
   * sha256 (hex) of the text file as the lane left it (added and modified text files, never a deny-listed
   * name): the AI judge reads the copy whole only while it still hashes to this. Absent in older runs.
   */
  sha256: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
}).strict();
export type ChangedFile = z.infer<typeof changedFileSchema>;

export const checkResultSchema = z.object({
  command: z.string(),
  status: z.enum(["passed", "failed", "timeout", "skipped"]),
  exitCode: z.int().nullable(),
  ms: z.number(),
  /** The last part of the output, sanitized and redacted. */
  outputTail: z.string(),
}).strict();
export type CheckResult = z.infer<typeof checkResultSchema>;

export const laneResultSchema = z.object({
  lane: z.int().min(1),
  model: z.string(),
  provider: z.string(),
  status: laneStatusSchema,
  stopReason: stopReasonSchema,
  /** runHeadless's exit code (0 done, 3 something refused, 4 quota, 6 a limit…); absent when it never ran. */
  exitCode: z.int().optional(),
  costUsd: z.number(),
  promptTokens: z.int(),
  completionTokens: z.int(),
  requests: z.int(),
  ms: z.number(),
  servedBy: z.array(z.string()),
  mismatch: z.boolean(),
  /** Changed files against the copy's starting state, with line counts from a diff of the two. */
  files: z.array(changedFileSchema),
  /** The scan of the copy stopped at its limits: `files` is incomplete. */
  filesTruncated: z.boolean(),
  /** What the agent itself reported writing (TurnSummary.filesChanged). */
  reportedFiles: z.array(z.object({ path: z.string(), added: z.int(), removed: z.int() }).strict()),
  check: checkResultSchema.optional(),
  /** Copy-relative path of the entry page to preview (`index.html`, `dist/index.html`…). */
  preview: z.string().optional(),
  copyPath: z.string(),
  /** Commands, paths or hosts the run did not allow (sanitized). */
  refused: z.array(z.string()),
  error: laneErrorSchema.optional(),
}).strict();
export type LaneResult = z.infer<typeof laneResultSchema>;

export const arenaStopSchema = z.enum(["cap", "user"]);
/** Why the arena itself stopped every lane early. */
export type ArenaStop = z.infer<typeof arenaStopSchema>;

export const arenaResultSchema = z.object({
  runId: runIdSchema,
  startedAt: z.number(),
  endedAt: z.number(),
  totalCostUsd: z.number(),
  capUsd: z.number(),
  stoppedBy: arenaStopSchema.optional(),
  lanes: z.array(laneResultSchema),
}).strict();
export type ArenaResult = z.infer<typeof arenaResultSchema>;

/** Everything a UI needs to draw the board at any moment. */
export interface ArenaSnapshot {
  readonly runId: string;
  readonly spec: ArenaSpec;
  readonly startedAt: number;
  readonly capUsd: number;
  readonly totalCostUsd: number;
  readonly lanes: readonly LaneState[];
  readonly stoppedBy?: ArenaStop;
  /** Set once every lane is done and the run is saved. */
  readonly result?: ArenaResult;
}

export type ArenaEvent =
  | { readonly type: "lane-update"; readonly runId: string; readonly lane: LaneState; readonly totalCostUsd: number }
  | { readonly type: "lane-done"; readonly runId: string; readonly lane: LaneState; readonly result: LaneResult }
  | { readonly type: "arena-stop"; readonly runId: string; readonly reason: ArenaStop; readonly totalCostUsd: number }
  | { readonly type: "arena-done"; readonly runId: string; readonly result: ArenaResult };

export type ArenaListener = (event: ArenaEvent) => void;

export interface ArenaHandle {
  readonly runId: string;
  /** Called for every event from now on; returns the unsubscribe function. A throwing listener is ignored. */
  subscribe(listener: ArenaListener): () => void;
  snapshot(): ArenaSnapshot;
  /** Stops every lane that is still working (status `stopped`); the results are still computed and saved. */
  stop(): void;
  /** Resolves once every lane is done and run.json is written; never rejects. */
  readonly done: Promise<ArenaResult>;
}

export const voteSchema = z.object({ lane: z.int().min(1), at: z.number() }).strict();

/** Longest judge summary kept (characters); the judge's texts are cut to these before they are saved. */
export const JUDGE_SUMMARY_CHARS = 1_200;
/** Longest one-line judge text kept: a lane's verdict, one strength, one problem. */
export const JUDGE_LINE_CHARS = 300;
export const JUDGE_MAX_STRENGTHS = 3;
export const JUDGE_MAX_PROBLEMS = 4;
/** The anonymous names of the entries, in the order the judge read them. */
export const JUDGE_LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

export const judgeLaneSchema = z.object({
  lane: z.int().min(1),
  /** The anonymous letter this lane had in the judge's prompt. */
  letter: z.enum(JUDGE_LETTERS),
  score: z.int().min(0).max(10),
  verdict: plainText(JUDGE_LINE_CHARS),
  strengths: z.array(plainText(JUDGE_LINE_CHARS)).max(JUDGE_MAX_STRENGTHS),
  problems: z.array(plainText(JUDGE_LINE_CHARS)).max(JUDGE_MAX_PROBLEMS),
}).strict();
export type JudgeLane = z.infer<typeof judgeLaneSchema>;

/**
 * An AI judge's verdict on a finished run (docs/superpowers/specs/2026-12-10-arena-judge-design.md).
 * Every text is the judge model's, already cleaned to one line without invisible characters and
 * redacted; a text may name an entry as `[A]` (its letter, mapped to a lane in `lanes`).
 */
export const judgeVerdictSchema = z.object({
  /** The judge model asked for, `provider/modelId`. */
  model: modelRefSchema,
  /** `provider/model` that answered (the last answer when a repair request ran). */
  servedBy: plainText(300),
  at: z.number(),
  lang: z.enum(["es", "en"]),
  /** What the judge's requests cost (both when a repair ran). */
  costUsd: z.number().finite().min(0),
  promptTokens: z.int().min(0),
  completionTokens: z.int().min(0),
  /** Some entry was cut to fit the prompt budget: the judge did not read everything. */
  truncated: z.boolean(),
  /** The winning lane; absent when the judge found no usable entry. */
  winner: z.int().min(1).optional(),
  summary: plainText(JUDGE_SUMMARY_CHARS),
  lanes: z.array(judgeLaneSchema).min(1).max(MAX_LANES),
}).strict().refine((verdict) => verdict.winner === undefined || verdict.lanes.some((lane) => lane.lane === verdict.winner), { message: "winner is not a judged lane", path: ["winner"] })
  .refine((verdict) => new Set(verdict.lanes.map((lane) => lane.lane)).size === verdict.lanes.length && new Set(verdict.lanes.map((lane) => lane.letter)).size === verdict.lanes.length, { message: "duplicate lane or letter", path: ["lanes"] });
export type JudgeVerdict = z.infer<typeof judgeVerdictSchema>;

/** FREEVIBE_HOME/arena/<runId>/run.json. */
export const runRecordSchema = z.object({
  v: z.literal(1),
  runId: runIdSchema,
  createdAt: z.number(),
  spec: arenaSpecSchema,
  /** The folder that holds this run's lane copies. */
  copiesDir: z.string(),
  lanes: z.array(laneStateSchema),
  result: arenaResultSchema.optional(),
  vote: voteSchema.optional(),
  /** The last AI judge's verdict (a re-judge replaces it); never counts as the user's vote. */
  judge: judgeVerdictSchema.optional(),
}).strict();
export type RunRecord = z.infer<typeof runRecordSchema>;

/** Why startArena refused to start (nothing was spent). */
export type ArenaStartError =
  | { readonly code: "invalid-spec"; readonly fields: readonly string[]; readonly message: z.infer<typeof localizedSchema> }
  | {
    readonly code: "unknown-model" | "not-pinnable" | "folder" | "copy-failed" | "copies-folder";
    readonly models?: readonly string[];
    readonly message: z.infer<typeof localizedSchema>;
    /** With unknown-model: a few models that can race now (picker order), for the user to copy. */
    readonly raceable?: readonly string[];
  };

export type StartArenaResult =
  | { readonly ok: true; readonly handle: ArenaHandle }
  | { readonly ok: false; readonly error: ArenaStartError };
