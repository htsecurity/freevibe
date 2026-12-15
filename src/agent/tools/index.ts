/**
 * The tool registry (spec §4.1), the session's one ToolContext, and the per-call pipeline the loop runs
 * for every tool call in order (§2.7 step 8): coerce and validate, the sandbox quiescence gate,
 * prepare (confinement, deny, policy), the permission prompt, then execute.
 *
 * One context per session (A13.11). `createSessionToolContext` sets `root` from `executor.root` and
 * throws if the caller expected another folder: root = the real project with a sandbox executor would
 * send auto edits to the real project. The executor is fixed; the fields that change during a session
 * (the turn's signal, the mode, the output budget, the live-output sink) are read through getters, so
 * the object is never rebuilt or swapped.
 *
 * Quiescence gate (§15.4, A13.11): in a sandbox session a file tool runs only while
 * `executor.quiescent()` is true, checked before `prepare` (which reads the file for a diff) and again
 * before `execute`. Otherwise the call returns SANDBOX_NOT_IDLE and touches nothing.
 */
import type { Localized } from "../../catalog/schema.js";
import type { ShellSpec } from "../exec/shell.js";
import {
  argsAreObjects,
  callSignature,
  changesState,
  commandText,
  DECLINED_RESULT,
  declinedWithNote,
  firstErrorLine,
  INTERRUPTED_RESULT,
  MALFORMED_LIMIT,
  mergeFile,
  NO_COUNTS,
  noteRepeatedFailure,
  notRun,
  REPEAT_LIMIT,
  repeatedWithNote,
  resultFingerprint,
  sameResultNote,
  SKIPPED_RESULT,
  unknownToolResult,
  type Counts,
  type FileChange,
} from "../guards.js";
import type { ChangeTracker } from "../permissions/changes.js";
import type { GrantStore } from "../permissions/grants.js";
import type { SandboxCommandAutoApproval } from "../sandbox/types.js";
import type {
  AgentEvent,
  AnswerOrigin,
  EscalationSignal,
  Executor,
  HistoryEntry,
  HelperRequests,
  LoopAnswer,
  LoopError,
  LoopQuestion,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  Redactor,
  Tool,
  ToolCall,
  ToolContext,
  ToolDef,
  ToolKind,
  ToolName,
  ToolResult,
} from "../types.js";
import { coerceToolName } from "./coerce.js";
import { createEditFileTool } from "./edit-file.js";
import { createGrepTool } from "./grep.js";
import { createListFilesTool } from "./list-files.js";
import { createProjectMapTool } from "./repo-map.js";
import { createReadFileTool } from "./read-file.js";
import { createRunCommandTool } from "./run-command.js";
import { createWriteFileTool, type WriteToolDeps } from "./write-file.js";

export const SANDBOX_NOT_IDLE = "The sandbox is not idle; nothing was read or written.";

/* ───────────────────────── Registry ───────────────────────── */

export interface ToolRegistryDeps extends WriteToolDeps {
  readonly grants: Pick<GrantStore, "has">;
  /** The shell run_command is described and classified for (a sandbox passes its own bash label). */
  readonly shell: Pick<ShellSpec, "kind" | "label"> & Partial<Pick<ShellSpec, "path">>;
  /** Sandbox sessions only (createSandboxCommandAutoApproval). */
  readonly autoApproval?: SandboxCommandAutoApproval;
  /** grep's worker deadline (tests shorten it). */
  readonly grepTimeoutMs?: number;
  /** Additional orchestration/web tools enabled by the app session. */
  readonly extraTools?: readonly Tool<unknown>[];
  /** What the AI changed this run (changes.ts): file writes and commands note it, Auto reads it. */
  readonly changes?: ChangeTracker;
}

export interface ToolRegistry {
  readonly tools: readonly Tool<unknown>[];
  /** The schemas to send: all six, or the compact profile (W ≤ 8,192: no grep, first sentences). */
  defs(compact: boolean): readonly ToolDef[];
  /** The tool a model-sent name means (aliases, `functions.` prefix); grep is absent when compact. */
  find(rawName: string, compact?: boolean): Tool<unknown> | undefined;
}

