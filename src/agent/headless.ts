import { markNotStarted, resolveShell, type ShellSpec } from "./exec/shell.js";
import type { EmbeddedGateway } from "./gateway/embedded.js";
import { isPlainProjectTask } from "./permissions/policy.js";
import type { Executor, HostExecutor, SandboxCommandAutoApproval } from "./sandbox/types.js";
import type { SessionWriter } from "./session-store.js";
import type { WindowModelInfo } from "./session-window.js";
import type { LiveRolePreferences } from "./orchestrator/live-scoring.js";
import { webTools } from "./session-setup.js";
import type { ChangeTracker } from "./permissions/changes.js";
import { buildAgentSession, headlessSessionMode } from "./service/session-factory.js";
import { createSpendMeter, savedCeiling } from "./spend.js";
import type { WebHostPolicy } from "./tools/web.js";
import { DOCS_HOSTS, isDocsHost, normalizeHost } from "./tools/web-hosts.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import type { AgentEvent, AgentHost, EscalationSignal, HistoryEntry, PermissionMode, TurnSummary } from "./types.js";
import type { Lang } from "../lib/lang.js";

export interface HeadlessOptions {
  readonly executor: Executor;
  readonly gateway: EmbeddedGateway;
  readonly prompt: string;
  readonly lang: Lang;
  readonly shell?: ShellSpec;
  readonly allowEdits?: boolean;
  readonly allowCommands?: readonly string[];
  readonly autoApproval?: SandboxCommandAutoApproval;
  readonly model?: string;
  readonly mode?: PermissionMode;
  readonly signal?: AbortSignal;
  readonly stepCap?: number;
  readonly emit?: (event: AgentEvent) => void;
  readonly history?: readonly HistoryEntry[];
  readonly writer?: Pick<SessionWriter, "append" | "recordTurn">;
  /** Live models of the connected APIs (context length, free or paid); without them only the catalog's `context` counts. */
  readonly liveModels?: readonly WindowModelInfo[];
  /** A guard thinks a stronger model would help (the run never stops to ask anyone). */
  readonly onEscalate?: (signal: EscalationSignal) => void;
  /** A3: the session's fallback chain (a coder of another family, then the architect) and escalation target. */
  readonly fallback?: { readonly liveModels: readonly LiveModelInfo[]; readonly architect?: string; readonly prefs: LiveRolePreferences };
  /** The saved /maxcost ceiling: paid requests stop once the run's estimated spend reaches it (0: free models only). */
  readonly budgetUsd?: number;
  /** The saved /ajustes step cost (USD per premium request); absent: the default. */
  readonly maxStepUsd?: number;
  /** Whether web_search/web_fetch may reach the network (an offline sandbox says no); default yes. */
  readonly online?: () => boolean;
  /**
   * --allow-web: web_fetch may reach any public host. Without it, on the host and in a sandbox alike,
   * web_fetch reaches only the docs allowlist (tools/web-hosts.ts) plus `allowWebHosts`; web_search
   * (the fixed search engine) is always offered. web_fetch runs in this process, never in the sandbox.
   */
  readonly allowWeb?: boolean;
  /** --allow-web=<host,host>: these exact hosts too (normalized), on top of the allowlist. */
  readonly allowWebHosts?: readonly string[];
  /**
   * --allow-tests: on the host, let the project's tests and builds run (npm test, pytest, make…). They run
   * the code the AI may have just written, with the user's account, so without the flag -p refuses them
   * (PENDIENTE.md, user request 2026-12-06); a sandbox run never needs it.
   */
  readonly allowTests?: boolean;
  /**
   * The run's ChangeTracker, built by the caller with the project's shared write epoch (F4), so other
   * agents see what this run wrote and Auto here sees theirs. Absent: the session keeps its own.
   */
  readonly changes?: ChangeTracker;
  /** --max-requests: a hard request cap for the turn (never extended); a run stopped by it exits 6. */
  readonly maxRequests?: number;
  /** --max-time: wall-clock ms for the run; past it the run is aborted and exits 6. */
  readonly deadlineMs?: number;
}

/** A run stopped by --max-time or --max-requests (Codex's sandbox runner code). */
export const LIMIT_EXIT_CODE = 6;

export interface HeadlessResult {
  readonly code: number;
  readonly summary: TurnSummary;
  /** A project test or build was refused on the host because --allow-tests was not given. */
  readonly refusedProjectTask: boolean;
}

/** For the model: why web_fetch did not reach a host (a -p run has nobody to approve it). */
export const WEB_HOST_REFUSAL =
  "Not fetched: freevibe -p reaches only documentation hosts unless the run was started with --allow-web (or --allow-web=<hosts> naming this one). Continue without it, or tell the user which address you need.";

/** Which hosts web_fetch reaches in a -p run; everything else goes to askPermission, which refuses it. */
function headlessWebHosts(options: HeadlessOptions, ask: NonNullable<WebHostPolicy["ask"]>, onBlocked: () => void): WebHostPolicy {
  if (options.allowWeb === true) return { permits: () => true, ask, onBlocked };
  const extra = new Set((options.allowWebHosts ?? []).map(normalizeHost));
  return { permits: (host) => isDocsHost(host) || extra.has(normalizeHost(host)), ask, onBlocked, modelNote: webFetchNote([...extra]) };
}

/** Tells the model up front which hosts this run reaches, so a routine fetch elsewhere does not end it with exit 3. */
function webFetchNote(extra: readonly string[]): string {
  const named = extra.length > 0 ? `; also exactly ${extra.join(", ")}` : "";
  return `In this run it reaches only these documentation hosts and their subdomains: ${DOCS_HOSTS.join(", ")}${named}; any other host is refused and counts as a refused action, so do not try one.`;
}

