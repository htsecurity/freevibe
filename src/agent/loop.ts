/**
 * The agent loop (spec §2.7, §6, A13.6, A13.11, A15.6): one session per project, one turn per user
 * message, one request per step until the model answers without tools or a guard stops it.
 *
 * Invariants this file owns:
 * - **One ToolContext per session**, built once from the session executor by tools/index.ts
 *   `createSessionToolContext`; the executor never changes.
 * - **One send function** (`send`). It is the only code that calls the transport, and it asks
 *   `host.beforeRequest` exactly once before every send: a step's first send, the resend after a
 *   countdown or a quota wait, every §6.4 retry (empty, stream broken, stall, context overflow), the
 *   markup-leak retry and every summary. It honours allow (with the landing note), wait (abortable)
 *   and stop, and it counts every send toward the step cap, so a perpetual short 429 ends too.
 * - **AGENTS.md and the secret set come from the real project** (the sandbox executor's projectRoot,
 *   else the host executor's root), never from a sandbox copy (A13.5).
 * - **Every call id gets a tool message**, including refused, declined, skipped and interrupted calls.
 *
 * What the loop cannot know is injected: upstream attempt events (S7's tracker), benches (the embedded
 * gateway's cooldowns), each provider's privacy class, whether a local model is ready, and the window W.
 * The loop emits typed events, notices and stop reasons only; the views (S14) own every user string.
 */
import type { FailureKind } from "../gateway/retry.js";
import type { Lang } from "../lib/lang.js";
import type { PrivacyClass } from "../usage/types.js";
import {
  budgetFor, calibrationRatio, compactedHistory, detectSilentTruncation, EMPTY_CALIBRATION, estimateChars, estimateTokens,
  isContextOverflow, planRequest, recordUsage, shouldAutoSummarize, summaryRequestHistory, type Calibration,
} from "./context.js";
import type { ShellSpec } from "./exec/shell.js";
import { createDenyContext } from "./fs/deny.js";
import { createSecretSet, type SecretSet } from "./fs/secret-set.js";
import {
  bump, classifyFinish, COUNTDOWN_MAX_MS, DEFAULT_STEP_CAP, hasCodeFence, INTERRUPTED_RESULT, LANDING_NOTE, LENGTH_CUT_RESULT, NO_COUNTS,
  privacyWorse, SHORT_BENCH_MS, SKIPPED_RESULT, STALL_BENCH_MS, UNKNOWN_FINISH_RESULT, type Counts, type FinishKind,
} from "./guards.js";
import { buildChatRequest, canonicalCalls, unansweredCalls, answerCalls } from "./history.js";
import { loadInstructions, projectInstructionsBlock, type LoadedInstructions } from "./instructions.js";
import { createGrantStore, type GrantStore } from "./permissions/grants.js";
import { grantFromDecision } from "./permissions/policy.js";
import { buildSystemPrompt, detectEnvironment, type PromptEnvironment } from "./prompt.js";
import type { GateDecision, SandboxCommandAutoApproval } from "./sandbox/types.js";
import type { SessionWriter } from "./session-store.js";
import { createFileLedger } from "./tools/file-ledger.js";
import {
  answerUnrun, createSessionToolContext, createToolRegistry, EMPTY_TALLY, runCalls, strikeMalformed, type CallRunner, type CallsDone,
  type CallTally, type ToolRegistry,
} from "./tools/index.js";
import { outBudgetChars } from "./tools/truncate.js";
import type { UndoRecorder } from "./tools/write-file.js";
import type {
  AgentEvent, AgentHost, AnswerOrigin, ChatEvent, ChatRequest, Executor, HistoryEntry, LoopError, PermissionMode, PermissionRequest,
  ToolCall, ToolContext, ToolDef, Transport, TransportError, TurnSummary, UpstreamEvent,
} from "./types.js";

export const DEFAULT_MODEL = "freevibe/agent";
export const LOCAL_MODEL = "freevibe/agent-local";

/* ───────────────────────── Injected seams ───────────────────────── */

/** S7's tracker: attempt, upstream and served-model events of the request in flight. */
export interface UpstreamFeed {
  subscribe(listener: (event: UpstreamEvent) => void): () => void;
}

export interface BenchTarget {
  readonly provider: string;
  readonly model: string;
}