const FIRST_SENTENCE = /^[\s\S]*?[.!?](?=\s|$)/;

/** §4.1 compact profile: the description cut to its first sentence. */
export function compactDef(def: ToolDef): ToolDef {
  const description = FIRST_SENTENCE.exec(def.function.description)?.[0] ?? def.function.description;
  return { type: def.type, function: { name: def.function.name, description, parameters: def.function.parameters } };
}

/** A write tool that notes the change before it writes: a write that fails half way may still have written. */
function notingWrites<A>(tool: Tool<A>, changes: ChangeTracker | undefined): Tool<A> {
  if (tool.kind !== "write" || changes === undefined) return tool;
  return { ...tool, execute: (args, context, info) => { changes.note(); return tool.execute(args, context, info); } };
}

export function createToolRegistry(deps: ToolRegistryDeps): ToolRegistry {
  const files = { deny: deps.deny, ledger: deps.ledger, ...(deps.undo ? { undo: deps.undo } : {}) };
  const tools: readonly Tool<unknown>[] = [
    createReadFileTool(files),
    createWriteFileTool(files),
    createEditFileTool(files),
    createListFilesTool(files),
    createGrepTool({ ...files, ...(deps.grepTimeoutMs === undefined ? {} : { timeoutMs: deps.grepTimeoutMs }) }),
    createRunCommandTool({ grants: deps.grants, shell: deps.shell, ...(deps.autoApproval ? { autoApproval: deps.autoApproval } : {}), ...(deps.changes ? { changes: deps.changes } : {}) }),
    createProjectMapTool(),
    ...(deps.extraTools ?? []),
  ].map((tool) => notingWrites(tool, deps.changes));
  const offered = (compact: boolean): readonly Tool<unknown>[] => (compact ? tools.filter((tool) => tool.name !== "grep") : tools);
  return {
    tools,
    defs: (compact) => offered(compact).map((tool) => (compact ? compactDef(tool.def) : tool.def)),
    find: (rawName, compact = false) => {
      const coerced = coerceToolName(rawName) ?? rawName.trim().toLowerCase().replace(/^functions\./, "");
      return offered(compact).find((tool) => tool.name === coerced);
    },
  };
}

/* ───────────────────────── The session's ToolContext ───────────────────────── */

/** What changes during a session, read live by the one context. */
export interface LiveToolSettings {
  readonly redactor: Redactor;
  readonly signal: () => AbortSignal;
  readonly mode: () => PermissionMode;
  readonly outBudgetChars: () => number;
  readonly onOutputLine: () => ((line: string) => void) | undefined;
}

interface BoundContext<E extends Executor> {
  readonly root: string;
  readonly executor: E;
  readonly redactor: Redactor;
  readonly signal: AbortSignal;
  readonly mode: PermissionMode;
  readonly outBudgetChars: number;
  readonly onOutputLine?: (line: string) => void;
}

function bind<E extends Executor>(executor: E, live: LiveToolSettings): BoundContext<E> {
  return Object.freeze({
    root: executor.root,
    executor,
    redactor: live.redactor,
    get signal() {
      return live.signal();
    },
    get mode() {
      return live.mode();
    },
    get outBudgetChars() {
      return live.outBudgetChars();
    },
    get onOutputLine() {
      return live.onOutputLine();
    },
  });
}

/**
 * The one factory for tool contexts (types.ts ToolContextBase.root). `root` is always `executor.root`;
 * an `expectedRoot` that differs throws.
 */
export function createSessionToolContext(executor: Executor, live: LiveToolSettings, expectedRoot?: string): ToolContext {
  if (expectedRoot !== undefined && expectedRoot !== executor.root) {
    throw new Error(`Tool context root mismatch: the executor works in ${executor.root}, not ${expectedRoot}.`);
  }
  return executor.kind === "sandbox" ? bind(executor, live) : bind(executor, live);
}

/* ───────────────────────── One call ───────────────────────── */

