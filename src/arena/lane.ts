/**
 * One arena lane: a copy of the project, a host executor rooted at it, and one runHeadless call pinned
 * to the lane's model (no `fallback`, no `team`, so no other model can answer). Its live state (cost,
 * tokens, requests, activity, who answered) comes from the agent events through SessionStatsTracker
 * priced with costOfCall, the same numbers the run's own spend meter bills. Updates are throttled and
 * always flushed on `request-done` and at the end.
 */
import { redactWith } from "../agent/fs/secret-set.js";
import { createHostExecutor } from "../agent/exec/host-executor.js";
import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import { LIMIT_EXIT_CODE, runHeadless, type HeadlessResult } from "../agent/headless.js";
import type { HostExecutor } from "../agent/sandbox/types.js";
import { costOfCall } from "../agent/session-setup.js";
import { DEFAULT_MAX_STEP_USD } from "../agent/session-window.js";
import { SessionStatsTracker } from "../agent/stats.js";
import type { AgentEvent } from "../agent/types.js";
import { allProviderEnvNames } from "../gateway/targets.js";
import type { Lang } from "../lib/lang.js";
import { stripTerminal } from "../lib/sanitize.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import { activityAfter, cleanText } from "./activity.js";
import { cloneSnapshot, type ProjectSnapshot } from "./copy.js";
import { copyChanges, findPreview, runCheck } from "./results.js";
import { createEventLog, writeLaneDiffs } from "./store.js";
import { accountTransport, type ArenaAccount } from "./account.js";
import { withLaneTransport } from "./transport.js";
import type { ArenaSpec, CheckResult, LaneActivity, LaneError, LaneResult, LaneState, LaneStatus, StopReason } from "./types.js";

export interface LaneInput {
  readonly account?: ArenaAccount;
  readonly runId: string;
  readonly lane: number;
  readonly model: string;
  readonly spec: ArenaSpec;
  /** The arena's shared gateway (model checks); the lane itself runs on its own, from `openGateway`. */
  readonly gateway: EmbeddedGateway;
  /**
   * Opens this lane's own embedded gateway: each gateway sends one request at a time and has one request
   * tracker, so lanes that shared one would take turns and see each other's request events.
   */
  readonly openGateway: () => Promise<EmbeddedGateway>;
  readonly liveModels: readonly LiveModelInfo[];
  readonly lang: Lang;
  readonly copyPath: string;
  readonly basePath: string;
  readonly snapshot: ProjectSnapshot;
  /** Aborted when the user stops the whole arena: a check still running is killed too. */
  readonly checkSignal: AbortSignal;
  readonly clock: () => number;
  readonly throttleMs: number;
  /** A throttled state change for the UIs. */
  readonly onUpdate: (state: LaneState) => void;
  /** Called synchronously after every answer, once the lane's cost includes it (the arena cap watcher). */
  readonly onCost: () => void;
}

export interface Lane {
  /** The current state, unthrottled. */
  readonly state: () => LaneState;
  /** Stops the lane; `reason` is what the result will say (arena-cap or user). */
  readonly abort: (reason: StopReason) => void;
  readonly run: () => Promise<{ readonly state: LaneState; readonly result: LaneResult }>;
}

const STATUS_OF: Readonly<Record<StopReason, LaneStatus>> = {
  done: "finished",
  "arena-cap": "budget",
  "lane-cap": "budget",
  requests: "limit",
  time: "limit",
  user: "stopped",
  error: "failed",
  quota: "failed",
  stuck: "failed",
  crashed: "failed",
};

/**
 * Why a lane ended. A lane that finished its turn is done even when its last answer is the one that
 * reached the arena cap (the abort came too late to stop anything); otherwise the arena's own reason
 * wins, then what runHeadless reported.
 */
export function stopReasonOf(arena: StopReason | undefined, result: HeadlessResult | undefined): StopReason {
  if (result?.summary.stoppedBy === "done") return "done";
  if (arena !== undefined) return arena;
  if (result === undefined) return "crashed";
  const by = result.summary.stoppedBy;
  if (by === "budget") return "lane-cap";
  if (by === "step-cap" || by === "requests") return "requests";
  if (by === "deadline" || result.code === LIMIT_EXIT_CODE) return "time";
  if (by === "quota" || by === "stuck" || by === "user") return by;
  return "error";
}