export interface LoopClock {
  now(): number;
  /** Resolves true after `ms`, or false as soon as `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<boolean>;
}

export const systemClock: LoopClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve(false);
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve(true);
      }, Math.max(0, ms));
      const onAbort = (): void => {
        clearTimeout(timer);
        resolve(false);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      return undefined;
    }),
};

export interface AgentSessionOptions {
  /** The session executor, fixed for the session's life (host, or the sandbox copy's). */
  readonly executor: Executor;
  readonly transport: Transport;
  readonly host: AgentHost;
  readonly lang: Lang;
  /** Resolved provider keys, config.token and the ephemeral token (secret-set.ts globalSecretsFrom). */
  readonly globalSecrets: readonly string[];
  readonly mode?: PermissionMode;
  /** Route alias, default `freevibe/agent`. */
  readonly model?: string;
  /** §6.4 requests per user turn (default 30); an unattended run passes its request cap (§15.10.2). */
  readonly stepCap?: number;
  /** Host sessions: the shell the executor runs (kind and label). A sandbox uses its own bash label. */
  readonly shell?: Pick<ShellSpec, "kind" | "label">;
  /** Sandbox sessions: createSandboxCommandAutoApproval built from the minters' checks. */
  readonly autoApproval?: SandboxCommandAutoApproval;
  readonly grants?: GrantStore;
  /** The undo journal (undo.ts); a new entry starts with every turn. */
  readonly undo?: UndoRecorder & { beginTurn(): string };
  readonly writer?: Pick<SessionWriter, "append" | "recordTurn">;
  /** A resumed session's history. */
  readonly history?: readonly HistoryEntry[];
  readonly upstream?: UpstreamFeed;
  /** gateway.cooldowns.bench for the target (S12 wires it). */
  readonly bench?: (target: BenchTarget, ms: number, reason: FailureKind) => void;
  readonly privacyOf?: (provider: string) => PrivacyClass;
  /** A tools-capable local model is ready (the quota card's third option). */
  readonly localAvailable?: () => boolean;
  /** W in tokens when known (§6.3). */
  readonly window?: () => number | undefined;
  /** §6.8: no tools are sent. */
  readonly chatOnly?: boolean;
  readonly clock?: LoopClock;
}

export interface AgentSession {
  readonly executor: Executor;
  /** The real project (AGENTS.md, .env*, the prompt's folder line). */
  readonly projectRoot: string;
  /** The session's one ToolContext. */
  readonly context: ToolContext;
  readonly instructions: LoadedInstructions;
  readonly redactor: SecretSet;
  readonly grants: GrantStore;
  history(): readonly HistoryEntry[];
  mode(): PermissionMode;
  setMode(mode: PermissionMode): void;
  model(): string;
  setModel(alias: string): void;
  runTurn(text: string, signal: AbortSignal): Promise<TurnSummary>;
  /** `/compactar`: one summary request without tools; true when the history was replaced. */
  compact(signal: AbortSignal): Promise<boolean>;
  /** Stops listening to the upstream feed. */
  close(): void;
}

/* ───────────────────────── State ───────────────────────── */

interface Box<T> {
  get(): T;
  update(patch: Partial<T>): void;
}

/** One holder per state record; every update replaces the record, never changes it in place. */
function box<T extends object>(initial: T): Box<T> {
  let value = initial;
  return {
    get: () => value,
    update: (patch) => {
      value = { ...value, ...patch };
    },
  };
}

interface SessionState {
  readonly history: readonly HistoryEntry[];
  readonly mode: PermissionMode;
  readonly model: string;
  readonly calibration: Calibration;
  readonly summaryFailures: number;
  /** Fenced answers without tools, by served model (§6.4 row 2). */
  readonly fenced: Counts;
  readonly lastOrigin?: AnswerOrigin;
  readonly attemptsUsed: number;
  readonly appRequests: number;
  readonly lastAttempt?: BenchTarget;
  readonly served?: { readonly provider: string; readonly served: string };
  readonly signal: AbortSignal;
  readonly sink?: (line: string) => void;
  readonly outBudget: number;
}

interface TurnState {
  readonly step: number;
  readonly requests: number;
  readonly byProvider: Readonly<Record<string, number>>;
  readonly hardNext: boolean;
  readonly summarized: boolean;
  readonly tally: CallTally;
  readonly startedAt: number;
}

