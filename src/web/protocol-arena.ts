/**
 * Arena wire types (design: docs/superpowers/specs/2026-12-10-arena-design.md, "Web"): what the
 * `/app/api/arena/*` routes answer and what a run's event stream carries. Types only and no imports
 * besides other wire types, so the browser client can `import type` them (like protocol-models.ts).
 */
import type { FileDiffWire, WireLocalized } from "./protocol.js";

export type ArenaLaneStatusWire = "starting" | "running" | "finished" | "failed" | "stopped" | "budget" | "limit";
export type ArenaStopReasonWire = "done" | "arena-cap" | "lane-cap" | "requests" | "time" | "user" | "error" | "quota" | "stuck" | "crashed";

/** What a lane is doing now; paths and commands are already sanitized and redacted by the engine. */
export type ArenaActivityWire =
  | { readonly kind: "starting" | "thinking" | "browsing" | "checking" | "done" }
  | { readonly kind: "writing" | "reading"; readonly path: string }
  | { readonly kind: "running"; readonly command: string }
  | { readonly kind: "tool"; readonly name: string }
  | { readonly kind: "waiting"; readonly seconds: number }
  | { readonly kind: "stopped"; readonly reason: ArenaStopReasonWire };

export interface ArenaLaneErrorWire {
  readonly code: "copy-failed" | "crashed" | "upstream";
  readonly message: WireLocalized;
}

/** One lane while it runs (and after: the last state the board drew). */
export interface ArenaLaneWire {
  readonly lane: number;
  readonly model: string;
  readonly provider: string;
  readonly status: ArenaLaneStatusWire;
  readonly costUsd: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly requests: number;
  /** Epoch ms the lane started working: the page ticks its own timer from it. */
  readonly startedAt?: number;
  readonly elapsedMs: number;
  readonly activity: ArenaActivityWire;
  /** Every `provider/model` that actually answered; more than the lane's own is shown as a mismatch. */
  readonly servedBy: readonly string[];
  readonly mismatch: boolean;
  /** The lane's working copy, `~/…` when it is inside the home folder. */
  readonly copyPath: string;
  readonly error?: ArenaLaneErrorWire;
}

export interface ArenaChangedFileWire {
  readonly path: string;
  readonly change: "added" | "modified" | "deleted";
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
}

export interface ArenaCheckWire {
  readonly command: string;
  readonly status: "passed" | "failed" | "timeout" | "skipped";
  readonly exitCode: number | null;
  readonly ms: number;
  readonly outputTail: string;
}

/** A finished lane: its figures, files, check and preview. */
export interface ArenaLaneResultWire {
  readonly lane: number;
  readonly model: string;
  readonly provider: string;
  readonly status: ArenaLaneStatusWire;
  readonly stopReason: ArenaStopReasonWire;
  readonly costUsd: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly requests: number;
  readonly ms: number;
  readonly servedBy: readonly string[];
  readonly mismatch: boolean;
  readonly files: readonly ArenaChangedFileWire[];
  readonly filesTruncated: boolean;
  readonly check?: ArenaCheckWire;
  /** Copy-relative entry page (`index.html`, `dist/index.html`…), when the lane built one. */
  readonly preview?: string;
  /** The entry page on the preview server (a capability URL), once the page asked for previews. */
  readonly previewUrl?: string;
  readonly copyPath: string;
  readonly refused: readonly string[];
  readonly error?: ArenaLaneErrorWire;
}

export interface ArenaResultWire {
  readonly startedAt: number;
  readonly endedAt: number;
  readonly totalCostUsd: number;
  readonly capUsd: number;
  readonly stoppedBy?: "cap" | "user";
  readonly lanes: readonly ArenaLaneResultWire[];
}

export interface ArenaCapsWire {
  readonly maxCostUsd: number;
  readonly maxCostPerLaneUsd: number;
  readonly maxRequests: number;
  readonly minutes: number;
}

/** `GET /app/api/arena/runs/<runId>` and the stream's `snapshot` and `arena-done` frames. */
export interface ArenaRunWire {
  readonly runId: string;
  readonly task: string;
  readonly models: readonly string[];
  readonly caps: ArenaCapsWire;
  readonly check?: string;
  /** The starting folder's name; absent: every lane started from an empty folder. */
  readonly project?: string;
  readonly startedAt: number;
  readonly capUsd: number;
  readonly totalCostUsd: number;
  /** The run is going on in this process (false: loaded from disk, or its process died). */
  readonly live: boolean;
  readonly lanes: readonly ArenaLaneWire[];
  readonly stoppedBy?: "cap" | "user";
  readonly result?: ArenaResultWire;
  readonly vote?: { readonly lane: number; readonly at: number };
  /** The last AI judge's verdict (a re-judge replaces it); never the user's vote. */
  readonly judge?: ArenaJudgeWire;
}

/** One lane as the AI judge saw it: the anonymous letter it read the lane under, and what it thought. */
export interface ArenaJudgeLaneWire {
  readonly lane: number;
  /** `A`…`F`: the judge's texts may name an entry as `[A]`; the page maps letters to models. */
  readonly letter: string;
  /** 0 to 10. */
  readonly score: number;
  readonly verdict: string;
  readonly strengths: readonly string[];
  readonly problems: readonly string[];
}