/**
 * Arena's upper bound on rate-limit countdowns. The agent can end sooner,
 * e.g. after a repeated limit, or immediately if no retry time was given.
 */
export const MAX_RATE_LIMIT_WAITS = 2;

/**
 * How long a tool step (writing a file, running a command) stays on the board before "thinking" may
 * replace it. The step itself takes milliseconds and the next request starts at once, so without a hold
 * the board would read "thinking" almost all the time.
 */
export const TOOL_ACTIVITY_HOLD_MS = 1_500;
const TOOL_KINDS: ReadonlySet<LaneActivity["kind"]> = new Set(["writing", "reading", "running", "browsing", "tool"]);

/** The step cost a lane's premium window is sized for: the app's default, or the lane cap when smaller. */
export const stepUsdFor = (laneCapUsd: number): number => (laneCapUsd > 0 ? Math.min(DEFAULT_MAX_STEP_USD, laneCapUsd) : DEFAULT_MAX_STEP_USD);

const DATE_SUFFIX = /(?:[-@](?:\d{8}|\d{4}-\d{2}-\d{2}))$/u;
/**
 * Whether an answer's model id is the lane's model: the same id, or the provider's dated or
 * `models/`-prefixed spelling of it. Only the answered id is trimmed, so a lane pinned to one dated
 * release answered by another release is still a mismatch.
 */