interface Core {
  readonly options: AgentSessionOptions;
  readonly host: AgentHost;
  readonly executor: Executor;
  readonly clock: LoopClock;
  readonly stepCap: number;
  readonly startedAt: number;
  readonly registry: ToolRegistry;
  readonly context: ToolContext;
  readonly environment: PromptEnvironment;
  readonly instructionsBlock: string;
  readonly grants: GrantStore;
  readonly state: Box<SessionState>;
}

type Turn = Box<TurnState>;
type StopReason = NonNullable<TurnSummary["stoppedBy"]>;
type FinishEvent = Extract<ChatEvent, { type: "finish" }>;

interface End {
  readonly kind: "end";
  readonly stoppedBy: StopReason;
  readonly error?: LoopError;
}

const end = (stoppedBy: StopReason, error?: LoopError): End => ({ kind: "end", stoppedBy, ...(error ? { error } : {}) });

const emit = (core: Core, event: AgentEvent): void => core.host.emit(event);
const notice = (core: Core, value: Extract<AgentEvent, { type: "notice" }>["notice"]): void => emit(core, { type: "notice", notice: value });
const signalOf = (core: Core): AbortSignal => core.state.get().signal;

/** An unattended host answers `stop` for a stuck run (§15.10.3); a person's «Parar» is the user's stop. */
const stopFor = (core: Core): StopReason => ("unattended" in core.host && core.host.unattended === true ? "stuck" : "user");

async function append(core: Core, entries: readonly HistoryEntry[]): Promise<void> {
  core.state.update({ history: [...core.state.get().history, ...entries] });
  for (const entry of entries) await core.options.writer?.append(entry);
}

function sleepUntil(core: Core, until: number): Promise<boolean> {
  return core.clock.sleep(Math.max(0, until - core.clock.now()), signalOf(core));
}

function benchTarget(core: Core, target: BenchTarget | undefined, ms: number, reason: FailureKind): void {
  if (target !== undefined) core.options.bench?.({ provider: target.provider, model: target.model }, ms, reason);
}

/* ───────────────────────── The one send function ───────────────────────── */

type Sent =
  | { readonly kind: "finish"; readonly finish: FinishEvent; readonly origin: AnswerOrigin }
  | { readonly kind: "error"; readonly error: TransportError; readonly origin?: AnswerOrigin; readonly text: string }
  | { readonly kind: "stopped"; readonly reason: StopReason };

type GateResult = { readonly kind: "go"; readonly landing: boolean } | { readonly kind: "stop"; readonly reason: StopReason };

/** Asks beforeRequest (when present) until it allows or stops; a wait sleeps abortably and asks again. */
async function passGate(core: Core, turn: Turn): Promise<GateResult> {
  const before = core.host.beforeRequest?.bind(core.host);
  if (before === undefined) return { kind: "go", landing: false };
  for (;;) {
    if (signalOf(core).aborted) return { kind: "stop", reason: "user" };
    const state = core.state.get();
    const decision: GateDecision = await before({
      step: turn.get().step,
      attemptsUsed: state.attemptsUsed,
      appRequests: state.appRequests,
      startedAt: core.startedAt,
      now: core.clock.now(),
    });
    if (decision.kind === "allow") return { kind: "go", landing: decision.landingNote };
    if (decision.kind === "stop") return { kind: "stop", reason: decision.reason };
    notice(core, { kind: "waiting", until: decision.until, reason: decision.reason });
    if (!(await sleepUntil(core, decision.until))) return { kind: "stop", reason: "user" };
  }
}

/** §15.10.2: the landing note is stored once and added to this request. */
async function withLanding(core: Core, request: ChatRequest): Promise<ChatRequest> {
  await append(core, [{ role: "user", text: LANDING_NOTE }]);
  notice(core, { kind: "landing" });
  return { ...request, messages: [...request.messages, { role: "user", content: LANDING_NOTE }] };
}

/** The only caller of the transport (A13.6). */
async function send(core: Core, turn: Turn, request: ChatRequest): Promise<Sent> {
  if (turn.get().requests >= core.stepCap) return { kind: "stopped", reason: "step-cap" };
  const gate = await passGate(core, turn);
  if (gate.kind === "stop") return { kind: "stopped", reason: gate.reason };
  const final = gate.landing ? await withLanding(core, request) : request;
  turn.update({ requests: turn.get().requests + 1 });
  const { appRequests } = core.state.get();
  core.state.update({ appRequests: appRequests + 1, served: undefined });
  return consume(core, turn, core.options.transport.send(final, signalOf(core)));
}