export interface CallEnv {
  readonly registry: ToolRegistry;
  readonly context: ToolContext;
  readonly compact: boolean;
  readonly origin: AnswerOrigin;
  readonly askPermission: (request: PermissionRequest) => Promise<PermissionDecision>;
  /** "Sí, durante esta sesión": the loop switches the mode or records the command grant. */
  readonly onAllowSession: (request: PermissionRequest) => void;
}

export type CallOutcome =
  /** Unknown tool or invalid arguments: counts toward the malformed limit. */
  | { readonly kind: "invalid"; readonly name: string; readonly content: string }
  | {
      readonly kind: "done";
      readonly name: ToolName;
      readonly toolKind: ToolKind;
      readonly result: ToolResult;
      /** execute() ran (not refused, declined or gated). */
      readonly ran: boolean;
      readonly declined: boolean;
    }
  /** Declined with no note: the turn stops (§5.2 option 3). */
  | { readonly kind: "stop"; readonly name: ToolName }
  /** The turn's signal aborted before the call ran. */
  | { readonly kind: "interrupted"; readonly name: string };

const refused = (name: ToolName, toolKind: ToolKind, content: string, declined = false, reason?: Localized): CallOutcome => ({
  kind: "done",
  name,
  toolKind,
  result: { content, ok: false, summary: declined ? { es: "rechazado", en: "declined" } : { es: "no se ejecutó", en: "not run" }, ...(reason ? { reason } : {}) },
  ran: false,
  declined,
});

/** In a sandbox session, a file tool may touch the copy only while no container can be running. */
const notIdle = (context: ToolContext, kind: ToolKind): boolean => context.executor.kind === "sandbox" && kind !== "command" && !context.executor.quiescent();

const failedMessage = (error: unknown): string => `The tool failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 300)}`;

async function decide(env: CallEnv, tool: Tool<unknown>, request: PermissionRequest): Promise<CallOutcome | undefined> {
  const decision = await env.askPermission(request);
  if (env.context.signal.aborted) return { kind: "interrupted", name: tool.name };
  if (request.kind === "mcp" && decision.kind === "allow-session") return { kind: "stop", name: tool.name };
  if (decision.kind === "allow-session") env.onAllowSession(request);
  if (decision.kind !== "deny") return undefined;
  const note = decision.note?.trim() ?? "";
  return note === "" ? { kind: "stop", name: tool.name } : refused(tool.name, tool.kind, declinedWithNote(note), true);
}

/** prepare (confine, deny, policy, diff), the prompt, then execute; `tool` and its args are already valid. */
async function prepareAndRun(tool: Tool<unknown>, args: unknown, env: CallEnv): Promise<CallOutcome> {
  const { context } = env;
  const prepared = await tool.prepare(args, context, env.origin);
  if (prepared.refusal !== undefined) return refused(tool.name, tool.kind, prepared.refusal, false, prepared.refusalReason);
  if (prepared.permission !== undefined) {
    const stop = await decide(env, tool, prepared.permission);
    if (stop !== undefined) return stop;
  }
  if (context.signal.aborted) return { kind: "interrupted", name: tool.name };
  if (notIdle(context, tool.kind)) return refused(tool.name, tool.kind, SANDBOX_NOT_IDLE);
  const result = await tool.execute(prepared.args, context, { answered: prepared.permission !== undefined });
  return { kind: "done", name: tool.name, toolKind: tool.kind, result, ran: true, declined: false };
}

/**
 * Runs one tool call through the whole pipeline. Never throws: a tool or prompt that throws becomes a
 * failed result for the model, so the call still gets its tool message.
 */
export async function runToolCall(call: ToolCall, env: CallEnv): Promise<CallOutcome> {
  const { context } = env;
  if (context.signal.aborted) return { kind: "interrupted", name: call.name };
  const tool = env.registry.find(call.name, env.compact);
  if (tool === undefined) {
    const available = env.registry.defs(env.compact).map((def) => def.function.name);
    return { kind: "invalid", name: call.name, content: unknownToolResult(call.name, available) };
  }
  const parsed = tool.parse(call.args);
  if (!parsed.ok) return { kind: "invalid", name: tool.name, content: parsed.error };
  if (notIdle(context, tool.kind)) return refused(tool.name, tool.kind, SANDBOX_NOT_IDLE);
  try {
    return await prepareAndRun(tool, parsed.args, env);
  } catch (error: unknown) {
    if (context.signal.aborted) return { kind: "interrupted", name: tool.name };
    return { kind: "done", name: tool.name, toolKind: tool.kind, result: { content: failedMessage(error), ok: false, summary: { es: "error", en: "error" } }, ran: false, declined: false };
  }
}

