import { markNotStarted, resolveShell, type ShellSpec } from "./exec/shell.js";
import type { EmbeddedGateway } from "./gateway/embedded.js";
import { isPlainProjectTask } from "./permissions/policy.js";
import type { Executor, HostExecutor, SandboxCommandAutoApproval } from "./sandbox/types.js";
import type { SessionWriter } from "./session-store.js";
import type { WindowModelInfo } from "./session-window.js";
import type { LiveRolePreferences } from "./orchestrator/live-scoring.js";
import { gatewayFreeCheck, webTools } from "./session-setup.js";
import { gatewayPrivacyInput } from "./model-privacy.js";
import { advisorCandidates } from "./orchestrator/fallback-chain.js";
import { helperTools } from "./orchestrator/helper-tools.js";
import type { AgentRole, RoleAssignments } from "./orchestrator/roles.js";
import { helperModels } from "./service/helper-privacy.js";
import { DEFAULT_MAX_STEP_USD, gatewayModelProfile, gatewayModelTargets } from "./session-window.js";
import type { ChangeTracker } from "./permissions/changes.js";
import { buildAgentSession, headlessSessionMode } from "./service/session-factory.js";
import { createSpendMeter, savedCeiling, type Billing, type SpendMeter } from "./spend.js";
import type { WebHostPolicy } from "./tools/web.js";
import { DOCS_HOSTS, isDocsHost, normalizeHost } from "./tools/web-hosts.js";
import type { LiveModelInfo } from "../providers/live-catalog.js";
import type { Redactor, Transport, AgentEvent, AgentHost, EscalationSignal, HistoryEntry, LoopError, PermissionMode, PermissionRequest, Tool, TurnSummary } from "./types.js";
import type { Lang } from "../lib/lang.js";

export interface HeadlessOptions {
  /** A verified, single managed account turn. Never enable native tools or inherit gateway fallback. */
  readonly accountTurn?: { readonly model: string; readonly open: (filter: Redactor) => Transport };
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
  /**
   * The saved team (/roles, /advisor, /subtasks), so `-p` has the same helpers as the app: ask_advisor when
   * the advisor is on and run_subtask when subtasks are. A subtask asks headless's own permission rules
   * (--allow-edits, --allow-command, --allow-tests), never wider ones. Absent: no helper tools. With
   * `maxRequests` there are none either: a helper's requests are not counted by the cap.
   */
  readonly team?: HeadlessTeam;
  /**
   * --max-requests: a hard request cap for the turn (never extended); a run stopped by it exits 6. The
   * run gets no helper tools (ask_advisor, run_subtask), as in v0.3.4, so the cap covers every request.
   */
  readonly maxRequests?: number;
  /** --max-time: wall-clock ms for the run; past it the run is aborted and exits 6. */
  readonly deadlineMs?: number;
  /**
   * One model for everything (the model team off): a long 429 ends the run in error (exit 1) instead of
   * as quota (exit 4), and nothing falls back to another model. Nobody is asked either way.
   */
  readonly singleModel?: boolean;
}

export interface HeadlessTeam {
  readonly roles: RoleAssignments;
  readonly autoAdvisor: boolean;
  readonly autoSubtasks: boolean;
}

/** A run stopped by --max-time or --max-requests (Codex's sandbox runner code). */
export const LIMIT_EXIT_CODE = 6;