function onServed(core: Core, turn: Turn, origin: AnswerOrigin): void {
  const { byProvider } = turn.get();
  turn.update({ byProvider: { ...byProvider, [origin.provider]: (byProvider[origin.provider] ?? 0) + 1 } });
  const privacy = (provider: string): PrivacyClass => core.options.privacyOf?.(provider) ?? "unknown";
  emit(core, { type: "answer", origin, privacy: privacy(origin.provider) });
  const previous = core.state.get().lastOrigin;
  if (previous !== undefined && previous.provider !== origin.provider) {
    notice(core, { kind: "provider-switch", from: previous, to: origin, privacyWorse: privacyWorse(privacy(previous.provider), privacy(origin.provider)) });
  }
  core.state.update({ lastOrigin: origin });
}

function withServed(core: Core, origin: AnswerOrigin | undefined): AnswerOrigin {
  const state = core.state.get();
  const base = origin ?? state.lastAttempt ?? { provider: "unknown", model: state.model };
  return state.served !== undefined && state.served.provider === base.provider ? { ...base, served: state.served.served } : base;
}

async function consume(core: Core, turn: Turn, events: AsyncIterable<ChatEvent>): Promise<Sent> {
  let origin: AnswerOrigin | undefined;
  let text = "";
  for await (const event of events) {
    if (event.type === "served") {
      origin = { provider: event.provider, model: event.model };
      onServed(core, turn, origin);
    } else if (event.type === "text") {
      text += event.text;
      emit(core, { type: "text", text: event.text });
    } else if (event.type === "reasoning") {
      emit(core, { type: "reasoning", chars: event.chars });
    } else if (event.type === "finish") {
      return { kind: "finish", finish: event, origin: withServed(core, origin) };
    } else {
      return { kind: "error", error: event.error, origin, text };
    }
  }
  return { kind: "error", error: { kind: "stream_broken", partialText: text }, origin, text };
}

/* ───────────────────────── Building a request ───────────────────────── */

interface Built {
  readonly kind: "request";
  readonly request: ChatRequest;
  readonly rawEstimate: number;
  readonly toolsOffered: boolean;
  readonly compact: boolean;
  readonly window?: number;
  readonly ratio: number;
}

function requestParts(core: Core, compact: boolean): { readonly system: string; readonly tools?: readonly ToolDef[] } {
  const { mode } = core.state.get();
  const system = buildSystemPrompt({ lang: core.options.lang, executor: core.executor, mode, environment: core.environment, compact, instructions: core.instructionsBlock });
  return core.options.chatOnly === true ? { system } : { system, tools: core.registry.defs(compact) };
}

type SummaryResult = End | { readonly kind: "summary"; readonly ok: boolean };

/** /compactar and the automatic summary (§6.3): one request without tools, through `send`. */
async function summarize(core: Core, turn: Turn): Promise<SummaryResult> {
  turn.update({ summarized: true });
  const state = core.state.get();
  const { system } = requestParts(core, false);
  const sent = await send(core, turn, buildChatRequest({ model: state.model, system, history: summaryRequestHistory(state.history) }));
  // Entries stored during the send (the landing note) come after the summary, not before it.
  const during = core.state.get().history.slice(state.history.length);
  if (sent.kind === "stopped") return end(sent.reason);
  if (sent.kind === "error" && sent.error.kind === "aborted") return end("user");
  const text = sent.kind === "finish" && sent.finish.toolCalls.length === 0 ? sent.finish.text.trim() : "";
  if (text === "") {
    core.state.update({ summaryFailures: core.state.get().summaryFailures + 1 });
    return { kind: "summary", ok: false };
  }
  const compacted = compactedHistory(text);
  core.state.update({ history: [...compacted, ...during], summaryFailures: 0 });
  for (const entry of compacted) await core.options.writer?.append(entry);
  return { kind: "summary", ok: true };
}

