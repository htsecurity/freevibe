import { totalmem } from "node:os";
import type { ApplyReviewOutcome } from "../agent/service/sandbox-apply.js";
import { buildStatusSnapshot, factsFor, type StatusInput, type StatusSnapshot } from "../agent/service/status.js";
import { transcriptFromHistory, type TranscriptItem } from "../agent/service/transcript.js";
import type { EmbeddedGateway } from "../agent/gateway/embedded.js";
import type { AgentSession } from "../agent/loop.js";
import { DEFAULT_MAX_STEP_USD, gatewayModelProfile, gatewayModelTargets, type SessionTarget } from "../agent/session-window.js";
import { createSessionStore, type SessionWriter } from "../agent/session-store.js";
import { createHostExecutor } from "../agent/exec/host-executor.js";
import { classifierShellFor, resolveShell } from "../agent/exec/shell.js";
import type { createUndoJournal } from "../agent/undo.js";
import { createSecretSet } from "../agent/fs/secret-set.js";
import { autoAssignRoles, resolveRoleModel, type AgentRole, type RoleAssignments } from "../agent/orchestrator/roles.js";
import { appStartCoder, singleStartModel } from "../agent/orchestrator/session-roles.js";
import { allowedWithoutTeam, catalogFreeRefs, MODEL_TEAM_COPY, teamOn } from "../agent/orchestrator/model-team.js";
import { assignRolesFromLive, type LiveRolePreferences } from "../agent/orchestrator/live-scoring.js";
import { gatewayPrivacyInput } from "../agent/model-privacy.js";
import { advisorCandidates, isPinnedModel } from "../agent/orchestrator/fallback-chain.js";
import { type ChangeTracker, type OtherAgent, type SharedWritesView } from "../agent/permissions/changes.js";
import { gatewayCost, gatewayFreeCheck, webTools } from "../agent/session-setup.js";
import { openAgentSession, openingModeFor, sessionModelFor } from "../agent/service/session-factory.js";
import { createAgentService, type AgentService } from "../agent/service/agent-service.js";
import { ActivityAbortedError, ServiceClosedError } from "../agent/service/activity.js";
import { RestartFailedError, type ResumeOutcome } from "../agent/service/session-lifecycle.js";
import type { Localized } from "../catalog/schema.js";
import { otherAgentName, type QuotaCardFacts } from "../agent/service/cards.js";
import { TUI_CLIENT, type PendingPrompt } from "../agent/service/prompt-broker.js";
import type { ActivityKind, ServiceEvent } from "../agent/service/service-event.js";
import { discoverAllReadyModels, type LiveModelInfo } from "../providers/live-catalog.js";
import { freevibePaths } from "../lib/paths.js";
import { createSandboxCommandAutoApproval } from "../agent/permissions/policy.js";
import { isMintedExecutor } from "../agent/sandbox/executor.js";
import { isMintedLease } from "../agent/sandbox/probe.js";
import type { OpenSandboxResult } from "../agent/sandbox/session.js";
import { helperTools } from "../agent/orchestrator/helper-tools.js";
import type { WebHostPolicy } from "../agent/tools/web.js";
import { isDocsHost } from "../agent/tools/web-hosts.js";
import { turnEndingAsk } from "../agent/subtask-child.js";
import { createSpendCheckpoint, createSpendMeter, reachableModels, savedCeiling, type Billing, type SpendMeter } from "../agent/spend.js";
import { SessionStatsTracker } from "../agent/stats.js";
import type { AgentEvent, AgentHost, AnswerOrigin, EffortLevel, HistoryEntry, LoopAnswer, LoopQuestion, Notice, PermissionDecision, PermissionMode, PermissionRequest, Redactor, Tool, TurnSummary } from "../agent/types.js";
import type { HostExecutor } from "../agent/sandbox/types.js";
import type { Command } from "../commands/types.js";
import { allProviderEnvNames } from "../gateway/targets.js";
import { getLang, shouldOfferSpanish, tr } from "../lib/lang.js";
import { collectAttachments } from "../agent/service/attachments.js";
import type { GoalResult, SpendingPort } from "../agent/service/spending-control.js";
import { createAdvisorPort, type AdvisorResult } from "../agent/service/advisor-control.js";
import type { ActionResult } from "../agent/service/action-result.js";
import { consentFor } from "../agent/service/consent.js";
import { buildPlan } from "../agent/service/plan-build.js";
import type { PlanChange, PlanPort, PlanRequest, PlanResult } from "../agent/service/plan-control.js";
import { runUserShell } from "../agent/service/shell.js";
import { WRITE_EPOCH_COPY } from "../agent/service/copy-notices.js";
import { epochFailureReason } from "./epoch-failure.js";
import { GRANTS_CLEARED_NOTICE, MODEL_FAILED_COPY, OUTSIDE_COMPUTER_NOTICE, PERMISSION_COPY, QUEUE_COPY, SANDBOX_COPY, sandboxFailureText } from "../agent/service/copy.js";
import { listAllLocalModels, probedLocalChoice, rememberLocalPick, type LocalModelsState } from "../agent/service/local-models.js";
import { stripTerminal } from "../lib/sanitize.js";
import { EMPTY_SAFE, ui, uiFormat, type SafeText } from "../lib/safe-text.js";
import { readyProviders, hasKey } from "../providers/readiness.js";
import { sameModel } from "../providers/ollama.js";
import { renderMarkdown } from "../tui/markdown.js";
import { EMPTY_LIVE, type InputOptions, type InputResult, type Screen } from "../tui/screen.js";
import type { RichScreen } from "../tui/rich-screen.js";
import { createTheme, themeOptions, type ThemeChoice } from "../tui/theme.js";
import type { PrivacyClass } from "../usage/types.js";
import { VERSION } from "../version.js";
import { sandboxInUse, sessionInOtherProcess } from "./views/in-use.js";
import { updateAppState, withRecentModel, type AppState } from "./app-state.js";
import { openInputHistory } from "./input-history.js";
import { classifyInput, completeSlash, completeFile, SLASH_ALIASES, unknownCommandText } from "./slash.js";
import { customCommandsFor, runCustomCommand } from "./custom-commands.js";
import { instructionsHeader } from "../agent/instructions.js";
import type { SessionToolsPort } from "../agent/service/session-tools.js";
import { TOOLS_COPY } from "../agent/service/copy-tools.js";
import { entryChars, estimateTokens } from "../agent/context.js";
import { LINE_STATUS_TICK_MS, startStatusTicker, STATUS_TICK_MS } from "./status-ticker.js";
import { suspendCommand } from "./suspend.js";
import { helperModels, type HelperModels } from "./helper-models.js";
import { queuePreviews, type TurnOutcome } from "./type-ahead.js";
import { appUsageRows, statusMeters } from "./usage.js";
import { footerLines } from "./views/footer.js";
import { indented, label as safeLabel, modelName, unreachable, type ModelFacts, type ViewContext } from "./views/format.js";
import { fullDiffLines, permissionPrompt, permissionScrollback, placePermissionPrompt, type PermissionChoice } from "./views/permission-prompt.js";
import { quotaCardPrompt } from "./views/quota-card.js";
import { applyReviewLines } from "./views/apply-review.js";
import { cardPrompt } from "./views/card-prompt.js";
import { answerChanged, answerLines, answerTag, answerWidth, countdownStatus, eventLines, noticeLines, hostCommandsNoticeLines, privacyNoticeOnce, questionPrompt, slowWaitHint, thinkingStatus, thoughtBlockLines, turnSummaryLines, userLines, waitingStatus, writingStatus } from "./views/turn.js";
import { MAX_OUTPUT_TAIL, toolCardLines, type ToolCard } from "./views/tool-card.js";
import { welcomeLines } from "./views/welcome.js";
import { commandHint, commandState } from "../lib/command-install.js";
import { handoffLines } from "./views/handoff.js";
import { EMPTY_HANDOFF, handoffOf, noteCommand, noteFiles, noteObjective, previousSession, recentSession, seedHandoff, type HandoffState } from "./handoff.js";
import { runSlash } from "./commands/index.js";
import { autoHostNotice, sessionModeCommand } from "./commands/mode.js";
import { keyOffers } from "./commands/model-select.js";
import { AnswerPrinter, type Thought } from "./answer-printer.js";
import { gitBranch } from "./git-branch.js";

export interface ControllerOptions {
  readonly gateway: EmbeddedGateway;
  readonly screen: Screen;
  readonly root: string;
  readonly displayRoot: string;
  readonly chatOnly: boolean;
  readonly subfolder: boolean;
  readonly state: AppState;
  readonly mode?: PermissionMode;
  readonly model?: string;
  readonly continueLast?: boolean;
  readonly sandbox?: boolean;
  readonly sandboxNet?: "online" | "offline";
  readonly sandboxFresh?: boolean;
  /** `freevibe "task"`: submitted as the first input, as if typed. */
  readonly firstPrompt?: string;
  /** `--accept-all`: after the welcome lines, Accept all's own card (as `/modo aceptar-todo`); Cancel keeps the opening mode. */
  readonly acceptAll?: boolean;
  /** The project's cross-process write epoch (lib/write-epoch.ts), from this run's presence marker (F4). */
  readonly sharedWrites?: SharedWritesView;
  /**
   * List the local models in the background whenever a session opens (localModels, not awaited). Only the
   * interactive app sets it (main.ts): a test controller sends nothing to a local port by itself.
   */
  readonly refreshLocalModels?: boolean;
}

