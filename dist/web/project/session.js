/**
 * A web project's session driver (web spec §1.4, §1.7): what AppController does for the TUI minus the
 * rendering, as the ports of one AgentService. It builds every AgentSession through the shared factory
 * (openAgentSession: mode rule, model rule, deny context, undo journal, writer, sticky id), with the same
 * options as the TUI (host = the service's AgentHost, the one ChangeTracker, the one spend meter and $5
 * checkpoint, privacy-wrapped helpers, the web-host policy), runs text turns as the service's one activity,
 * restarts its gateway, and builds the status snapshot and quota facts. The language travels explicitly
 * (no getLang), the process never chdirs, and the prompt scope is the project's pid, never its path.
 *
 * The executor is live (S9): the sandbox switch is the service's (SandboxControl); while it is open the
 * session runs on its minted executor with the sandbox's command auto-approval, and the mode rules, the
 * F15 drain rule and the snapshot all see where the agent runs. S6: the dispatcher runs text turns, `!command`
 * (shell-run.ts) and `/slash` (slash-run.ts) alike, recording each input in the project's ↑ history; the
 * session tools read the open session through the `tools` port; new, resume and continue refresh what
 * `/state` says (resumed, the handoff block, the welcome's folder facts).
 */
import { stripTerminal as publicText } from "../../lib/sanitize.js";
import { isNativeMode } from "../../direct/project-permissions.js";
import { collectNativeChanges, followNativeEdits } from "../../direct/native-changes.js";
import { snapshot as nativeSnapshot } from "../../guardian/snapshot.js";
import { workTracker } from "../../direct/work.js";
import { saveWork } from "../../direct/work-store.js";
import { turnSteering } from "./turn-steering.js";
import { acpTransport } from "../../direct/acp-transport.js";
import { acpName } from "../../direct/acp-types.js";
import { projectTransport } from "../../direct/project-agent.js";
import { createHostExecutor } from "../../agent/exec/host-executor.js";
import { createSandboxCommandAutoApproval } from "../../agent/permissions/policy.js";
import { isMintedExecutor } from "../../agent/sandbox/executor.js";
import { isMintedLease } from "../../agent/sandbox/probe.js";
import { resolveShell } from "../../agent/exec/shell.js";
import { createSecretSet } from "../../agent/fs/secret-set.js";
import { createAgentService } from "../../agent/service/agent-service.js";
import { collectAttachments } from "../../agent/service/attachments.js";
import { EMPTY_HANDOFF, handoffOf, noteFiles, noteObjective, seedHandoff } from "../../agent/service/handoff.js";
import { localApi } from "../../providers/local-api.js";
import { probedLocalChoice } from "../../agent/service/local-models.js";
import { openAgentSession, openingModeFor, sessionModelFor } from "../../agent/service/session-factory.js";
import { MODEL_TEAM_COPY, teamOn } from "../../agent/orchestrator/model-team.js";
import { entryChars, estimateTokens } from "../../agent/context.js";
import { buildStatusSnapshot } from "../../agent/service/status.js";
import { statusMeters } from "../../app/usage.js";
import { transcriptFromHistory } from "../../agent/service/transcript.js";
import { createSessionStore } from "../../agent/session-store.js";
import { gatewayCost, gatewayFreeCheck } from "../../agent/session-setup.js";
import { DEFAULT_MAX_STEP_USD, gatewayModelProfile } from "../../agent/session-window.js";
import { createSpendCheckpoint, createSpendMeter, savedCeiling } from "../../agent/spend.js";
import { SessionStatsTracker } from "../../agent/stats.js";
import { readAppState, updateAppState } from "../../app/app-state.js";
import { openInputHistory } from "../../app/input-history.js";
import { classifyInput, completeFile } from "../../app/slash.js";
import { allProviderEnvNames } from "../../gateway/targets.js";
import { discoverAllReadyModels } from "../../providers/live-catalog.js";
import { freevibePaths } from "../../lib/paths.js";
import { webAdvisorPort, webModelPort, webPlanPort, webSpendingPort } from "./ports.js";
import { projectRoles } from "./roles.js";
import { createSandboxDesk } from "./sandbox-desk.js";
import { isParallelRoot, parallelExecutor } from "./parallel-guard.js";
import { buildExtraTools } from "./tools.js";
import { NO_FOLDER_FACTS, welcomeFolderFacts, welcomeWire } from "./welcome.js";
import { createHostNotices } from "./host-notices.js";
import { runWebShell, webShellSetting } from "./shell-run.js";
import { runWebSlash } from "./slash-run.js";
/** The quota card's retry when the provider named no reset time (freevibe's own wait), as in the TUI. */
const QUOTA_RETRY_MS = 60_000;
export async function createProjectSession(deps) {
    const { gateway, root, chatOnly } = deps;
    const clock = deps.clock ?? Date.now;
    // Mutable: S7's effort, cap, goal, roles and plan, and S9's sandbox network, save app.json and the session
    // reads the saved state.
    let state = deps.state;
    const saveState = deps.saveState ?? updateAppState;
    const save = async (change) => { state = await saveState(change); };
    const spend = createSpendMeter(savedCeiling(state.budgetUsd));
    const stats = new SessionStatsTracker(clock(), () => spend.spent(), gatewayCost(gateway));
    const spendCheckpoint = createSpendCheckpoint();
    const history = chatOnly ? undefined : await openInputHistory(root);
    const discover = deps.discover ?? ((target) => discoverAllReadyModels(target.runtime(), { localInfo: target.localInfo(), marketCacheDir: freevibePaths().cache }));
    let secrets = createSecretSet({ projectRoot: root, globalSecrets: gateway.secrets() });
    let store = createSessionStore({ redactor: secrets });
    let session;
    let writer;
    let liveModels = [];
    let premiumNoticeShown = false;
    let handoff = EMPTY_HANDOFF;
    let turnHistoryStart;
    let folderFacts = NO_FOLDER_FACTS;
    let journal;
    /** Whether the open session is a stored one, and its last handoff block (shown at the transcript's end). */
    let resumedSession = false;
    let resumedHandoff;
    /** How many history entries the resumed session had: its handoff block sits after them. */
    let resumedLength = 0;
    /** The notices the project's opening published (startup, unpark), until another conversation opens. */
    let openingNotices = [];
    let collectingOpening = false;
    const noteOpening = (event) => {
        if (collectingOpening && event.type === "notice")
            openingNotices = [...openingNotices, event.notice];
    };
    /** What the next message tells the model about a `!` output (the TUI's pendingNote). */
    let pendingNote;
    const webShell = deps.webShell ?? webShellSetting;
    /**
     * The composer's id of each input not run yet, keyed by the very `by` object the route passed with it
     * (S6-R2-04): the queue keeps that object with the item, so the id runs with its own item, and an item
     * removed from the queue or held after Esc drops its id with it (a WeakMap holds nothing they dropped).
     */
    const accounts = new WeakMap();
    const attachments = new WeakMap();
    const clientMessages = new WeakMap();
    const takeClientMessage = (by) => {
        const id = clientMessages.get(by);
        clientMessages.delete(by);
        return id;
    };
    /** What the status line knows from the last answer, request count, notice and turn summary (the TUI footer's facts). */
    let latest;
    let requests = 0;
    let notice;
    let summary;
    const sessionModel = () => session?.model() ?? "";
    const maxStepUsd = () => state.maxStepUsd ?? DEFAULT_MAX_STEP_USD;
    const window = (model) => gatewayModelProfile(gateway, { model }, liveModels, maxStepUsd()).window;
    const roles = projectRoles({ gateway, state: () => state, liveModels: () => liveModels, sessionModel });
    /** R2 (ProjectSession.noModelToRun): team off and the session's model may not run without the team. */
    const noModelToRun = () => session !== undefined && !teamOn(state) && roles.single() === undefined;
    const billing = () => ({ meter: spend, ...gatewayFreeCheck(gateway, () => liveModels) });
    const redactor = () => session?.redactor ?? secrets;
    const notices = createHostNotices({ publish: (notice) => service.publish({ type: "notice", notice }), onHost: () => true });
    let activity;
    let steering;
    const observe = (event) => {
        activity?.observe(event);
        stats.observeEvent(event);
        notices.observe(event);
        if (event.type === "attempt")
            requests += 1;
        else if (event.type === "answer")
            latest = { origin: event.origin, privacy: event.privacy };
        else if (event.type === "notice")
            notice = event.notice;
        else if (event.type === "turn-end") {
            summary = event.summary;
            handoff = noteFiles(handoff, event.summary.filesChanged.map((file) => file.path));
            void writer?.recordHandoff(handoffOf(handoff, event.summary.stoppedBy)).catch(() => undefined);
        }
    };
    const snapshot = () => {
        if (session === undefined)
            return undefined;
        const localWindow = gateway.localWindow();
        const selected = session.model();
        const runtime = gateway.runtime();
        const local = probedLocalChoice(runtime, gateway.localInfo());
        // Custom loopback endpoints have no Ollama show response. Require the exact
        // configured model and its explicit capabilities, never infer from a name.
        const configuredLocal = runtime.catalog.providers.some(provider => provider.kind === "local" && localApi(provider, runtime) === "openai" &&
            !runtime.config.disabledProviders.includes(provider.id) && !runtime.otherUserLocal?.has(provider.id) &&
            provider.models.some(model => selected === provider.id + "/" + model.id && model.tags.includes("tools") && model.tags.includes("vision")));
        const vision = !teamOn(state) && !selected.startsWith("freevibe/") && (selected === local ? gateway.localInfo()?.capabilities.includes("vision") :
            configuredLocal || liveModels.some(m => m.ref === selected && m.vision && m.keyState !== "local"));
        return { ...(vision ? { vision: true } : {}), ...buildStatusSnapshot({
                sessionModel: session.model(), ...(latest ? { last: latest } : {}), liveModels, runtime: gateway.runtime(),
                ...(localWindow === undefined ? {} : { localWindow }), sessionWindow: (target) => window(target.model), history: session.history(),
                // P76: each ready provider's first meter, as the TUI footer reads them; the page shows those near their limit.
                turnRequests: requests, meters: statusMeters(gateway, clock(), deps.timeZone), mode: session.mode(), chatOnly, effort: state.effort,
                sessionCostUsd: spend.spent(), budgetUsd: spend.limit(),
                running: service.activity() !== undefined, ...(notice ? { notice } : {}), ...(summary?.stoppedBy ? { stoppedBy: summary.stoppedBy } : {}),
                ...(service.sandbox.network() !== undefined ? { sandbox: service.sandbox.network() } : {}),
            }) };
    };
    const quotaFacts = (question, now) => {
        const single = question.single === true;
        // Single mode: the concrete local ref the loop offered (use-local pins it); the team: the local route's model.
        const localModel = single ? question.localModel : question.localAvailable ? gateway.runtime().config.localModel : undefined;
        return {
            model: sessionModel(),
            waitUntil: { at: question.resetsAt ?? now + QUOTA_RETRY_MS, basis: question.resetsAt === undefined ? "freevibe" : "provider" },
            ...(localModel !== undefined ? { localModel } : {}),
            // Which providers lack a key is the Proveedores page's (S8); the card offers "add a key" without names meanwhile.
            addKeySuggestions: [],
            ...(single ? { single } : {}),
        };
    };
    /**
     * The local model a failure or quota card offers with the team off, as a concrete ref: config.localModel
     * under the first enabled Ollama-API provider when the gateway's own probe says it can use tools (the TUI's
     * #probedLocalChoice). The web session lists nothing itself: the listing (and its fetch seam) is the plane's.
     */
    const localChoice = () => (chatOnly ? undefined : probedLocalChoice(gateway.runtime(), gateway.localInfo()));
    /** A live-ranked start model becomes the project's model; a catalog fallback is chosen again next time (the TUI's #pinStart). */
    const pinStart = async (start) => {
        if (!start.live || chatOnly)
            return;
        await save((current) => ({ ...current, projectModels: { ...current.projectModels, [root]: start.ref } }));
    };
    const openSession = async (entries, given, preserveGrants) => {
        const previous = session;
        const priorWriter = writer;
        const sandboxed = service.sandbox.current()?.executor;
        const copy = isParallelRoot(root);
        const executor = copy ? parallelExecutor(root) : sandboxed ?? await createHostExecutor({ root, shell: resolveShell({ override: state.shell }), providerEnvNames: allProviderEnvNames(gateway.runtime().catalog), secretValues: gateway.secrets() });
        // SC-24 / F9: a local listener another user started since the gateway started is never local or private.
        await gateway.recheckLocalOwners();
        liveModels = await discover(gateway).catch(() => liveModels);
        const mode = copy ? "ask" : openingModeFor({ ...(previous ? { previous: previous.mode() } : {}), preserveGrants, sandbox: sandboxed !== undefined, saved: state.mode });
        // The same rules as the TUI (AppController.#openSession): with the team off one concrete model, no fallback
        // chain, no escalation, no helpers and no loop advisor; a failing model asks instead (model-failed card).
        const team = !copy && teamOn(state);
        const projectModel = state.projectModels[root];
        const start = team ? undefined : roles.singleStart([previous?.model(), projectModel]);
        const coder = team ? roles.startCoder() : start?.ref;
        const model = sessionModelFor({ ...(previous ? { previous: previous.model() } : {}), ...(projectModel !== undefined ? { projectModel } : {}), ...(coder !== undefined ? { coder } : {}), team });
        spend.setLimit(savedCeiling(state.budgetUsd));
        const grants = preserveGrants ? previous?.grants : undefined;
        // Team off: neither helper tool is offered; the saved switches stay for when the team is on.
        const toolState = team ? state : { ...state, autoAdvisor: false, autoSubtasks: false };
        const opened = await openAgentSession({
            executor, chatOnly,
            startWriter: () => store.start(root),
            setup: {
                gateway, windowModels: () => liveModels, spend, chatOnly, maxStepUsd,
                ...(team ? { fallback: { liveModels: () => liveModels, prefs: roles.prefs, architect: () => roles.resolve("architect") } } : {}),
            },
            options: {
                host: service.host, lang: deps.lang(), mode, model, changes: service.changes,
                stepCap: state.stepCap, shell: resolveShell({ override: state.shell }), grants, effort: state.effort,
                ...(sandboxed !== undefined ? { autoApproval: createSandboxCommandAutoApproval({ isMintedExecutor, isMintedLease }) } : {}),
                extraTools: copy ? [] : buildExtraTools({
                    chatOnly, gateway, state: toolState, lang: deps.lang(), host: service.host, roles, billing: billing(), spend, spendCheckpoint,
                    changes: service.changes, stats, grants, sessionModel, allowsWebHost: (name) => service.allowsWebHost(name),
                    online: () => service.sandbox.network() !== "offline",
                    abort: () => service.abort(), window, freeModel: (target) => gatewayModelProfile(gateway, { model: target }, liveModels, maxStepUsd()).free,
                }, executor),
                advisorModel: !copy && team && state.autoAdvisor ? roles.helpers().advisor : undefined,
                // The advisor the loop asks by itself gets its stats row, like an ask_advisor consult.
                onAdvisorRequest: (event) => stats.recordRequestDone(event, "advisor"),
                premiumNotice: { shown: () => premiumNoticeShown, markShown: () => { premiumNoticeShown = true; } },
                spendCheckpoint, chatOnly,
                // Team off: a failing model asks (retry, another model, the local one) instead of falling back.
                ...(team ? {} : { singleModel: true, localModel: localChoice }),
            },
            // Team off: no loop advisor consult either.
            late: (created) => ({ advisorModels: !team ? () => [] : state.autoAdvisor ? () => roles.loopAdvisors(created().model()) : undefined }),
        }, { history: entries, ...(given !== undefined ? { writer: given } : {}) });
        previous?.close();
        session = opened.session;
        stats.setBaselineModel(team ? roles.resolve("architect") ?? roles.resolve("coder") : model);
        journal = opened.journal;
        if (entries.length === 0 || writer !== opened.writer)
            handoff = EMPTY_HANDOFF;
        writer = opened.writer;
        if (priorWriter !== writer)
            await priorWriter?.release();
        if (start !== undefined && model === start.ref)
            await pinStart(start);
    };
    const restart = async () => {
        // A setting saved elsewhere (Ajustes, another tab, the TUI) applies from this restart on.
        state = await (deps.readState ?? readAppState)().catch(() => state);
        await gateway.restart({ ...(state.localNumCtx !== undefined ? { numCtx: state.localNumCtx } : {}), thinking: state.thinking });
        secrets = createSecretSet({ projectRoot: root, globalSecrets: gateway.secrets() });
        store = createSessionStore({ redactor: secrets });
        await service.openSession(session?.history() ?? [], writer, true);
    };
    /** One text turn (the TUI's turn() minus its rendering): attachments, the user message, then the loop as the one activity. */
    const turn = async (text, by, clientMsgId, account, extras) => {
        const current = session;
        if (current === undefined)
            throw new Error("The project has no open session.");
        if (!account && noModelToRun()) {
            // Team off and no free model ready: the turn is not sent; the line says how to pick or connect one. A typed
            // message never gets here (the input route refuses it and its tab opens the picker): a queued one or a command's turn.
            service.publish({ type: "info", tone: "warn", text: MODEL_TEAM_COPY.noFreeModel });
            return;
        }
        const attached = chatOnly ? { blocks: [], failed: [] } : await collectAttachments(text, { root, redactor: current.redactor });
        // A folded block is literal context. It never grants access to @paths or triggers a slash/shell command.
        const literal = extras?.blocks?.map((b, i) => "[Pasted text " + (i + 1) + "]\n" + current.redactor.redact(b)) ?? [];
        const prompt = [text, ...literal, ...attached.blocks, ...(pendingNote !== undefined ? [pendingNote] : [])].join("\n\n");
        pendingNote = undefined;
        handoff = noteObjective(handoff, text);
        requests = 0;
        summary = undefined;
        notice = undefined;
        let outcome = { aborted: false, threw: true };
        try {
            await service.runActivity("turn", async (signal) => {
                turnHistoryStart = current.history().length;
                try {
                    let liveEdits;
                    if (!chatOnly)
                        activity = workTracker(account ? ("acp" in account ? account.acp.who : account.who) : "freevibe", v => current.redactor.redactCommandOutput(v), work => {
                            service.publish({ type: "info", tone: "ok", text: { es: "Actividad del agente", en: "Agent activity" }, work });
                            liveEdits?.onBoard(work);
                        }, account ? ("acp" in account ? account.acp.model : account.model?.id) : current.model());
                    // A receipt in this tab needs the counts only. No binary data or private paths in replayed events.
                    const imageCount = (account ? ("acp" in account ? account.acp : account).images : extras?.vision?.images)?.length;
                    service.publish({ type: "user-message", text, ...(clientMsgId !== undefined ? { clientMsgId } : {}),
                        ...(imageCount ? { imageCount } : {}), ...(literal.length ? { blockCount: literal.length } : {}) });
                    activity?.begin();
                    for (const file of attached.failed)
                        service.publish({ type: "info", tone: "warn", text: { es: `No se pudo adjuntar ${file}.`, en: `Could not attach ${file}.` } });
                    const external = !!account && ("acp" in account || isNativeMode(account.permission ?? "ask"));
                    const base = external && !chatOnly ? await nativeSnapshot(root).catch(() => undefined) : undefined;
                    if (base)
                        liveEdits = followNativeEdits(base, text => current.redactor.redact(text), (paths, partial) => activity?.verified(paths, partial));
                    try {
                        if (account && "acp" in account) {
                            const plan = account.acp;
                            const name = acpName(plan.who);
                            if (chatOnly)
                                service.publish({ type: "info", tone: "ok", text: { es: "Trabajando con " + name + " · Permisos del cliente", en: "Working with " + name + " · Client permissions" } });
                            const live = plan.who === "grok" && plan.selection && !chatOnly && writer?.id ? turnSteering({
                                plan, owner: by,
                                available: id => !signal.aborted && writer?.id === id && current === session
                                    && service.activity() === "turn" && !service.sandbox.current() && service.pending().length === 0,
                                clean: text => current.redactor.redactCommandOutput(text),
                                queued: id => {
                                    const sender = service.queuedSender(id);
                                    if (!sender || attachments.has(sender))
                                        return;
                                    const selected = accounts.get(sender);
                                    const row = service.queuedItems().find(item => item.id === id);
                                    if (selected && "acp" in selected && row)
                                        return { by: sender, plan: selected.acp, text: row.text };
                                },
                                remove: id => service.removeQueued(id),
                                offer: offer => {
                                    activity?.steering(offer);
                                    const items = service.queuedItems();
                                    if (items.length)
                                        service.publish({ type: "queue", items });
                                },
                                latestStep: () => activity?.snapshot().nodes.reduce((n, node) => Math.max(n, node.id), 0) ?? 0,
                                accepted: (text, id, during, after) => {
                                    service.publish({ type: "user-message", text, clientMsgId: id, during, after });
                                    void history?.record(text).catch(() => undefined);
                                },
                                held: (text, reason) => service.publish({ type: "held-draft", text, reason: reason === "unknown" ? "steer-unknown" : "steer-refused" }),
                            }) : undefined;
                            steering = live;
                            const ended = await current.runTurn(prompt, signal, {
                                model: "account/" + plan.who, nativeProject: true, mode: "ask", finishSteering: live?.finish,
                                transport: acpTransport({ ...plan, work: activity?.cli, steer: live?.offer }, root, current.redactor, deps.lang() === "es", service.host),
                            }, extras);
                            outcome = { aborted: signal.aborted, stoppedBy: ended.stoppedBy };
                            return;
                        }
                        let noteCount = 0, previousNote = "";
                        const say = (raw, placement) => {
                            // Complete, public, top-level CLI commentary only. Never persist it in
                            // the work cache or feed it back as a command on a later invocation.
                            if (signal.aborted || noteCount >= 24 || raw.length > 2400 || !raw.trim())
                                return;
                            const safe = current.redactor.redactCommandOutput(publicText(raw)).trim();
                            if (!safe || safe === previousNote || !current.redactor.canEndLine?.(safe) || /-----BEGIN|<\/?(?:think|thinking|analysis|reasoning|scratchpad|tool_use)(?:\s|>)/iu.test(safe))
                                return;
                            previousNote = safe;
                            noteCount++;
                            service.publish({ type: "info", tone: "ok", narration: placement ?? true, text: { es: safe, en: safe } });
                        };
                        const permission = account?.permission ?? "ask";
                        const nativeProject = isNativeMode(permission);
                        if (account && (chatOnly || permission !== "ask")) {
                            const name = account.who === "claude" ? "Claude" : "Codex";
                            const labels = { ask: ["Preguntar", "Ask"], plan: ["Solo lectura", "Read only"], "auto-edit": ["Aceptar ediciones", "Accept edits"],
                                "claude-auto": ["Auto de Claude", "Claude Auto"], "dont-ask": ["Denegar si requiere permiso", "Deny if permission required"],
                                workspace: ["Solo el proyecto", "Workspace"], review: ["Revisión automática", "Auto-review"], "full-access": ["Acceso total", "Full access"] };
                            const [es, en] = labels[permission];
                            const detail = account.model?.ultracode ? " · Ultracode" : "";
                            service.publish({ type: "info", tone: permission === "full-access" ? "warn" : "ok", text: { es: `Trabajando con ${name} · ${es}${detail}`, en: `Working with ${name} · ${en}${detail}` } });
                        }
                        const ended = account ? await current.runTurn(prompt, signal, {
                            model: `account/${account.who}`, nativeProject, mode: nativeProject ? "ask" : permission,
                            transport: projectTransport({ ...account, say, work: activity?.cli, evidence: () => activity?.snapshot() }, root, value => current.redactor.redact(value), deps.lang() === "es"),
                        }, extras) : await current.runTurn(prompt, signal, undefined, extras);
                        outcome = { aborted: signal.aborted, stoppedBy: ended.stoppedBy };
                    }
                    finally {
                        if (external && !chatOnly) {
                            await liveEdits?.stop();
                            const after = base ? await collectNativeChanges(base, text => current.redactor.redact(text)).catch(() => undefined) : undefined;
                            if (after) {
                                service.recordNativeChanges(after.records);
                                if (after.records.length) {
                                    handoff = noteFiles(handoff, after.records.map(f => f.path));
                                    await writer?.recordHandoff(handoffOf(handoff, outcome.threw ? "error" : outcome.stoppedBy)).catch(() => undefined);
                                }
                                activity?.observed(after.records.map(f => f.path), after.partial);
                            }
                            if (!after)
                                activity?.verified([], true);
                            if (!after || after.partial)
                                service.publish({ type: "info", tone: "warn", text: { es: "La lista de cambios puede estar incompleta. Revisa la carpeta.", en: "Some changes may be missing. Check the folder." } });
                        }
                    }
                }
                finally {
                    // A listener can immediately read /state on activity.end. Finish the record before publishing it.
                    steering = undefined;
                    const board = activity?.close(outcome.aborted, outcome.threw ? "error" : outcome.stoppedBy);
                    if (board)
                        await saveWork(root, writer?.id, board).catch(() => undefined);
                    turnHistoryStart = undefined;
                    activity = undefined;
                }
            });
        }
        finally {
            turnHistoryStart = undefined;
            activity = undefined;
            service.endTurn(outcome);
        }
    };
    /** One input from any client (§1.4): recorded in the ↑ history (redacted), then a turn, a `!` or a `/slash`. */
    const dispatch = async (text, by) => {
        // Taken before anything awaits: the id belongs to this input only (a `!` or a /command's turn drops it).
        const clientMsgId = takeClientMessage(by);
        const extras = attachments.get(by);
        attachments.delete(by);
        const account = accounts.get(by);
        accounts.delete(by);
        const current = session;
        if (current !== undefined)
            await history?.record(current.redactor.redact(text)).catch(() => undefined);
        const input = classifyInput(text);
        if (input.kind === "prompt")
            return turn(text, by, clientMsgId, account, extras);
        if (input.kind === "shell") {
            return runWebShell(input.command, {
                chatOnly, service, session: () => session, shellOverride: () => state.shell, webShell, notices,
                noteForModel: (note) => { pendingNote = note; },
            });
        }
        // The command's composer id goes on its `ui-open`, so the tab that typed it follows it (S6-R1-09).
        return runWebSlash(input.name, input.arg, input.known, by, { chatOnly, service, turn, newSession, continueLatest, ...(clientMsgId !== undefined ? { clientMsgId } : {}) });
    };
    const tools = {
        chatOnly,
        executor: () => "host",
        journal: () => journal,
        grants: () => session?.grants,
        compact: async (signal) => (session === undefined ? false : session.compact(signal)),
        historyTokens: () => estimateTokens((session?.history() ?? []).reduce((sum, item) => sum + entryChars(item), 0)),
        contextWindow: () => (session === undefined ? undefined : window(session.model())),
        stats: () => stats.snapshot({ now: clock(), effort: state.effort, ...(state.budgetUsd !== undefined ? { budgetUsd: state.budgetUsd } : {}) }),
        // /seguridad and the location chip's panel (P67): the open sandbox's lease, as the TUI reads it.
        security: () => {
            const open = service.sandbox.current();
            if (open === undefined)
                return { kind: "host" };
            const lease = open.executor.lease;
            return { kind: "sandbox", tier: lease?.tier ?? "unknown", grade: lease?.grade ?? "attended", network: open.networkMode() };
        },
        loops: () => {
            // Team off: no loop advisor (the loop asks no other model).
            if (!teamOn(state))
                return { autoAdvisor: false };
            const advisor = roles.helpers().advisor();
            return { autoAdvisor: state.autoAdvisor, ...(advisor !== undefined ? { advisorModel: advisor } : {}) };
        },
        completeFile: (text, cursor) => (chatOnly ? undefined : completeFile(root, text, cursor)),
        inputHistory: async () => history?.entries() ?? [],
    };
    /** The welcome's folder facts follow the open session (its last-session line, its instruction files). */
    const refreshFolderFacts = async () => {
        const current = session;
        folderFacts = current === undefined || chatOnly
            ? NO_FOLDER_FACTS
            : await welcomeFolderFacts({ root, session: current, store, currentId: writer?.id, resumed: resumedSession, now: clock(), redact: (text) => redactor().redact(text) }).catch(() => NO_FOLDER_FACTS);
    };
    const opened = async (resumed) => {
        resumedSession = resumed?.status === "resumed";
        resumedHandoff = resumed?.status === "resumed" ? resumed.session.handoff : undefined;
        resumedLength = resumed?.status === "resumed" ? resumed.session.entries.length : 0;
        handoff = seedHandoff(resumedHandoff, "");
        pendingNote = undefined;
        openingNotices = [];
        await refreshFolderFacts();
    };
    // The service calls opened() inside the switch's activity (S6-R2-01), so an input queued behind it sees the new conversation.
    const newSession = () => service.newSession();
    const resume = (id) => service.resume(id);
    const continueLatest = () => service.continueLatest();
    const port = {
        root, chatOnly,
        open: openSession,
        current: () => (session ? { id: writer?.id, history: session.history() } : undefined),
        store: () => store,
        restart,
    };
    const portSources = {
        gateway, root, chatOnly, session: () => session, state: () => state, save, liveModels: () => liveModels, roles, spend, stats, billing,
        lang: deps.lang, clock, reopen: () => service.openSession(session?.history() ?? [], writer, true),
        publish: (event) => service.publish(event),
    };
    const modelPort = webModelPort(portSources);
    const service = createAgentService({
        scope: deps.scope,
        redactor,
        timeZone: deps.timeZone,
        clock,
        quotaFacts,
        session: () => writer?.id,
        changes: deps.changes,
        sessions: port,
        dispatch,
        tools,
        drainFacts: () => ({ writes: service.changes.writes(), shellOnHost: service.sandbox.current() === undefined }),
        modes: {
            current: () => session?.mode(),
            apply: (mode) => { session?.setMode(mode); },
            executor: () => (service.sandbox.current() === undefined ? "host" : "sandbox"),
            chatOnly,
            clearGrants: () => {
                const cleared = session?.grants.list().length ?? 0;
                session?.grants.clear();
                return cleared;
            },
        },
        snapshot,
        switched: opened,
        local: { onAgentEvent: observe, onServiceEvent: noteOpening },
        ...(deps.modeChanged !== undefined ? { modeChanged: deps.modeChanged } : {}),
        models: modelPort,
        spending: webSpendingPort(portSources),
        advisor: webAdvisorPort(portSources),
        plans: webPlanPort(portSources, modelPort),
        ...(deps.connect ? { connect: deps.connect } : {}),
        sandbox: {
            root, chatOnly, gatewayPort: () => gateway.port(),
            ...(deps.appPort !== undefined ? { extraClosedPorts: [deps.appPort] } : {}),
            ...(deps.openSandbox !== undefined ? { open: deps.openSandbox } : {}),
            session: {
                reopen: () => service.openSession(session?.history() ?? [], writer, true),
                savedNetwork: () => state.sandboxNetwork,
                savedMode: () => state.mode,
                // The web has no --mode flag: a mode is the user's once they pick it (userChoseMode).
                explicitMode: () => false,
            },
        },
    });
    /** Opens the session the way `start` was asked to; true when a stored one was resumed. */
    const startSession = async (how) => {
        const unpark = how.unpark;
        if (unpark === undefined) {
            const started = await service.start(how.continueLast === true ? { continueLast: true } : {});
            resumedHandoff = started.resumed.status === "resumed" ? started.resumed.session.handoff : undefined;
            resumedLength = started.resumed.status === "resumed" ? started.resumed.session.entries.length : 0;
            handoff = seedHandoff(resumedHandoff, "");
            return started.resumed.status === "resumed";
        }
        // An unpark (§1.7): the parked session reopens keeping the tracker state the park stored; a new or
        // resumed session would forget the accepted risk, which only ends with its session.
        const resumed = unpark.sessionId === undefined || chatOnly
            ? undefined
            : await store.resume(unpark.sessionId, { projectRoot: root, markLedgerStale: () => { } });
        if (resumed?.ok === true)
            await service.openSession(resumed.session.entries, resumed.writer, true);
        else
            await service.openSession([], undefined, true);
        service.publish({ type: "session-opened", id: writer?.id ?? "", resumed: resumed?.ok === true });
        service.announceMode();
        resumedHandoff = resumed?.ok === true ? resumed.session.handoff : undefined;
        resumedLength = resumed?.ok === true ? resumed.session.entries.length : 0;
        handoff = seedHandoff(resumedHandoff, "");
        return resumed?.ok === true;
    };
    const sandboxDesk = createSandboxDesk({
        service, root, chatOnly, redact: (text) => redactor().redact(text), webShell,
        ...(deps.sandboxAudit !== undefined ? { audit: deps.sandboxAudit } : {}),
        exec: { session: () => session, shellOverride: () => state.shell, noteForModel: (note) => { pendingNote = note; } },
        saveNetwork: async (sandboxNetwork) => {
            state = { ...state, sandboxNetwork };
            await (deps.saveAppState ?? updateAppState)((saved) => ({ ...saved, sandboxNetwork }));
        },
    });
    return {
        service, root, chatOnly,
        sandbox: sandboxDesk,
        sessionId: () => writer?.id,
        branch: () => folderFacts.git && folderFacts.branch && folderFacts.branch.length <= 120 && redactor().redact(folderFacts.branch) === folderFacts.branch ? folderFacts.branch : undefined,
        redactFile: (text) => redactor().redactCommandOutput(text),
        restoredPaths: () => !chatOnly && !service.sandbox.current() && resumedSession && writer
            ? (resumedHandoff?.files ?? []).filter(file => redactor().redactCommandOutput(file) === file) : [],
        activeWork: () => activity?.snapshot(),
        steering: () => steering,
        resumed: () => resumedSession,
        newSession, resume, continueLatest,
        noteClientMessage(by, clientMsgId, account, extras) {
            if (extras)
                attachments.set(by, extras);
            if (account)
                accounts.set(by, account);
            clientMessages.set(by, clientMsgId);
        },
        transcript: () => {
            const entries = session?.history() ?? [];
            const kept = turnHistoryStart === undefined ? entries : entries.slice(0, turnHistoryStart);
            // The handoff block closes the resumed part, the opening's notices follow it, then the turns after the open (ids stay `h<index>`).
            const opening = openingNotices.map((notice, index) => ({ id: `o${index}`, kind: "service-notice", notice }));
            const all = transcriptFromHistory(kept, redactor());
            const later = all.filter((item) => Number(item.id.slice(1)) >= resumedLength);
            const before = resumedHandoff === undefined ? all.filter((item) => Number(item.id.slice(1)) < resumedLength) : transcriptFromHistory(kept.slice(0, resumedLength), redactor(), resumedHandoff);
            return [...before, ...opening, ...later];
        },
        store: () => store,
        redact: (text) => redactor().redact(text),
        async start(how = {}) {
            collectingOpening = true;
            try {
                resumedSession = await startSession(how);
            }
            finally {
                collectingOpening = false;
            }
            await refreshFolderFacts();
            return resumedSession;
        },
        noModelToRun,
        welcome(folder) {
            if (session === undefined)
                return undefined;
            // Team off: one model, no team row (the TUI's welcome team is undefined then).
            const team = teamOn(state);
            const helpers = roles.helpers();
            const architect = team ? roles.resolve("architect") : undefined;
            const advisor = team && state.autoAdvisor ? helpers.advisor() : undefined;
            return welcomeWire(folderFacts, {
                folder, session, gateway, state, snapshot: snapshot(),
                roles: { ...(advisor !== undefined ? { advisor } : {}), ...(architect !== undefined ? { architect } : {}) },
                noModel: noModelToRun(),
                teamKept: state.modelTeamNotice === true,
            });
        },
        appState: () => state,
        sessionModel,
        async reloadState() {
            state = await (deps.readState ?? readAppState)().catch(() => state);
        },
        saveState: save,
        liveModels: () => liveModels,
        async refreshModels() {
            liveModels = await discover(gateway).catch(() => liveModels);
            return liveModels;
        },
        roles: () => roles,
        spending: () => {
            const budgetUsd = spend.limit();
            return {
                spentUsd: spend.spent(), effort: state.effort, ...(budgetUsd !== undefined ? { budgetUsd } : {}), ...(state.goal !== undefined ? { goal: state.goal } : {}),
                stats: stats.snapshot({ now: clock(), effort: state.effort, ...(budgetUsd !== undefined ? { budgetUsd } : {}) }),
            };
        },
        async close() {
            session?.close();
            await writer?.flush().catch(() => undefined);
            await writer?.release();
            session = undefined;
        },
    };
}