async function buildRequest(core: Core, turn: Turn): Promise<Built | End> {
  const window = core.options.window?.();
  const budget = budgetFor(window);
  const parts = requestParts(core, budget.compact);
  const state = core.state.get();
  const ratio = calibrationRatio(state.calibration, state.lastOrigin?.provider ?? "");
  const plan = planRequest({ ...parts, history: state.history, budget, ratio, hard: turn.get().hardNext });
  turn.update({ hardNext: false });
  if (plan.kind === "too-big") {
    notice(core, { kind: "context-full", estimate: plan.estimate, limit: plan.limit });
    return end("error");
  }
  if (plan.dropped > 0) notice(core, { kind: "pruned", messages: plan.dropped });
  const summaryState = { summarizedThisTurn: turn.get().summarized, failuresInRow: state.summaryFailures };
  if (shouldAutoSummarize(budget, plan.estimate, summaryState)) {
    const summary = await summarize(core, turn);
    if (summary.kind === "end") return summary;
    if (summary.ok) return buildRequest(core, turn);
  }
  const baselineTokens = estimateTokens(estimateChars({ ...parts, history: [] }));
  core.state.update({ outBudget: outBudgetChars({ windowTokens: window, baselineTokens }) });
  const request = buildChatRequest({ model: state.model, system: parts.system, history: plan.history, ...(parts.tools ? { tools: parts.tools } : {}) });
  const toolsOffered = parts.tools !== undefined && parts.tools.length > 0;
  return { kind: "request", request, rawEstimate: plan.rawEstimate, toolsOffered, compact: budget.compact, ...(window === undefined ? {} : { window }), ratio };
}

/* ───────────────────────── One step: send, judge, retry ───────────────────────── */

type RetryKind = "empty" | "stream_broken" | "stall" | "context";

interface StepAnswer {
  readonly kind: "answer";
  readonly finish: FinishEvent;
  readonly origin: AnswerOrigin;
  readonly finishKind: FinishKind;
  readonly toolsOffered: boolean;
  readonly compact: boolean;
}

type Retry = { readonly kind: "retry"; readonly used?: RetryKind };
type Next = StepAnswer | End | Retry;

const RETRY: Retry = { kind: "retry" };

/** §6.4: one retry per kind per step; the second failure ends the turn with `error`. */
function retryOnce(core: Core, used: ReadonlySet<RetryKind>, kind: RetryKind, error: LoopError, before: () => void): Next {
  if (used.has(kind)) return end("error", error);
  before();
  notice(core, { kind: "retrying", reason: kind });
  return { kind: "retry", used: kind };
}

async function countdown(core: Core, ms: number): Promise<boolean> {
  let left = ms;
  while (left > 0) {
    emit(core, { type: "countdown", secondsLeft: Math.ceil(left / 1000), reason: "rate_limited" });
    const step = Math.min(1000, left);
    if (!(await core.clock.sleep(step, signalOf(core)))) return false;
    left -= step;
  }
  return true;
}

/** §6.7: ≤ 120 s counts down and resends; longer (or unknown) opens the quota card. */
async function onRateLimited(core: Core, error: Extract<TransportError, { kind: "rate_limited" }>): Promise<Next> {
  const wait = error.retryAfterMs;
  if (wait !== undefined && wait <= COUNTDOWN_MAX_MS) return (await countdown(core, wait)) ? RETRY : end("user");
  const localAvailable = core.options.localAvailable?.() ?? false;
  const resetsAt = wait === undefined ? {} : { resetsAt: core.clock.now() + wait };
  const answer = await core.host.ask({ kind: "quota", ...resetsAt, attempts: error.attempts, localAvailable });
  if (signalOf(core).aborted) return end("user");
  switch (answer.kind) {
    case "wait-until":
      notice(core, { kind: "waiting", until: answer.at, reason: "quota" });
      return (await sleepUntil(core, answer.at)) ? RETRY : end("user");
    case "use-local":
      core.state.update({ model: LOCAL_MODEL });
      return RETRY;
    case "stop":
    case "tell":
      return end("quota");
    default:
      // continue, add-key (the app added a key and restarted its gateway), retry-other-model: resend.
      return RETRY;
  }
}

