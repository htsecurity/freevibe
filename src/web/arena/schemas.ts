/**
 * Strict request schemas of the arena routes (web spec §2.10 conventions). The browser never sends a
 * folder path or extra allowed commands: a run starts from an empty folder or from a project the hub
 * already knows and the owner trusted (`pid`), and the only host command is the optional check.
 */
import { z } from "zod";
import { arenaCapsInputSchema, MAX_COMMAND_CHARS, MAX_LANES, MAX_TASK_CHARS, modelRefSchema, RUN_ID_PATTERN } from "../../arena/index.js";
import { hasInvisible } from "../../lib/sanitize.js";
import { pidSchema } from "../schemas.js";

/** A web arena compares: at least two models. */
export const WEB_MIN_LANES = 2;

const plainText = (max: number) =>
  z.string().trim().min(1).max(max).refine((value) => !value.includes("\u0000") && !hasInvisible(value), { message: "invalid characters" });

export const arenaStartBodySchema = z.object({
  task: plainText(MAX_TASK_CHARS),
  models: z.array(modelRefSchema).min(WEB_MIN_LANES).max(MAX_LANES).refine((models) => new Set(models).size === models.length, { message: "duplicate model" }),
  caps: arenaCapsInputSchema.pick({ maxCostUsd: true, maxRequests: true, minutes: true }).strict().optional(),
  check: plainText(MAX_COMMAND_CHARS).optional(),
  /** A trusted project of the hub to copy into every lane; absent: an empty folder. */
  pid: pidSchema.optional(),
  /** What the page displayed. An outdated list must never extend the scope of consent. */
  paidRates: z.array(z.object({
    model: modelRefSchema,
    inputPer1M: z.number().finite().min(0),
    outputPer1M: z.number().finite().min(0),
  }).strict()).max(MAX_LANES).optional(),
  /** Separate consent to use the quota of the selected installed clients. */
  confirmAccount: z.literal(true).optional(),
  /** The owner saw the worst-case cost of the paid lanes and said yes. */
  confirmPaid: z.literal(true).optional(),
}).strict();
export type ArenaStartBody = z.infer<typeof arenaStartBodySchema>;

export const arenaVoteBodySchema = z.object({ lane: z.int().min(1).max(MAX_LANES) }).strict();
export type ArenaVoteBody = z.infer<typeof arenaVoteBodySchema>;

/** Highest judge cap the page may send, the same ceiling a run's own caps have. */
export const JUDGE_MAX_CAP_USD = 1_000;

export const arenaJudgeBodySchema = z.object({
  /** The judge model; absent: the engine's pick within the cap (pickJudgeModel). */
  model: modelRefSchema.optional(),
  /** The judge's spend ceiling; absent: JUDGE_DEFAULT_MAX_USD. */
  maxCostUsd: z.number().finite().min(0).max(JUDGE_MAX_CAP_USD).optional(),
  /** The owner saw the paid judge's worst case and said yes. */
  confirmPaid: z.literal(true).optional(),
  /** The page's language, which the verdict is written in; absent: the server's saved language. */
  lang: z.enum(["es", "en"]).optional(),
}).strict();
export type ArenaJudgeBody = z.infer<typeof arenaJudgeBodySchema>;

const RUN = RUN_ID_PATTERN.source.slice(1, -1);

/** `/app/api/arena/runs/<runId>` plus an optional suffix; the capture is the run id. */
export const arenaRunPath = (suffix = ""): RegExp => new RegExp(`^/app/api/arena/runs/(${RUN})${suffix === "" ? "" : `/${suffix}`}$`, "u");

/** `/app/api/arena/runs/<runId>/lanes/<n>/diffs`: run id and lane number. */
export const ARENA_DIFFS_PATH = new RegExp(`^/app/api/arena/runs/(${RUN})/lanes/([1-9])/diffs$`, "u");
