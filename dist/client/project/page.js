/**
 * The project page `#/p/<pid>` (web spec §5.3, §2.8): `/state` first (the stored transcript, the status
 * snapshot, pending cards, the queue and the running turn's start seq), then the project stream from the
 * seq the page holds; every frame goes through the model's reducer, and a `reset` fetches `/state` again.
 * A closed, held or unknown project shows the panel instead (page-state.ts). `#/p/<pid>/s/<id>` shows a
 * stored conversation read-only (F14): it resumes nothing until "Continuar esta conversación" (S6, P17).
 * The session tools (menu, panel, `ui-open`) live in tools-host.ts.
 */
import { planeDelete, planeGet, planePost } from "../api.js";
import { byId, closestFrom, el } from "../dom.js";
import { checks } from "../envelope.js";
import { steerCopy } from "./steer.js";
import { onLangChange, t, lang } from "../i18n.js";
import { chatSteps } from "./chat-steps.js";
import { stepByStep, whenViewChanges } from "./conversation-view.js";
import { showWork } from "./work.js";
import { followTranscript } from "./follow-transcript.js";
import { openKeyDialog } from "../views/key-dialog.js";
import { adminRow, loadProviderRows } from "../views/providers-admin.js";
import { createCardHost } from "./cards.js";
import { initProjectComposer } from "./composer.js";
import { initCostChip } from "./cost-chip.js";
import { initEffortMenu } from "./effort-menu.js";
import { followsAction } from "./action-follow.js";
import { initModelPicker } from "./model-picker.js";
import { foldForeignHubCard, folderHint, hubCardForeign, hubCardOpen, knownProject, markCurrentProject, routeHubKey } from "./hub.js";
import { applyFrame, modelFromState, storedItems, takeHeldDraft, takeUiOpen } from "./model.js";
import { heldText } from "./open.js";
import { inviteAfterUse, retireInvitation } from "../star.js";
import { heldActions, openFromPanel, setHeader, setLive, showPanel } from "./page-state.js";
import { revealText } from "./reveal.js";
import { markShownSession } from "./side-sessions.js";
import { initSandboxSwitch } from "./sandbox-switch.js";
import { openStream } from "./stream.js";
import { initToolsHost } from "./tools-host.js";
import { createTranscriptView } from "./transcript-view.js";
import { liveWelcome } from "./welcome-live.js";
import { proposalDraft } from "./proposals.js";
import { guardianProject, initGuardian } from "./guardian.js";
import { initParallel } from "./parallel.js";
import { displayName, isCopy } from "./parallel-data.js";
import { welcomeNode } from "./welcome-view.js";
import { heldByOf, projectStateOf, projectsOf, transcriptPageOf } from "./wire-check.js";
import { resumeOf } from "./wire-tools.js";
let shown;
let live;
let generation = 0;
let transcript;
let cards;
let composer;
let tools;
let parallel;
let sandboxSwitch;
/** When this tab answered a quota card's "Añadir otra clave" (P49): only that tab follows `action open-keys`. */
let addKeyAnsweredAt;
/** When this tab answered «Elegir otro modelo…» on a model-failed or quota card: only that tab follows `action open-models`. */
let pickModelAnsweredAt;
let modelPicker;
/** When this tab answered "Conectar OpenRouter y activar" (followConnect). */
let connectAnsweredAt;
/** The project card shown last: a new one folds another tab's hub card (S5-R3-01). */
let lastCardId;
const log = () => byId("proj-log", HTMLElement);
let follow;
/** S7-R2-07: the consent card the banner points at ("Responde a la pregunta de abajo…"); its close clears it. */
let bannerPrompt;
function notify(text, tone = "info") {
    bannerPrompt = undefined;
    const banner = byId("proj-banner", HTMLElement);
    const shownText = text ?? (live?.chatOnly === true ? t("chatOnlyNote") : undefined);
    banner.hidden = shownText === undefined;
    banner.textContent = shownText ?? "";
    banner.dataset.tone = text === undefined ? "info" : tone;
}
/** "Continuar la última conversación" on an empty project: close it, then open it with its last session (P14, P83). */
async function continueLast(pid) {
    generation += 1;
    stopLive();
    const closed = await planeDelete(`/app/api/projects/${pid}`, checks.any);
    if (!closed.ok)
        return loadLive(pid);
    await openFromPanel({ pid, continueLast: true }, () => void loadLive(pid));
}
function renderEmpty() {
    // Notice and info lines alone (a saved Auto's startup notice, S6-R1-06) keep the welcome: nothing was said yet.
    const items = live?.model.items ?? [];
    const empty = live !== undefined && !live.offline && !live.model.turnActive && !live.model.pending.length && !live.model.work && !live.model.activity && items.every((item) => item.kind === "notice" || item.kind === "info");
    byId("proj-empty", HTMLElement).hidden = !empty;
    byId("proj-log-col", HTMLElement).hidden = empty && items.length === 0;
    const host = byId("proj-welcome", HTMLElement);
    const current = live;
    host.hidden = !empty || current?.welcome === undefined;
    if (current === undefined)
        return;
    byId("proj-empty-title", HTMLElement).textContent = t("projEmptyTitle", { name: revealText(current.name) });
    // Chat-only has no files to explain, search or write (S5-R4-04, §6.3).
    byId("proj-sugs", HTMLElement).hidden = current.chatOnly;
    if (empty && current.welcome !== undefined) {
        const expanded = host.dataset.project === current.pid && host.querySelector("details")?.open === true;
        const node = welcomeNode(liveWelcome(current.welcome, current.model.status), () => void continueLast(current.pid));
        const details = node.querySelector("details");
        if (details)
            details.open = expanded;
        host.dataset.project = current.pid;
        host.replaceChildren(node);
    }
}
function renderWork(current) {
    const board = current.chatOnly ? undefined : current.model.work;
    if (board?.state === "running")
        document.getElementById("run-sending")?.remove();
    showWork(board, current.model.pending.length > 0, current.model.sessionId, {
        offline: current.offline,
        open: file => { if (live === current)
            tools.panel().open("changes", file); },
        stop: () => { if (live === current && current.model.work === board && composer.running() && !current.offline)
            composer.abort(); },
        prepare: () => {
            if (live !== current || composer.running() || current.model.work !== board)
                return;
            const box = composer.element();
            if (!box.value.trim()) {
                composer.restoreDraft(lang() === "es" ?
                    "Revisa primero el estado actual y los cambios que ya hay en la carpeta. Dime qué falta y cómo comprobarlo. No repitas el trabajo ni modifiques nada todavía." :
                    "First, check the current project and the changes already in the folder. Tell me what is missing and how to verify it. Do not redo the work or change anything yet.");
                box.dispatchEvent(new Event("input"));
                notify(lang() === "es" ? "Borrador listo. Revísalo, elige el agente y envíalo cuando quieras." : "Draft ready. Review it and choose an agent before sending.");
            }
            else
                notify(lang() === "es" ? "He mantenido tu borrador. Puedes pedir revisar lo que ya hay antes de continuar." : "Your draft is unchanged. You can ask to review existing work before continuing.");
            box.focus();
        },
    });
}
function render() {
    if (live === undefined)
        return;
    const stick = follow.before();
    transcript.render(stepByStep() ? chatSteps(live.model) : live.model.items.filter(row => row.kind !== "comment"));
    const writing = !!live.model.openAnswer && !live.offline && live.model.turnActive && live.model.work?.signal === "message" && live.model.work.state === "running" && !live.model.pending.length;
    byId("proj-log-col", HTMLElement).toggleAttribute("data-writing", writing);
    renderEmpty();
    composer.render(live.model, live.chatOnly);
    parallel.render();
    cards.sync(live.model.pending, live.restored);
    const cardId = live.model.pending[0]?.id;
    if (cardId !== undefined && cardId !== lastCardId)
        foldForeignHubCard();
    lastCardId = cardId;
    if (live.model.work?.state === "running" || live.model.pending.length)
        retireInvitation();
    renderWork(live);
    tools.render();
    sandboxSwitch.render();
    // An empty project keeps its greeting at the top (S5-R2-07); a transcript sticks to its end.
    if (live.model.items.length === 0)
        log().scrollTop = 0;
    follow.after(stick && live.model.items.length > 0);
}
function takeDraft(current) {
    const draft = current.model.heldDraft;
    if (draft === undefined)
        return;
    composer.restoreDraft(draft.text);
    notify(draft.reason === "steer-unknown" ? steerCopy(lang()).unknown : draft.reason === "steer-refused" ? steerCopy(lang()).refused :
        t(draft.reason === "shell" ? "queuedShellHeld" : "queuedHeld"), "warn");
    current.model = takeHeldDraft(current.model);
}
/**
 * P49: the quota card's add-key answer stopped the turn; the tab that chose it goes to Proveedores. Spec
 * 2026-12-11: «Elegir otro modelo…» opens the model picker on the tab that chose it, and the pick says it
 * stays as this project's model.
 */