async function onError(core: Core, turn: Turn, sent: Extract<Sent, { kind: "error" }>, used: ReadonlySet<RetryKind>): Promise<Next> {
  const { error } = sent;
  const origin = sent.origin ?? core.state.get().lastAttempt;
  switch (error.kind) {
    case "aborted":
      if (sent.text.trim() !== "") await append(core, [{ role: "assistant", text: sent.text, toolCalls: [], origin: withServed(core, sent.origin) }]);
      return end("user");
    case "rate_limited":
      return onRateLimited(core, error);
    case "stream_broken":
      return retryOnce(core, used, "stream_broken", error, () => benchTarget(core, origin, SHORT_BENCH_MS, "upstream"));
    case "stall":
      return retryOnce(core, used, "stall", error, () => benchTarget(core, core.state.get().lastAttempt ?? origin, STALL_BENCH_MS, "timeout"));
    case "http":
      if (!isContextOverflow(error)) return end("error", error);
      return retryOnce(core, used, "context", error, () => turn.update({ hardNext: true }));
    default:
      return end("error", error);
  }
}

function recordAnswerUsage(core: Core, turn: Turn, sent: Extract<Sent, { kind: "finish" }>, built: Built): void {
  const usage = sent.finish.usage;
  if (usage === undefined) return;
  const sample = { estimate: built.rawEstimate, promptTokens: usage.prompt, ratio: built.ratio, ...(built.window === undefined ? {} : { window: built.window }) };
  if (detectSilentTruncation(sample)) {
    notice(core, { kind: "silent-truncation" });
    turn.update({ hardNext: true });
  }
  const { calibration } = core.state.get();
  core.state.update({ calibration: recordUsage(calibration, { ...sample, provider: sent.origin.provider }) });
}

async function judge(core: Core, turn: Turn, sent: Sent, built: Built, used: ReadonlySet<RetryKind>): Promise<Next> {
  if (sent.kind === "stopped") return end(sent.reason);
  if (sent.kind === "error") return onError(core, turn, sent, used);
  recordAnswerUsage(core, turn, sent, built);
  const { origin, finish } = sent;
  const finishKind = classifyFinish(finish, built.toolsOffered);
  const answer: StepAnswer = { kind: "answer", finish, origin, finishKind, toolsOffered: built.toolsOffered, compact: built.compact };
  if (finishKind === "empty") {
    const error: LoopError = { kind: "empty", provider: origin.provider, model: origin.model };
    return retryOnce(core, used, "empty", error, () => benchTarget(core, origin, SHORT_BENCH_MS, "empty"));
  }
  if (finishKind !== "markup-leak") return answer;
  const reply = await core.host.ask({ kind: "markup-leak", origin });
  if (reply.kind === "retry-other-model") {
    benchTarget(core, origin, SHORT_BENCH_MS, "upstream");
    return RETRY;
  }
  return reply.kind === "stop" ? end(stopFor(core)) : { ...answer, finishKind: "text" };
}

async function answerStep(core: Core, turn: Turn): Promise<StepAnswer | End> {
  let used: ReadonlySet<RetryKind> = new Set();
  for (;;) {
    const built = await buildRequest(core, turn);
    if (built.kind === "end") return built;
    const next = await judge(core, turn, await send(core, turn, built.request), built, used);
    if (next.kind !== "retry") return next;
    if (next.used !== undefined) used = new Set([...used, next.used]);
  }
}

/* ───────────────────────── Running the calls ───────────────────────── */

function callRunner(core: Core, answer: StepAnswer): CallRunner {
  const onAllowSession = (request: PermissionRequest): void => {
    if (request.kind === "file") core.state.update({ mode: "auto-edit" });
    else grantFromDecision(core.grants, request, { kind: "allow-session" });
  };
  const env = {
    registry: core.registry,
    context: core.context,
    compact: answer.compact,
    origin: answer.origin,
    askPermission: (request: PermissionRequest) => core.host.askPermission(request),
    onAllowSession,
  };
  return {
    env,
    stopReason: stopFor(core) === "stuck" ? "stuck" : "user",
    emit: (event) => emit(core, event),
    ask: (question) => core.host.ask(question),
    append: (entry) => append(core, [entry]),
    setSink: (sink) => core.state.update({ sink }),
  };
}

/** The assistant message with its canonical call ids. */
async function assistantEntry(core: Core, answer: StepAnswer): Promise<readonly ToolCall[]> {
  const { finish, origin } = answer;
  const calls = canonicalCalls(finish.toolCalls, core.state.get().history);
  await append(core, [{ role: "assistant", text: finish.text, toolCalls: calls, origin, ...(finish.vendor ? { vendor: finish.vendor } : {}) }]);
  return calls;
}