/** `savedTheme` is the /theme setting from app.json; FREEVIBE_THEME still wins over it. */
export function viewContext(screen: Screen, savedTheme?: ThemeChoice): ViewContext {
  return {
    width: Math.max(1, screen.columns() - 1), now: Date.now(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    theme: createTheme(themeOptions({ env: process.env, platform: process.platform, isTTY: process.stdout.isTTY === true, mode: screen.kind, ...(savedTheme !== undefined ? { saved: savedTheme } : {}) })),
  };
}

export function hostExecutorFor(options: Pick<ControllerOptions, "gateway" | "root" | "state">): Promise<HostExecutor> {
  const { gateway, root, state } = options;
  return createHostExecutor({ root, shell: resolveShell({ override: state.shell }), providerEnvNames: allProviderEnvNames(gateway.runtime().catalog), secretValues: gateway.secrets() });
}

function rich(screen: Screen): screen is RichScreen {
  return "chooseFitted" in screen;
}

/** The quota card's retry when the provider named no reset time (freevibe's own wait). */
const QUOTA_RETRY_MS = 60_000;
const NO_APPROVAL = Object.freeze({ approved: false, diffShown: false });
/** A sandbox failure sentence is one short line of our own words; this only bounds it. */
const MAX_FAILURE_LINE = 300;

export class AppController {
  readonly screen: Screen;
  readonly gateway: EmbeddedGateway;
  readonly root: string;
  readonly displayRoot: string;
  readonly chatOnly: boolean;
  readonly timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  state: AppState;
  session!: AgentSession;
  writer: SessionWriter | undefined;
  journal: ReturnType<typeof createUndoJournal> | undefined;
  store: ReturnType<typeof createSessionStore>;
  lastSandboxCommand: string | undefined;
  /** The open sandbox session (the service's switch owns it, S9), or undefined on the host. */
  get sandboxSession(): Extract<OpenSandboxResult, { ok: true }> | undefined {
    return this.service.sandbox.current();
  }
  /** One spend counter and ceiling for the whole app run: every session it opens (reopen, subtasks, advisor) bills it. */
  readonly spend: SpendMeter;
  /** Session stats; its cost total is the spend meter's, so /estadisticas and the footer agree. */
  readonly stats: SessionStatsTracker;
  /** Every live model of every connected API (prices included), refreshed when the session opens. */
  liveModels: readonly LiveModelInfo[] = [];
  pendingNote: string | undefined;
  stopped = false;
  /** The broker prompt this TUI is drawing now: closed elsewhere (another client, abort), its card is dismissed. */
  #shownPrompt: string | undefined;
  #status: SafeText | undefined;
  /** What the spinner is timing (thinking or waiting for a provider); render() turns it into the status with a live clock. */
  #phase: { readonly kind: "thinking"; readonly since: number } | { readonly kind: "waiting"; readonly since: number; readonly target: { readonly provider: string; readonly model: string } } | undefined;
  /** The model of the last upstream attempt this turn: the one actually thinking (a route alias says less). */
  #attemptModel: { readonly provider: string; readonly model: string } | undefined;
  #latest: { origin: AnswerOrigin; privacy: PrivacyClass } | undefined;
  #notice: Notice | undefined;
  #summary: TurnSummary | undefined;
  #requests = 0;
  #holdBack = 100;
  #cards = new Map<string, ToolCard>();
  /** The running call's permission prompt: approved, and whether its whole diff already went to the scrollback. Calls run one at a time. */
  #approval: { readonly approved: boolean; readonly diffShown: boolean } = NO_APPROVAL;
  #spinning = false;
  #needsKeys = false;
  /** «Elegir otro modelo…» on a failure card (`action open-models`): /modelo opens once the turn has ended. */
  #needsModels = false;
  #localWindowRequested = false;
  /** The premium-window cost notice shows once per app session, across reopened agent sessions. */
  #premiumNoticeShown = false;
  /** The "$5 spent, go on?" checkpoint (premium cost fix item 5), shared by every session this app opens. */
  readonly #spendCheckpoint = createSpendCheckpoint();
  #theme: ViewContext["theme"];
  /** Orders the scrollback of a turn: thought line, answer text, then tool cards (answer-printer.ts). */
  #printer: AnswerPrinter;
  #webWarned = false;
  /**
   * The shared session seam (agent/service/agent-service.ts): every permission and question is a broker
   * prompt this controller renders; core events reach it raw through `local`, remote clients redacted.
   */
  readonly service: AgentService;
  /** The project's secrets (the store's redactor): what the service redacts with before a session exists. */
  #secrets: Redactor;
  /** Providers whose privacy notice was already printed this session (one notice each). */
  #privacyNoticed: ReadonlySet<string> = new Set<string>();
  /** The host-commands line (hostCommandsNoticeLines) was printed this session. */
  #hostCommandsNoted = false;
  #shellNetWarned = false;
  /** What the turn-end handoff block is built from (objective, files, last failing command). */
  #handoff: HandoffState = EMPTY_HANDOFF;
  /** The status line shows a tool call being written (cleared when the answer or the call ends). */
  #writing = false;
  /** Runs one input (the loop body): set by run(); the service's input queue calls it for each input in turn. */
  #dispatchInput: ((text: string) => Promise<void>) | undefined;
  /** The input box's options (history, completion, keys), shared by readInput and the type-ahead composer. */
  #inputOptions: InputOptions | undefined;
  /** Queued messages held back after a turn that did not finish; the next input box opens with them. */
  #heldDraft: string | undefined;
  /** The start model the session opened on by itself (team off, no model of the project's): the welcome names it. */
  #startModel: string | undefined;
  /** --model named a route the team off cannot run: the welcome says so once. */
  #routeRefused = false;
  /** Team off and no free model anywhere: the session opened on DEFAULT_MODEL, and nothing is sent to it until a model is picked. */
  #noStartModel = false;
  /** The last local listing (localModels): localChoice reads it; /modelo and /local refresh it when they open. */
  #localModels: LocalModelsState | undefined;

  constructor(readonly options: ControllerOptions) {
    this.screen = options.screen;
    this.gateway = options.gateway;
    this.root = options.root;
    this.displayRoot = options.displayRoot;
    this.chatOnly = options.chatOnly;
    this.state = options.state;
    this.spend = createSpendMeter(savedCeiling(options.state.budgetUsd));
    // Rows priced like the meter (cache writes, OpenRouter's reported cost), so they add up to it.
    this.stats = new SessionStatsTracker(Date.now(), () => this.spend.spent(), gatewayCost(this.gateway));
    this.#theme = viewContext(this.screen, options.state.theme).theme;
    this.#printer = new AnswerPrinter({
      view: () => this.view(),
      clean: (text) => stripTerminal(this.session.redactor.redact(stripTerminal(text))),
      commit: (lines) => this.commit(...lines),
      now: () => Date.now(),
    });
    this.#secrets = createSecretSet({ projectRoot: this.root, globalSecrets: this.gateway.secrets() });
    this.store = createSessionStore({ redactor: this.#secrets });
    this.service = createAgentService({
      scope: { kind: "project", pid: this.root },
      redactor: () => this.session?.redactor ?? this.#secrets,
      timeZone: this.timeZone,
      quotaFacts: (question, now) => this.#quotaFacts(question, now),
      session: () => this.writer?.id,
      // One ChangeTracker for the whole run, owned by the service: every session it opens shares it.
      changes: options.sharedWrites ? { shared: options.sharedWrites } : {},
      sessions: {
        root: this.root,
        chatOnly: this.chatOnly,
        open: (history, writer, preserveGrants) => this.#openSession(history, writer, preserveGrants),
        current: () => (this.session ? { id: this.writer?.id, history: this.session.history() } : undefined),
        store: () => this.store,
        restart: () => this.#restartGateway(),
        enterSandbox: () => this.enterSandbox({ fresh: this.options.sandboxFresh, network: this.options.sandboxNet }),
      },
      dispatch: (text) => this.#dispatch(text),
      drainFacts: () => ({ writes: this.#tracker.writes(), shellOnHost: this.sandboxSession === undefined }),
      modes: {
        current: () => this.session?.mode(),
        // A mode the user picks (/modo, Shift+Tab, /ajustes) is theirs: it survives leaving the sandbox.
        apply: (mode) => { this.session.setMode(mode); },
        executor: () => (this.sandboxSession === undefined ? "host" : "sandbox"),
        chatOnly: this.chatOnly,
        clearGrants: () => {
          const cleared = this.session.grants.list().length;
          this.session.grants.clear();
          return cleared;
        },
      },
      models: {
        current: () => this.session?.model(),
        live: () => this.liveModels,
        offers: () => keyOffers(this, Date.now()),
        runtime: () => this.gateway.runtime(),
        apply: (ref, pin) => this.#applyModel(ref, pin),
        rememberLocal: (ref) => rememberLocalPick(ref, this.gateway.runtime()),
        localReady: () => this.gateway.localInfo()?.capabilities.includes("tools") ?? false,
      },
      snapshot: () => (this.session ? this.#statusSnapshot(this.#meters(Date.now())) : undefined),
      tools: this.#toolsPort(),
      spending: this.#spendingPort(),
      plans: this.#planPort(),
      advisor: createAdvisorPort({
        open: () => this.session !== undefined,
        sessionModel: () => this.session.model(),
        advisorRole: () => this.resolveRole("advisor"),
        runtime: () => this.gateway.runtime(),
        seams: () => ({ privacyOf: gatewayPrivacyInput(this.gateway).privacyOf, localInfo: this.gateway.localInfo() }),
        transport: this.gateway.transport,
        billing: () => this.billing(),
        stats: { recordRequestDone: (event, role) => this.stats.recordRequestDone(event, role), observeEvent: (event) => this.stats.observeEvent(event) },
        activity: (work) => this.activity(work, "advisor"),
      }),
      // Sandbox open and apply, shared with the web: the service's switch owns the open sandbox (S9).
      sandbox: {
        root: this.root, chatOnly: this.chatOnly, gatewayPort: () => this.gateway.port(),
        session: {
          reopen: () => this.open(this.session?.history() ?? [], this.writer, true),
          savedNetwork: () => this.state.sandboxNetwork,
          savedMode: () => this.state.mode,
          explicitMode: () => this.options.mode !== undefined,
        },
      },
      local: {
        onAgentEvent: (event) => this.#renderEvent(event),
        onServiceEvent: (event) => this.#onServiceEvent(event),
        onPrompt: (prompt) => { void this.#showPrompt(prompt); },
      },
    });
  }

  /** What the AI wrote since the user last let the project's code run (permissions/changes.ts): the service's one tracker. */
  get #tracker(): ChangeTracker {
    return this.service.changes;
  }

  view(): ViewContext {
    return { theme: this.#theme, width: Math.max(1, this.screen.columns() - 1), now: Date.now(), timeZone: this.timeZone };
  }

  get instructions() {
    return this.session.instructions.included.map(({ rel, text }) => ({ name: rel, bytes: Buffer.byteLength(text) }));
  }

  /**
   * Every live model of the connected APIs, ranked with the public market data (cached in memory
   * for 5 minutes and on disk for 6 hours, so opening a session stays fast).
   */
  async discoverModels(forceRefresh = false): Promise<readonly LiveModelInfo[]> {
    const models = await discoverAllReadyModels(this.gateway.runtime(), {
      localInfo: this.gateway.localInfo(),
      marketCacheDir: freevibePaths().cache,
      ...(forceRefresh ? { forceRefresh: true } : {}),
    });
    this.liveModels = models;
    return models;
  }

  /**
   * Every local model (Ollama's and the custom local servers'), each with why it cannot be used when it
   * cannot, within LOCAL_LIST_TIMEOUT_MS; the result is kept for localChoice. Tests replace it, like discoverModels.
   */
  async localModels(): Promise<LocalModelsState> {
    const listed = await listAllLocalModels(this.gateway.runtime(), { totalMemBytes: totalmem() });
    this.#localModels = listed;
    return listed;
  }

  /** The background listing at session open: never awaited, so the welcome and the first turn do not wait for it. */
  #refreshLocalModels(): void {
    void this.localModels().then((listed) => { this.#localModels = listed; }, () => undefined);
  }

  /** W of the model a session uses: live discovery, then the catalog; the local window only for local models. */
  sessionWindow(target: SessionTarget): number | undefined {
    return gatewayModelProfile(this.gateway, target, this.liveModels, this.maxStepUsd()).window;
  }

  /** Whether a session model is free (live pricing, else a `:free` id); paid models never hear about free limits. */
  sessionModelFree(model: string): boolean {
    return gatewayModelProfile(this.gateway, { model }, this.liveModels, this.maxStepUsd()).free;
  }

  /** Input price of a premium session model (cost-sized window, A3 item 5); undefined for every other model. */
  sessionPremiumInput(model: string): number | undefined {
    return gatewayModelProfile(this.gateway, { model }, this.liveModels, this.maxStepUsd()).premiumInputPer1M;
  }

  /** The /ajustes step cost: USD one premium request may cost (sizes its window). */
  maxStepUsd(): number {
    return this.state.maxStepUsd ?? DEFAULT_MAX_STEP_USD;
  }

  roleAssignments(): RoleAssignments {
    const runtime = this.gateway.runtime();
    const auto = this.liveModels.length > 0
      ? assignRolesFromLive(this.liveModels, {
          preference: this.state.tierPreference,
          ...(this.state.budgetUsd !== undefined ? { budgetUsd: this.state.budgetUsd } : {}),
          wantsCheapPremium: true,
          efforts: [this.state.effort],
        }, autoAssignRoles(runtime, { localInfo: this.gateway.localInfo(), preference: this.state.tierPreference }))
      : autoAssignRoles(runtime, { localInfo: this.gateway.localInfo(), preference: this.state.tierPreference });
    return {
      architect: this.state.roleModels.architect ?? auto.architect,
      coder: this.state.roleModels.coder ?? auto.coder,
      advisor: this.state.roleModels.advisor ?? auto.advisor,
      worker: this.state.roleModels.worker ?? auto.worker,
      reviewer: this.state.roleModels.reviewer ?? auto.reviewer,
    };
  }

  /** With the team off every role is the session's one model (undefined before a session exists). */
  resolveRole(role: AgentRole): string | undefined {
    if (!teamOn(this.state)) return this.session?.model();
    const explicit = this.state.roleModels[role];
    if (explicit) return resolveRoleModel(role, this.state.roleModels, this.gateway.runtime(), {
      localInfo: this.gateway.localInfo(),
      preference: this.state.tierPreference,
    });
    return this.roleAssignments()[role];
  }

  /** The coder a new session starts on, and the one /roles names: never an automatic paid one without a cap (S7-R2-04, S7-R3-04, appStartCoder). */
  startCoder(): string | undefined {
    const localInfo = this.gateway.localInfo();
    return appStartCoder({ runtime: this.gateway.runtime(), liveModels: this.liveModels, ...(localInfo ? { localInfo } : {}), state: this.state, coder: this.resolveRole("coder") });
  }

  sandboxState(): "online" | "offline" | undefined {
    if (!this.sandboxSession) return undefined;
    return this.sandboxSession.networkMode() === "bridge" ? "online" : "offline";
  }

  async enterSandbox(opts: { readonly fresh?: boolean; readonly network?: "online" | "offline" } = {}): Promise<boolean> {
    const sandbox = this.service.sandbox;
    if (sandbox.current() !== undefined) {
      if (!opts.network) return true;
      const changed = await sandbox.setNetwork(opts.network);
      // Fail closed: the sandbox keeps its current network and the caller must not save the change.
      if (changed.status === "network-refused") this.commit(this.#networkRefusal(opts.network));
      return changed.status === "applied";
    }
    // §0.2-8: the open runs as the service's sandbox-open activity (stop() aborts a slow VM start) with its progress events.
    const entered = await sandbox.enter({ ...(opts.network ? { network: opts.network } : {}), ...(opts.fresh === undefined ? {} : { fresh: opts.fresh }) });
    switch (entered.status) {
      case "entered":
        if (entered.requested === "online" && entered.network !== "online") this.commit(this.#networkRefusal("online"));
        this.render();
        return true;
      case "already": return true;
      case "in-use": this.commit(sandboxInUse()); return false;
      // §7.3: one sentence per failure kind (copy-sandbox.ts), shared with the web; freevibe's own values only.
      case "failed": this.commit(safeLabel(tr(sandboxFailureText(entered.failure)), MAX_FAILURE_LINE)); return false;
      case "refused": if (entered.reason === "chat-only") this.commit(ui(SANDBOX_COPY.requiresProject)); return false;
      case "cancelled": return false;
    }
  }

  #networkRefusal(requested: "online" | "offline"): SafeText {
    return requested === "online" ? ui(SANDBOX_COPY.offline) : ui(SANDBOX_COPY.networkUnchanged);
  }

  /** Through the service's switch and mode rules (S9): host mode, grants cleared on Manual, reopen, the Auto notice. */
  async exitSandbox(): Promise<void> {
    const left = await this.service.sandbox.exit();
    if (left.status === "left") this.render();
  }

  /** The spend meter with prices: what advisor (the tool and the /advisor command) and subtask requests bill. */
  billing(): Billing {
    return { meter: this.spend, ...gatewayFreeCheck(this.gateway, () => this.liveModels) };
  }

  /**
   * A mode the user picked here (/modo after its own Full card, /ajustes): through the service, the only
   * path to change the mode (§1.4); applied at once, with the Auto notice as a service event.
   */
  /** The service's answer, so /modo prints a mode only once it applied (review 2026-12-11). */
  setSessionMode(mode: PermissionMode): Promise<ActionResult> {
    const result = this.service.setMode(mode, TUI_CLIENT);
    this.render();
    return result;
  }

  /** Auto at startup or after leaving the sandbox: the service decides whether `notice auto-host` is due. */
  #noticeAutoMode(): void {
    this.service.announceMode();
  }

  commit(...lines: readonly SafeText[]): void { this.screen.commit(lines); }
  error(error: unknown): void { this.commit(safeLabel(this.session?.redactor.redact(error instanceof Error ? error.message : String(error)) ?? "Unable to start the session.")); }

  /** /sandbox aplicar: the service's review and its `confirm/sandbox-apply` card (§7.5, the web's same card). */
  reviewSandboxApply(): Promise<ApplyReviewOutcome> {
    return this.service.sandbox.review();
  }

  /** Files reached the project outside the agent's tools (/sandbox aplicar): Auto on the host asks before the next task. */
  noteProjectChanged(): void {
    this.#tracker.note();
  }

  /** A write-epoch bump failed (S3-R1-04): one redacted warning line; the local note still counted. */
  reportEpochFailure(error: unknown): void {
    const reason = epochFailureReason(error, (text) => (this.session?.redactor ?? this.#secrets).redact(text));
    this.commit(...indented(this.#theme.style.warning(uiFormat(WRITE_EPOCH_COPY.failed, { r: safeLabel(reason) })), this.view()));
  }

  /** Every write-epoch bump started so far is on disk (F2: a project write waits for it). */
  projectWritesSettled(): Promise<void> {
    return this.#tracker.settled();
  }

  /** The session tools' pieces (agent/service/session-tools.ts): this run's journal, grants, stats and views of them. */
  #toolsPort(): SessionToolsPort {
    return {
      chatOnly: this.chatOnly,
      executor: () => (this.sandboxSession === undefined ? "host" : "sandbox"),
      journal: () => this.journal,
      grants: () => this.session?.grants,
      compact: (signal) => this.session.compact(signal),
      historyTokens: () => estimateTokens((this.session?.history() ?? []).reduce((sum, item) => sum + entryChars(item), 0)),
      contextWindow: () => this.gateway.localWindow(),
      stats: () => this.stats.snapshot({ effort: this.state.effort, budgetUsd: this.state.budgetUsd }),
      security: () => {
        const lease = this.sandboxSession?.executor.lease;
        return this.sandboxSession ? { kind: "sandbox", tier: lease?.tier ?? "unknown", grade: lease?.grade ?? "attended", network: this.sandboxSession.networkMode() } : { kind: "host" };
      },
      loops: () => (teamOn(this.state)
        ? { autoAdvisor: this.state.autoAdvisor, ...(this.resolveRole("advisor") !== undefined ? { advisorModel: this.resolveRole("advisor") } : {}) }
        : { autoAdvisor: false }),
      completeFile: (text, cursor) => completeFile(this.root, text, cursor),
      thoughts: () => this.#printer.thoughts,
      runActivity: (kind, work) => this.activity(work, kind),
    };
  }

  /** Advisor and subtask models, kept local on a local-only session and private on /privado (helper-models.ts). */
  #helperModels(): HelperModels {
    return helperModels({
      sessionModel: () => this.session?.model() ?? "", runtime: () => this.gateway.runtime(), resolveRole: (role) => this.resolveRole(role),
      privacyOf: gatewayPrivacyInput(this.gateway).privacyOf, localInfo: () => this.gateway.localInfo(),
    });
  }

  /** The /plan-uso planner model, kept within the session's privacy like every helper (§0.2-6). */
  plannerModel(candidate: string | undefined): string | undefined {
    // With the team off the plan's own candidate is another model: the session's one model plans.
    if (!teamOn(this.state)) return this.session?.model();
    return this.#helperModels().planner(candidate);
  }

  /** The loop's ordered advisors for `coder` (other vendors first), within the session's privacy class. */
  #loopAdvisors(coder: string): readonly string[] {
    const candidates = advisorCandidates({ coder, liveModels: this.liveModels, advisor: this.resolveRole("advisor"), prefs: this.#livePrefs(), ...gatewayPrivacyInput(this.gateway) });
    return this.#helperModels().advisors(candidates);
  }

  /** web_fetch: docs hosts and this session's approved hosts unasked; any other host, redirect hops included, gets the card. */
  #webHosts(): WebHostPolicy {
    return { permits: (host) => isDocsHost(host) || this.service.allowsWebHost(host), ask: (request) => this.permission(request) };
  }

  #buildExtraTools(executor: HostExecutor | NonNullable<AppController["sandboxSession"]>["executor"]): readonly Tool<unknown>[] {
    if (this.chatOnly) return [];
    const tools: Tool<unknown>[] = [];
    const onlineEnabled = (): boolean => this.sandboxSession ? this.sandboxSession.networkMode() === "bridge" : true;
    const webHosts = this.#webHosts();
    tools.push(...webTools(onlineEnabled, webHosts));
    const billing = this.billing();
    // With the team off neither helper is offered; the saved switches stay for when the team is on.
    const team = teamOn(this.state);
    tools.push(...helperTools({
      autoAdvisor: team && this.state.autoAdvisor,
      autoSubtasks: team && this.state.autoSubtasks,
      transport: this.gateway.transport,
      helpers: this.#helperModels(),
      billing,
      sessionModel: () => this.session?.model() ?? "",
      loopAdvisors: (coder) => this.#loopAdvisors(coder),
      emit: (event) => this.emit(event),
      // An ask_advisor consult and each request of a subtask get their own /stats row.
      onHelperRequest: (event, role) => this.stats.recordRequestDone(event, role),
      child: {
        executor,
        transport: this.gateway.transport,
        upstream: this.gateway.upstream,
        globalSecrets: this.gateway.secrets(),
        lang: getLang(),
        shell: resolveShell({ override: this.state.shell }),
        ...(this.session?.grants ? { grants: this.session.grants } : {}),
        changes: this.#tracker,
        ...(executor.kind === "sandbox" ? { autoApproval: createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease }) } : {}),
        bench: this.gateway.bench,
        window: (target) => this.sessionWindow(target), freeModel: (model) => this.sessionModelFree(model), paidModel: billing.paidModel,
        routeCandidates: (model) => gatewayModelTargets(this.gateway, model),
        extraTools: webTools(onlineEnabled, webHosts),
        spend: this.spend, costOf: gatewayCost(this.gateway),
        // The $5 card for a subtask's spend; «Parar» ends the whole turn, like Esc.
        spendCheckpoint: { checkpoint: this.#spendCheckpoint, ask: turnEndingAsk((question) => this.question(question), () => this.service.abort()) },
        askPermission: (req) => this.permission(req),
      },
    }));
    return tools;
  }

  /** `ref` when the session model may reach it without spending it may not (spend.ts reachableModels), else undefined. */
  #reachableRole(ref: string | undefined): string | undefined {
    if (ref === undefined) return undefined;
    return reachableModels(this.billing(), this.session.model(), [ref]).length > 0 ? ref : undefined;
  }

  /** The preferences /roles uses, for the session's fallback chain and advisors. */
  #livePrefs(): LiveRolePreferences {
    return { preference: this.state.tierPreference, ...(this.state.budgetUsd !== undefined ? { budgetUsd: this.state.budgetUsd } : {}), wantsCheapPremium: true, efforts: [this.state.effort] };
  }

  /** Opens a session through the service, whose rules decide what a new session forgets (§1.4). */
  open(history: readonly HistoryEntry[] = [], writer?: SessionWriter, preserveGrants = false): Promise<void> {
    return this.service.openSession(history, writer, preserveGrants);
  }

  /** The service's SessionPort.open: builds and installs the AgentSession (executor, models, tools). */
  async #openSession(history: readonly HistoryEntry[], writer: SessionWriter | undefined, preserveGrants: boolean): Promise<void> {
    const previous = this.session;
    const priorWriter = this.writer;
    const executor = this.sandboxSession ? this.sandboxSession.executor : await hostExecutorFor(this);
    // SC-24 / F9: a local listener another user started since the gateway started is never local or private.
    await this.gateway.recheckLocalOwners();
    // Refresh every live model of the connected APIs so role choice and prices are real.
    this.liveModels = await this.discoverModels().catch(() => this.liveModels);
    const autoApproval = this.sandboxSession
      ? createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease })
      : undefined;
    const mode = openingModeFor({ previous: previous?.mode(), preserveGrants, explicit: this.options.mode, sandbox: this.sandboxSession !== undefined, saved: this.state.mode });
    const team = teamOn(this.state);
    const explicit = this.options.model;
    const projectModel = this.state.projectModels[this.root];
    if (!team && explicit !== undefined && !allowedWithoutTeam(explicit)) this.#routeRefused = true;
    // Team off: neither resolveRole nor startCoder (no session may exist yet); the start model when nothing else is allowed.
    const start = team ? undefined : this.#singleStart([previous?.model(), explicit, projectModel]);
    const model = sessionModelFor({ previous: previous?.model(), explicit, projectModel, coder: team ? this.startCoder() : start?.ref, team });
    const noStartModel = !team && !allowedWithoutTeam(model);
    const host: AgentHost = this.service.host;
    // The saved ceiling is the meter's (a plan saved with budgetUsd takes effect on reopen); the spend carries on.
    this.spend.setLimit(savedCeiling(this.state.budgetUsd));
    // The same setup as `-p` (agent/service/session-factory.ts): window, prices, privacy, fallback chain, the spend meter.
    const opened = await openAgentSession({
      executor,
      chatOnly: this.chatOnly,
      startWriter: () => this.store.start(this.root),
      setup: {
        gateway: this.gateway,
        windowModels: () => this.liveModels,
        spend: this.spend,
        chatOnly: this.chatOnly,
        maxStepUsd: () => this.maxStepUsd(),
        // Team off: no fallback chain and no escalation, the one model answers or the user is asked.
        ...(team ? { fallback: { liveModels: () => this.liveModels, prefs: () => this.#livePrefs(), architect: () => this.resolveRole("architect") } } : {}),
      },
      options: {
        host, lang: getLang(), mode, model, changes: this.#tracker,
        stepCap: this.state.stepCap, shell: resolveShell({ override: this.state.shell }),
        grants: preserveGrants ? previous?.grants : undefined,
        effort: this.state.effort,
        ...(autoApproval ? { autoApproval } : {}),
        extraTools: this.#buildExtraTools(executor),
        advisorModel: team && this.state.autoAdvisor ? this.#helperModels().advisor : undefined,
        // The advisor the loop asks by itself gets its /stats row, like an ask_advisor consult.
        onAdvisorRequest: (event) => this.stats.recordRequestDone(event, "advisor"),
        premiumNotice: { shown: () => this.#premiumNoticeShown, markShown: () => { this.#premiumNoticeShown = true; } },
        spendCheckpoint: this.#spendCheckpoint,
        chatOnly: this.chatOnly,
        // Team off: a failing model asks (retry, another model, the local one) instead of falling back.
        ...(team ? {} : { singleModel: true, localModel: () => this.localChoice() }),
      },
      // The loop's advisors (other vendors first) stay within the session's privacy, like every helper.
      // Team off: no loop advisor consult either.
      late: (session) => ({ advisorModels: !team ? () => [] : this.state.autoAdvisor ? () => this.#loopAdvisors(session().model()) : undefined }),
    }, { history, writer });
    const next = opened.session;
    const currentWriter = opened.writer;
    const journal = opened.journal;
    this.stats.setBaselineModel(team ? this.resolveRole("architect") ?? this.resolveRole("coder") : model);
    previous?.close();
    this.session = next;
    if (history.length === 0) this.#handoff = EMPTY_HANDOFF;
    this.writer = currentWriter;
    this.journal = journal;
    if (priorWriter !== currentWriter) await priorWriter?.release();
    this.#noStartModel = noStartModel;
    if (start !== undefined && model === start.ref) await this.#pinStart(start);
    if (this.options.refreshLocalModels === true) this.#refreshLocalModels();
  }

  /**
   * The team-off start model (singleStartModel) when none of `chosen` (previous, --model, the project's pin)
   * may run without the team; undefined when one may, or when no free model is ready at all.
   */
  #singleStart(chosen: readonly (string | undefined)[]): { readonly ref: string; readonly live: boolean } | undefined {
    if (chosen.some((ref) => ref !== undefined && allowedWithoutTeam(ref))) return undefined;
    const runtime = this.gateway.runtime();
    const localInfo = this.gateway.localInfo();
    return singleStartModel({ runtime, liveModels: this.liveModels, ...(localInfo ? { localInfo } : {}), state: this.state, catalogFree: catalogFreeRefs(runtime) });
  }

  /** A live-ranked start model becomes the project's model; a catalog fallback is chosen again next time. */
  async #pinStart(start: { readonly ref: string; readonly live: boolean }): Promise<void> {
    this.#startModel = start.ref;
    if (!start.live || this.chatOnly) return;
    this.state = await updateAppState((state) => ({ ...state, projectModels: { ...state.projectModels, [this.root]: start.ref } }));
  }

  /**
   * Team off with no model to run (no free model anywhere): the session holds DEFAULT_MODEL but nothing is sent
   * to it. Only that case: a route the user picks by hand (/modelo, /local) still runs (Tasks 4-5 take them off the team-off lists).
   */
  #noModelToRun(): boolean {
    return this.#noStartModel && !teamOn(this.state);
  }

  /** Turns the model team on or off: saved, the session reopens with (or without) its team, one line says so. */
  async setModelTeam(on: boolean): Promise<void> {
    this.state = await updateAppState((state) => ({ ...state, modelTeam: on, modelTeamNotice: undefined }));
    await this.open(this.session.history(), this.writer, true);
    this.commit(on ? ui(MODEL_TEAM_COPY.on) : ui(MODEL_TEAM_COPY.off));
    this.render();
  }

  /** /reanudar: the service resumes (and marks the tracker when that session's AI wrote); the TUI replays it. */
  async resume(id: string): Promise<boolean> {
    return this.#showResumed(await this.service.resume(id));
  }

  #showResumed(outcome: ResumeOutcome): boolean {
    if (outcome.status !== "resumed") {
      if (outcome.status === "refused" && outcome.code === "other-process") this.commit(sessionInOtherProcess());
      return false;
    }
    this.pendingNote = undefined;
    const { entries, handoff } = outcome.session;
    const firstUser = entries.find((entry) => entry.role === "user");
    this.#handoff = seedHandoff(handoff, firstUser?.role === "user" ? firstUser.text : "");
    for (const item of transcriptFromHistory(entries, this.session.redactor, handoff)) this.#replay(item);
    return true;
  }

  /** One resumed transcript item (agent/service/transcript.ts: already redacted and stripped). */
  #replay(item: TranscriptItem): void {
    switch (item.kind) {
      case "notice":
        this.commit(...noticeLines(item.notice, this.view()));
        return;
      case "user":
        this.commit(...userLines(item.text, this.view()));
        return;
      case "assistant": {
        const rows = renderMarkdown(stripTerminal(item.text), this.#theme, () => answerWidth(this.view()));
        this.commit(...answerLines(rows, true, this.view()));
        return;
      }
      case "handoff":
        this.commit(EMPTY_SAFE, ...handoffLines(item.handoff, this.view()));
        return;
      default:
        unreachable(item);
    }
  }

  /** `-c` and `/continuar`: resumes this project's newest session other than the one being written. */
  async continueLatest(): Promise<boolean> {
    return this.#showResumed(await this.service.continueLatest());
  }

  /** Stores the turn-end handoff block in the session file (display only; never sent to the model). */
  #recordHandoff(summary: TurnSummary): void {
    this.#handoff = noteFiles(this.#handoff, summary.filesChanged.map((file) => file.path));
    this.writer?.recordHandoff(handoffOf(this.#handoff, summary.stoppedBy)).catch((error: unknown) => this.error(error));
  }

  /** Through the service: now when idle, else after the running activity (§1.4 requestRestart). */
  async restartGateway(): Promise<void> {
    this.service.requestRestart("settings");
    await this.service.restarted();
  }

  /** The service's SessionPort.restart: the gateway, the secrets and the store are rebuilt, then the session reopens. */
  async #restartGateway(): Promise<void> {
    await this.gateway.restart({ numCtx: this.state.localNumCtx, thinking: this.state.thinking });
    this.#secrets = createSecretSet({ projectRoot: this.root, globalSecrets: this.gateway.secrets() });
    this.store = createSessionStore({ redactor: this.#secrets });
    await this.open(this.session.history(), this.writer, true);
    this.#localWindowRequested = false;
  }

  async classic(command: Command, args: readonly string[] = [], restart = false): Promise<number> {
    const code = await suspendCommand(this.screen, command, args);
    if (restart) await this.restartGateway();
    return code;
  }

  /**
   * Switches the session model. By default it is also pinned to this project; `pin: false` (the
   * automatic coder) clears the pin instead, so later role or strategy changes still apply on open.
   */
  async chooseModel(model: string, options: { readonly pin?: boolean } = {}): Promise<void> {
    // The TUI's /modelo and /roles drew the price card themselves: the service applies at once.
    await this.service.setModel(model, TUI_CLIENT, options);
  }

  /** The service's ModelPort.apply: switches the session and keeps (or clears) this project's pin. */
  async #applyModel(model: string, pin: boolean): Promise<void> {
    this.session.setModel(model);
    this.#noStartModel = false;
    const pinned = (models: Readonly<Record<string, string>>): Record<string, string> =>
      pin ? { ...models, [this.root]: model } : Object.fromEntries(Object.entries(models).filter(([root]) => root !== this.root));
    // A pick by hand is also a recent model for /modelo page 1, written in the same update as the pin.
    const recent = (state: AppState): Pick<AppState, "recentModels"> => (pin ? { recentModels: withRecentModel(state.recentModels, model) } : {});
    if (!this.chatOnly) this.state = await updateAppState((state) => ({ ...state, projectModels: pinned(state.projectModels), ...recent(state) }));
    this.render();
  }

  /** §1.6: through the service's spending rules (spending-control.ts). */
  async setEffort(effort: EffortLevel): Promise<void> { await this.service.setEffort(effort); this.render(); }

  async setBudget(budgetUsd: number | undefined): Promise<void> { await this.service.setBudget(budgetUsd); this.render(); }

  async setGoal(goal: string | undefined): Promise<GoalResult> {
    const result = await this.service.setGoal(goal, TUI_CLIENT);
    this.render();
    return result;
  }

  /** §1.6: `/advisor <pregunta>` through the service (advisor-control.ts). */
  askAdvisor(question: string): Promise<AdvisorResult> { return this.service.askAdvisor(question); }

  /** §1.6: /privado through the service (private-control.ts). */
  setPrivate(): Promise<ActionResult> { return this.service.setPrivate(TUI_CLIENT); }

  /** §1.6: /plan-uso through the service (plan-control.ts). */
  plan(request: PlanRequest): Promise<PlanResult> { return this.service.plan(request); }

  applyPlan(planId: string): Promise<ActionResult> { return this.service.applyPlan(planId, TUI_CLIENT); }

  /** The service's PlanPort: the planner within the session's privacy, then the TUI's apply steps. */
  #planPort(): PlanPort {
    return {
      open: () => this.session !== undefined,
      build: (request, signal) => buildPlan({
        runtime: () => this.gateway.runtime(), localInfo: () => this.gateway.localInfo(), transport: this.gateway.transport,
        planner: (candidate) => this.plannerModel(candidate), liveModels: () => this.liveModels, marketCacheDir: freevibePaths().cache,
        lang: getLang, preference: () => this.state.tierPreference, budgetUsd: () => this.state.budgetUsd,
        // §3.4 T-PEND-5: the paid rule and the meter, as every helper request.
        spending: { billing: () => this.billing(), head: () => this.session.model(), onRequestDone: (event) => this.stats.recordRequestDone(event, "planner") },
      }, request, signal),
      paidCoder: (plan) => plan.assignments.coder !== undefined
        && consentFor(plan.assignments.coder, this.liveModels, this.gateway.runtime(), keyOffers(this, Date.now())).kind !== "none",
      apply: (change) => this.#applyPlanChange(change),
    };
  }

  async #applyPlanChange(change: PlanChange): Promise<void> {
    const wasOff = !teamOn(this.state);
    this.state = await updateAppState((state) => ({ ...state, ...change }));
    this.session.setEffort(change.effort);
    if (change.budgetUsd !== undefined) this.spend.setLimit(savedCeiling(change.budgetUsd));
    if (change.roleModels.coder) await this.chooseModel(change.roleModels.coder);
    // The team was off: choosing the coder does not reopen, and the fallback and helpers come with a reopen.
    if (!change.roleModels.coder || wasOff) await this.open(this.session.history(), this.writer, true);
    if (wasOff) this.commit(ui(MODEL_TEAM_COPY.planOn));
  }

  /** The service's SpendingPort: the session's effort and the meter's ceiling go live, then app.json is saved. */
  #spendingPort(): SpendingPort {
    return {
      open: () => this.session !== undefined,
      applyEffort: (effort) => this.session.setEffort(effort),
      applyLimit: (ceiling) => this.spend.setLimit(ceiling),
      spent: () => this.spend.spent(),
      save: async (change) => { this.state = await updateAppState((state) => ({ ...state, ...change })); },
    };
  }

  /** The last thoughts of this session, collapsed in the scrollback and expandable with Ctrl+T. */
  get thoughts(): readonly Thought[] {
    return this.#printer.thoughts;
  }

  /** `/pensamiento [n]` and Ctrl+T: the last thought (n=1) or an older one, 1-based from the end. */
  showThought(n = 1): void {
    const thought = this.service.thoughts(n);
    if (thought === undefined) { this.commit(ui(TOOLS_COPY.noThoughts)); return; }
    this.commit(...thoughtBlockLines(thought.index, thought.total, thought.text, this.view()));
  }

  /** A core event for the transcript: through the service, which renders it here raw and streams it redacted. */
  emit(event: AgentEvent): void {
    this.service.host.emit(event);
  }

  #renderEvent(event: AgentEvent): void {
    this.stats.observeEvent(event);
    const ctx = this.view();
    if (event.type === "text") {
      this.#printer.text(event.text);
    } else if (event.type === "attempt") {
      this.#printer.attempt();
      this.#requests += 1;
      this.#attemptModel = { provider: event.provider, model: event.model };
      this.#status = waitingStatus({ provider: this.#providerName(event.provider), name: this.#liveName(this.#attemptModel) }, 0);
      this.#phase = { kind: "waiting", since: Date.now(), target: { provider: event.provider, model: event.model } };
      this.#spinning = true;
    } else if (event.type === "countdown") {
      this.#status = countdownStatus(event.secondsLeft);
      this.#phase = undefined;
    } else if (event.type === "reasoning") {
      this.#printer.reasoning(event.chars, event.text);
      this.#status = thinkingStatus(this.#printer.thinkingChars);
      this.#phase = { kind: "thinking", since: this.#printer.thinkingSince ?? Date.now() };
      this.#spinning = true;
    } else if (event.type === "answer") {
      this.#printer.endStep();
      const providerName = this.#providerName(event.origin.provider);
      if (answerChanged(this.#latest?.origin, event.origin)) {
        this.commit(EMPTY_SAFE, ...answerTag(event.origin, event.privacy, ctx, this.#factsFor(event.origin.provider, event.origin.served ?? event.origin.model), providerName));
      }
      const notice = privacyNoticeOnce(this.#privacyNoticed, event.origin.provider, event.privacy, ctx, providerName);
      this.#privacyNoticed = notice.seen;
      this.commit(...notice.lines);
      this.#latest = { origin: event.origin, privacy: event.privacy };
      this.#status = undefined;
      this.#phase = undefined;
      this.#spinning = false;
      if (event.privacy === "local" && !this.#localWindowRequested) {
        this.#localWindowRequested = true;
        void this.gateway.refreshLocalWindow();
      }
    } else if (event.type === "tool-progress") {
      // The model is still writing a tool call: show what and how much in the live status line.
      const path = event.path === undefined ? undefined : this.session.redactor.redact(stripTerminal(event.path));
      this.#status = writingStatus({ name: event.name, chars: event.chars, ...(path ? { path } : {}) }, ctx);
      this.#spinning = false;
      this.#writing = true;
    } else if (event.type === "tool-start") {
      this.#printer.endStep();
      this.#status = undefined;
      this.#writing = false;
      this.#approval = NO_APPROVAL;
      this.#cards.set(event.call.id, { call: event.call, state: { kind: "running" } });
    } else if (event.type === "tool-output") {
      const card = this.#cards.get(event.callId);
      if (card) this.#cards.set(event.callId, { ...card, output: [...(card.output ?? []), event.line].slice(-MAX_OUTPUT_TAIL) });
    } else if (event.type === "tool-end") {
      if (!this.#webWarned && !this.sandboxSession && (event.name === "web_search" || event.name === "web_fetch")) {
        this.#webWarned = true;
        this.#warnOutsideComputer(ctx);
      }
      const card = this.#cards.get(event.callId);
      this.#cards.delete(event.callId);
      if (event.result.command && !event.declined) {
        this.#handoff = noteCommand(this.#handoff, event.result.command, event.result.fullOutput ?? event.result.content);
      }
      if (card) {
        this.commit(...toolCardLines({ ...card, state: { kind: "finished", result: event.result, declined: event.declined, ...this.#approval } }, ctx));
        // The changed files, diffs and last output are the service's session record (S6).
        if (card.call.name === "run_command" && !event.declined && this.sandboxSession && event.result.command) this.lastSandboxCommand = event.result.command.text;
      }
    } else {
      if (event.type === "request-done" && this.#writing) {
        // The answer is complete: a call a guard rejects never reaches tool-start, so do not leave "✎ …" up.
        this.#status = undefined;
        this.#writing = false;
      }
      if (event.type === "turn-end" || event.type === "error") {
        this.#printer.endStep();
        this.#status = undefined;
        this.#phase = undefined;
        this.#spinning = false;
      }
      if (event.type === "notice") this.#notice = event.notice;
      if (event.type === "turn-end") {
        this.#summary = event.summary;
        this.#recordHandoff(event.summary);
        // Providers by their catalog name; with one model for everything, one provider needs no breakdown.
        this.commit(EMPTY_SAFE, ...turnSummaryLines(event.summary, ctx, { providerName: (id) => this.#providerName(id), team: teamOn(this.state) }), EMPTY_SAFE);
      } else {
        this.commit(...eventLines(event, ctx));
      }
    }
    this.render();
  }

  render(): void {
    if (!this.session) return;
    const ctx = this.view();
    const meters = this.#meters(ctx.now);
    const pending = this.session.redactor.redact(stripTerminal(this.#printer.partial));
    const visible = pending.length > this.#holdBack ? stripTerminal(pending.slice(0, -this.#holdBack)) : undefined;
    this.screen.setLive({
      stream: this.#printer.pending(visible), status: this.#liveStatus(ctx.now), spinning: this.#spinning,
      queue: queuePreviews(this.service.queued()),
      popup: [...this.#slowWaitHint(ctx), ...[...this.#cards.values()].flatMap((card) => toolCardLines(card, ctx))].slice(-8),
      // The footer names the chosen model with its own facts, whoever answered last (Task 9).
      footer: footerLines(this.#statusSnapshot(meters), ctx, this.modelFacts(this.session.model())),
    });
  }

  /** The first meter of every ready provider (the footer's quota row). */
  #meters(now: number): StatusInput["meters"] {
    return statusMeters(this.gateway, now, this.timeZone);
  }

  /** The footer's inputs as the shared status snapshot (agent/service/status.ts), the data the web gets too. */
  #statusSnapshot(meters: StatusInput["meters"]): StatusSnapshot {
    return buildStatusSnapshot({
      sessionModel: this.session.model(), ...(this.#latest ? { last: this.#latest } : {}), liveModels: this.liveModels, runtime: this.gateway.runtime(),
      ...this.#localWindow(), sessionWindow: (target) => this.sessionWindow(target), history: this.session.history(),
      turnRequests: this.#requests, meters, mode: this.session.mode(), chatOnly: this.chatOnly,
      sandbox: this.sandboxState(),
      effort: this.state.effort,
      sessionCostUsd: this.spend.spent(),
      budgetUsd: this.spend.limit(),
      running: this.service.activity() !== undefined, notice: this.#notice, stoppedBy: this.#summary?.stoppedBy,
    });
  }

  #localWindow(): { readonly localWindow?: number } {
    const window = this.gateway.localWindow();
    return window === undefined ? {} : { localWindow: window };
  }

  /** Live facts of a `provider/model` ref (the stats rows), looked up like the status bar: provider and model apart. */
  modelFacts(ref: string): ModelFacts | undefined {
    const slash = ref.indexOf("/");
    return slash > 0 ? this.#factsFor(ref.slice(0, slash), ref.slice(slash + 1)) : this.#factsFor(undefined, ref);
  }

  /** Live facts (display name, price, context) of a model (status.ts factsFor). */
  #factsFor(provider: string | undefined, model: string): ModelFacts | undefined {
    return factsFor(this.liveModels, provider, model);
  }

  /** a4#2: under the status line while a free model keeps the user waiting (the 1 s ticker brings it in). */
  #slowWaitHint(ctx: ViewContext): SafeText[] {
    const phase = this.#phase;
    if (!phase || !this.#spinning || phase.kind !== "waiting") return [];
    const free = this.#factsFor(phase.target.provider, phase.target.model)?.isFree ?? phase.target.model.endsWith(":free");
    return free ? slowWaitHint(Math.max(0, ctx.now - phase.since), ctx) : [];
  }

  /** The spinner's status with the elapsed time of the current phase (the 1 s ticker keeps it counting). */
  #liveStatus(now: number): SafeText | undefined {
    const phase = this.#phase;
    if (!phase || !this.#spinning) return this.#status;
    const elapsedMs = Math.max(0, now - phase.since);
    if (phase.kind === "waiting") return waitingStatus({ provider: this.#providerName(phase.target.provider), name: this.#liveName(phase.target) }, elapsedMs);
    return thinkingStatus(this.#printer.thinkingChars, { elapsedMs, model: this.#liveName(this.#attemptModel ?? { model: this.session.model() }) });
  }

  /** The model's live display name, as the status bar shows it (modelName), else the id prettified. */
  #liveName(target: { readonly provider?: string; readonly model: string }): SafeText {
    return modelName(target.model, this.#factsFor(target.provider, target.model), 28);
  }

  /** Host mode warning: this command leaves the computer and is NOT sandboxed. */
  #warnOutsideComputer(ctx: ViewContext): void {
    this.commit(...indented(ctx.theme.style.yellow(ui(OUTSIDE_COMPUTER_NOTICE)), ctx));
  }

  /**
   * Before a command approval on the host: a network command gets its own notice every time; otherwise the
   * first approval of the session says that commands run on this computer and /sandbox isolates them. The
   * network notice says both, so after it the plain line is not repeated.
   */
  #noteHostCommands(request: PermissionRequest): void {
    if (this.sandboxSession || request.kind !== "command") return;
    if (request.classification.network) this.#warnOutsideComputer(this.view());
    else if (!this.#hostCommandsNoted) this.commit(...hostCommandsNoticeLines(this.view()));
    this.#hostCommandsNoted = true;
  }

  /** A provider's catalog name (Kilo) for the answer tag and the privacy notice; its id when the catalog has none. */
  #providerName(id: string): string {
    const runtime = this.gateway.runtime();
    return runtime.catalog.providers.find((item) => item.id === id)?.name
      ?? runtime.config.customProviders.find((item) => item.id === id)?.name
      ?? id;
  }

  /** Asks through the service (the broker validates the answer); #showPrompt draws it. */
  permission(request: PermissionRequest): Promise<PermissionDecision> {
    return this.service.host.askPermission(request);
  }

  question(question: LoopQuestion): Promise<LoopAnswer> {
    return this.service.host.ask(question);
  }

  /** The quota card's facts, computed once by the service with its clock (the card's time is what wait-until resumes at). */
  #quotaFacts(question: Extract<LoopQuestion, { readonly kind: "quota" }>, now: number): QuotaCardFacts {
    const rows = appUsageRows(this.gateway, now, this.timeZone);
    const single = question.single === true;
    // Single mode: the concrete local ref the loop offered (use-local pins it); the team: the local route's model.
    const localModel = single ? question.localModel : question.localAvailable ? this.gateway.runtime().config.localModel : undefined;
    return {
      model: this.session.model(),
      waitUntil: { at: question.resetsAt ?? now + QUOTA_RETRY_MS, basis: question.resetsAt === undefined ? "freevibe" : "provider" },
      ...(localModel !== undefined ? { localModel } : {}),
      addKeySuggestions: rows.filter(({ usage }) => usage.state.kind === "no-key").map(({ usage }) => usage.name),
      ...(single ? { single } : {}),
    };
  }

  /**
   * The local model a failure or quota card offers with the team off, as a concrete ref: from the last local
   * listing, the usable Ollama model that is config.localModel, else the recommended one, else the first usable
   * one; never an unusable row and never a custom server's model (its tool support is unknown). When the
   * listing gives no verdict on config.localModel (no listing yet, Ollama not answering in time, no row for it,
   * or a row Ollama did not describe), the configured model counts when the gateway's probe says it can use
   * tools (agent-routes.ts's condition), and it comes before the recommended row.
   */
  localChoice(): string | undefined {
    if (this.chatOnly) return undefined;
    const configured = this.gateway.runtime().config.localModel;
    const listed = this.#localModels;
    if (listed?.otherUser === true) return undefined;
    const usable = (listed?.models ?? []).filter((row) => row.unusable === undefined && row.toolsUnknown !== true);
    const row = configured === undefined ? undefined : listed?.models.find((item) => item.toolsUnknown !== true && sameModel(item.id, configured));
    if (row !== undefined && row.unusable === undefined) return row.ref;
    if (row === undefined || row.unusable?.kind === "no-info") {
      const probed = this.#probedLocalChoice();
      if (probed !== undefined) return probed;
    }
    return (usable.find((item) => item.recommended) ?? usable[0])?.ref;
  }

  /** config.localModel under the first enabled Ollama-API provider, when the gateway's probe says it can use tools. */
  #probedLocalChoice(): string | undefined {
    return probedLocalChoice(this.gateway.runtime(), this.gateway.localInfo());
  }

  #onServiceEvent(event: ServiceEvent): void {
    if (event.type === "action" && event.kind === "open-keys") this.#needsKeys = true;
    if (event.type === "action" && event.kind === "open-models") this.#needsModels = true;
    // Auto turned on outside the sandbox (Shift+Tab, /modo, /ajustes, startup, leaving the sandbox): one notice line.
    if (event.type === "notice" && event.notice.kind === "auto-host") this.commit(...indented(this.#theme.style.warning(autoHostNotice()), this.view()));
    // Manual cleared the session's command grants (/modo manual, Shift+Tab, /ajustes): the same line /modo always printed.
    if (event.type === "notice" && event.notice.kind === "grants-cleared") this.commit(ui(GRANTS_CLEARED_NOTICE));
    // Queued input back in the input box, with the sentence that says why (F15 or an unfinished turn).
    if (event.type === "held-draft") this.#holdDraft(event.text, event.reason === "shell-after-write" ? ui(QUEUE_COPY.shellHeld) : ui(QUEUE_COPY.held));
    // A line every client gets (a consent another client opened whose apply failed, a failed restart): redacted, styled by tone.
    if (event.type === "info") this.commit(...indented(this.#infoLine(event.tone, event.text), this.view()));
    // A prompt this TUI draws was answered by another client or cancelled (abort): no dead card stays up.
    if (event.type === "prompt-closed" && event.id === this.#shownPrompt) {
      this.#shownPrompt = undefined;
      this.screen.cancelPrompt?.();
    }
  }

  /** An `info` event's text in the interface language: redacted again (input-queue's line is raw), terminal-safe. */
  #infoLine(tone: "ok" | "warn" | "error", text: Localized): SafeText {
    const clean = safeLabel((this.session?.redactor ?? this.#secrets).redact(tr(text)), Number.POSITIVE_INFINITY);
    const style = this.#theme.style;
    return tone === "error" ? style.danger(clean) : tone === "warn" ? style.warning(clean) : style.success(clean);
  }

  /** The TUI's renderer for `prompt-open`: draws the raw prompt with the existing views and answers as TUI_CLIENT. */
  async #showPrompt(prompt: PendingPrompt): Promise<void> {
    this.#shownPrompt = prompt.id;
    try {
      const answer = await this.#chooseAnswer(prompt).finally(() => {
        if (this.#shownPrompt === prompt.id) this.#shownPrompt = undefined;
      });
      const result = answer === undefined ? undefined : this.service.answer(prompt.id, answer, TUI_CLIENT);
      if (result === undefined || !result.ok) {
        // A refused answer did not approve anything: the tool card must not say it did.
        this.#approval = NO_APPROVAL;
        this.service.cancelPrompt(prompt.id);
      }
    } catch (error: unknown) {
      this.service.cancelPrompt(prompt.id);
      this.error(error);
    }
  }

  /** The answer the user picked, or undefined to cancel (stopped, aborted, or a kind this view does not draw). */
  async #chooseAnswer(prompt: PendingPrompt): Promise<{ readonly value: string; readonly note?: string } | undefined> {
    const { request, question, quota, otherAgent } = prompt.detail ?? {};
    if (request !== undefined) return this.#choosePermission(request, otherAgent);
    if (this.stopped || this.service.activityAborted()) return undefined;
    if (question?.kind === "quota" && quota !== undefined) {
      const ctx = this.view();
      const choice = await this.screen.choose(quotaCardPrompt({ ...quota, rows: appUsageRows(this.gateway, ctx.now, ctx.timeZone) }, ctx));
      return { value: choice.kind };
    }
    if (question !== undefined && question.kind !== "quota") {
      // The model-failed card names the model as the footer does, not by its raw ref (FR-f).
      const named = question.kind === "model-failed" ? modelName(question.model, this.modelFacts(question.model), 40) : undefined;
      const choice = await this.screen.choose(questionPrompt(question, this.view(), named));
      if (choice !== "tell") return { value: choice };
      return { value: choice, note: await this.screen.readLine(ui(PERMISSION_COPY.notePrompt)) };
    }
    // The sandbox apply review (§7.5, F5): the files and why each is held back, then the card.
    if (prompt.detail?.applyReview !== undefined) this.commit(...applyReviewLines(prompt.detail.applyReview));
    // Any other kind (a consent another client asked for): drawn from its card (§1.6 cardPrompt).
    if (prompt.kind.startsWith("consent/") || prompt.kind.startsWith("confirm/")) return { value: await this.screen.choose(cardPrompt(prompt.card)) };
    return undefined;
  }

  async #choosePermission(request: PermissionRequest, otherAgent?: OtherAgent): Promise<{ readonly value: string; readonly note?: string } | undefined> {
    this.#printer.endStep();
    this.#noteHostCommands(request);
    if (this.stopped || this.service.activityAborted()) return undefined;
    // The tool card skips the diff only when the whole diff already went to the scrollback.
    let diffShown = false;
    for (;;) {
      const screen = this.screen;
      // «lo pide:» names the model as the status line does (its live display name).
      const asker = request.requestedBy;
      const requesterFacts = this.#factsFor(asker.provider, asker.served ?? asker.model);
      const options = {
        requesterProvider: this.#providerName(asker.provider),
        ...(otherAgent ? { otherAgentClient: otherAgentName(otherAgent.client) } : {}),
        ...(requesterFacts ? { requesterFacts } : {}),
      };
      let choose: Promise<PermissionChoice>;
      if (rich(screen)) {
        choose = screen.chooseFitted((fits) => {
          const placed = placePermissionPrompt(request, this.view(), fits, options);
          if (placed.scrollback.length > 0) diffShown = true;
          return placed;
        });
      } else {
        this.commit(...permissionScrollback(request, this.view()));
        diffShown = true;
        choose = screen.choose(permissionPrompt(request, this.view(), { ...options, layout: "compact" }));
      }
      const answer = await choose;
      switch (answer) {
        case "allow": case "allow-session":
          this.#approval = { approved: true, diffShown };
          return { value: answer };
        case "deny": return { value: answer };
        case "deny-tell": return { value: answer, note: await this.screen.readLine(ui(PERMISSION_COPY.notePrompt)) };
        case "show-diff": if (request.kind === "file") { this.commit(...fullDiffLines(request.diff, this.view())); diffShown = true; } break;
      }
    }
  }

  /** Runs `run` as the service's one activity (§1.4); Esc goes through service.abort(), the web's /abort path too. */
  async activity<T>(run: (signal: AbortSignal) => Promise<T>, kind: ActivityKind = "turn"): Promise<T> {
    try {
      return await this.service.runActivity(kind, async (signal) => {
        const cancel = this.screen.onInterrupt(() => this.service.abort());
        const stopTicker = startStatusTicker(() => this.render(), () => this.#spinning, this.screen.kind === "rich" ? STATUS_TICK_MS : LINE_STATUS_TICK_MS);
        this.render();
        try { return await run(signal); }
        finally { stopTicker(); cancel(); this.#spinning = false; this.#status = undefined; this.#phase = undefined; }
      });
    } finally { this.render(); }
  }

  /** `origin` "typed": the text came from the input box (line mode has already shown it as the user typed it). */
  async turn(text: string, origin: "typed" | "command" = "command"): Promise<void> {
    if (!text) return;
    if (this.#noModelToRun()) {
      // Team off and no model to run: nothing is sent to the route the session holds; /modelo opens instead.
      this.commit(ui(MODEL_TEAM_COPY.noFreeModel));
      await runSlash(this, "/modelo", "");
      return;
    }
    const attachments = this.chatOnly ? [] : await this.attachments(text);
    const prompt = [text, ...attachments, ...(this.pendingNote ? [this.pendingNote] : [])].join("\n\n");
    this.pendingNote = undefined;
    this.#handoff = noteObjective(this.#handoff, text);
    this.#requests = 0;
    this.#holdBack = Math.max(100, this.session.redactor.longestSecret);
    this.#summary = undefined;
    this.#notice = undefined;
    this.#status = thinkingStatus();
    this.#phase = { kind: "thinking", since: Date.now() };
    this.#attemptModel = undefined;
    this.#spinning = true;
    // Line mode on a terminal: the line the user typed is already on screen, so it is not printed again.
    const alreadyShown = origin === "typed" && this.screen.kind === "line" && process.stdin.isTTY === true;
    this.commit(EMPTY_SAFE, ...(alreadyShown ? [] : userLines(this.session.redactor.redact(text), this.view())));
    const stopTypeAhead = this.#startTypeAhead();
    let outcome: TurnOutcome = { aborted: false, threw: true };
    try {
      await this.activity(async (signal) => {
        const summary = await this.session.runTurn(prompt, signal);
        outcome = { aborted: signal.aborted, stoppedBy: summary.stoppedBy };
      });
    } finally {
      stopTypeAhead();
      this.service.endTurn(outcome);
    }
    if (this.#needsKeys) { this.#needsKeys = false; await runSlash(this, "/claves", ""); }
    if (this.#needsModels) { this.#needsModels = false; await this.#pickAnotherModel(); }
  }

  /** «Elegir otro modelo…»: /modelo as always (a pick is pinned to this project), then the line that says it stays. */
  async #pickAnotherModel(): Promise<void> {
    const before = this.session.model();
    await runSlash(this, "/modelo", "");
    if (this.session.model() !== before) this.commit(ui(MODEL_FAILED_COPY.kept));
  }

  /** Queued text goes back to the input box as a draft, with the sentence that says why. */
  #holdDraft(draft: string, why: SafeText): void {
    this.#heldDraft = this.#heldDraft === undefined ? draft : `${this.#heldDraft}\n${draft}`;
    this.commit(this.#theme.style.dim(why));
  }

  /** The input box, opened with any held draft. Queued input never reaches it: the service drains it (§1.4, F15). */
  async #readInput(options: InputOptions): Promise<InputResult> {
    const held = this.#heldDraft;
    this.#heldDraft = undefined;
    return this.screen.readInput(held === undefined ? options : { ...options, initialText: held });
  }

  /** One input from the service's queue (any client's): the loop body, after the TUI stopped nothing more runs. */
  async #dispatch(text: string): Promise<void> {
    if (this.stopped) return;
    if (!this.#dispatchInput) throw new Error("The terminal is not reading input yet.");
    this.render();
    await this.#dispatchInput(text);
  }

  /**
   * Type-ahead (rich mode): while the model answers, a composer stays open; Enter queues the text and
   * the run loop sends it as the next input (slash commands included). Returns the closer.
   */
  #startTypeAhead(): () => void {
    const options = this.#inputOptions;
    if (!options || !this.screen.startQueuedInput) return () => undefined;
    return this.screen.startQueuedInput({
      ...options,
      placeholder: ui({ en: "Type the next message · Enter queues it", es: "Escribe el siguiente mensaje · Enter lo pone en cola" }),
    }, (text) => {
      // While the turn runs the service queues it (one activity); it drains after the turn (§1.4).
      this.service.input(text, TUI_CLIENT);
      this.render();
    });
  }

  async attachments(text: string): Promise<string[]> {
    const attached = await collectAttachments(text, { root: this.root, redactor: this.session.redactor });
    for (const file of attached.failed) this.commit(uiFormat({ en: "Could not attach {path}.", es: "No se pudo adjuntar {path}." }, { path: safeLabel(file) }));
    return [...attached.blocks];
  }

  async shell(command: string): Promise<void> {
    if (!command) return;
    const executor = this.session?.executor;
    if (!this.chatOnly && this.sandboxSession) this.lastSandboxCommand = command;
    const outcome = await runUserShell({
      command, executor, redactor: this.session?.redactor, chatOnly: this.chatOnly,
      classifierShell: classifierShellFor(resolveShell({ override: this.state.shell }).kind),
      activity: (work) => this.activity(work, "shell"),
    });
    if (outcome.kind === "chat-only") { this.commit(ui({ en: "Chat only in this folder.", es: "Solo chat en esta carpeta." })); return; }
    if (outcome.kind === "not-run") { this.commit(ui({ en: "The command did not run.", es: "El comando no se ejecutó." })); return; }
    this.service.noteOutput(outcome.output);
    this.commit(stripTerminal(outcome.output));
    if (!this.sandboxSession && outcome.network && !this.#shellNetWarned) {
      this.#shellNetWarned = true;
      this.#warnOutsideComputer(this.view());
    }
    if (outcome.note !== undefined) this.pendingNote = outcome.note;
    else this.commit(ui({ en: "Output stays out of the model context because it may contain secrets.", es: "No se envía al modelo porque puede contener secretos." }));
  }

  async run(): Promise<void> {
    // The TUI announces the mode itself, after its welcome lines (#noticeAutoMode below).
    const started = await this.service.start({ enterSandbox: this.options.sandbox === true, continueLast: this.options.continueLast === true, announce: false });
    const continued = this.#showResumed(started.resumed);
    const lastSession = continued || this.chatOnly ? undefined : recentSession(previousSession(await this.store.list(this.root), this.writer?.id), Date.now());
    const context = this.view();
    const runtime = this.gateway.runtime();
    const localModel = runtime.config.localModel;
    const roles = this.#welcomeRoles();
    const gitRoot = this.session.instructions.gitRoot;
    const branch = await gitBranch(gitRoot);
    const facts = this.#factsFor(undefined, this.session.model());
    const roleFacts = Object.fromEntries([roles?.advisor, roles?.worker, roles?.architect].flatMap((ref) => {
      const found = ref ? this.#factsFor(undefined, ref) : undefined;
      return ref && found ? [[ref, found] as const] : [];
    }));
    const hint = commandHint(commandState());
    this.commit(EMPTY_SAFE, ...welcomeLines({ version: VERSION, folder: this.displayRoot, git: Boolean(gitRoot),
      ...(branch ? { branch } : {}), ...(facts ? { facts } : {}), roleFacts,
      mode: this.session.mode(), model: this.session.model(), ready: readyProviders(runtime).filter((provider) => provider.kind === "cloud").map((provider) => ({ name: provider.name, keyless: provider.keyOptional && !hasKey(provider, runtime) })),
      local: localModel ? { model: localModel, contextTokens: this.gateway.localWindow() } : undefined,
      instructions: this.instructions, instructionsLine: instructionsHeader(this.session.instructions), subfolder: this.options.subfolder,
      ...(roles ? { roles } : {}),
      notes: this.#welcomeNotes(),
      sandbox: this.sandboxState(),
      effort: this.state.effort,
      budgetUsd: this.spend.limit(),
      ...(this.state.goal ? { goal: this.state.goal } : {}),
      isolated: Boolean(this.sandboxSession),
      ...(lastSession ? { lastSession: { ageMs: lastSession.ageMs, firstPrompt: this.session.redactor.redact(lastSession.firstPrompt) } } : {}),
      ...(hint ? { commandHint: hint } : {}),
    }, context), EMPTY_SAFE);
    // "Your team stays on" is owed once: shown above, cleared now.
    if (this.state.modelTeamNotice) this.state = await updateAppState((state) => ({ ...state, modelTeamNotice: undefined }));
    this.#noticeAutoMode();
    // --accept-all: the same card and rules as /modo aceptar-todo, answered before anything runs.
    if (this.options.acceptAll === true) await sessionModeCommand(this, "aceptar-todo");
    const history = this.chatOnly ? undefined : await openInputHistory(this.root);
    const clearResize = this.screen.onResize(() => this.render());
    this.#dispatchInput = async (text) => {
      const parsed = classifyInput(text);
      try {
        await history?.record(this.session.redactor.redact(text));
        if (parsed.kind === "slash") {
          if (parsed.known) await runSlash(this, parsed.name, parsed.arg);
          else if (parsed.name === "/") await runSlash(this, "/ayuda", "");
          else if (!(await runCustomCommand(this, parsed.name, parsed.arg, SLASH_ALIASES))) this.commit(unknownCommandText(parsed.name));
        } else if (parsed.kind === "shell") await this.shell(parsed.command);
        else {
          await this.#offerSpanish(parsed.text);
          await this.turn(parsed.text, "typed");
        }
      } catch (error) {
        // Stopped before its activity (S3-R3-01): the held-draft line already says why. A failed restart
        // (S3-R3-02) was already printed from its `info` event. The TUI closing (S3-R3-03) is no error.
        if (!(error instanceof ActivityAbortedError) && !(error instanceof RestartFailedError) && !(error instanceof ServiceClosedError)) this.error(error);
      }
    };
    let firstPrompt = this.options.firstPrompt;
    try {
      while (!this.stopped) {
        // Anything queued while no input ran (an activity started directly) drains before the input box opens.
        await this.service.drainQueued();
        if (this.stopped) break;
        this.render();
        const options: InputOptions = { placeholder: ui({ en: "Ask for a task, @file or type / for commands ", es: "Escribe tu tarea, @archivo o / para comandos " }), history: history?.entries() ?? [], complete: (text, cursor) => completeSlash(text, cursor, customCommandsFor({ reserved: SLASH_ALIASES, ...(this.chatOnly ? {} : { projectRoot: this.root }) }).commands) ?? (!this.chatOnly ? completeFile(this.root, text, cursor) : undefined),
          onShiftTab: () => {
            this.service.cycleMode();
            this.render();
          },
          onKey: (key) => {
            if (key.type === "key" && key.ctrl && key.name === "t") {
              this.showThought(1);
              return true;
            }
            return false;
          },
        };
        this.#inputOptions = options;
        const input: InputResult = firstPrompt === undefined ? await this.#readInput(options) : { kind: "submit", text: firstPrompt };
        firstPrompt = undefined;
        if (input.kind === "exit" || this.stopped) break;
        // Through the service: it runs now, then drains what was typed meanwhile, in order (§1.4).
        this.service.input(input.text, TUI_CLIENT);
        await this.service.idle();
      }
    } finally { clearResize(); this.#dispatchInput = undefined; }
  }

  /**
   * The welcome card's team: undefined with the team off (one model, no team row). With it on, only the
   * team the session really calls: the advisor and worker when they are switched on, kept local or private
   * like every helper (helper-models.ts); the architect only when the session can escalate to it (a local or
   * private session is pinned: no fallback, no escalation; session-setup.ts). The advisor and architect only
   * when the session may reach them (spend.ts reachableModels): a free session with no ceiling above $0
   * never calls a paid one, so the card neither names it nor warns about its price (N1).
   */
  #welcomeRoles(): { readonly advisor?: string; readonly worker?: string; readonly architect?: string } | undefined {
    if (!teamOn(this.state)) return undefined;
    const helpers = this.#helperModels();
    const privacy = gatewayPrivacyInput(this.gateway);
    const pinned = isPinnedModel(this.session.model(), privacy.localProviders, privacy.privacyOf);
    const reachable = this.#reachableRole.bind(this);
    return {
      advisor: this.state.autoAdvisor ? reachable(helpers.advisor()) : undefined,
      worker: this.state.autoSubtasks ? helpers.subtask("explore") : undefined,
      architect: pinned ? undefined : reachable(this.roleAssignments().architect),
    };
  }

  /** The welcome's model lines: the team kept on, a refused --model route, no model at all, or the start model. */
  #welcomeNotes(): readonly SafeText[] {
    const start = this.#startModel;
    const refused = this.#routeRefused;
    this.#routeRefused = false;
    return [
      ...(this.state.modelTeamNotice ? [ui(MODEL_TEAM_COPY.kept)] : []),
      ...(refused ? [ui(MODEL_TEAM_COPY.routeNeedsTeam)] : []),
      ...(this.#noModelToRun() ? [ui(MODEL_TEAM_COPY.noFreeModel)] : []),
      ...(start !== undefined && start === this.session.model()
        ? [uiFormat(MODEL_TEAM_COPY.using, { m: modelName(start, this.#factsFor(undefined, start), 40) })]
        : []),
    ];
  }

  /** Once ever: the interface is English and the user writes Spanish prose. */
  async #offerSpanish(text: string): Promise<void> {
    if (this.state.spanishOffered || !shouldOfferSpanish(text)) return;
    this.commit(this.#theme.style.dim(ui({ en: "¿Prefieres la interfaz en español? /idioma es", es: "¿Prefieres la interfaz en español? /idioma es" })));
    this.state = await updateAppState((state) => ({ ...state, spanishOffered: true }));
  }

  stop(): void { this.stopped = true; this.service.abort(); }
  async close(): Promise<void> {
    this.stop();
    await this.service.close();
    this.session?.close();
    await this.service.sandbox.shutdown();
    this.screen.setLive(EMPTY_LIVE);
    await this.writer?.release();
  }
}