export function sameModelId(lane: string, answered: string): boolean {
  const pinned = lane.toLowerCase();
  const given = answered.toLowerCase().replace(/^models\//u, "");
  return given === pinned || given.replace(DATE_SUFFIX, "") === pinned;
}

const rateLimitError = (waits: number): LaneError => ({
  code: "upstream",
  message: {
    en: waits ? "This model reached the request limit again after waiting. The others can finish." : "This model reached the request limit. The others can finish.",
    es: waits ? "Este modelo volvió a alcanzar el límite de peticiones después de esperar. Los demás pueden terminar." : "Este modelo alcanzó el límite de peticiones. Los demás pueden terminar.",
  },
  detail: "rate_limited",
});

const crashError = (detail: string): LaneError => ({
  code: "crashed",
  message: { en: "This lane stopped on an internal error; the other lanes go on.", es: "Este carril se paró por un error interno; los demás siguen." },
  detail,
});

const copyError = (detail: string): LaneError => ({
  code: "copy-failed",
  message: { en: "Could not create this lane's copy of the project.", es: "No se pudo crear la copia del proyecto de este carril." },
  detail,
});

export function createLane(input: LaneInput): Lane {
  const slash = input.model.indexOf("/");
  const provider = input.model.slice(0, slash);
  const modelId = input.model.slice(slash + 1);
  let secrets = input.gateway.secrets();
  const abort = new AbortController();
  const log = createEventLog(input.runId, input.lane);
  let arenaReason: StopReason | undefined;
  let endedAt: number | undefined;
  let tracker: SessionStatsTracker | undefined;
  let rateLimitWaits = 0;
  let waiting = false;
  let state: LaneState = {
    lane: input.lane, model: input.model, provider, status: "starting", costUsd: 0, promptTokens: 0, completionTokens: 0,
    requests: 0, elapsedMs: 0, activity: { kind: "starting" }, servedBy: [], mismatch: false, copyPath: input.copyPath,
  };
  let timer: NodeJS.Timeout | undefined;
  let toolShownAt: number | undefined;
  let held: NodeJS.Timeout | undefined;

  const current = (): LaneState => {
    const startedAt = state.startedAt;
    return startedAt === undefined ? state : { ...state, elapsedMs: Math.max(0, (endedAt ?? input.clock()) - startedAt) };
  };
  const publish = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    input.onUpdate(current());
    void log.flush();
  };
  const schedule = (): void => {
    if (timer !== undefined) return;
    timer = setTimeout(publish, input.throttleMs);
    timer.unref();
  };
  const update = (patch: Partial<LaneState>, now = false): void => {
    state = { ...state, ...patch };
    if (now) publish();
    else schedule();
  };

  function stop(reason: StopReason): void {
    if (endedAt !== undefined || abort.signal.aborted) return;
    arenaReason = reason;
    abort.abort();
  }

  const dropHeld = (): void => {
    if (held !== undefined) clearTimeout(held);
    held = undefined;
  };
  /** Shows `activity`, keeping a tool step visible for TOOL_ACTIVITY_HOLD_MS before "thinking" replaces it. */
  const showActivity = (activity: LaneActivity, now: boolean): void => {
    dropHeld();
    const left = activity.kind === "thinking" && toolShownAt !== undefined ? toolShownAt + TOOL_ACTIVITY_HOLD_MS - Date.now() : 0;
    if (left > 0) {
      held = setTimeout(() => {
        held = undefined;
        toolShownAt = undefined;
        update({ activity });
      }, left);
      held.unref();
      return;
    }
    toolShownAt = TOOL_KINDS.has(activity.kind) ? Date.now() : undefined;
    update({ activity }, now);
  };

  const observeAnswer = (event: Extract<AgentEvent, { type: "request-done" }>): void => {
    tracker?.observeEvent(event);
    const totals = tracker?.snapshot({ effort: "medium" });
    const served = cleanText(`${event.origin.provider}/${event.origin.served ?? event.origin.model}`, secrets);
    const other = event.origin.provider !== provider || !sameModelId(modelId, event.origin.model) || (event.origin.served !== undefined && !sameModelId(modelId, event.origin.served));
    state = {
      ...state,
      costUsd: input.account ? 0 : totals?.totalCostUsd ?? state.costUsd,
      promptTokens: totals?.totalPromptTokens ?? state.promptTokens,
      completionTokens: totals?.totalCompletionTokens ?? state.completionTokens,
      requests: totals?.totalRequests ?? state.requests,
      servedBy: state.servedBy.includes(served) ? state.servedBy : [...state.servedBy, served],
      mismatch: state.mismatch || other,
    };
    input.onCost();
    publish();
  };

  const emit = (event: AgentEvent): void => {
    // `ts`: when the event happened (epoch ms), so a saved race can be replayed and charted over time.
    log.add(JSON.stringify({ ts: input.clock(), ...event }, (_key, value: unknown) => (typeof value === "string" ? redactWith(stripTerminal(value), secrets) : value)));
    if (event.type === "request-done") {
      observeAnswer(event);
      return;
    }
    tracker?.observeEvent(event);
    if (event.type === "countdown" && !waiting) {
      rateLimitWaits += 1;
      if (rateLimitWaits > MAX_RATE_LIMIT_WAITS) {
        update({ error: rateLimitError(MAX_RATE_LIMIT_WAITS) }, true);
        stop("quota");
        return;
      }
    }
    waiting = event.type === "countdown";
    if (event.type === "error") {
      // A lane the arena already stopped keeps the reason it was given (a rate-limit stop, a cap).
      if (arenaReason !== undefined) return;
      update({ error: { code: "upstream", message: { en: "The provider returned an error.", es: "El proveedor devolvió un error." }, detail: cleanText(event.error.kind, secrets, 60) } });
      return;
    }
    const activity = activityAfter(event, secrets);
    if (activity !== undefined) showActivity(activity, event.type === "tool-start");
  };

  const account = input.account;
  const headless = async (executor: HostExecutor, gateway: EmbeddedGateway): Promise<HeadlessResult> => runHeadless({
    executor,
    gateway,
    prompt: input.spec.task,
    lang: input.lang,
    model: input.model,
    liveModels: input.liveModels,
    allowEdits: true,
    allowCommands: [...(input.spec.check === undefined ? [] : [input.spec.check]), ...(input.spec.allowCommands ?? [])],
    budgetUsd: input.account ? 0 : input.spec.caps.maxCostPerLaneUsd,
    ...(account ? { accountTurn: {
      model: input.model,
      open: filter => accountTransport(account, input.copyPath, filter, input.lang === "es"),
    } } : {}),
    // A paid model's context window is sized so one request costs about this much: never more than the
    // lane's own cap, so a single answer cannot pass the cap by much (caps are checked after each answer).
    maxStepUsd: stepUsdFor(input.spec.caps.maxCostPerLaneUsd),
    maxRequests: input.spec.caps.maxRequests,
    deadlineMs: Math.round(input.spec.caps.minutes * 60_000),
    signal: abort.signal,
    emit,
  });

  const finish = async (executor: HostExecutor | undefined, reason: StopReason, headlessResult: HeadlessResult | undefined): Promise<LaneResult> => {
    const runCheckNow = executor !== undefined && input.spec.check !== undefined && reason !== "user" && !input.checkSignal.aborted;
    if (runCheckNow) update({ activity: { kind: "checking" } }, true);
    const changes = await copyChanges(input.copyPath, input.basePath, input.snapshot).catch(() => ({ files: [], diffs: [], truncated: true }));
    await writeLaneDiffs(input.runId, input.lane, changes.diffs).catch(() => undefined);
    const check: CheckResult | undefined = input.spec.check === undefined
      ? undefined
      : runCheckNow
        ? await runCheck({ executor, command: input.spec.check, root: input.copyPath, timeoutMs: input.spec.caps.checkSeconds * 1_000, signal: input.checkSignal, secrets })
        : { command: cleanText(input.spec.check, secrets, 200), status: "skipped", exitCode: null, ms: 0, outputTail: "" };
    const preview = await findPreview(input.copyPath);
    const final = current();
    return {
      lane: input.lane, model: input.model, provider, status: STATUS_OF[reason], stopReason: reason,
      ...(headlessResult === undefined ? {} : { exitCode: headlessResult.code }),
      costUsd: final.costUsd, promptTokens: final.promptTokens, completionTokens: final.completionTokens, requests: final.requests,
      ms: final.elapsedMs, servedBy: final.servedBy, mismatch: final.mismatch,
      files: [...changes.files], filesTruncated: changes.truncated,
      reportedFiles: (headlessResult?.summary.filesChanged ?? []).map((file) => ({ path: cleanText(file.path, secrets), added: file.added, removed: file.removed })),
      ...(check === undefined ? {} : { check }),
      ...(preview === undefined ? {} : { preview }),
      copyPath: input.copyPath,
      refused: (headlessResult?.refusedActions ?? []).map((action) => cleanText(action, secrets, 200)),
      ...(final.error === undefined ? {} : { error: final.error }),
    };
  };

  const run = async (): Promise<{ readonly state: LaneState; readonly result: LaneResult }> => {
    let executor: HostExecutor | undefined;
    let headlessResult: HeadlessResult | undefined;
    let gateway: EmbeddedGateway | undefined;
    try {
      await cloneSnapshot(input.basePath, input.snapshot, input.copyPath);
    } catch (error) {
      update({ error: copyError(cleanText(error instanceof Error ? error.message : String(error), secrets, 200)) });
    }
    if (state.error === undefined && !abort.signal.aborted) {
      try {
        gateway = await input.openGateway();
        secrets = [...new Set([...secrets, ...gateway.secrets()])];
        executor = await createHostExecutor({ root: input.copyPath, providerEnvNames: allProviderEnvNames(gateway.runtime().catalog), secretValues: secrets });
        const startedAt = input.clock();
        tracker = new SessionStatsTracker(startedAt, undefined, input.account ? () => 0 : costOfCall);
        update({ status: "running", startedAt, activity: { kind: "thinking" } }, true);
        headlessResult = await headless(executor, input.account ? gateway : withLaneTransport(gateway, provider, modelId));
      } catch (error) {
        update({ error: crashError(cleanText(error instanceof Error ? error.message : String(error), secrets, 200)) });
      } finally {
        await gateway?.close().catch(() => undefined);
      }
    }
    endedAt = input.clock();
    dropHeld();
    const reason = stopReasonOf(arenaReason, headlessResult);
    // The shared loop can end on quota before this lane's own wait cap.
    if (reason === "quota" && !state.error) update({ error: rateLimitError(rateLimitWaits) }, true);
    update({ status: STATUS_OF[reason], activity: reason === "done" ? { kind: "done" } : { kind: "stopped", reason } }, true);
    const result = await finish(executor, reason, headlessResult);
    update({ activity: reason === "done" ? { kind: "done" } : { kind: "stopped", reason } }, true);
    await log.flush();
    return { state: current(), result };
  };

  return { state: current, abort: stop, run };
}