function followAction(frame) {
    if (frame.e.type !== "action")
        return;
    if (frame.e.kind === "open-keys" && followsAction(addKeyAnsweredAt, performance.now())) {
        addKeyAnsweredAt = undefined;
        window.location.hash = "#/proveedores";
    }
    if (frame.e.kind === "open-models" && followsAction(pickModelAnsweredAt, performance.now())) {
        pickModelAnsweredAt = undefined;
        modelPicker?.open({ afterFailure: true });
    }
}
function notifyUntilClosed(text, promptId) {
    notify(text, "warn");
    bannerPrompt = promptId;
}
/**
 * §8.4 step 5 (J2): "Conectar OpenRouter y activar" on this tab's paid-model card makes the service mint a
 * consentId and send `action connect`; this tab (only the one that answered) opens Conectar with it, and
 * the saved-key note, with what the bound model switch did, shows on this page.
 */
function followConnect(frame) {
    const { type, kind, provider, consentId } = frame.e;
    if (type !== "action" || kind !== "connect" || connectAnsweredAt === undefined)
        return;
    if (typeof provider !== "string" || typeof consentId !== "string")
        return;
    if (!followsAction(connectAnsweredAt, performance.now()))
        return;
    connectAnsweredAt = undefined;
    void openConnect(provider, consentId);
}
async function openConnect(provider, consentId) {
    await loadProviderRows();
    const row = adminRow(provider);
    if (row === undefined) {
        notify(t("keyConnectNoRow", { p: provider }), "warn");
        return;
    }
    openKeyDialog(row, { consentId, onSaved: (message) => notify(message, "info"), onEnded: (message) => notify(message, "warn") });
}
/** The answer that asks for `action connect`: "activate" on a paid-model card (its connect variant mints a consent). */
function noteConnectAnswer(id, value) {
    const kind = live?.model.pending.find((prompt) => prompt.id === id)?.kind;
    if (kind === "consent/paid-model" && value === "activate")
        connectAnsweredAt = performance.now();
}
/** P26: "Sí" on this tab's IA local offer (`confirm/local-setup`, after Privado) opens Ajustes › IA local, once the answer is sent. */
function followLocalSetup(id, value) {
    const kind = live?.model.pending.find((prompt) => prompt.id === id)?.kind;
    if (kind !== "confirm/local-setup" || value !== "yes")
        return;
    setTimeout(() => {
        window.location.hash = "#/ajustes/ia-local";
    }, 0);
}
function onFrame(current, frame) {
    if (live !== current)
        return;
    if (frame.e.type === "prompt-closed" && frame.e.id === bannerPrompt)
        notify(undefined);
    const wasRunning = current.model.work?.state === "running";
    const fresh = frame.seq > current.model.seen;
    current.model = applyFrame(current.model, frame);
    if (fresh)
        sandboxSwitch.onFrame(frame);
    if (fresh)
        followAction(frame);
    if (fresh)
        followConnect(frame);
    const open = current.model.uiOpen;
    if (open !== undefined) {
        current.model = takeUiOpen(current.model);
        if (fresh)
            tools.uiOpen(open);
    }
    if (current.model.needsReset) {
        void loadLive(current.pid);
        return;
    }
    takeDraft(current);
    render();
    if (fresh && wasRunning && current.model.work?.state === "done" && !current.model.pending.length)
        inviteAfterUse();
}
function stopLive() {
    guardianProject();
    live?.stream?.close();
    composer?.detach();
    showWork(undefined, false);
    document.getElementById("run-sending")?.remove();
    live = undefined;
    parallel?.close();
    parallel?.render();
    cards.clear();
    // No live project (closed, held, read-only route): no session tools to offer.
    tools.render();
    sandboxSwitch.close();
}
/** The project's line from the hub list, or from `GET /projects` before the hub stream's first list. */
async function summaryOf(pid) {
    const known = knownProject(pid);
    if (known !== undefined)
        return known;
    const listed = await planeGet("/app/api/projects", projectsOf);
    return listed.ok ? listed.data.find((project) => project.pid === pid) : undefined;
}
async function showClosed(pid, mine) {
    const known = await summaryOf(pid);
    if (mine !== generation)
        return;
    if (known === undefined)
        return showPanel([t("projNotFound")]);
    setHeader(known.name, known.displayPath);
    showPanel([t("projClosed")], [{ label: t("projOpen"), primary: true, run: () => void openFromPanel({ pid }, () => void loadLive(pid)) }]);
}
async function loadLive(pid) {
    stopLive();
    const mine = ++generation;
    const result = await planeGet(`/app/api/projects/${pid}/state`, projectStateOf);
    if (mine !== generation)
        return;
    setLive(result.ok);
    if (!result.ok) {
        if (result.status === 404)
            return showClosed(pid, mine);
        if (result.status === 409 && result.code === "limit") {
            notify(undefined);
            showPanel([t("limitProjects")], [
                ...(parallel.hasCopies(pid) ? [{ label: lang() === "es" ? "Ver copias" : "View copies", primary: true, run: () => parallel.overview(pid) }] : []),
                { label: t("retry"), run: () => void loadLive(pid) }
            ], "info");
            return;
        }
        if (result.status === 423)
            return showPanel([heldText(heldByOf(result.heldBy))], heldActions(pid, () => void loadLive(pid)), "warn");
        return showPanel([t("pickerFailed")], [{ label: t("retry"), primary: true, run: () => void loadLive(pid) }], "error");
    }
    const state = result.data;
    showPanel([]);
    const hint = state.chatOnly ? "" : folderHint(state);
    setHeader([displayName(state, lang() === "es"), hint].filter(Boolean).join(" · "), state.chatOnly ? t("chatOnlyHeader") : state.displayPath);
    const current = {
        pid, name: state.name, displayPath: state.displayPath, chatOnly: state.chatOnly, model: modelFromState(state), restored: new Set(state.pending.map((prompt) => prompt.id)),
        ...(state.welcome !== undefined && !state.chatOnly ? { welcome: state.welcome } : {}),
    };
    live = current;
    byId("proj-direct", HTMLAnchorElement).href = state.chatOnly ? "#/cuentas" : "#/cuentas/" + pid;
    guardianProject(state.chatOnly ? undefined : pid);
    markShownSession(pid, current.model.sessionId);
    notify(undefined);
    if (!state.chatOnly && !isCopy(pid, state.name))
        sandboxSwitch.load();
    render();
    const proposal = proposalDraft(pid);
    if (proposal && !state.chatOnly) {
        composer.restoreDraft(proposal);
        composer.element().dispatchEvent(new Event("input"));
        composer.element().focus();
    }
    if (tools.panel().isOpen())
        tools.panel().refresh();
    if (current.model.items.length > 0)
        follow.follow();
    current.stream = openStream(`/app/api/projects/${pid}/events`, {
        after: () => current.model.seen,
        onFrame: (frame) => onFrame(current, frame),
        onLink: (up) => {
            if (live === current) {
                current.offline = !up;
                notify(up ? undefined : t("streamLost"), "warn");
                renderEmpty();
                composer.render(current.model, current.chatOnly);
                renderWork(current);
            }
        },
        onGone: (status) => {
            if (live === current && !current.parkedForCopies && status === 404)
                void loadLive(pid);
        },
    });
}
async function loadReadOnly(pid, sessionId) {
    stopLive();
    const mine = ++generation;
    const result = await planeGet(`/app/api/projects/${pid}/sessions/${sessionId}`, transcriptPageOf);
    if (mine !== generation)
        return;
    const known = await summaryOf(pid);
    if (mine !== generation)
        return;
    setHeader(known?.name ?? "", known?.displayPath ?? "");
    markShownSession(pid, sessionId);
    setLive(false, result.ok);
    byId("proj-empty", HTMLElement).hidden = true;
    byId("proj-log-col", HTMLElement).hidden = false;
    const back = { label: t("backToProject"), run: () => (window.location.hash = `#/p/${pid}`) };
    if (!result.ok)
        return showPanel([t("projNotFound")], [back]);
    transcript.render(storedItems(result.data.items));
    const resume = { label: t("routeContinue"), primary: true, run: () => void continueHere(pid, sessionId) };
    showPanel([t("routeReadOnly")], [resume, back]);
}
/** "Continuar esta conversación" on a read-only route (P17): resumes it in the open project, then shows it live. */
async function continueHere(pid, sessionId) {
    const result = await planePost(`/app/api/projects/${pid}/resume`, { sessionId }, resumeOf);
    if (result.ok && result.data.status === "resumed") {
        window.location.hash = `#/p/${pid}`;
        return;
    }
    const busy = result.ok && result.data.status === "refused" && result.data.code === "busy";
    showPanel([t("routeReadOnly"), t(busy ? "sessionBusy" : "sessionRefused")], [
        { label: t("routeContinue"), primary: true, run: () => void continueHere(pid, sessionId) },
        { label: t("backToProject"), run: () => (window.location.hash = `#/p/${pid}`) },
    ], "warn");
}
/** Shows `route` (F14: loading it changes nothing on the server but a parked project's wake-up). */
export function showProject(route) {
    const same = shown?.pid === route.pid && shown.sessionId === route.sessionId && (route.sessionId !== undefined || live !== undefined);
    shown = route;
    markCurrentProject(route.pid);
    if (!same) {
        notify(undefined);
        setHeader(knownProject(route.pid)?.name ?? "", knownProject(route.pid)?.displayPath ?? "");
        transcript.render([]);
        if (route.sessionId !== undefined)
            void loadReadOnly(route.pid, route.sessionId);
        else
            void loadLive(route.pid);
    }
    return byId("proj-h1", HTMLElement);
}
export function leaveProject() {
    if (shown === undefined)
        return;
    shown = undefined;
    generation += 1;
    tools.close();
    stopLive();
    markCurrentProject(undefined);
    markShownSession(undefined, undefined);
}
/** The composer of the live project, for the router's focus rules. */
export function focusProjectComposer() {
    if (live === undefined)
        return false;
    composer.element().focus();
    return true;
}
function drawerOpen() {
    return byId("app", HTMLElement).dataset.drawer === "open";
}
/**
 * Page keys (§5.4): a hub card first, then this project's card; a second Esc stops the turn. A hub card this
 * tab did not ask for (another tab opened a folder) takes no page keys (S5-R2-01): this page's keys stay here.
 */