/** For the model (English, like every tool result): why a test or build did not run on the host. */
export const PROJECT_TASK_REFUSAL =
  "Not run: tests and builds would run the code you may have just written on the user's computer, and freevibe -p runs them only with --allow-tests or --sandbox. Continue with the permitted actions only and tell the user how to run the tests.";

function wrapHostExecutor(hostExec: HostExecutor, allowed: (command: string) => boolean, onRefused: () => void): HostExecutor {
  return {
    ...hostExec,
    async run(request) {
      if (allowed(request.command)) return hostExec.run(request);
      onRefused();
      return { kind: "ran", result: markNotStarted({ exitCode: null, timedOut: false, interrupted: false, output: "Headless mode requires explicit permission for this exact command.", droppedBytes: 0, ms: 0 }) };
    },
  };
}

interface Deadline {
  readonly signal: AbortSignal;
  readonly expired: () => boolean;
  readonly clear: () => void;
}

/** The caller's signal, also aborted once `ms` pass (when given). */
function withDeadline(signal: AbortSignal | undefined, ms: number | undefined): Deadline {
  const abort = new AbortController();
  let expired = false;
  const onAbort = (): void => abort.abort();
  if (signal?.aborted === true) abort.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  const timer = ms === undefined ? undefined : setTimeout(() => { expired = true; abort.abort(); }, Math.max(0, ms));
  return {
    signal: abort.signal,
    expired: () => expired,
    clear: () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

function exitCode(summary: TurnSummary, refused: boolean, options: HeadlessOptions, deadline: Deadline): number {
  if (deadline.expired()) return LIMIT_EXIT_CODE;
  if (summary.stoppedBy === "quota") return 4;
  if (summary.stoppedBy === "step-cap" && options.maxRequests !== undefined) return LIMIT_EXIT_CODE;
  if (refused) return 3;
  return summary.stoppedBy === "done" ? 0 : 1;
}

export async function runHeadless(options: HeadlessOptions): Promise<HeadlessResult> {
  const { gateway } = options;
  const exactCommands = new Set(options.allowCommands ?? []);
  // Exact --allow-command values, plus each project task --allow-tests let through when it was asked.
  const approvedCommands = new Set(exactCommands);
  let refused = false;
  let refusedProjectTask = false;
  let windowRequested = false;
  const executor: Executor = options.executor.kind === "sandbox"
    ? options.executor
    : wrapHostExecutor(options.executor, (command) => approvedCommands.has(command), () => { refused = true; });
  const host: AgentHost = {
    autonomous: true,
    escalate(signal) {
      options.onEscalate?.(signal);
    },
    emit(event) {
      if (event.type === "tool-end" && event.declined) refused = true;
      if (event.type === "answer" && event.privacy === "local" && !windowRequested) {
        windowRequested = true;
        void gateway.refreshLocalWindow();
      }
      options.emit?.(event);
    },
    async askPermission(request) {
      if (request.kind === "web") {
        refused = true;
        return { kind: "deny", note: WEB_HOST_REFUSAL };
      }
      if (request.kind === "file" ? options.allowEdits === true : exactCommands.has(request.command)) return { kind: "allow" };
      const projectTask = request.kind === "command" && isPlainProjectTask(request.classification);
      if (projectTask && options.allowTests === true) {
        approvedCommands.add(request.command);
        return { kind: "allow" };
      }
      refused = true;
      if (projectTask) {
        refusedProjectTask = true;
        return { kind: "deny", note: PROJECT_TASK_REFUSAL };
      }
      return { kind: "deny", note: "This action was not allowed. Continue with the permitted actions only." };
    },
    async ask() {
      return { kind: "stop" };
    },
  };
  const fallback = options.fallback;
  const stepUsd = options.maxStepUsd;
  const windowModels = options.liveModels ?? fallback?.liveModels ?? [];
  // The same setup as the app: window, prices, privacy, fallback chain, the /maxcost ceiling and web tools.
  // The same build as the app (service/session-factory.ts); every option here is headless's own.
  const session = await buildAgentSession({
    setup: {
      gateway,
      windowModels: () => windowModels,
      spend: createSpendMeter(savedCeiling(options.budgetUsd)),
      ...(stepUsd === undefined ? {} : { maxStepUsd: () => stepUsd }),
      ...(fallback === undefined ? {} : { fallback: { liveModels: () => fallback.liveModels, prefs: () => fallback.prefs, architect: () => fallback.architect } }),
    },
    options: {
      executor,
      host,
      lang: options.lang,
      model: options.model,
      mode: headlessSessionMode(options.executor.kind, options.mode),
      ...(options.autoApproval ? { autoApproval: options.autoApproval } : {}),
      shell: options.shell ?? resolveShell(),
      stepCap: options.maxRequests ?? options.stepCap,
      ...(options.maxRequests === undefined ? {} : { stepCapHard: true }),
      history: options.history,
      writer: options.writer,
      ...(options.changes ? { changes: options.changes } : {}),
      extraTools: webTools(options.online ?? (() => true), headlessWebHosts(options, (request) => host.askPermission(request), () => { refused = true; })),
    },
  });
  const deadline = withDeadline(options.signal, options.deadlineMs);
  try {
    const summary = await session.runTurn(options.prompt, deadline.signal);
    return { code: exitCode(summary, refused, options, deadline), summary, refusedProjectTask };
  } finally {
    deadline.clear();
    session.close();
  }
}
