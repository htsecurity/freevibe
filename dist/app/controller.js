import { createAgentSession, DEFAULT_MODEL } from "../agent/loop.js";
import { DEFAULT_MAX_STEP_USD, gatewayModelProfile, gatewayModelTargets } from "../agent/session-window.js";
import { createSessionStore } from "../agent/session-store.js";
import { createHostExecutor } from "../agent/exec/host-executor.js";
import { classifierShellFor, resolveShell } from "../agent/exec/shell.js";
import { classifyCommand } from "../agent/permissions/classify.js";
import { deniedByName, checkDenied, createDenyContext } from "../agent/fs/deny.js";
import { confinePath } from "../agent/fs/confine.js";
import { readHardened, looksBinary } from "../agent/tools/read-file.js";
import { createUndoJournal } from "../agent/undo.js";
import { createSecretSet } from "../agent/fs/secret-set.js";
import { entryChars, estimateTokens } from "../agent/context.js";
import { autoAssignRoles, resolveRoleModel } from "../agent/orchestrator/roles.js";
import { assignRolesFromLive } from "../agent/orchestrator/live-scoring.js";
import { gatewayPrivacyInput, refPrivacy } from "../agent/model-privacy.js";
import { advisorCandidates, isPinnedModel } from "../agent/orchestrator/fallback-chain.js";
import { createChangeTracker, historyMayHaveChanged } from "../agent/permissions/changes.js";
import { costOfCall, gatewayFreeCheck, sessionSetup, webTools } from "../agent/session-setup.js";
import { stickySessionId } from "../agent/sticky-session.js";
import { discoverAllReadyModels } from "../providers/live-catalog.js";
import { freevibePaths } from "../lib/paths.js";
import { createSandboxCommandAutoApproval } from "../agent/permissions/policy.js";
import { isMintedExecutor } from "../agent/sandbox/executor.js";
import { openPersistentSandbox } from "../agent/sandbox/manager.js";
import { isMintedLease } from "../agent/sandbox/probe.js";
import { createAskAdvisorTool } from "../agent/tools/advisor.js";
import { createRunSubtaskTool } from "../agent/tools/subtask.js";
import { createHostGrants, isDocsHost } from "../agent/tools/web-hosts.js";
import { subtaskChildRunner, turnEndingAsk } from "../agent/subtask-child.js";
import { createSpendCheckpoint, createSpendMeter, reachableModels, savedCeiling } from "../agent/spend.js";
import { loopNoticeOf } from "../agent/history.js";
import { SessionStatsTracker } from "../agent/stats.js";
import { allProviderEnvNames } from "../gateway/targets.js";
import { getLang, shouldOfferSpanish } from "../lib/lang.js";
import { stripTerminal } from "../lib/sanitize.js";
import { EMPTY_SAFE, ui, uiFormat } from "../lib/safe-text.js";
import { readyProviders, hasKey } from "../providers/readiness.js";
import { renderMarkdown } from "../tui/markdown.js";
import { EMPTY_LIVE } from "../tui/screen.js";
import { createTheme, themeOptions } from "../tui/theme.js";
import { VERSION } from "../version.js";
import { hostModeAfterSandbox, nextMode, updateAppState } from "./app-state.js";
import { openInputHistory } from "./input-history.js";
import { classifyInput, completeSlash, completeFile, unknownCommandText } from "./slash.js";
import { startStatusTicker } from "./status-ticker.js";
import { suspendCommand } from "./suspend.js";
import { helperModels } from "./helper-models.js";
import { TypeAheadQueue } from "./type-ahead.js";
import { appUsageRows } from "./usage.js";
import { footerLines } from "./views/footer.js";
import { indented, label as safeLabel, modelName, quotaOf } from "./views/format.js";
import { fullDiffLines, permissionPrompt, permissionScrollback, placePermissionPrompt } from "./views/permission-prompt.js";
import { quotaCardPrompt } from "./views/quota-card.js";
import { answerChanged, answerLines, answerTag, answerWidth, countdownStatus, eventLines, noticeLines, privacyNoticeOnce, questionPrompt, thinkingStatus, thoughtBlockLines, userLines, waitingStatus, writingStatus } from "./views/turn.js";
import { MAX_OUTPUT_TAIL, toolCardLines } from "./views/tool-card.js";
import { welcomeLines } from "./views/welcome.js";
import { handoffLines } from "./views/handoff.js";
import { EMPTY_HANDOFF, handoffOf, noteCommand, noteFiles, noteObjective, previousSession, recentSession, seedHandoff } from "./handoff.js";
import { runSlash } from "./commands/index.js";
import { autoHostNotice } from "./commands/mode.js";
import { AnswerPrinter } from "./answer-printer.js";
import { gitBranch } from "./git-branch.js";
export function viewContext(screen) {
    return {
        width: Math.max(1, screen.columns() - 1), now: Date.now(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        theme: createTheme(themeOptions({ env: process.env, platform: process.platform, isTTY: process.stdout.isTTY === true, mode: screen.kind })),
    };
}
export function hostExecutorFor(options) {
    const { gateway, root, state } = options;
    return createHostExecutor({ root, shell: resolveShell({ override: state.shell }), providerEnvNames: allProviderEnvNames(gateway.runtime().catalog), secretValues: gateway.secrets() });
}
function rich(screen) {
    return "chooseFitted" in screen;
}
const NO_APPROVAL = Object.freeze({ approved: false, diffShown: false });
export class AppController {
    options;
    screen;
    gateway;
    root;
    displayRoot;
    chatOnly;
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    state;
    session;
    writer;
    journal;
    store;
    rawCommandOutput = "";
    lastSandboxCommand;
    sandboxSession;
    /** One spend counter and ceiling for the whole app run: every session it opens (reopen, subtasks, advisor) bills it. */
    spend;
    /** What the AI wrote since the user last let the project's code run (permissions/changes.ts); shared by every session of the run. */
    #changes = createChangeTracker();
    /** Session stats; its cost total is the spend meter's, so /estadisticas and the footer agree. */
    stats;
    /** Every live model of every connected API (prices included), refreshed when the session opens. */
    liveModels = [];
    changed = new Map();
    diffs = new Map();
    pendingNote;
    stopped = false;
    #active;
    #status;
    /** What the spinner is timing (thinking or waiting for a provider); render() turns it into the status with a live clock. */
    #phase;
    /** The model of the last upstream attempt this turn: the one actually thinking (a route alias says less). */
    #attemptModel;
    #latest;
    #notice;
    #summary;
    #requests = 0;
    #holdBack = 100;
    #cards = new Map();
    /** The running call's permission prompt: approved, and whether its whole diff already went to the scrollback. Calls run one at a time. */
    #approval = NO_APPROVAL;
    #spinning = false;
    #needsKeys = false;
    #localWindowRequested = false;
    /** The premium-window cost notice shows once per app session, across reopened agent sessions. */
    #premiumNoticeShown = false;
    /** The "$5 spent, go on?" checkpoint (premium cost fix item 5), shared by every session this app opens. */
    #spendCheckpoint = createSpendCheckpoint();
    #theme;
    /** Orders the scrollback of a turn: thought line, answer text, then tool cards (answer-printer.ts). */
    #printer;
    #webWarned = false;
    /** Hosts web_fetch may reach this session ("Sí para <host> durante esta sesión"), parent and subtasks alike. */
    #webGrants = createHostGrants();
    /** Providers whose privacy notice was already printed this session (one notice each). */
    #privacyNoticed = new Set();
    #shellNetWarned = false;
    /** What the turn-end handoff block is built from (objective, files, last failing command). */
    #handoff = EMPTY_HANDOFF;
    /** The status line shows a tool call being written (cleared when the answer or the call ends). */
    #writing = false;
    /** The session's mode is the auto-edit a sandbox start picked by itself, not one the user chose. */
    #modeFromSandbox = false;
    /** Messages typed while a turn ran (type-ahead), sent in order as the next inputs. */
    #queued = new TypeAheadQueue();
    /** The input box's options (history, completion, keys), shared by readInput and the type-ahead composer. */
    #inputOptions;
    /** Queued messages held back after a turn that did not finish; the next input box opens with them. */
    #heldDraft;
    constructor(options) {
        this.options = options;
        this.screen = options.screen;
        this.gateway = options.gateway;
        this.root = options.root;
        this.displayRoot = options.displayRoot;
        this.chatOnly = options.chatOnly;
        this.state = options.state;
        this.spend = createSpendMeter(savedCeiling(options.state.budgetUsd));
        // Rows priced like the meter (cache writes, OpenRouter's reported cost), so they add up to it.
        this.stats = new SessionStatsTracker(Date.now(), () => this.spend.spent(), costOfCall);
        this.#theme = viewContext(this.screen).theme;
        this.#printer = new AnswerPrinter({
            view: () => this.view(),
            clean: (text) => stripTerminal(this.session.redactor.redact(stripTerminal(text))),
            commit: (lines) => this.commit(...lines),
            now: () => Date.now(),
        });
        this.store = createSessionStore({ redactor: createSecretSet({ projectRoot: this.root, globalSecrets: this.gateway.secrets() }) });
    }
    view() {
        return { theme: this.#theme, width: Math.max(1, this.screen.columns() - 1), now: Date.now(), timeZone: this.timeZone };
    }
    get instructions() {
        return this.session.instructions.included.map(({ rel, text }) => ({ name: rel, bytes: Buffer.byteLength(text) }));
    }
    /**
     * Every live model of the connected APIs, ranked with the public market data (cached in memory
     * for 5 minutes and on disk for 6 hours, so opening a session stays fast).
     */
    async discoverModels(forceRefresh = false) {
        const models = await discoverAllReadyModels(this.gateway.runtime(), {
            localInfo: this.gateway.localInfo(),
            marketCacheDir: freevibePaths().cache,
            ...(forceRefresh ? { forceRefresh: true } : {}),
        });
        this.liveModels = models;
        return models;
    }
    /** W of the model a session uses: live discovery, then the catalog; the local window only for local models. */
    sessionWindow(target) {
        return gatewayModelProfile(this.gateway, target, this.liveModels, this.maxStepUsd()).window;
    }
    /** Whether a session model is free (live pricing, else a `:free` id); paid models never hear about free limits. */
    sessionModelFree(model) {
        return gatewayModelProfile(this.gateway, { model }, this.liveModels, this.maxStepUsd()).free;
    }
    /** Input price of a premium session model (cost-sized window, A3 item 5); undefined for every other model. */
    sessionPremiumInput(model) {
        return gatewayModelProfile(this.gateway, { model }, this.liveModels, this.maxStepUsd()).premiumInputPer1M;
    }
    /** The /ajustes step cost: USD one premium request may cost (sizes its window). */
    maxStepUsd() {
        return this.state.maxStepUsd ?? DEFAULT_MAX_STEP_USD;
    }
    roleAssignments() {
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
    resolveRole(role) {
        const explicit = this.state.roleModels[role];
        if (explicit)
            return resolveRoleModel(role, this.state.roleModels, this.gateway.runtime(), {
                localInfo: this.gateway.localInfo(),
                preference: this.state.tierPreference,
            });
        return this.roleAssignments()[role];
    }
    sandboxState() {
        if (!this.sandboxSession)
            return undefined;
        return this.sandboxSession.networkMode() === "bridge" ? "online" : "offline";
    }
    async enterSandbox(opts = {}) {
        if (this.chatOnly) {
            this.commit(ui({ en: "Sandbox requires a project folder.", es: "El sandbox requiere una carpeta de proyecto." }));
            return false;
        }
        if (this.sandboxSession) {
            if (opts.network) {
                const mode = opts.network === "online" ? "bridge" : "none";
                if (!(await this.sandboxSession.setNetwork(mode))) {
                    // Fail closed: the sandbox keeps its current network and the caller must not save the change.
                    this.commit(this.#networkRefusal(opts.network));
                    return false;
                }
                await this.open(this.session?.history() ?? [], this.writer, true);
            }
            return true;
        }
        const netMode = opts.network ?? this.state.sandboxNetwork;
        const opened = await openPersistentSandbox({
            projectRoot: this.root,
            gatewayPort: this.gateway.port(),
            network: netMode === "online" ? "bridge" : "none",
            fresh: opts.fresh,
        });
        if (!opened.ok) {
            this.commit(uiFormat({ en: "Could not start sandbox VM ({k}). Make sure Docker/Colima is installed and running.", es: "No se pudo abrir la VM del sandbox ({k}). Comprueba que Docker/Colima esté instalado." }, { k: safeLabel(opened.failure.kind, 40) }));
            return false;
        }
        this.sandboxSession = opened;
        if (netMode === "online" && opened.networkMode() !== "bridge")
            this.commit(this.#networkRefusal("online"));
        await this.open(this.session?.history() ?? [], this.writer, true);
        this.render();
        return true;
    }
    #networkRefusal(requested) {
        return requested === "online"
            ? ui({
                en: "The sandbox stays offline: internet needs freevibe's own VM with its firewall (Colima on Apple silicon), which is not available or did not apply.",
                es: "El sandbox sigue sin internet: la red necesita la VM propia de freevibe con su cortafuegos (Colima en Apple silicon), que no está disponible o no se pudo aplicar.",
            })
            : ui({ en: "Could not switch the sandbox network; it was left as it was.", es: "No se pudo cambiar la red del sandbox; se ha dejado como estaba." });
    }
    async exitSandbox() {
        if (!this.sandboxSession)
            return;
        const prev = this.sandboxSession;
        this.sandboxSession = undefined;
        await prev.close();
        const hostMode = hostModeAfterSandbox(this.session.mode(), { sandboxDefault: this.#modeFromSandbox, saved: this.state.mode });
        this.#modeFromSandbox = false;
        this.session.setMode(hostMode);
        await this.open(this.session?.history() ?? [], this.writer, true);
        this.#noticeAutoMode();
        this.render();
    }
    /** The spend meter with prices: what advisor (the tool and the /advisor command) and subtask requests bill. */
    billing() {
        return { meter: this.spend, ...gatewayFreeCheck(this.gateway, () => this.liveModels) };
    }
    /** A mode the user picks (/modo, Shift+Tab) is theirs: it survives leaving the sandbox. */
    setSessionMode(mode) {
        const before = this.session.mode();
        this.#modeFromSandbox = false;
        this.session.setMode(mode);
        if (before !== "auto")
            this.#noticeAutoMode();
        this.render();
    }
    /** Auto turned on outside the sandbox (here, Shift+Tab, /modo, /ajustes, a saved default, leaving the sandbox): one notice line. */
    #noticeAutoMode() {
        if (this.chatOnly || this.sandboxSession !== undefined || this.session.mode() !== "auto")
            return;
        this.commit(...indented(this.#theme.style.warning(autoHostNotice()), this.view()));
    }
    commit(...lines) { this.screen.commit(lines); }
    error(error) { this.commit(safeLabel(this.session?.redactor.redact(error instanceof Error ? error.message : String(error)) ?? "Unable to start the session.")); }
    /** Files reached the project outside the agent's tools (/sandbox aplicar): Auto on the host asks before the next task. */
    noteProjectChanged() {
        this.#changes.note();
    }
    /** Advisor and subtask models, kept local on a local-only session and private on /privado (helper-models.ts). */
    #helperModels() {
        return helperModels({
            sessionModel: () => this.session?.model() ?? "", runtime: () => this.gateway.runtime(), resolveRole: (role) => this.resolveRole(role),
            privacyOf: gatewayPrivacyInput(this.gateway).privacyOf, localInfo: () => this.gateway.localInfo(),
        });
    }
    /** The loop's ordered advisors for `coder` (other vendors first), within the session's privacy class. */
    #loopAdvisors(coder) {
        const candidates = advisorCandidates({ coder, liveModels: this.liveModels, advisor: this.resolveRole("advisor"), prefs: this.#livePrefs(), ...gatewayPrivacyInput(this.gateway) });
        return this.#helperModels().advisors(candidates);
    }
    /** web_fetch: docs hosts and this session's approved hosts unasked; any other host, redirect hops included, gets the card. */
    #webHosts() {
        return { permits: (host) => isDocsHost(host) || this.#webGrants.has(host), ask: (request) => this.permission(request) };
    }
    #buildExtraTools(executor) {
        if (this.chatOnly)
            return [];
        const tools = [];
        const onlineEnabled = () => this.sandboxSession ? this.sandboxSession.networkMode() === "bridge" : true;
        const webHosts = this.#webHosts();
        tools.push(...webTools(onlineEnabled, webHosts));
        const helpers = this.#helperModels();
        if (this.state.autoAdvisor) {
            tools.push(createAskAdvisorTool({
                transport: this.gateway.transport,
                resolveModel: helpers.advisor,
                billing: this.billing(),
                // A free session with no cap never asks a paid advisor: a free one of the loop's list, or none.
                sessionModel: () => this.session?.model() ?? "",
                alternatives: () => this.#loopAdvisors(this.session?.model() ?? ""),
                onConsult: (info) => this.emit({ type: "advisor", model: info.model, reason: info.reason, advice: info.advice }),
            }));
        }
        if (this.state.autoSubtasks) {
            const billing = this.billing();
            tools.push(createRunSubtaskTool({
                resolveModel: helpers.subtask,
                billing, sessionModel: () => this.session?.model() ?? "",
                emit: (event) => this.emit(event),
                runChild: subtaskChildRunner({
                    executor,
                    transport: this.gateway.transport,
                    upstream: this.gateway.upstream,
                    globalSecrets: this.gateway.secrets(),
                    lang: getLang(),
                    shell: resolveShell({ override: this.state.shell }),
                    ...(this.session?.grants ? { grants: this.session.grants } : {}),
                    changes: this.#changes,
                    ...(executor.kind === "sandbox" ? { autoApproval: createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease }) } : {}),
                    bench: this.gateway.bench,
                    window: (target) => this.sessionWindow(target), freeModel: (model) => this.sessionModelFree(model), paidModel: billing.paidModel,
                    routeCandidates: (model) => gatewayModelTargets(this.gateway, model),
                    extraTools: webTools(onlineEnabled, webHosts),
                    spend: this.spend, costOf: costOfCall,
                    // The $5 card for a subtask's spend; «Parar» ends the whole turn, like Esc.
                    spendCheckpoint: { checkpoint: this.#spendCheckpoint, ask: turnEndingAsk((question) => this.question(question), () => this.#active?.abort()) },
                    askPermission: (req) => this.permission(req),
                    onEvent: (event) => {
                        if (event.type === "request-done")
                            this.stats.recordRequestDone(event, "subtask");
                    },
                }),
            }));
        }
        return tools;
    }
    /** `ref` when the session model may reach it without spending it may not (spend.ts reachableModels), else undefined. */
    #reachableRole(ref) {
        if (ref === undefined)
            return undefined;
        return reachableModels(this.billing(), this.session.model(), [ref]).length > 0 ? ref : undefined;
    }
    /** The preferences /roles uses, for the session's fallback chain and advisors. */
    #livePrefs() {
        return { preference: this.state.tierPreference, ...(this.state.budgetUsd !== undefined ? { budgetUsd: this.state.budgetUsd } : {}), wantsCheapPremium: true, efforts: [this.state.effort] };
    }
    async open(history = [], writer, preserveGrants = false) {
        const previous = this.session;
        const priorWriter = this.writer;
        const executor = this.sandboxSession ? this.sandboxSession.executor : await hostExecutorFor(this);
        // Refresh every live model of the connected APIs so role choice and prices are real.
        this.liveModels = await this.discoverModels().catch(() => this.liveModels);
        const autoApproval = this.sandboxSession
            ? createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease })
            : undefined;
        // Full is for one session: /nuevo and /reanudar start again in ask.
        const priorMode = previous?.mode() === "full" && !preserveGrants ? "ask" : previous?.mode();
        const mode = priorMode ?? this.options.mode ?? (this.sandboxSession ? "auto-edit" : this.state.mode);
        // "Yes for this session, I understand the risk" ends with the session, like the grants (/nuevo, /reanudar).
        if (!preserveGrants) {
            this.#changes.forgetRisk();
            this.#webGrants.clear();
        }
        if (!previous)
            this.#modeFromSandbox = this.options.mode === undefined && this.sandboxSession !== undefined;
        const model = previous?.model() ?? this.options.model ?? this.state.projectModels[this.root] ?? this.resolveRole("coder") ?? DEFAULT_MODEL;
        const deny = this.chatOnly ? undefined : await createDenyContext(executor.root);
        const journal = deny && executor.kind === "host" ? createUndoJournal({ root: executor.root, deny }) : undefined;
        const currentWriter = this.chatOnly ? undefined : writer ?? this.store.start(this.root);
        const host = { emit: (event) => this.emit(event), askPermission: (request) => this.permission(request), ask: (question) => this.question(question) };
        // The saved ceiling is the meter's (a plan saved with budgetUsd takes effect on reopen); the spend carries on.
        this.spend.setLimit(savedCeiling(this.state.budgetUsd));
        // The same setup as `-p` (agent/session-setup.ts): window, prices, privacy, fallback chain, the spend meter.
        const setup = sessionSetup({
            gateway: this.gateway,
            windowModels: () => this.liveModels,
            spend: this.spend,
            chatOnly: this.chatOnly,
            maxStepUsd: () => this.maxStepUsd(),
            fallback: {
                liveModels: () => this.liveModels,
                prefs: () => this.#livePrefs(),
                architect: () => this.resolveRole("architect"),
                sessionModel: () => next.model(),
            },
        });
        const next = await createAgentSession({
            ...setup,
            executor, host, lang: getLang(), mode, model, history, writer: currentWriter, changes: this.#changes,
            stepCap: this.state.stepCap, shell: resolveShell({ override: this.state.shell }),
            grants: preserveGrants ? previous?.grants : undefined, undo: journal,
            effort: this.state.effort,
            ...(autoApproval ? { autoApproval } : {}),
            extraTools: this.#buildExtraTools(executor),
            advisorModel: this.state.autoAdvisor ? this.#helperModels().advisor : undefined,
            // The loop's advisors (other vendors first) stay within the session's privacy, like every helper.
            advisorModels: this.state.autoAdvisor ? () => this.#loopAdvisors(next.model()) : undefined,
            premiumNotice: { shown: () => this.#premiumNoticeShown, markShown: () => { this.#premiumNoticeShown = true; } },
            sessionId: stickySessionId(currentWriter),
            spendCheckpoint: this.#spendCheckpoint,
            chatOnly: this.chatOnly,
        });
        this.stats.setBaselineModel(this.resolveRole("architect") ?? this.resolveRole("coder"));
        previous?.close();
        this.session = next;
        if (history.length === 0)
            this.#handoff = EMPTY_HANDOFF;
        this.writer = currentWriter;
        this.journal = journal;
        if (priorWriter !== currentWriter)
            await priorWriter?.flush();
    }
    async resume(id) {
        if (this.chatOnly)
            return false;
        const resumed = await this.store.resume(id, { projectRoot: this.root, markLedgerStale: () => { } });
        if (!resumed.ok)
            return false;
        this.changed.clear();
        this.diffs.clear();
        this.pendingNote = undefined;
        // A resumed session whose AI wrote files: those files are on disk, so Auto asks before running them.
        if (historyMayHaveChanged(resumed.session.entries))
            this.#changes.note();
        await this.open(resumed.session.entries, resumed.writer);
        const firstUser = resumed.session.entries.find((entry) => entry.role === "user");
        this.#handoff = seedHandoff(resumed.session.handoff, firstUser?.role === "user" ? firstUser.text : "");
        for (const entry of resumed.session.entries) {
            const loop = loopNoticeOf(entry);
            if (loop !== undefined)
                this.commit(...noticeLines({ kind: "loop-detected", ...loop }, this.view()));
            else if (entry.role === "user")
                this.commit(...userLines(this.session.redactor.redact(entry.text), this.view()));
            if (entry.role === "assistant" && entry.text) {
                const rows = renderMarkdown(stripTerminal(this.session.redactor.redact(entry.text)), this.#theme, () => answerWidth(this.view()));
                this.commit(...answerLines(rows, true, this.view()));
            }
        }
        if (resumed.session.handoff)
            this.commit(EMPTY_SAFE, ...handoffLines(resumed.session.handoff, this.view()));
        return true;
    }
    /** `-c` and `/continuar`: resumes this project's newest session other than the one being written. */
    async continueLatest() {
        if (this.chatOnly)
            return false;
        const previous = previousSession(await this.store.list(this.root), this.writer?.id);
        return previous ? this.resume(previous.id) : false;
    }
    /** Stores the turn-end handoff block in the session file (display only; never sent to the model). */
    #recordHandoff(summary) {
        this.#handoff = noteFiles(this.#handoff, summary.filesChanged.map((file) => file.path));
        this.writer?.recordHandoff(handoffOf(this.#handoff, summary.stoppedBy)).catch((error) => this.error(error));
    }
    async restartGateway() {
        await this.gateway.restart({ numCtx: this.state.localNumCtx, thinking: this.state.thinking });
        this.store = createSessionStore({ redactor: createSecretSet({ projectRoot: this.root, globalSecrets: this.gateway.secrets() }) });
        await this.open(this.session.history(), this.writer, true);
        this.#localWindowRequested = false;
    }
    async classic(command, args = [], restart = false) {
        const code = await suspendCommand(this.screen, command, args);
        if (restart)
            await this.restartGateway();
        return code;
    }
    /**
     * Switches the session model. By default it is also pinned to this project; `pin: false` (the
     * automatic coder) clears the pin instead, so later role or strategy changes still apply on open.
     */
    async chooseModel(model, options = {}) {
        this.session.setModel(model);
        const pin = options.pin ?? true;
        const pinned = (models) => pin ? { ...models, [this.root]: model } : Object.fromEntries(Object.entries(models).filter(([root]) => root !== this.root));
        if (!this.chatOnly)
            this.state = await updateAppState((state) => ({ ...state, projectModels: pinned(state.projectModels) }));
        this.render();
    }
    async setEffort(effort) {
        this.session.setEffort(effort);
        this.state = await updateAppState((state) => ({ ...state, effort }));
        this.render();
    }
    async setBudget(budgetUsd) {
        const ceiling = savedCeiling(budgetUsd);
        this.spend.setLimit(ceiling);
        this.state = await updateAppState((state) => ({ ...state, budgetUsd: ceiling }));
        this.render();
    }
    async setGoal(goal) {
        this.state = await updateAppState((state) => ({ ...state, goal }));
        this.render();
    }
    /** The last thoughts of this session, collapsed in the scrollback and expandable with Ctrl+T. */
    get thoughts() {
        return this.#printer.thoughts;
    }
    /** `/pensamiento [n]` and Ctrl+T: the last thought (n=1) or an older one, 1-based from the end. */
    showThought(n = 1) {
        const thoughts = this.thoughts;
        const total = thoughts.length;
        if (total === 0) {
            this.commit(ui({ en: "No thinking in this session yet (reasoning models only).", es: "Aún no hay pensamientos en esta sesión (solo modelos con razonamiento)." }));
            return;
        }
        const index = Math.min(Math.max(1, n), total);
        const thought = thoughts[total - index];
        if (!thought)
            return;
        this.commit(...thoughtBlockLines(index, total, this.session.redactor.redact(stripTerminal(thought.text)), this.view()));
    }
    emit(event) {
        this.stats.observeEvent(event);
        const ctx = this.view();
        if (event.type === "text") {
            this.#printer.text(event.text);
        }
        else if (event.type === "attempt") {
            this.#printer.attempt();
            this.#requests += 1;
            this.#attemptModel = { provider: event.provider, model: event.model };
            this.#status = waitingStatus({ provider: event.provider, name: this.#liveName(this.#attemptModel) }, 0);
            this.#phase = { kind: "waiting", since: Date.now(), target: { provider: event.provider, model: event.model } };
            this.#spinning = true;
        }
        else if (event.type === "countdown") {
            this.#status = countdownStatus(event.secondsLeft);
            this.#phase = undefined;
        }
        else if (event.type === "reasoning") {
            this.#printer.reasoning(event.chars, event.text);
            this.#status = thinkingStatus(this.#printer.thinkingChars);
            this.#phase = { kind: "thinking", since: this.#printer.thinkingSince ?? Date.now() };
            this.#spinning = true;
        }
        else if (event.type === "answer") {
            this.#printer.endStep();
            if (answerChanged(this.#latest?.origin, event.origin)) {
                this.commit(EMPTY_SAFE, ...answerTag(event.origin, event.privacy, ctx, this.#factsFor(event.origin.provider, event.origin.served ?? event.origin.model)));
            }
            const notice = privacyNoticeOnce(this.#privacyNoticed, event.origin.provider, event.privacy, ctx);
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
        }
        else if (event.type === "tool-progress") {
            // The model is still writing a tool call: show what and how much in the live status line.
            const path = event.path === undefined ? undefined : this.session.redactor.redact(stripTerminal(event.path));
            this.#status = writingStatus({ name: event.name, chars: event.chars, ...(path ? { path } : {}) }, ctx);
            this.#spinning = false;
            this.#writing = true;
        }
        else if (event.type === "tool-start") {
            this.#printer.endStep();
            this.#status = undefined;
            this.#writing = false;
            this.#approval = NO_APPROVAL;
            this.#cards.set(event.call.id, { call: event.call, state: { kind: "running" } });
        }
        else if (event.type === "tool-output") {
            const card = this.#cards.get(event.callId);
            if (card)
                this.#cards.set(event.callId, { ...card, output: [...(card.output ?? []), event.line].slice(-MAX_OUTPUT_TAIL) });
        }
        else if (event.type === "tool-end") {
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
                if (event.result.diff)
                    this.diffs.set(event.result.diff.path, event.result.diff);
                if (card.call.name === "run_command" && !event.declined) {
                    this.rawCommandOutput = event.result.fullOutput ?? event.result.content;
                    if (this.sandboxSession && event.result.command)
                        this.lastSandboxCommand = event.result.command.text;
                }
            }
        }
        else {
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
            if (event.type === "notice")
                this.#notice = event.notice;
            if (event.type === "turn-end") {
                this.#summary = event.summary;
                for (const file of event.summary.filesChanged)
                    this.changed.set(file.path, file);
                this.#recordHandoff(event.summary);
                this.commit(EMPTY_SAFE, ...eventLines(event, ctx), EMPTY_SAFE);
            }
            else {
                this.commit(...eventLines(event, ctx));
            }
        }
        this.render();
    }
    render() {
        if (!this.session)
            return;
        const ctx = this.view();
        const shown = this.#latest ? { provider: this.#latest.origin.provider, model: this.#latest.origin.served ?? this.#latest.origin.model } : undefined;
        const facts = shown ? this.#factsFor(shown.provider, shown.model) : this.#factsFor(undefined, this.session.model());
        const limit = this.#contextLimit(facts);
        const meters = appUsageRows(this.gateway, ctx.now, ctx.timeZone).filter((row) => row.usage.state.kind === "ready").flatMap(({ provider, usage }) => usage.meters.slice(0, 1).map((meter) => ({ provider: usage.provider, meter, quota: quotaOf(provider, meter) })));
        const pending = this.session.redactor.redact(stripTerminal(this.#printer.partial));
        const visible = pending.length > this.#holdBack ? stripTerminal(pending.slice(0, -this.#holdBack)) : undefined;
        this.screen.setLive({
            stream: this.#printer.pending(visible), status: this.#liveStatus(ctx.now), spinning: this.#spinning,
            queue: this.#queued.previews(),
            popup: [...this.#cards.values()].flatMap((card) => toolCardLines(card, ctx)).slice(-8),
            footer: footerLines({ last: this.#latest, model: this.session.model(), ...(facts ? { facts } : {}),
                context: { estimate: estimateTokens(this.session.history().reduce((sum, item) => sum + entryChars(item), 0)), limit },
                turnRequests: this.#requests, meters, mode: this.session.mode(), chatOnly: this.chatOnly,
                sandbox: this.sandboxState(),
                effort: this.state.effort,
                sessionCostUsd: this.spend.spent(),
                budgetUsd: this.spend.limit(),
                running: this.#active !== undefined, notice: this.#notice, stoppedBy: this.#summary?.stoppedBy,
            }, ctx),
        });
    }
    /**
     * The window the footer's context meter fills. A model on this machine runs with the local num_ctx,
     * so it never uses the catalog's context (a market match of the same id); until num_ctx is read the
     * meter shows only the estimate. Other models use the window the loop prunes against (the session
     * model's, capped at 200k free / 128k paid), else the catalog's context, else the local window.
     */
    #contextLimit(facts) {
        if (this.#runsLocally())
            return this.gateway.localWindow();
        const model = this.session.model();
        const target = { model, ...(this.#latest ? { lastProvider: this.#latest.origin.provider } : {}) };
        return this.sessionWindow(target) ?? facts?.contextLength ?? this.#factsFor(undefined, model)?.contextLength ?? this.gateway.localWindow();
    }
    /** The last answer came from this machine; before any answer, the session model itself is local (its own id). */
    #runsLocally() {
        if (this.#latest)
            return this.#latest.privacy === "local";
        return refPrivacy(this.session.model(), this.gateway.runtime()) === "local";
    }
    /** Live facts of a `provider/model` ref (the stats rows), looked up like the status bar: provider and model apart. */
    modelFacts(ref) {
        const slash = ref.indexOf("/");
        return slash > 0 ? this.#factsFor(ref.slice(0, slash), ref.slice(slash + 1)) : this.#factsFor(undefined, ref);
    }
    /**
     * Live facts (display name, price, context) of a model: by `provider/model` ref, else by the bare
     * model id. Unknown models get none, so no price is ever invented (a guessed one carries `~`).
     */
    #factsFor(provider, model) {
        const ref = provider !== undefined ? `${provider}/${model}` : model;
        const live = this.liveModels.find((item) => item.ref === ref)
            ?? this.liveModels.find((item) => item.modelId === model && (provider === undefined || item.providerId === provider));
        if (!live)
            return undefined;
        return {
            name: live.displayName, isFree: live.isFree, inputPer1M: live.inputPer1M, outputPer1M: live.outputPer1M,
            ...(live.priceGuessed ? { priceGuessed: true } : {}),
            ...(live.contextLength !== undefined ? { contextLength: live.contextLength } : {}),
        };
    }
    /** The spinner's status with the elapsed time of the current phase (the 1 s ticker keeps it counting). */
    #liveStatus(now) {
        const phase = this.#phase;
        if (!phase || !this.#spinning)
            return this.#status;
        const elapsedMs = Math.max(0, now - phase.since);
        if (phase.kind === "waiting")
            return waitingStatus({ provider: phase.target.provider, name: this.#liveName(phase.target) }, elapsedMs);
        return thinkingStatus(this.#printer.thinkingChars, { elapsedMs, model: this.#liveName(this.#attemptModel ?? { model: this.session.model() }) });
    }
    /** The model's live display name, as the status bar shows it (modelName), else the id prettified. */
    #liveName(target) {
        return modelName(target.model, this.#factsFor(target.provider, target.model), 28);
    }
    /** Host mode warning: this command leaves the computer and is NOT sandboxed. */
    #warnOutsideComputer(ctx) {
        const text = ui({
            en: "! No sandbox: this command runs on your computer and can send data out. Isolate it with /sandbox.",
            es: "! Sin sandbox: este comando se ejecuta en tu ordenador y puede enviar datos fuera. Aíslalo con /sandbox.",
        });
        this.commit(...indented(ctx.theme.style.yellow(text), ctx));
    }
    async permission(request) {
        this.#printer.endStep();
        if (!this.sandboxSession && request.kind === "command" && request.classification.network) {
            this.#warnOutsideComputer(this.view());
        }
        if (this.stopped || this.#active?.signal.aborted)
            return { kind: "deny" };
        // The tool card skips the diff only when the whole diff already went to the scrollback.
        let diffShown = false;
        for (;;) {
            const screen = this.screen;
            // «lo pide:» names the model as the status line does (its live display name).
            const asker = request.requestedBy;
            const requesterFacts = this.#factsFor(asker.provider, asker.served ?? asker.model);
            const options = requesterFacts ? { requesterFacts } : {};
            let choose;
            if (rich(screen)) {
                choose = screen.chooseFitted((fits) => {
                    const placed = placePermissionPrompt(request, this.view(), fits, options);
                    if (placed.scrollback.length > 0)
                        diffShown = true;
                    return placed;
                });
            }
            else {
                this.commit(...permissionScrollback(request, this.view()));
                diffShown = true;
                choose = screen.choose(permissionPrompt(request, this.view(), { ...options, layout: "compact" }));
            }
            const answer = await choose;
            switch (answer) {
                case "allow":
                case "allow-session":
                    this.#approval = { approved: true, diffShown };
                    if (answer === "allow-session" && request.kind === "web")
                        this.#webGrants.add(request.host);
                    return { kind: answer };
                case "deny": return { kind: "deny" };
                case "deny-tell": return { kind: "deny", note: await this.screen.readLine(ui({ en: "What should the AI do instead?", es: "¿Qué debería hacer la IA en su lugar?" })) };
                case "show-diff":
                    if (request.kind === "file") {
                        this.commit(...fullDiffLines(request.diff, this.view()));
                        diffShown = true;
                    }
                    break;
            }
        }
    }
    async question(question) {
        if (this.stopped || this.#active?.signal.aborted)
            return { kind: "stop" };
        if (question.kind === "quota") {
            const ctx = this.view();
            const rows = appUsageRows(this.gateway, ctx.now, ctx.timeZone);
            const answer = await this.screen.choose(quotaCardPrompt({
                model: this.session.model(), rows,
                waitUntil: { at: question.resetsAt ?? Date.now() + 60_000, basis: question.resetsAt === undefined ? "freevibe" : "provider" },
                localModel: question.localAvailable ? this.gateway.runtime().config.localModel : undefined,
                addKeySuggestions: rows.filter(({ usage }) => usage.state.kind === "no-key").map(({ usage }) => usage.name),
            }, ctx));
            if (answer.kind === "add-key") {
                this.#needsKeys = true;
                return { kind: "stop" };
            }
            return answer;
        }
        const answer = await this.screen.choose(questionPrompt(question, this.view()));
        if (answer !== "tell")
            return { kind: answer };
        const note = await this.screen.readLine(ui({ en: "What should the AI do instead?", es: "¿Qué debería hacer la IA en su lugar?" }));
        return note ? { kind: "tell", note } : { kind: "stop" };
    }
    async activity(run) {
        const abort = new AbortController();
        this.#active = abort;
        const cancel = this.screen.onInterrupt(() => abort.abort());
        const stopTicker = this.screen.kind === "rich" ? startStatusTicker(() => this.render(), () => this.#spinning) : () => undefined;
        this.render();
        try {
            return await run(abort.signal);
        }
        finally {
            stopTicker();
            cancel();
            this.#active = undefined;
            this.#spinning = false;
            this.#status = undefined;
            this.#phase = undefined;
            this.render();
        }
    }
    async turn(text) {
        if (!text)
            return;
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
        this.commit(EMPTY_SAFE, ...userLines(this.session.redactor.redact(text), this.view()));
        const stopTypeAhead = this.#startTypeAhead();
        let outcome = { aborted: false, threw: true };
        try {
            await this.activity(async (signal) => {
                const summary = await this.session.runTurn(prompt, signal);
                outcome = { aborted: signal.aborted, stoppedBy: summary.stoppedBy };
            });
        }
        finally {
            stopTypeAhead();
            this.#holdQueued(outcome);
        }
        if (this.#needsKeys) {
            this.#needsKeys = false;
            await runSlash(this, "/claves", "");
        }
    }
    /** After Esc, a denied prompt or an error, queued messages wait in the input box instead of running. */
    #holdQueued(outcome) {
        const held = this.#queued.holdAfter(outcome);
        if (held === undefined)
            return;
        this.#heldDraft = this.#heldDraft === undefined ? held : `${this.#heldDraft}\n${held}`;
        this.commit(this.#theme.style.dim(ui({
            en: "Queued messages were not sent: they are back in the input box to edit, send or delete.",
            es: "Los mensajes en cola no se han enviado: están en el cuadro de texto para editarlos, enviarlos o borrarlos.",
        })));
    }
    /**
     * Type-ahead (rich mode): while the model answers, a composer stays open; Enter queues the text and
     * the run loop sends it as the next input (slash commands included). Returns the closer.
     */
    #startTypeAhead() {
        const options = this.#inputOptions;
        if (!options || !this.screen.startQueuedInput)
            return () => undefined;
        return this.screen.startQueuedInput({
            ...options,
            placeholder: ui({ en: "Type the next message · Enter queues it", es: "Escribe el siguiente mensaje · Enter lo pone en cola" }),
        }, (text) => {
            this.#queued.push(text);
            this.render();
        });
    }
    async attachments(text) {
        const blocks = [];
        let remaining = 50_000;
        const deny = await createDenyContext(this.root);
        for (const match of text.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|([^\s]+))/g)) {
            const file = match[1] ?? match[2];
            if (!file || remaining === 0)
                continue;
            const target = await confinePath(this.root, file);
            if (!target.ok || await checkDenied(deny, target)) {
                this.commit(uiFormat({ en: "Could not attach {path}.", es: "No se pudo adjuntar {path}." }, { path: safeLabel(file) }));
                continue;
            }
            const read = await readHardened(target.real, remaining);
            if (!read.ok || looksBinary(read.file.bytes)) {
                this.commit(uiFormat({ en: "Could not attach {path}.", es: "No se pudo adjuntar {path}." }, { path: safeLabel(file) }));
                continue;
            }
            remaining -= read.file.bytes.length;
            blocks.push(`User-attached file ${safeLabel(target.rel)}:\n${this.session.redactor.redact(stripTerminal(read.file.bytes.toString("utf8")))}`);
        }
        return blocks;
    }
    async shell(command) {
        if (!command)
            return;
        if (this.chatOnly) {
            this.commit(ui({ en: "Chat only in this folder.", es: "Solo chat en esta carpeta." }));
            return;
        }
        const executor = this.session.executor;
        if (this.sandboxSession)
            this.lastSandboxCommand = command;
        const result = await this.activity((signal) => executor.run({ command, cwd: executor.root, signal, timeoutMs: 120_000 }));
        if (result.kind !== "ran") {
            this.commit(ui({ en: "The command did not run.", es: "El comando no se ejecutó." }));
            return;
        }
        this.session.redactor.refresh();
        this.rawCommandOutput = this.session.redactor.redactCommandOutput(stripTerminal(result.result.output));
        this.commit(stripTerminal(this.rawCommandOutput));
        const classification = classifyCommand(command, { root: executor.root, shell: classifierShellFor(resolveShell({ override: this.state.shell }).kind) });
        if (!this.sandboxSession && classification.network && !this.#shellNetWarned) {
            this.#shellNetWarned = true;
            this.#warnOutsideComputer(this.view());
        }
        const safe = classification.level === "auto" && !classification.compound && !classification.invisible && !deniedByName(command) && !/[~$*?[\]{}]/u.test(command);
        if (safe)
            this.pendingNote = `User ran this command: ${this.session.redactor.redact(command)}\nRedacted output:\n${this.rawCommandOutput.slice(0, 8_000)}`;
        else
            this.commit(ui({ en: "Output stays out of the model context because it may contain secrets.", es: "No se envía al modelo porque puede contener secretos." }));
    }
    async run() {
        if (this.options.sandbox) {
            await this.enterSandbox({ fresh: this.options.sandboxFresh, network: this.options.sandboxNet });
        }
        if (!this.session)
            await this.open();
        const continued = this.options.continueLast === true && await this.continueLatest();
        const lastSession = continued || this.chatOnly ? undefined : recentSession(previousSession(await this.store.list(this.root), this.writer?.id), Date.now());
        const context = this.view();
        const runtime = this.gateway.runtime();
        const localModel = runtime.config.localModel;
        const assigned = this.roleAssignments();
        // Only the team the session really calls: the advisor and worker when they are switched on, kept local
        // or private like every helper (helper-models.ts); the architect only when the session can escalate to
        // it (a local or private session is pinned: no fallback, no escalation; session-setup.ts). The advisor and
        // architect only when the session may reach them (spend.ts reachableModels): a free session with no
        // ceiling above $0 never calls a paid one, so the card neither names it nor warns about its price (N1).
        const helpers = this.#helperModels();
        const privacy = gatewayPrivacyInput(this.gateway);
        const pinned = isPinnedModel(this.session.model(), privacy.localProviders, privacy.privacyOf);
        const reachable = this.#reachableRole.bind(this);
        const roles = {
            advisor: this.state.autoAdvisor ? reachable(helpers.advisor()) : undefined,
            worker: this.state.autoSubtasks ? helpers.subtask("explore") : undefined,
            architect: pinned ? undefined : reachable(assigned.architect),
        };
        const gitRoot = this.session.instructions.gitRoot;
        const branch = await gitBranch(gitRoot);
        const facts = this.#factsFor(undefined, this.session.model());
        const roleFacts = Object.fromEntries([roles.advisor, roles.worker, roles.architect].flatMap((ref) => {
            const found = ref ? this.#factsFor(undefined, ref) : undefined;
            return ref && found ? [[ref, found]] : [];
        }));
        this.commit(EMPTY_SAFE, ...welcomeLines({ version: VERSION, folder: this.displayRoot, git: Boolean(gitRoot),
            ...(branch ? { branch } : {}), ...(facts ? { facts } : {}), roleFacts,
            mode: this.session.mode(), model: this.session.model(), ready: readyProviders(runtime).filter((provider) => provider.kind === "cloud").map((provider) => ({ name: provider.name, keyless: provider.keyOptional && !hasKey(provider, runtime) })),
            local: localModel ? { model: localModel, contextTokens: this.gateway.localWindow() } : undefined,
            instructions: this.instructions, subfolder: this.options.subfolder,
            roles: { advisor: roles.advisor, worker: roles.worker, architect: roles.architect },
            sandbox: this.sandboxState(),
            effort: this.state.effort,
            budgetUsd: this.spend.limit(),
            ...(this.state.goal ? { goal: this.state.goal } : {}),
            isolated: Boolean(this.sandboxSession),
            ...(lastSession ? { lastSession: { ageMs: lastSession.ageMs, firstPrompt: this.session.redactor.redact(lastSession.firstPrompt) } } : {}),
        }, context), EMPTY_SAFE);
        this.#noticeAutoMode();
        const history = this.chatOnly ? undefined : await openInputHistory(this.root);
        const clearResize = this.screen.onResize(() => this.render());
        try {
            while (!this.stopped) {
                this.render();
                const options = { placeholder: ui({ en: "Ask for a task, @file or type / for commands ", es: "Escribe tu tarea, @archivo o / para comandos " }), history: history?.entries() ?? [], complete: (text, cursor) => completeSlash(text, cursor) ?? (!this.chatOnly ? completeFile(this.root, text, cursor) : undefined),
                    onShiftTab: () => {
                        this.setSessionMode(nextMode(this.session.mode()));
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
                const held = this.#heldDraft;
                this.#heldDraft = undefined;
                const input = await this.#queued.next(() => this.screen.readInput(held === undefined ? options : { ...options, initialText: held }));
                if (input.kind === "exit" || this.stopped)
                    break;
                const parsed = classifyInput(input.text);
                try {
                    await history?.record(this.session.redactor.redact(input.text));
                    if (parsed.kind === "slash") {
                        if (parsed.known)
                            await runSlash(this, parsed.name, parsed.arg);
                        else if (parsed.name === "/")
                            await runSlash(this, "/ayuda", "");
                        else
                            this.commit(unknownCommandText(parsed.name));
                    }
                    else if (parsed.kind === "shell")
                        await this.shell(parsed.command);
                    else {
                        await this.#offerSpanish(parsed.text);
                        await this.turn(parsed.text);
                    }
                }
                catch (error) {
                    this.error(error);
                }
            }
        }
        finally {
            clearResize();
        }
    }
    /** Once ever: the interface is English and the user writes Spanish prose. */
    async #offerSpanish(text) {
        if (this.state.spanishOffered || !shouldOfferSpanish(text))
            return;
        this.commit(this.#theme.style.dim(ui({ en: "¿Prefieres la interfaz en español? /idioma es", es: "¿Prefieres la interfaz en español? /idioma es" })));
        this.state = await updateAppState((state) => ({ ...state, spanishOffered: true }));
    }
    stop() { this.stopped = true; this.#active?.abort(); }
    async close() {
        this.stop();
        this.session?.close();
        await this.sandboxSession?.close().catch(() => undefined);
        this.screen.setLive(EMPTY_LIVE);
        await this.writer?.flush();
    }
}