/** `POST /app/api/arena/runs/<runId>/judge` and `ArenaRunWire.judge`: the saved verdict (judge-design "Store"). */
export interface ArenaJudgeWire {
  /** The judge model asked for, `provider/modelId`. */
  readonly model: string;
  /** `provider/model` that answered. */
  readonly servedBy: string;
  readonly at: number;
  readonly lang: "es" | "en";
  /** What the judge's requests cost. */
  readonly costUsd: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Some entry was cut to fit the prompt budget: the judge did not read everything. */
  readonly truncated: boolean;
  /** The winning lane; absent when the judge found no usable entry. */
  readonly winner?: number;
  readonly summary: string;
  readonly lanes: readonly ArenaJudgeLaneWire[];
}

/** A live model that can judge (eligible and pinnable; tools are not needed), with its worst case worked out by the server. */
export interface ArenaJudgeModelWire {
  readonly ref: string;
  readonly name: string;
  readonly providerName: string;
  readonly free: boolean;
  /** Most a judge with this model can spend on any run (the whole prompt budget, plus a repair request): 0 when free. */
  readonly worstCaseUsd: number;
  /** Its worst case with an empty prompt (the answers alone): over the cap, the judge is refused whatever the run holds. */
  readonly floorUsd: number;
  /** The engine's `auto` may pick it (not local, its whole-budget worst case within the default cap). */
  readonly auto?: true;
}

/** One frame's `e` on `GET /app/api/arena/runs/<runId>/events`. */
export type ArenaEventWire =
  | { readonly type: "snapshot"; readonly run: ArenaRunWire }
  | { readonly type: "lane-update"; readonly lane: ArenaLaneWire; readonly totalCostUsd: number }
  | { readonly type: "lane-done"; readonly lane: ArenaLaneWire; readonly totalCostUsd: number }
  | { readonly type: "arena-stop"; readonly reason: "cap" | "user"; readonly totalCostUsd: number }
  | { readonly type: "arena-done"; readonly run: ArenaRunWire };

/** A live model the arena can pin (eligible and tool-capable). */
export interface ArenaModelWire {
  /** Account quota and metered API credit must never be treated as the same payment method. */
  readonly account?: "claude" | "codex";
  readonly premium?: true;
  readonly ref: string;
  readonly name: string;
  readonly provider: string;
  readonly providerName: string;
  readonly free: boolean;
  /** USD per million tokens. */
  readonly inPer1M: number;
  readonly outPer1M: number;
  /** Measured coding score, when one exists. */
  readonly score?: number;
}

/** `GET /app/api/arena/models`. */
export interface ArenaModelsWire {
  readonly models: readonly ArenaModelWire[];
  /** The engine's default pick (one per provider, free first). */
  readonly defaults: readonly string[];
  readonly minLanes: number;
  readonly maxLanes: number;
  readonly caps: ArenaCapsWire;
  /** Trusted projects a run may start from (else an empty folder). */
  readonly projects: readonly { readonly pid: string; readonly name: string }[];
  /** A check command is a host command typed in the browser: refused while Settings › Agent turns them off. */
  readonly checkAllowed: boolean;
  /** Models that can judge a finished run (models with no known price are left out: their cost cannot be capped). */
  readonly judges?: readonly ArenaJudgeModelWire[];
  /** The engine's pick among them within `judgeCapUsd`; absent when none fits. */
  readonly judgeDefault?: string;
  /** The judge's spend ceiling when the page sends none. */
  readonly judgeCapUsd?: number;
}

/** `POST /app/api/arena/runs`. */
export interface ArenaStartWire {
  readonly runId: string;
}

/** A 409 `refused` with `detail.needsConfirmation`: the page shows the worst case and asks. */
export interface ArenaConfirmDetail {
  readonly needsConfirmation: true;
  readonly worstCaseUsd: number;
}

export interface ArenaRunSummaryWire {
  readonly runId: string;
  readonly createdAt: number;
  readonly task: string;
  readonly models: readonly string[];
  readonly done: boolean;
  /** Not done and still going in this web process (a run without a result and not live here is unfinished elsewhere). */
  readonly live?: true;
  readonly totalCostUsd: number;
  /** The voted lane's model. */
  readonly winner?: string;
  /** The AI judge's verdict, when the run has one: its model, and the model of the lane it picked (absent: no pick). */
  readonly judge?: { readonly model: string; readonly pick?: string };
}

export interface ArenaLeaderRowWire {
  readonly model: string;
  readonly runs: number;
  readonly wins: number;
  /** Runs whose AI judge picked this model: kept apart from `wins`, which only your votes give. */
  readonly judgeWins: number;
  readonly finished: number;
  readonly finishRate: number;
  readonly medianCostUsd: number;
  readonly medianMs: number;
}

/** `GET /app/api/arena/runs`. */
export interface ArenaHistoryWire {
  readonly runs: readonly ArenaRunSummaryWire[];
  readonly leaderboard: readonly ArenaLeaderRowWire[];
}

/** `POST /app/api/arena/preview`: the preview server's origin (the shell's `frame-src` once it runs). */
export interface ArenaPreviewWire {
  readonly origin: string;
}

/** `POST /app/api/arena/runs/<runId>/vote`. */
export interface ArenaVoteWire {
  readonly lane: number;
  readonly at: number;
}

/** Why `POST /app/api/arena/runs/<runId>/judge` was refused or failed (`error.detail.reason`). */
export type ArenaJudgeFailureWire =
  | "nothing-to-judge" | "no-judge" | "over-cap" | "upstream" | "invalid-answer" | "too-long" | "aborted" | "not-saved";

/** `GET /app/api/arena/runs/<runId>/lanes/<n>/diffs`. */
export interface ArenaDiffsWire {
  readonly files: readonly FileDiffWire[];
}