/* ───────────────────────── An answer's calls, in order ───────────────────────── */

/** The last result of one call signature and how many times in a row it came back the same. */
export interface RepeatEntry {
  readonly fingerprint: string;
  readonly times: number;
  readonly firstLine: string;
}

/** By call signature; emptied by any file change or state-changing command. */
export type RepeatCounts = ReadonlyMap<string, RepeatEntry>;

/** The turn's per-call counters (§6.4), replaced after every call. */
export interface CallTally {
  /** Unknown tools or invalid arguments in a row. */
  readonly malformed: number;
  /** Identical calls with identical results since the project last changed. */
  readonly repeats: RepeatCounts;
  /** The same call failing with the same error. */
  readonly failures: Counts;
  readonly files: readonly FileChange[];
  readonly commandsRun: number;
  /** A tool's execute() ran this turn. */
  readonly toolsRan: boolean;
  /** Requests the helpers made this turn (ToolResult.helper), for the turn summary; absent: none yet. */
  readonly helperRequests?: HelperRequests;
}

const NO_REPEATS: RepeatCounts = new Map();

export const EMPTY_TALLY: CallTally = { malformed: 0, repeats: NO_REPEATS, failures: NO_COUNTS, files: [], commandsRun: 0, toolsRan: false };

/** A finished call as the loop detector sees it: the raw result (before any guard note). */
export interface ObservedCall {
  readonly call: ToolCall;
  readonly result: ToolResult;
  /** The repeat guard handled it (same call, same result, nothing changed): not the detector's loop. */
  readonly repeated: boolean;
}

/** What running an answer's calls needs from the loop. */
export interface CallRunner {
  readonly env: CallEnv;
  /** How a «Parar» answer ends the turn: "stuck" for an unattended host (§15.10.3), else "user". */
  readonly stopReason: "user" | "stuck";
  /** Nobody answers questions (headless, unattended): a repeat never stops the turn, it escalates. */
  readonly autonomous: boolean;
  escalate(signal: EscalationSignal): void;
  /** Every call that got a result and did not end the turn. */
  observe?(observed: ObservedCall): void;
  emit(event: AgentEvent): void;
  ask(question: LoopQuestion): Promise<LoopAnswer>;
  /** Stores one entry in the history and the session file. */
  append(entry: HistoryEntry): Promise<void>;
  /** Where the running command's live lines go (the context's onOutputLine). */
  setSink(sink: ((line: string) => void) | undefined): void;
}

/** The turn ends after this call; every later call gets `rest`. */
export interface CallStop {
  readonly stoppedBy: "user" | "stuck" | "error" | "sandbox-lost";
  readonly error?: LoopError;
  readonly rest: string;
}

export interface CallsDone {
  readonly tally: CallTally;
  readonly stop?: CallStop;
}

const toolName = (call: ToolCall): string => coerceToolName(call.name) ?? call.name;

/** One more malformed answer; MALFORMED_LIMIT in a row stops the turn naming the provider and model. */
export function strikeMalformed(tally: CallTally, origin: AnswerOrigin): CallsDone {
  const next = { ...tally, malformed: tally.malformed + 1 };
  if (next.malformed < MALFORMED_LIMIT) return { tally: next };
  return { tally: next, stop: { stoppedBy: "error", error: { kind: "malformed", provider: origin.provider, model: origin.model }, rest: SKIPPED_RESULT } };
}

async function record(runner: CallRunner, call: ToolCall, result: ToolResult, declined = false): Promise<void> {
  await runner.append({ role: "tool", callId: call.id, name: toolName(call), content: result.content });
  runner.emit({ type: "tool-end", callId: call.id, name: toolName(call), result, declined });
}