async function settle(core: Core, turn: Turn, done: CallsDone): Promise<End | "next"> {
  turn.update({ tally: done.tally });
  if (done.stop === undefined) return "next";
  await closeCalls(core, done.stop.rest);
  return end(done.stop.stoppedBy, done.stop.error);
}

async function textAnswer(core: Core, turn: Turn, answer: StepAnswer): Promise<End> {
  const { finish, origin } = answer;
  await assistantEntry(core, answer);
  if (answer.toolsOffered && !turn.get().tally.toolsRan && hasCodeFence(finish.text)) {
    notice(core, { kind: "no-tools-used", provider: origin.provider, ...(origin.served === undefined ? {} : { served: origin.served }) });
    const { counts, times } = bump(core.state.get().fenced, origin.served ?? `${origin.provider}/${origin.model}`);
    core.state.update({ fenced: counts });
    if (times >= 2) notice(core, { kind: "suggest-model-switch" });
  }
  return end("done");
}

async function processAnswer(core: Core, turn: Turn, answer: StepAnswer): Promise<End | "next"> {
  if (answer.finishKind === "text") return textAnswer(core, turn, answer);
  const calls = await assistantEntry(core, answer);
  const runner = callRunner(core, answer);
  if (answer.finishKind === "calls") return settle(core, turn, await runCalls(calls, runner, turn.get().tally));
  if (answer.finishKind === "length-cut") {
    await answerUnrun(calls, runner, LENGTH_CUT_RESULT);
    notice(core, { kind: "length-cut", calls: calls.length });
    return "next";
  }
  await answerUnrun(calls, runner, UNKNOWN_FINISH_RESULT);
  return settle(core, turn, strikeMalformed(turn.get().tally, answer.origin));
}

/* ───────────────────────── Turns ───────────────────────── */

/** Gives every call still without a result `content` (§2.7 step 8). */
async function closeCalls(core: Core, content: string): Promise<void> {
  const before = core.state.get().history;
  if (unansweredCalls(before).length === 0) return;
  const after = answerCalls(before, content);
  const added = after.filter((entry) => !before.includes(entry));
  core.state.update({ history: after });
  for (const entry of added) await core.options.writer?.append(entry);
}

const newTurn = (startedAt: number): TurnState => ({
  step: 0,
  requests: 0,
  byProvider: {},
  hardNext: false,
  summarized: false,
  tally: EMPTY_TALLY,
  startedAt,
});

async function stepLoop(core: Core, turn: Turn): Promise<End> {
  for (;;) {
    const step = turn.get().step + 1;
    turn.update({ step });
    emit(core, { type: "step-start", step });
    const answer = await answerStep(core, turn);
    if (answer.kind === "end") return answer;
    const after = await processAnswer(core, turn, answer);
    if (after !== "next") return after;
  }
}

function finishTurn(core: Core, turn: Turn, finished: End): TurnSummary {
  if (finished.error !== undefined) emit(core, { type: "error", error: finished.error });
  const state = turn.get();
  const summary: TurnSummary = {
    requests: state.requests,
    byProvider: state.byProvider,
    filesChanged: state.tally.files,
    commandsRun: state.tally.commandsRun,
    ms: core.clock.now() - state.startedAt,
    stoppedBy: finished.stoppedBy,
  };
  emit(core, { type: "turn-end", summary });
  return summary;
}

/**
 * One user turn. If anything throws (a host callback, the session file), every call still gets a
 * result and `turn-end` is emitted before the error is rethrown, so the next turn sends a valid history.
 */
async function runTurnIn(core: Core, text: string, signal: AbortSignal): Promise<TurnSummary> {
  core.state.update({ signal });
  core.options.undo?.beginTurn();
  const turn = box(newTurn(core.clock.now()));
  let finished: End;
  try {
    await append(core, [{ role: "user", text }]);
    finished = await stepLoop(core, turn);
  } catch (error: unknown) {
    await closeCalls(core, SKIPPED_RESULT).catch(() => undefined); // history is fixed even if the file write fails again
    finishTurn(core, turn, end("error"));
    throw error;
  }
  await closeCalls(core, finished.stoppedBy === "user" ? INTERRUPTED_RESULT : SKIPPED_RESULT);
  const summary = finishTurn(core, turn, finished);
  await core.options.writer?.recordTurn({ requests: summary.requests, byProvider: summary.byProvider, stoppedBy: summary.stoppedBy });
  return summary;
}