export interface HeadlessResult {
  readonly code: number;
  readonly summary: TurnSummary;
  /** A project test or build was refused on the host because --allow-tests was not given. */
  readonly refusedProjectTask: boolean;
  /**
   * What else the run was not allowed to do, each once, in order: a command as the model wrote it, a file's
   * path, a web host. Untrusted text (the model's): the caller redacts and sanitizes it before printing.
   */
  readonly refusedActions: readonly string[];
  /** Why the turn ended in error, when it did (the loop's last `error` event). */
  readonly error?: LoopError;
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
  "Not run: tests and builds would run the code you may have just written on the user's computer, and freevibe -p runs them only with --allow-tests or --sandbox. Continue with the permitted actions only and tell the user how to run the tests. In your answer say it was not allowed in this run (it needs --allow-tests), not that the user declined it.";

/**
 * For the model: any other action this run was not started with the option for (a5#12). The tool result
 * reaches the model after "The user declined…", so the note says first that nobody did.
 */
export const ACTION_REFUSAL =
  "Automatic reply from freevibe -p: nobody declined this by hand. This unattended run was started without the option that permits the action (--allow-command \"<the exact command>\" for a command, --allow-edits for file edits). Continue with the permitted actions only. In your answer say it was not allowed in this run and name the option, not that the user declined it.";

/** How a refused request is named on stderr. */
function refusedLabel(request: PermissionRequest): string {
  if (request.kind === "command") return request.command;
  if (request.kind === "mcp") return "MCP · " + request.tool;
  return request.kind === "file" ? request.diff.path : request.host;
}

function wrapHostExecutor(hostExec: HostExecutor, allowed: (command: string) => boolean, onRefused: (command: string) => void): HostExecutor {
  return {
    ...hostExec,
    async run(request) {
      if (allowed(request.command)) return hostExec.run(request);
      onRefused(request.command);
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

interface HeadlessHelperInput {
  readonly options: HeadlessOptions;
  readonly team: HeadlessTeam;
  readonly executor: Executor;
  readonly host: AgentHost;
  readonly spend: SpendMeter;
  readonly windowModels: readonly WindowModelInfo[];
  readonly sessionModel: () => string;
  readonly web: () => readonly Tool<unknown>[];
}

/**
 * ask_advisor and run_subtask for a `-p` run, built by the app's own factory (orchestrator/helper-tools.ts).
 * The child of a subtask runs on this run's executor and asks this run's askPermission, so it can do
 * exactly what the run was allowed to do. It bills the run's one meter (/maxcost) and nobody is asked
 * the $5 question: a `-p` run has no one to answer it.
 */
function headlessHelperTools(input: HeadlessHelperInput): readonly Tool<unknown>[] {
  const { options, team, host } = input;
  const { gateway } = options;
  const privacy = gatewayPrivacyInput(gateway);
  const stepUsd = options.maxStepUsd ?? DEFAULT_MAX_STEP_USD;
  const check = gatewayFreeCheck(gateway, () => input.windowModels);
  const billing: Billing = { meter: input.spend, ...check };
  const role = (name: AgentRole): string | undefined => team.roles[name];
  const helpers = helperModels({ sessionModel: input.sessionModel, runtime: () => gateway.runtime(), resolveRole: role, privacyOf: privacy.privacyOf, localInfo: () => gateway.localInfo() });
  const fallback = options.fallback;
  return helperTools({
    autoAdvisor: team.autoAdvisor,
    autoSubtasks: team.autoSubtasks,
    transport: gateway.transport,
    helpers,
    billing,
    sessionModel: input.sessionModel,
    loopAdvisors: (coder) => fallback === undefined
      ? []
      : helpers.advisors(advisorCandidates({ coder, liveModels: fallback.liveModels, advisor: role("advisor"), prefs: fallback.prefs, ...privacy })),
    emit: (event) => host.emit(event),
    child: {
      executor: input.executor,
      transport: gateway.transport,
      upstream: gateway.upstream,
      globalSecrets: gateway.secrets(),
      lang: options.lang,
      shell: options.shell ?? resolveShell(),
      ...(options.changes ? { changes: options.changes } : {}),
      ...(options.autoApproval ? { autoApproval: options.autoApproval } : {}),
      bench: gateway.bench,
      window: (target) => gatewayModelProfile(gateway, target, input.windowModels, stepUsd).window,
      freeModel: check.freeModel,
      paidModel: check.paidModel,
      routeCandidates: (model) => gatewayModelTargets(gateway, model),
      extraTools: input.web(),
      spend: input.spend,
      costOf: check.costOf,
      askPermission: (request) => host.askPermission(request),
    },
  });
}

export async function runHeadless(options: HeadlessOptions): Promise<HeadlessResult> {
  const { gateway } = options;
  const exactCommands = new Set(options.allowCommands ?? []);
  // Exact --allow-command values, plus each project task --allow-tests let through when it was asked.
  const approvedCommands = new Set(exactCommands);
  let refused = false;
  const refusedActions = new Set<string>();
  let refusedProjectTask = false;
  let windowRequested = false;
  let failure: LoopError | undefined;
  const executor: Executor = options.executor.kind === "sandbox"
    ? options.executor
    : wrapHostExecutor(options.executor, (command) => approvedCommands.has(command), (command) => { refused = true; refusedActions.add(command); });
  const host: AgentHost = {
    autonomous: true,
    escalate(signal) {
      options.onEscalate?.(signal);
    },
    emit(event) {
      if (event.type === "tool-end" && event.declined) refused = true;
      if (event.type === "error") failure = event.error;
      if (event.type === "answer" && event.privacy === "local" && !windowRequested) {
        windowRequested = true;
        void gateway.refreshLocalWindow();
      }
      options.emit?.(event);
    },
    async askPermission(request) {
      if (request.kind === "mcp" || request.kind === "web") {
        refused = true;
        refusedActions.add(refusedLabel(request));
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
      refusedActions.add(refusedLabel(request));
      return { kind: "deny", note: ACTION_REFUSAL };
    },
    async ask() {
      return { kind: "stop" };
    },
  };
  const fallback = options.fallback;
  const stepUsd = options.maxStepUsd;
  const windowModels = options.liveModels ?? fallback?.liveModels ?? [];
  // One meter for the run: the session, the advisor and every subtask bill it, so /maxcost holds for all.
  const spend = createSpendMeter(savedCeiling(options.budgetUsd));
  const web = (): readonly Tool<unknown>[] => webTools(options.online ?? (() => true), headlessWebHosts(options, (request) => host.askPermission(request), () => { refused = true; }));
  // The helper tools are built before the session they belong to: they read its model through this cell.
  const live: { session?: { readonly model: () => string } } = {};
  const team = options.team;
  // Under --max-requests no helper is registered: their requests would not count against the hard cap.
  const helpers = team === undefined || options.maxRequests !== undefined
    ? []
    : headlessHelperTools({ options, team, executor, host, spend, windowModels, sessionModel: () => live.session?.model() ?? options.model ?? "", web });
  // The same setup as the app: window, prices, privacy, fallback chain, the /maxcost ceiling and web tools.
  // The same build as the app (service/session-factory.ts); every option here is headless's own.
  const session = await buildAgentSession({
    setup: {
      gateway,
      windowModels: () => windowModels,
      spend,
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
      extraTools: [...web(), ...helpers],
      ...(options.singleModel === true ? { singleModel: true } : {}),
    },
  });
  live.session = session;
  const deadline = withDeadline(options.signal, options.deadlineMs);
  try {
    const plan = options.accountTurn;
    const summary = await session.runTurn(options.prompt, deadline.signal, plan && {
      model: plan.model, transport: plan.open(session.redactor), mode: "ask", nativeProject: false,
    });
    const ended = summary.stoppedBy === "error" && failure !== undefined ? { error: failure } : {};
    return { code: exitCode(summary, refused, options, deadline), summary, refusedProjectTask, refusedActions: [...refusedActions], ...ended };
  } finally {
    deadline.clear();
    session.close();
  }
}