type RepeatVerdict = { readonly kind: "run" } | { readonly kind: "note"; readonly note: string } | { readonly kind: "stop" };

/**
 * §6.4, before a call runs: its last REPEAT_LIMIT results were the same and nothing changed, and the
 * model already had the note. An interactive user is asked; a host nobody answers runs it (the note and
 * the escalation come after the run). Unparsable calls are left to the malformed guard.
 */
async function checkRepeat(runner: CallRunner, call: ToolCall, tally: CallTally): Promise<RepeatVerdict> {
  if (runner.autonomous || !argsAreObjects([call])) return { kind: "run" };
  const entry = tally.repeats.get(callSignature(call));
  if (entry === undefined || entry.times < REPEAT_LIMIT) return { kind: "run" };
  const answer = await runner.ask({ kind: "repeating", tool: toolName(call), times: entry.times + 1 });
  if (answer.kind === "stop") return { kind: "stop" };
  return answer.kind === "tell" ? { kind: "note", note: answer.note } : { kind: "run" };
}

/** Whether a finished call changed the project: a file diff, or a successful install/build. */
const changedProject = (call: ToolCall, outcome: Extract<CallOutcome, { kind: "done" }>): boolean =>
  outcome.result.diff !== undefined || (outcome.toolKind === "command" && outcome.result.ok && changesState(commandText(call)));

/** After a call: its run of identical results, and the note for the model once it reaches REPEAT_LIMIT. */
function trackRepeat(repeats: RepeatCounts, call: ToolCall, outcome: Extract<CallOutcome, { kind: "done" }>): { readonly repeats: RepeatCounts; readonly entry?: RepeatEntry } {
  if (changedProject(call, outcome)) return { repeats: NO_REPEATS };
  if (!argsAreObjects([call])) return { repeats };
  const signature = callSignature(call);
  const fingerprint = resultFingerprint(outcome.result.content);
  const previous = repeats.get(signature);
  const times = previous?.fingerprint === fingerprint ? previous.times + 1 : 1;
  const entry: RepeatEntry = { fingerprint, times, firstLine: firstErrorLine(outcome.result.content) };
  return { repeats: new Map([...repeats, [signature, entry]]), entry };
}

/** The same result REPEAT_LIMIT times: the note; once more where nobody answers: the escalation too. */
function repeatNote(runner: CallRunner, call: ToolCall, result: ToolResult, entry: RepeatEntry | undefined): ToolResult {
  if (entry === undefined || entry.times < REPEAT_LIMIT) return result;
  if (runner.autonomous && entry.times > REPEAT_LIMIT) runner.escalate({ reason: "repeat", tool: toolName(call), times: entry.times, detail: entry.firstLine });
  return { ...result, content: `${result.content}\n${sameResultNote(entry.firstLine)}` };
}

/** `counts` plus what one call's helper used. */
export function addHelperRequests(counts: HelperRequests | undefined, helper: NonNullable<ToolResult["helper"]>): HelperRequests {
  const before = counts ?? { subtasks: 0, advisor: 0 };
  const requests = Math.max(0, helper.requests);
  return helper.role === "subtask" ? { ...before, subtasks: before.subtasks + requests } : { ...before, advisor: before.advisor + requests };
}

function afterDone(tally: CallTally, outcome: Extract<CallOutcome, { kind: "done" }>): CallTally {
  const diff = outcome.result.diff;
  const helper = outcome.result.helper;
  return {
    ...tally,
    ...(helper === undefined ? {} : { helperRequests: addHelperRequests(tally.helperRequests, helper) }),
    malformed: 0,
    files: diff === undefined ? tally.files : mergeFile(tally.files, { path: diff.path, added: diff.added, removed: diff.removed }),
    commandsRun: tally.commandsRun + (outcome.toolKind === "command" && outcome.ran ? 1 : 0),
    toolsRan: tally.toolsRan || outcome.ran,
  };
}