/* ───────────────────────── Session ───────────────────────── */

function onUpstream(core: Core, event: UpstreamEvent): void {
  const state = core.state.get();
  if (event.type === "attempt") core.state.update({ attemptsUsed: state.attemptsUsed + 1, lastAttempt: { provider: event.provider, model: event.model } });
  if (event.type === "served-model") core.state.update({ served: { provider: event.provider, served: event.served } });
  emit(core, event);
}

function shellFor(options: AgentSessionOptions): Pick<ShellSpec, "kind" | "label"> {
  const label = options.executor.shellLabel;
  if (options.executor.kind === "sandbox") return { kind: "bash", label };
  return options.shell ?? { kind: /pwsh|powershell/i.test(label) ? "pwsh" : "bash", label };
}

const NEVER_ABORTED = new AbortController().signal;

async function buildCore(options: AgentSessionOptions, projectRoot: string, redactor: SecretSet, instructions: LoadedInstructions): Promise<Core> {
  const executor = options.executor;
  const clock = options.clock ?? systemClock;
  const [deny, environment] = await Promise.all([
    createDenyContext(executor.root),
    detectEnvironment({ projectRoot, shellLabel: executor.shellLabel, now: new Date(clock.now()) }),
  ]);
  const grants = options.grants ?? createGrantStore();
  const registry = createToolRegistry({
    deny,
    ledger: createFileLedger(),
    grants,
    shell: shellFor(options),
    ...(options.undo ? { undo: options.undo } : {}),
    ...(options.autoApproval ? { autoApproval: options.autoApproval } : {}),
  });
  const state = box<SessionState>({
    history: options.history ?? [],
    mode: options.mode ?? "ask",
    model: options.model ?? DEFAULT_MODEL,
    calibration: EMPTY_CALIBRATION,
    summaryFailures: 0,
    fenced: NO_COUNTS,
    attemptsUsed: 0,
    appRequests: 0,
    signal: NEVER_ABORTED,
    outBudget: outBudgetChars({ windowTokens: options.window?.(), baselineTokens: 0 }),
  });
  const live = {
    redactor,
    signal: () => state.get().signal,
    mode: () => state.get().mode,
    outBudgetChars: () => state.get().outBudget,
    onOutputLine: () => state.get().sink,
  };
  const context = createSessionToolContext(executor, live, deny.root);
  const stepCap = Math.max(1, Math.floor(options.stepCap ?? DEFAULT_STEP_CAP));
  const instructionsBlock = projectInstructionsBlock(instructions);
  return { options, host: options.host, executor, clock, stepCap, startedAt: clock.now(), registry, context, environment, instructionsBlock, grants, state };
}

/**
 * Opens a session: the secret set and AGENTS.md from the real project, the deny context and tools on
 * the executor's root, and the session's one ToolContext.
 */
export async function createAgentSession(options: AgentSessionOptions): Promise<AgentSession> {
  const executor = options.executor;
  if (options.host.beforeRequest !== undefined && options.upstream === undefined) {
    // RequestGate.attemptsUsed counts attempt events: without the feed a request budget could never stop.
    throw new TypeError("A host with beforeRequest needs the upstream feed (options.upstream) to count attempts.");
  }
  const projectRoot = executor.kind === "sandbox" ? executor.projectRoot : executor.root;
  const redactor = createSecretSet({ projectRoot, globalSecrets: options.globalSecrets });
  const instructions = await loadInstructions({ projectRoot, window: options.window?.(), redactor });
  const core = await buildCore(options, projectRoot, redactor, instructions);
  const unsubscribe = options.upstream?.subscribe((event) => onUpstream(core, event));
  return {
    executor,
    projectRoot,
    context: core.context,
    instructions,
    redactor,
    grants: core.grants,
    history: () => core.state.get().history,
    mode: () => core.state.get().mode,
    setMode: (mode) => core.state.update({ mode }),
    model: () => core.state.get().model,
    setModel: (model) => core.state.update({ model }),
    runTurn: (text, signal) => runTurnIn(core, text, signal),
    compact: async (signal) => {
      core.state.update({ signal });
      const result = await summarize(core, box(newTurn(core.clock.now())));
      return result.kind === "summary" && result.ok;
    },
    close: () => unsubscribe?.(),
  };
}
