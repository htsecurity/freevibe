/**
 * AgentService (web spec §1.4, §1.5): the session seam both clients share. It owns
 *  - the AgentHost every session and helper asks through: each permission request and loop question
 *    becomes a broker prompt whose CardSpec is built here from the raw request (cards.ts), so a client
 *    cannot change which options exist; the answer is decoded only after the broker accepted it;
 *  - the session's web host grants ("Sí para <host> durante esta sesión"), added only after an accepted
 *    allow-session, never from a client's say-so;
 *  - the one activity and abort (activity.ts), input and the type-ahead queue (input-queue.ts), the mode
 *    (mode-control.ts), the model switch (model-control.ts), and the session lifecycle with the one
 *    ChangeTracker (session-lifecycle.ts);
 *  - the event stream: every frame passes the redacting pipeline before any subscriber sees it.
 * The in-process TUI is a local client: it gets core events, service events and prompts raw and
 * synchronously (its AnswerPrinter streams text itself and redacts on its own; an invisible character
 * must still reach its prompt view), and answers with TUI_CLIENT. Remote clients only ever see redacted
 * frames. Building the AgentSession, running a turn, `!` and `/slash`, the gateway and the sandbox are
 * still the client's (the ports in deps); the process language is never read here (lang travels explicitly).
 */
import type { FileDiff } from "../types.js";
import { createChangeTracker, type ChangeTracker, type ChangeTrackerOptions, type ChangeTrackerState, type OtherAgent } from "../permissions/changes.js";
import type { SessionWriter } from "../session-store.js";
import type { HistoryEntry } from "../types.js";
import { createSessionLifecycle, type ResumeOutcome, type RestartReason, type SessionLifecycle, type SessionPort, type StartOptions, type StartOutcome } from "./session-lifecycle.js";
import { transcriptFromHistory, type TranscriptItem } from "./transcript.js";
import { isDangerous } from "../permissions/prompt-rules.js";
import { createHostGrants } from "../tools/web-hosts.js";
import type { AgentEvent, AgentHost, LoopAnswer, LoopQuestion, PermissionDecision, PermissionRequest, Redactor } from "../types.js";
import { otherAgentName, permissionCard, questionCard, quotaCard, type QuotaCardFacts } from "./cards.js";
import { EventLog } from "./event-log.js";
import { createEventPipeline } from "./event-pipeline.js";
import { revealForWire } from "./detail-reveal.js";
import { redactText } from "./event-redact.js";
import { fill } from "./card-spec.js";
import { CONSENT_APPLY_FAILED_COPY, MODEL_FAILED_COPY, PLAN_NOT_APPLIED_COPY, RESTART_FAILED_COPY } from "./copy.js";
import { failureReason } from "./failure-reason.js";
import type { Localized } from "../../catalog/schema.js";
import {
  createPromptBroker,
  decodePermissionAnswer,
  decodeQuestionAnswer,
  type AnswerResult,
  type ClientRef,
  type DecodedQuestion,
  type OpenPrompt,
  type PendingPrompt,
  type PromptResolution,
  type PromptScope,
} from "./prompt-broker.js";
import type { ActivityKind, QueuedItemView, SeqEvent, ServiceEvent } from "./service-event.js";
import { ActivityAbortedError, ActivityBusyError, createActivity, ServiceClosedError } from "./activity.js";
import { createInputQueue, type InputAccepted, type InputQueue } from "./input-queue.js";
import { createModeControl, SET_MODE_ACTION, type ActionResult, type ModeChange, type ModePort, type OpenedConsent } from "./mode-control.js";
import { createModelControl, SET_MODEL_ACTION, type ModelPort, type SetModelOptions } from "./model-control.js";
import type { StatusSnapshot } from "./status.js";
import type { PermissionMode } from "../types.js";
import { createSandboxControl, type SandboxControl, type SandboxServicePort } from "./sandbox-control.js";
import type { DrainState, TurnOutcome } from "./type-ahead.js";
import { createSessionRecord } from "./session-record.js";
import { createSessionTools, UNDO_ACTION, type SessionTools, type SessionToolsPort } from "./session-tools.js";
import { TOOLS_COPY } from "./copy-tools.js";
import type { SessionSummary } from "../session-store.js";
import { createSpendingControl, type BudgetResult, type EffortResult, type GoalOptions, type GoalResult, type SpendingPort } from "./spending-control.js";
import type { EffortLevel } from "../types.js";
import { createAdvisorControl, type AdvisorPort, type AdvisorResult } from "./advisor-control.js";
import { APPLY_PLAN_ACTION, createPlanControl, type PlanOutcome, type PlanPort, type PlanRequest, type PlanResult } from "./plan-control.js";
import { createPrivateControl } from "./private-control.js";

/** How long close() waits for the aborted activity to end before it goes on without it. */
const CLOSE_SETTLE_MS = 5_000;