/** A command in a sandbox whose lease is no longer active ends the turn (§15.7); nothing falls back to the host. */
function sandboxLost(runner: CallRunner, outcome: Extract<CallOutcome, { kind: "done" }>): CallStop | undefined {
  const executor = runner.env.context.executor;
  if (outcome.toolKind !== "command" || executor.kind !== "sandbox") return undefined;
  const lease = executor.lease;
  if (lease.status() === "active") return undefined;
  runner.emit({ type: "notice", notice: { kind: "sandbox-lost", reason: lease.lostReason() ?? "docker-error" } });
  return { stoppedBy: "sandbox-lost", rest: SKIPPED_RESULT };
}

async function applyOutcome(runner: CallRunner, call: ToolCall, outcome: CallOutcome, tally: CallTally): Promise<CallsDone> {
  const noted = (result: ToolResult): { readonly tally: CallTally; readonly result: ToolResult } => {
    const { counts, result: withNote } = noteRepeatedFailure(tally.failures, call, result);
    return { tally: { ...tally, failures: counts }, result: withNote };
  };
  switch (outcome.kind) {
    case "invalid": {
      const failed = noted(notRun(outcome.content));
      await record(runner, call, failed.result);
      runner.observe?.({ call, result: notRun(outcome.content), repeated: false });
      return strikeMalformed(failed.tally, runner.env.origin);
    }
    case "interrupted":
      await record(runner, call, notRun(INTERRUPTED_RESULT));
      return { tally, stop: { stoppedBy: "user", rest: INTERRUPTED_RESULT } };
    case "stop":
      await record(runner, call, notRun(DECLINED_RESULT), true);
      return { tally, stop: { stoppedBy: "user", rest: SKIPPED_RESULT } };
    case "done": {
      const repeat = trackRepeat(tally.repeats, call, outcome);
      const done = noted(outcome.result);
      await record(runner, call, repeatNote(runner, call, done.result, repeat.entry), outcome.declined);
      runner.observe?.({ call, result: outcome.result, repeated: (repeat.entry?.times ?? 0) >= REPEAT_LIMIT });
      const next = afterDone({ ...done.tally, repeats: repeat.repeats }, outcome);
      if (runner.env.context.signal.aborted) return { tally: next, stop: { stoppedBy: "user", rest: INTERRUPTED_RESULT } };
      const lost = sandboxLost(runner, outcome);
      return lost === undefined ? { tally: next } : { tally: next, stop: lost };
    }
  }
}

async function runOne(runner: CallRunner, call: ToolCall, tally: CallTally): Promise<CallsDone> {
  runner.emit({ type: "tool-start", call, name: toolName(call) });
  const verdict = await checkRepeat(runner, call, tally);
  if (verdict.kind === "stop") {
    await record(runner, call, notRun(SKIPPED_RESULT));
    return { tally, stop: { stoppedBy: runner.stopReason, rest: SKIPPED_RESULT } };
  }
  if (verdict.kind === "note") {
    const result = notRun(repeatedWithNote(verdict.note));
    await record(runner, call, result);
    runner.observe?.({ call, result, repeated: true });
    return { tally };
  }
  runner.setSink((line) => runner.emit({ type: "tool-output", callId: call.id, line }));
  try {
    return await applyOutcome(runner, call, await runToolCall(call, runner.env), tally);
  } finally {
    runner.setSink(undefined);
  }
}

/** Runs the calls one at a time, in order, until one ends the turn (§2.7 step 8). */
export async function runCalls(calls: readonly ToolCall[], runner: CallRunner, tally: CallTally): Promise<CallsDone> {
  let current = tally;
  for (const call of calls) {
    const done = await runOne(runner, call, current);
    if (done.stop !== undefined) return done;
    current = done.tally;
  }
  return { tally: current };
}

/** Calls that are never run (length cut, A15.6): every id still gets `content`. */
export async function answerUnrun(calls: readonly ToolCall[], runner: CallRunner, content: string): Promise<void> {
  for (const call of calls) {
    runner.emit({ type: "tool-start", call, name: toolName(call) });
    await record(runner, call, notRun(content));
  }
}