function onKey(event) {
    if (event.defaultPrevented || drawerOpen() || document.querySelector("dialog[open]"))
        return;
    if (hubCardOpen() && !hubCardForeign()) {
        if (routeHubKey(event))
            event.preventDefault();
        return;
    }
    if (live === undefined)
        return;
    if (cards.routeKey(event)) {
        event.preventDefault();
        return;
    }
    const inCard = event.target instanceof Node && cards.current()?.node.contains(event.target) === true;
    if (event.key === "Escape" && !inCard && cards.current() === undefined && composer.running()) {
        composer.abort();
        event.preventDefault();
    }
}
function closeProject() {
    const pid = live?.pid;
    if (pid === undefined)
        return;
    void planeDelete(`/app/api/projects/${pid}`, checks.any).then(() => {
        window.location.hash = "#/";
    });
}
function initChips() {
    byId("proj-sugs", HTMLElement).addEventListener("click", (event) => {
        const chip = closestFrom(event.target, "[data-sug]");
        if (chip === null)
            return;
        const box = composer.element();
        const example = t(chip.dataset.sug);
        if (!box.value.endsWith(example))
            box.value = box.value.trim() ? box.value + "\n" + example : example;
        box.dispatchEvent(new Event("input"));
        box.focus();
    });
}
export function initProjectPage() {
    follow = followTranscript(log(), byId("proj-log-col", HTMLElement));
    whenViewChanges(() => { if (live) {
        transcript.refresh();
        render();
    } });
    transcript = createTranscriptView(byId("proj-log-col", HTMLElement), {
        openThought: (n) => tools.panel().open("thoughts", String(n)),
        openOutput: () => tools.panel().open("output"),
    });
    composer = initProjectComposer({
        offline: () => live?.offline === true,
        sending: (pid) => {
            if (!live || live.pid !== pid || live.chatOnly || live.model.turnActive)
                return;
            const note = el("p", { id: "run-sending", role: "status", text: lang() === "es" ? "Enviando la petición…" : "Sending request…" });
            byId("proj-work", HTMLElement).before(note);
            return () => note.remove();
        },
        pid: () => live?.pid, notify, cardPending: () => cards.current() !== undefined, openModels: () => modelPicker?.open()
    });
    parallel = initParallel({
        pause: (pid, overview) => {
            if (!live || live.pid !== pid || live.parkedForCopies)
                return;
            // Park the idle conversation deliberately. The hub can host three working copies at once.
            // Its stream would otherwise try to wake the original and steal a slot from an active copy.
            live.parkedForCopies = true;
            live.stream?.close();
            notify(undefined);
            setLive(false);
            showPanel([lang() === "es" ? "El original queda en pausa mientras trabajan las copias. Tu borrador se conserva." : "The original is paused while copies are active. Your draft is kept here."], [
                { label: lang() === "es" ? "Ver copias" : "View copies", primary: true, run: overview },
                { label: lang() === "es" ? "Volver al proyecto" : "Back to project", run: () => void loadLive(pid) },
            ]);
        },
        current: () => live && !live.chatOnly && !live.parkedForCopies ? { pid: live.pid, name: live.name, session: live.model.sessionId, draft: composer.text(),
            busy: !!(live.offline || live.model.turnActive || live.model.pending.length || live.model.work?.state === "running"), sandbox: !!live.model.status?.sandbox } : undefined,
        reload: pid => void loadLive(pid), warn: message => notify(message, "warn"),
    });
    // S7 (owner rule §12): Modelo and Esfuerzo are selectable; the cost chip sets the cap and the goal.
    modelPicker = initModelPicker({ pid: () => live?.pid, notify: (text, tone) => notify(text, tone), notifyUntilClosed });
    initEffortMenu({ pid: () => live?.pid, current: () => live?.model.status?.effort, notify: (text, tone) => notify(text, tone) });
    initCostChip({ pid: () => live?.pid });
    cards = createCardHost(byId("proj-cards", HTMLElement), {
        composerText: () => composer.text(),
        lastTypedAt: () => composer.lastTypedAt(),
        noteTyped: () => composer.noteTyped(),
        composer: () => composer.element(),
    }, (id, value) => {
        if (value === "add-key")
            addKeyAnsweredAt = performance.now();
        if (value === "pick-model")
            pickModelAnsweredAt = performance.now();
        noteConnectAnswer(id, value);
        followLocalSetup(id, value);
    });
    sandboxSwitch = initSandboxSwitch({
        pid: () => live?.pid, status: () => live?.model.status, notify,
        beforePanel: () => { if (tools.panel().isOpen())
            tools.panel().close(); },
    });
    initGuardian((draft) => {
        composer.restoreDraft(draft);
        composer.element().dispatchEvent(new Event("input"));
        composer.element().focus();
    });
    initChips();
    tools = initToolsHost({
        pid: () => live?.pid,
        sessionId: () => live?.model.sessionId,
        chatOnly: () => live?.chatOnly === true,
        notify,
        composer: () => composer,
        closeProject,
        openSandbox: () => sandboxSwitch.openPanel("sandbox"),
    });
    byId("proj-close", HTMLButtonElement).addEventListener("click", closeProject);
    window.addEventListener("keydown", (event) => {
        if (shown !== undefined || hubCardOpen())
            onKey(event);
    });
    onLangChange(() => {
        transcript.refresh();
        renderEmpty();
        if (live !== undefined) {
            // Restore localized copy names when launch language resolves after a reload.
            const hint = live.chatOnly ? "" : folderHint(live);
            setHeader([displayName(live, lang() === "es"), hint].filter(Boolean).join(" · "), live.chatOnly ? t("chatOnlyHeader") : live.displayPath);
            composer.render(live.model, live.chatOnly);
            renderWork(live);
        }
        if (live !== undefined)
            sandboxSwitch.render();
        parallel.render();
        notify(undefined);
    });
}