/** Resolves when `work` settles or after `ms`, whichever comes first; the timer never outlives it. */
async function settledWithin(work: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

type QuotaQuestion = Extract<LoopQuestion, { readonly kind: "quota" }>;

/** The in-process TUI: raw, synchronous callbacks (remote clients use subscribe). */
export interface LocalClient {
  onAgentEvent?(event: AgentEvent): void;
  onServiceEvent?(event: ServiceEvent): void;
  onPrompt?(prompt: PendingPrompt): void;
}

export interface AgentServiceDeps {
  readonly scope: PromptScope;
  /** Re-read per event: the store and its redactor are rebuilt when the gateway restarts. */
  readonly redactor: () => Redactor;
  /** The zone the quota card's clock time is written in. */
  readonly timeZone: string;
  readonly clock?: () => number;
  /** What the quota card says (model, wait time from `now`, local model, providers without a key). */
  readonly quotaFacts: (question: QuotaQuestion, now: number) => QuotaCardFacts;
  readonly local?: LocalClient;
  /** The session id frames carry. */
  readonly session?: () => string | undefined;
  /** Another live agent on a related root; by default what the service's ChangeTracker last saw (F4). */
  readonly otherAgent?: () => OtherAgent | undefined;
  /** The service's one ChangeTracker: the cross-process epoch (F4) and a state restored after a park. */
  readonly changes?: ChangeTrackerOptions;
  /** The client's session builder and store (session-lifecycle.ts); without it the lifecycle methods refuse. */
  readonly sessions?: SessionPort;
  /** Runs one input (text, `!command`, `/slash`) to its end: the TUI's run loop today (input-queue.ts). */
  readonly dispatch?: (text: string, by: ClientRef) => Promise<void>;
  /** The tracker's write count and whether a `!` runs on the host, for the F15 drain rule. */
  readonly drainFacts?: () => DrainState;
  /** The session's mode (mode-control.ts); without it setMode and cycleMode refuse with no-session. */
  readonly modes?: ModePort;
  /** The session's model and the live list (model-control.ts); without it setModel refuses with no-session. */
  readonly models?: ModelPort;
  /** The status snapshot (status.ts) a `status` frame carries; without it no status frames are sent. */
  readonly snapshot?: () => StatusSnapshot | undefined;
  /** The session tools' pieces (session-tools.ts, S6); without it each tool answers "nothing". */
  readonly tools?: SessionToolsPort;
  /** Every applied mode change (S6-R1-02: the web writes Auto and Full to its audit log). */
  readonly modeChanged?: (change: ModeChange) => void;
  /**
   * A new, resumed or continued conversation opened (undefined: a new one): the client's own per-conversation
   * state is set inside the switch's activity, before an input that waited behind it runs (S6-R2-01).
   */
  readonly switched?: (resumed: Extract<ResumeOutcome, { readonly status: "resumed" }> | undefined) => Promise<void>;
  /** S7: effort, the spend ceiling and the goal (spending-control.ts); without it those refuse with no-session. */
  readonly spending?: SpendingPort;
  /** S7: `/advisor <pregunta>` (advisor-control.ts); without it askAdvisor refuses with no-session. */
  readonly advisor?: AdvisorPort;
  /** S7 (§8.4 step 5): mints the consentId for "Conectar … y activar" (web/model-consents.ts); without it `needs-key` is answered. */
  readonly connect?: (ref: string) => string;
  /** S7: /plan-uso (plan-control.ts); without it plan refuses with no-session. */
  readonly plans?: PlanPort;
  /** The project's sandbox (S9): root, ports, the session reopen; without it the sandbox is refused like chat-only. */
  readonly sandbox?: SandboxServicePort;
}

export interface AgentService extends SessionTools {
  /** What sessions, subtasks and helpers ask through. */
  readonly host: AgentHost;
  /** One per service lifetime: shared by every session it opens (reopen, new, resume, restart, sandbox). */
  readonly changes: ChangeTracker;
  recordNativeChanges(files:readonly FileDiff[]):void;
  /** Sandbox enter, exit, network and apply (§7, S9): the mode changes only through the service's mode rules. */
  readonly sandbox: SandboxControl;
  /** Every open goes through here: a new or resumed session (grants not kept) forgets the accepted risk and approved hosts. */
  openSession(history: readonly HistoryEntry[], writer: SessionWriter | undefined, preserveGrants: boolean): Promise<void>;
  /** Startup (§1.4 start): the sandbox if asked, a session if none, the latest one if asked, then `notice auto-host` when due. */
  start(options?: StartOptions): Promise<StartOutcome>;
  /** /nuevo (P16): refused `busy` while an activity runs; runs as the `session` activity itself (S6-R2-01). */
  newSession(): Promise<ActionResult>;
  /** /reanudar (P17): refused `busy` while an activity runs; runs as the `session` activity itself (S6-R2-01). */
  resume(id: string): Promise<ResumeOutcome>;
  /** This project's stored sessions, newest first (none in chat-only). */
  sessions(): Promise<readonly SessionSummary[]>;
  /** The newest session of the project other than the open one. */
  continueLatest(): Promise<ResumeOutcome>;
  /** The open session's history as transcript items, redacted. */
  transcript(): readonly TranscriptItem[];
  /**
   * A gateway restart: now when idle, else after the running activity, or after the running input when another
   * client's input holds the slot (S3-C1-01); "closed" (nothing runs) after close().
   */
  requestRestart(reason: RestartReason): "now" | "after-turn" | "closed";
  /** Resolves when the restart asked for has finished; rejects with RestartFailedError when it failed (the clients got an `info` error). */
  restarted(): Promise<void>;
  answer(promptId: string, answer: unknown, by: ClientRef): AnswerResult;
  /** F17: `by` was served the whole diff of this prompt. */
  markFullDiff(promptId: string, by: ClientRef): void;
  /** A client could not show or answer a prompt: it resolves to its cancel value. */
  cancelPrompt(promptId: string): void;
  pending(): readonly PendingPrompt[];
  /** The one activity (§1.4) running now, or undefined when idle. */
  activity(): ActivityKind | undefined;
  /** The running activity was aborted (Esc, /abort, Parar): a prompt that has not been drawn yet is not drawn. */
  activityAborted(): boolean;
  /**
   * Runs `work` as the one activity; rejects with ActivityBusyError while another runs (activity.ts) or while
   * another client's input owns the slot, and with ActivityAbortedError when the caller's own input was aborted.
   */
  runActivity<T>(kind: ActivityKind, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** Text, `!command` or `/slash` from a client: runs now, or waits in the queue while another input runs (§1.4). */
  input(text: string, by: ClientRef): InputAccepted;
  /** A turn ended: after an unfinished one (Esc, deny, error, limit) the queue comes back as one `held-draft`. */
  endTurn(outcome: TurnOutcome): void;
  /** Resolves once no input runs and the queue has drained or been held. */
  idle(): Promise<void>;
  /** Drains what was queued while a client ran an activity directly, then resolves like idle(). */
  drainQueued(): Promise<void>;
  /** The queued inputs, oldest first. */
  queued(): readonly string[];
  /** The queued inputs with their ids (raw: the caller redacts before they leave the process). */
  queuedItems(): readonly QueuedItemView[];
  /** In-process only. Never put this identity on the wire. */
  queuedSender(id:string): ClientRef|undefined;
  /** Drops one queued input by its id (§2.4 `DELETE /queue/:itemId`); false when none has it. */
  removeQueued(id: string): boolean;
  /** Where the event stream is: the last seq, and the running turn's first seq while one runs (§2.8). */
  stream(): StreamPosition;
  /** The only path to change the mode: Full on the host asks `consent/full-mode` (a TUI caller drew it itself). */
  setMode(mode: PermissionMode, by: ClientRef, via?: "menu" | "slash"): Promise<ActionResult>;
  /** The only path to switch the model: a paid or unpriced one asks its consent (a TUI caller drew it itself). */
  setModel(ref: string, by: ClientRef, options?: SetModelOptions): Promise<ActionResult>;
  /** Shift+Tab: the next of the three basic modes (CYCLE_MODES), never Auto, Full or Accept all. */
  cycleMode(by?: ClientRef): ActionResult;
  /** Startup and leaving the sandbox: `notice auto-host` when the session is in Auto on the host. */
  announceMode(): void;
  /** The sandbox closed: the host mode through the mode rules (retarget, grants cleared into Manual, status); then reopen and announceMode(). */
  leaveSandbox(mode: PermissionMode): ActionResult;
  /** The status both clients draw, or undefined without a session. */
  snapshot(): StatusSnapshot | undefined;
  /** S7 (§8.5): the session's effort, saved. */
  setEffort(effort: EffortLevel): Promise<EffortResult>;
  /** S7 (§8.8, /maxcost): the spend ceiling; 0 is free models only, undefined removes it. */
  setBudget(usd: number | undefined): Promise<BudgetResult>;
  /** S7 (/goal): saves the goal (and a ceiling first); `start` begins a text turn with it as `by`'s input. */
  setGoal(goal: string | undefined, by: ClientRef, options?: GoalOptions): Promise<GoalResult>;
  /** S7 (P32): one question to the advisor the session's privacy allows, as the `advisor` activity (busy → ActivityBusyError). */
  askAdvisor(question: string): Promise<AdvisorResult>;
  /** S7: the key route consumed a consentId for `ref` (S8's switchModel): switch and pin, no new card. */
  applyConnectedModel(ref: string): Promise<ActionResult>;
  /** S7 (/privado): the agent-private route; a web client without a local tools model is offered `confirm/local-setup`. */
  setPrivate(by: ClientRef): Promise<ActionResult>;
  /** S7 (/plan-uso): builds a plan as the `plan` activity and holds it under a single-use, expiring planId. */
  plan(request: PlanRequest): Promise<PlanResult>;
  /** S7: applies a held plan; a web client confirms `confirm/plan-apply` first (nothing saved before "yes"). */
  applyPlan(planId: string, by: ClientRef): Promise<ActionResult>;
  /** S7-R3-03: what became of a plan's last web apply (pending, applied, not-applied, unknown), for the Plan page. */
  planOutcome(planId: string): PlanOutcome;
  /** Esc, from either client: aborts the running activity's signal, then every turn prompt resolves to its cancel value; the queue is held. */
  abort(): void;
  /** web_fetch: a host this session approved ("Sí para <host> durante esta sesión"). */
  allowsWebHost(host: string): boolean;
  /** A new session (/nuevo, /reanudar) forgets the approved hosts. */
  clearSessionGrants(): void;
  /** A service event from the session's other parts (sandbox progress…): to the local client, then redacted to subscribers. */
  publish(event: Exclude<ServiceEvent, { readonly type: "text" } | { readonly type: "agent" } | { readonly type: "prompt-open" }>): void;
  /** Frames after `after` (replayed from the log), then live ones; returns the unsubscribe. */
  subscribe(listener: (frame: SeqEvent) => void, after?: number): () => void;
  /**
   * Aborts the running activity, stops input, a pending restart and prompts; resolves with what a park keeps once
   * the last epoch bump is written. Afterwards nothing new starts: runActivity rejects with ServiceClosedError, a
   * restart answers "closed", the mode, model and session actions answer refused with code "closed", openSession
   * opens nothing and start answers `sandbox: false` (when asked) and the resume refused "closed".
   */
  close(): Promise<{ readonly changes: ChangeTrackerState }>;
}

export interface StreamPosition {
  readonly lastSeq: number;
  readonly turnStartSeq?: number;
}

export function createAgentService(deps: AgentServiceDeps): AgentService {
  const clock = deps.clock ?? Date.now;
  const listeners = new Set<(frame: SeqEvent) => void>();
  const log = new EventLog();
  const pipeline = createEventPipeline({ redactor: deps.redactor, log, clock, ...(deps.session !== undefined ? { session: deps.session } : {}) });
  const broadcast = (frames: readonly SeqEvent[]): void => {
    for (const frame of frames) for (const listener of [...listeners]) listener(frame);
  };
  const service = (event: Exclude<ServiceEvent, { readonly type: "text" }>): void => {
    deps.local?.onServiceEvent?.(event);
    broadcast([pipeline.service(event)]);
  };
  const broker = createPromptBroker({
    clock,
    acceptId: (id) => redactText(id, deps.redactor()) === id,
    emit: (event) => service(event),
  });
  const webGrants = createHostGrants();
  const tracker = createChangeTracker(deps.changes ?? {});
  const record = createSessionRecord(clock);
  // The lifecycle and the input queue need the activity, and the activity's end needs both: a restart asked
  // for mid-turn claims the activity first, then what was queued drains (its own end wakes the queue again).
  const late: { lifecycle?: SessionLifecycle; inputs?: InputQueue } = {};
  const CLOSED: ActionResult = { status: "refused", code: "closed" };
  const CLOSED_RESUME: ResumeOutcome = { status: "refused", code: "closed" };
  const CLOSED_SPENDING = { status: "refused", code: "closed" } as const;
  /** abort() while an activity ran: the queue is held when that activity ends (input sent while it unwinds too). */
  let holdOnEnd = false;
  /** After close() nothing new starts: no queued input, no pending restart, no prompt shown. */
  let closed = false;
  const activity = createActivity({
    changed: (kind, state) => {
      // A turn (or anything else) starting: an undo consent shown before it no longer describes the files (S6).
      // A conversation switch retargets it only once a conversation really opens (S6-R3-04, switched below).
      if (state === "start" && kind !== "undo" && kind !== "session") broker.retarget(deps.scope, UNDO_ACTION);
      service({ type: "activity", kind, state });
      // §1.5: an idle-only consent (plan apply, a model switch) still open when an activity starts is cancelled.
      if (state === "start") {
        broker.retarget(deps.scope, APPLY_PLAN_ACTION);
        broker.retarget(deps.scope, SET_MODEL_ACTION);
      }
      if (state !== "end" || closed) return;
      // S7 (§8.8): the turn's spend, requests and context reach every client's chip and status line.
      refreshStatus();
      if (holdOnEnd) {
        holdOnEnd = false;
        late.inputs?.endTurn({ aborted: true });
      }
      late.lifecycle?.activityEnded();
      late.inputs?.wake();
    },
  });
  const refreshStatus = (): void => {
    const status = deps.snapshot?.();
    if (status !== undefined) service({ type: "status", status });
  };
  /** A confirmed consent or a restart failed: one redacted, localized error to every client, then the status. */
  const reportFailure = (template: Localized, error: unknown, values: Readonly<Record<string, string>> = {}): void => {
    const reason = failureReason(error, (text) => deps.redactor().redact(text));
    service({ type: "info", tone: "error", text: fill(template, { ...values, r: reason }) });
    refreshStatus();
  };
  const openConsent = (request: OpenPrompt): OpenedConsent => {
    const { prompt, result } = openPrompt(request);
    return { id: prompt.id, resolution: result };
  };
  const noSession: ModePort = { current: () => undefined, apply: () => undefined, executor: () => "host", chatOnly: false, clearGrants: () => 0 };
  const modePort = deps.modes ?? noSession;
  const sandboxRef: { sandbox?: SandboxControl } = {};
  const modes = createModeControl({
    // A mode the user picks is theirs: the sandbox's own auto-edit no longer applies when it closes.
    port: { ...modePort, current: () => modePort.current(), executor: () => modePort.executor(), clearGrants: () => modePort.clearGrants(), apply: (mode) => { sandboxRef.sandbox?.userChoseMode(); modePort.apply(mode); } },
    scope: deps.scope,
    open: openConsent,
    notice: (notice) => service({ type: "notice", notice }),
    retarget: (target) => broker.retarget(deps.scope, SET_MODE_ACTION, target),
    changed: refreshStatus,
    failed: (error, mode) => reportFailure(mode === "accept-all" ? CONSENT_APPLY_FAILED_COPY.acceptAll : CONSENT_APPLY_FAILED_COPY.fullMode, error),
    ...(deps.modeChanged !== undefined ? { applied: deps.modeChanged } : {}),
  });
  /** The confirmed connect card: mint the consentId, then tell the clients to open Conectar for it. */
  const connectTo = (mint: (ref: string) => string) => (ref: string, provider: string): void => {
    service({ type: "action", kind: "connect", provider, consentId: mint(ref) });
  };
  /**
   * The model port every switch goes through (setModel, a confirmed consent, the cards' use-local): after
   * the switch, a picked local Ollama model becomes config.localModel and the gateway restarts to load it,
   * never mid-turn (requestRestart waits for the running activity).
   */
  const rememberingLocal = (port: ModelPort): ModelPort => ({
    current: () => port.current(),
    live: () => port.live(),
    offers: () => port.offers(),
    runtime: () => port.runtime(),
    ...(port.localReady !== undefined ? { localReady: () => port.localReady?.() ?? false } : {}),
    apply: async (ref, pin) => {
      await port.apply(ref, pin);
      if (port.rememberLocal !== undefined && await port.rememberLocal(ref)) life.requestRestart("local");
    },
  });
  const modelPort = deps.models === undefined ? undefined : rememberingLocal(deps.models);
  const noModel: ModelPort = { current: () => undefined, live: () => [], offers: () => [], runtime: () => { throw new Error("This service has no model port."); }, apply: async () => undefined };
  const models = createModelControl({
    port: modelPort ?? noModel,
    scope: deps.scope,
    open: openConsent,
    retarget: (target) => broker.retarget(deps.scope, SET_MODEL_ACTION, target),
    changed: refreshStatus,
    failed: (error, ref) => reportFailure(CONSENT_APPLY_FAILED_COPY.model, error, { m: ref }),
    ...(deps.connect ? { connect: connectTo(deps.connect) } : {}),
  });
  const noPort: SessionPort = {
    root: "", chatOnly: true, open: async () => { throw new Error("This service has no session port."); },
    current: () => undefined, store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => [] }), restart: async () => undefined,
  };
  const sessions = deps.sessions ?? noPort;
  const life = createSessionLifecycle({
    port: sessions, changes: tracker, activity,
    // A new or resumed session: its approved hosts end, and no consent opened for the old one applies to it.
    forgetSessionGrants: () => {
      webGrants.clear();
      record.newSession();
      broker.retarget(deps.scope, SET_MODE_ACTION);
      broker.retarget(deps.scope, SET_MODEL_ACTION);
    },
    emit: (event) => service(event),
    announce: () => modes.announce(),
    // While an input owns the slot (S3-R3-01, S3-C1-01), another client's restart waits until it is done.
    inputSlot: () => late.inputs?.slot() ?? "free",
    failed: (error) => reportFailure(RESTART_FAILED_COPY, error),
  });
  late.lifecycle = life;
  const inputs = createInputQueue({
    dispatch: deps.dispatch ?? (async () => { throw new Error("This service has no input dispatcher."); }),
    drainFacts: deps.drainFacts ?? (() => ({ writes: 0, shellOnHost: true })),
    busy: () => activity.current() !== undefined,
    emit: (event) => service(event),
    // A restart another client asked for while the input held the slot runs now, once the dispatcher has returned.
    released: () => { if (!closed) life.activityEnded(); },
  });
  late.inputs = inputs;
  const noSpending: SpendingPort = { open: () => false, applyEffort: () => undefined, applyLimit: () => undefined, spent: () => 0, save: async () => undefined };
  const spending = createSpendingControl({
    port: deps.spending ?? noSpending,
    changed: refreshStatus,
    startTurn: (text, by) => { inputs.input(text, by); },
  });
  const privacy = createPrivateControl({
    scope: deps.scope,
    setModel: (ref, by, options) => models.setModel(ref, by, options),
    localReady: () => deps.models?.localReady?.() ?? true,
    open: openConsent,
  });
  const noPlans: PlanPort = { open: () => false, build: async () => { throw new Error("This service has no plan port."); }, paidCoder: () => false, apply: async () => undefined };
  const plans = createPlanControl({
    port: deps.plans ?? noPlans,
    scope: deps.scope,
    open: openConsent,
    run: (work) => runActivity("plan", work),
    busy: () => activity.current() ?? (inputs.slot() === "other" ? "input" : undefined),
    clock,
    changed: refreshStatus,
    failed: (error) => reportFailure(CONSENT_APPLY_FAILED_COPY.plan, error),
    notApplied: () => {
      if (!closed) service({ type: "info", tone: "warn", text: PLAN_NOT_APPLIED_COPY });
    },
  });
  const noAdvisor: AdvisorPort = { open: () => false, model: () => undefined, consult: async (model) => ({ ok: false, model, advice: "" }) };

  function runActivity<T>(kind: ActivityKind, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    // S3-R3-01: an input answered `started` owns the slot before its own activity runs; after abort() nothing of it runs.
    if (closed) return Promise.reject(new ServiceClosedError(kind));
    const slot = inputs.slot();
    if (slot === "own-aborted") return Promise.reject(new ActivityAbortedError(kind));
    if (slot === "other" && activity.current() === undefined) return Promise.reject(new ActivityBusyError("input", kind));
    return activity.run(kind, work);
  }
  const sandboxPort: SandboxServicePort = deps.sandbox ?? { root: "", chatOnly: true, gatewayPort: () => 0 };
  const sandboxSession = sandboxPort.session;
  const sandbox = createSandboxControl({
    ...sandboxPort,
    // Every switch (enter, exit, network) reopens the session: each client's status line follows it.
    ...(sandboxSession !== undefined ? { session: { ...sandboxSession, reopen: async () => { await sandboxSession.reopen(); refreshStatus(); } } } : {}),
    changes: tracker,
    busy: () => activity.current() !== undefined,
    emit: (event) => service({ type: "sandbox-progress", event }),
    modes: { current: () => modePort.current(), applyBare: (mode) => modePort.apply(mode), leaveSandbox: (mode) => (closed ? CLOSED : modes.leaveSandbox(mode)), enterSandbox: (mode) => (closed ? CLOSED : modes.enterSandbox(mode)), announce: () => modes.announce() },
    closed: () => closed,
    runOpen: (work) => runActivity("sandbox-open", work),
    runSwitch: (kind, work) => runActivity(kind, () => work()),
    prompts: { scope: deps.scope, open: openConsent, info: (tone, text) => service({ type: "info", tone, text }), reveal: (text) => revealForWire(text, deps.redactor()) },
  });
  sandboxRef.sandbox = sandbox;

  /** Opens a broker prompt: `prompt-open` to subscribers (redacted) and to the local client (raw). */
  const openPrompt = (request: OpenPrompt): { readonly prompt: PendingPrompt; readonly result: Promise<PromptResolution> } => {
    const opened = broker.open(request);
    // After close the broker already resolved it to its cancel value: no client is shown a dead card.
    if (closed) return opened;
    broadcast([pipeline.service({ type: "prompt-open", prompt: opened.prompt })]);
    deps.local?.onPrompt?.(opened.prompt);
    return opened;
  };
  const ask = async (request: OpenPrompt): Promise<{ readonly prompt: PendingPrompt; readonly resolution: PromptResolution }> => {
    const { prompt, result } = openPrompt(request);
    return { prompt, resolution: await result };
  };

  async function askPermission(request: PermissionRequest): Promise<PermissionDecision> {
    const other = request.kind === "command" && request.otherAgent === true ? (deps.otherAgent ?? (() => tracker.otherAgent()))() : undefined;
    const card = permissionCard(request, { fullDiffSession: request.kind === "file", ...(other ? { otherAgentClient: otherAgentName(other.client) } : {}) });
    const detail = { request, ...(other ? { otherAgent: other } : {}) };
    const { resolution } = await ask({ kind: `permission/${request.kind}`, scope: deps.scope, lifetime: "turn", card, detail });
    const decision = decodePermissionAnswer(resolution);
    // Only an answer the broker accepted reaches here as allow-session, and only on a card that offered it.
    if (decision.kind === "allow-session" && request.kind === "web" && !isDangerous(request)) webGrants.add(request.host);
    return decision;
  }

  /** Single mode's local model: only a service that can switch the model (its model port) offers it. */
  const offered = (question: LoopQuestion): LoopQuestion => {
    if (deps.models !== undefined || (question.kind !== "model-failed" && question.kind !== "quota") || question.localModel === undefined) return question;
    return { ...question, localModel: undefined };
  };

  /** use-local on a single-model card: the concrete local model through the model port, pinned; every client hears it stays. */
  async function useLocalModel(ref: string): Promise<LoopAnswer> {
    if (modelPort === undefined) return { kind: "stop" };
    try {
      await modelPort.apply(ref, true);
    } catch (error: unknown) {
      reportFailure(CONSENT_APPLY_FAILED_COPY.model, error, { m: ref });
      return { kind: "stop" };
    }
    refreshStatus();
    service({ type: "info", tone: "ok", text: MODEL_FAILED_COPY.kept });
    // The loop resends to the model the session holds now; it never switches by itself.
    return { kind: "continue" };
  }

  /** What every question's answer does beyond the loop: open /modelo in the clients, or switch to the local model. */
  async function questionAnswer(question: LoopQuestion, value: string, decoded: DecodedQuestion): Promise<LoopAnswer> {
    if (decoded.openModels === true) service({ type: "action", kind: "open-models" });
    const local = question.kind === "model-failed" || question.kind === "quota" ? question.localModel : undefined;
    if (value === "use-local" && local !== undefined) return useLocalModel(local);
    return decoded.answer;
  }

  async function askQuestion(raw: LoopQuestion): Promise<LoopAnswer> {
    const question = offered(raw);
    if (question.kind === "quota") {
      const facts = deps.quotaFacts(question, clock());
      const { resolution } = await ask({ kind: "question/quota", scope: deps.scope, lifetime: "turn", card: quotaCard(facts, deps.timeZone), detail: { question, quota: facts } });
      const decoded = decodeQuestionAnswer(resolution, { waitUntil: facts.waitUntil.at });
      if (decoded.openKeys === true) service({ type: "action", kind: "open-keys", suggestions: facts.addKeySuggestions });
      return questionAnswer(question, resolution.value, decoded);
    }
    const { resolution } = await ask({ kind: `question/${question.kind}`, scope: deps.scope, lifetime: "turn", card: questionCard(question), detail: { question } });
    return questionAnswer(question, resolution.value, decodeQuestionAnswer(resolution, {}));
  }

  /** S6-R1-03: another client's input holds the slot (answered `started`, not in its own activity yet). */
  const otherInput = (): boolean => inputs.slot() === "other" || inputs.slot() === "own-aborted";
  const tools = createSessionTools({
    port: deps.tools, record, changes: tracker, scope: deps.scope,
    activity: () => activity.current() ?? (otherInput() ? "input" : undefined),
    runActivity: (kind, work) => activity.run(kind, work),
    open: openConsent,
    redact: (text) => deps.redactor().redact(text),
    closed: () => closed,
    undone: (outcome) => {
      service({ type: "info", tone: "ok", text: fill(TOOLS_COPY.undone, { r: outcome.restored.length, s: outcome.skipped.length }) });
      refreshStatus();
    },
    failed: (error) => reportFailure(TOOLS_COPY.undoFailed, error),
    notUndone: (reason) => service({ type: "info", tone: "warn", text: reason === "busy" ? TOOLS_COPY.undoBusy : TOOLS_COPY.undoStale }),
  });
  const BUSY: ActionResult = { status: "refused", code: "busy" };
  const BUSY_RESUME: ResumeOutcome = { status: "refused", code: "busy" };
  // New, resume and continue wait like any activity while another client's input owns the slot (S6-R1-03).
  const busy = (): boolean => activity.current() !== undefined || otherInput();
  /**
   * S6-R2-01: a switch holds the one activity while the conversation opens, so an input sent meanwhile
   * (another tab, Enter right after the click) queues behind it and runs in the conversation that opened.
   */
  const switchSession = <T>(closedResult: T, busyResult: T, work: () => Promise<T>): Promise<T> => {
    if (closed) return Promise.resolve(closedResult);
    if (busy()) return Promise.resolve(busyResult);
    return activity.run("session", work);
  };
  const afterResume = async (outcome: ResumeOutcome): Promise<ResumeOutcome> => {
    if (outcome.status !== "resumed") return outcome;
    broker.retarget(deps.scope, UNDO_ACTION);
    await deps.switched?.(outcome);
    return outcome;
  };

  const host: AgentHost = {
    emit(event) {
      record.observe(event);
      deps.local?.onAgentEvent?.(event);
      broadcast(pipeline.agent(event));
    },
    askPermission,
    ask: askQuestion,
  };

  return {
    ...tools,
    recordNativeChanges: record.nativeChanges,
    host,
    changes: tracker,
    sandbox,
    // S3-C1-04: after close no session opens (the port is never called); start answers what it did not do.
    openSession: (history, writer, preserveGrants) => (closed ? Promise.resolve() : life.openSession(history, writer, preserveGrants)),
    start: (options = {}) => (closed ? Promise.resolve({ sandbox: options.enterSandbox === true ? false : undefined, resumed: CLOSED_RESUME }) : life.start(options)),
    newSession: () => switchSession(CLOSED, BUSY, async () => {
      const result = await life.newSession();
      if (result.status !== "applied") return result;
      broker.retarget(deps.scope, UNDO_ACTION);
      await deps.switched?.(undefined);
      return result;
    }),
    resume: (id) => switchSession(CLOSED_RESUME, BUSY_RESUME, async () => afterResume(await life.resume(id))),
    continueLatest: () => switchSession(CLOSED_RESUME, BUSY_RESUME, async () => afterResume(await life.continueLatest())),
    sessions: async () => (sessions.chatOnly ? [] : sessions.store().list(sessions.root)),
    transcript: () => transcriptFromHistory(sessions.current()?.history ?? [], deps.redactor()),
    requestRestart: (reason) => (closed ? "closed" : life.requestRestart(reason)),
    restarted: () => life.restarted(),
    answer(promptId, answer, by) {
      const result = broker.answer(promptId, answer, by);
      // An allow-session can change the mode inside the loop: every accepted answer refreshes the status.
      if (result.ok) refreshStatus();
      return result;
    },
    markFullDiff: (promptId, by) => broker.markFullDiff(promptId, by),
    cancelPrompt: (promptId) => broker.cancel(promptId),
    pending: () => broker.pending(),
    setMode: (mode, by, via) => (closed ? Promise.resolve(CLOSED) : modes.setMode(mode, by, via)),
    setModel: (ref, by, options) => (closed ? Promise.resolve(CLOSED) : models.setModel(ref, by, options)),
    cycleMode: (by) => (closed ? CLOSED : modes.cycleMode(by)),
    announceMode: () => modes.announce(),
    leaveSandbox: (mode) => (closed ? CLOSED : modes.leaveSandbox(mode)),
    snapshot: () => deps.snapshot?.(),
    setEffort: (effort) => (closed ? Promise.resolve(CLOSED_SPENDING) : spending.setEffort(effort)),
    setBudget: (usd) => (closed ? Promise.resolve(CLOSED_SPENDING) : spending.setBudget(usd)),
    setGoal: (goal, by, options) => (closed ? Promise.resolve(CLOSED_SPENDING) : spending.setGoal(goal, by, options)),
    askAdvisor: (question) => {
      if (closed) return Promise.resolve({ status: "refused", code: "closed" } as const);
      const control = createAdvisorControl({ port: deps.advisor ?? noAdvisor, run: (work) => runActivity("advisor", work) });
      return control.ask(question);
    },
    applyConnectedModel: (ref) => (closed ? Promise.resolve(CLOSED) : models.applyConnected(ref)),
    setPrivate: (by) => (closed ? Promise.resolve(CLOSED) : privacy.setPrivate(by)),
    plan: (request) => (closed ? Promise.resolve({ status: "refused", code: "closed" } as const) : plans.plan(request)),
    applyPlan: (planId, by) => (closed ? Promise.resolve(CLOSED) : plans.applyPlan(planId, by)),
    planOutcome: (planId) => plans.planOutcome(planId),
    input: (text, by) => inputs.input(text, by),
    endTurn: (outcome) => inputs.endTurn(outcome),
    idle: () => inputs.idle(),
    drainQueued: () => inputs.drainQueued(),
    queued: () => inputs.queued(),
    queuedItems: () => inputs.queuedItems(),
    queuedSender: inputs.queuedSender,
    removeQueued: (id) => inputs.remove(id),
    stream: () => {
      const turnStartSeq = log.turnStartSeq();
      return { lastSeq: log.lastSeq(), ...(turnStartSeq !== undefined ? { turnStartSeq } : {}) };
    },
    activity: () => activity.current(),
    activityAborted: () => activity.signal()?.aborted === true,
    runActivity,
    abort: () => {
      // §1.4 "queue held": whatever the activity (a turn, a `!`, compact…), nothing queued runs after Esc.
      if (activity.current() !== undefined) holdOnEnd = true;
      else inputs.endTurn({ aborted: true });
      // The running input (before, during or after its activity) starts nothing more.
      inputs.abortRunning();
      activity.abort();
      broker.cancelTurn();
    },
    allowsWebHost: (name) => webGrants.has(name),
    clearSessionGrants: () => webGrants.clear(),
    publish: (event) => service(event),
    subscribe(listener, after) {
      if (after !== undefined) {
        const replay = log.replay(after);
        if (replay.kind === "reset") listener({ seq: log.lastSeq(), at: clock(), e: { type: "reset" } });
        else for (const frame of replay.frames) listener(frame);
      }
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async close() {
      // §1.7 shutdown: abort every activity, then resolve every prompt to its cancel value.
      closed = true;
      inputs.close();
      life.close();
      activity.abort();
      broker.close();
      listeners.clear();
      // The aborted turn may still record what it finished (a tool result, its end): let it land before the
      // caller releases the session writer, but never hang a shutdown on a turn that does not stop.
      await settledWithin(activity.settled(), CLOSE_SETTLE_MS);
      // Park, close, shutdown: the open sandbox session closes too (the VM stays warm), nothing reopens.
      await sandbox.shutdown().catch(() => undefined);
      await tracker.settled();
      return { changes: tracker.state() };
    },
  };
}
