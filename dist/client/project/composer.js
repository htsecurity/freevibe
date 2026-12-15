/**
 * The project composer (web spec §5.2, D27, P06): Enter sends (`POST /input` with a client message id),
 * Shift+Enter is a new line, the box stays live during a turn so the next message queues, Send turns into
 * Stop while a turn runs and the box is empty. Above it: the live line and the queue strip (× removes an
 * item); inside it: the four controls labelled from the live snapshot (owner rule §12; Modo is live since
 * S6, the others are read-only until their slice), the slash palette, the input history and the `!` hint;
 * below it: the status line. Send is Stop while any activity runs (a turn, a `!`, a compaction). A refused
 * input keeps its text in the box.
 */
import { planeDelete, planePost } from "../api.js";
import { isCopy, sentChoice } from "./parallel-data.js";
import { setupAccount } from "./account-connect.js";
import { drafts, draftRecovery, keepDraft, startingCopy } from "./project-drafts.js";
import { initAgentChoice, initUsageAccess } from "./agent-choice.js";
import { byId, el, setIcon, iconSpan } from "../dom.js";
import { checks } from "../envelope.js";
import { formatElapsed } from "../format.js";
import { lang, localized, t } from "../i18n.js";
import { onPhoneChange, placeholderKey } from "./composer-placeholder.js";
import { renderCostChip } from "./cost-chip.js";
import { initFileComplete } from "./file-complete.js";
import { initAttachments } from "./chat-attachments.js";
import { initLiveMeters } from "./live-meters.js";
import { usageHidden } from "../direct/privacy.js";
import { initInputHistory } from "./input-history.js";
import { originName, controlsOf } from "./labels.js";
import { liveSayKey, nextLiveSay } from "./live-say.js";
import { initAcp, isClient } from "./acp.js";
import { official } from "../direct/clients.js";
import { initAddons } from "./addons.js";
import { sessionGet, sessionSet } from "../storage.js";
import { initAgentModels } from "./agent-models.js";
import { initAgentPermissions } from "./agent-permissions.js";
import { initModeControl } from "./mode-control.js";
import { statusMeterTexts } from "../usage-format.js";
import { spendUsd } from "./model-format.js";
import { initSlashPalette } from "./slash-palette.js";
import { inputAcceptedOf } from "./wire-check.js";
import { confirmation, liveTarget, simpleText, steerCopy } from "./steer.js";
/** The second click of a double-click on Send would land on Stop (the Chat rápido rule). */
const STOP_GUARD_MS = 400;
const QUEUE_PREVIEW = 80;
const prompt = () => byId("proj-prompt", HTMLTextAreaElement);
/** `/commands` whose ids this tab keeps for their `ui-open` (more than a queue holds). */
const SLASH_IDS_KEPT = 50;
function clientMsgId() {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
function grow() {
    const input = prompt();
    input.style.height = "auto";
    input.style.height = input.value ? `${input.scrollHeight}px` : "";
}
function modelText(label) {
    if (label === undefined)
        return t("ctlNone");
    return "key" in label ? t(label.key) : label.text;
}
function setControl(id, what, value, live = false) {
    byId(`${id}-value`, HTMLElement).textContent = value;
    // S7: Modelo and Esfuerzo are selectable here; Modo has its own menu (S6); the others still say where to change them.
    byId(id, HTMLElement).title = id === "ctl-mode" ? t("modeTitle", { value }) : t(live ? "ctlNow" : "ctlSoon", { what: t(what), value });
}
function renderControls(status, mode) {
    const controls = controlsOf(status);
    const label = (key) => (key === undefined ? t("ctlNone") : t(key));
    setControl("ctl-model", "ctlModel", modelText(controls.model), true);
    setControl("ctl-mode", "ctlMode", label(controls.mode));
    // The mode the control shows, for its colour (Accept all in red, spec 2026-12-11).
    byId("ctl-mode", HTMLElement).dataset.mode = status?.mode ?? "";
    mode.render(status, status?.chatOnly === true);
    setControl("ctl-effort", "ctlEffort", label(controls.effort), true);
    renderCostChip(status);
    setControl("ctl-where", "ctlWhere", label(controls.where));
    byId("ctl-autohost", HTMLElement).hidden = !controls.autoHost;
    byId("ctl-where", HTMLElement).dataset.where = status === undefined ? "" : status.sandbox === undefined ? "host" : "sandbox";
    const chip = byId("proj-loc", HTMLElement);
    if (chip.textContent !== label(controls.where))
        chip.replaceChildren(iconSpan("guardian"), el("span", { className: "sr-only", text: label(controls.where) }));
    chip.setAttribute("aria-label", t("secChipTitle", { value: label(controls.where) }));
    chip.title = t("secChipTitle", { value: label(controls.where) });
    chip.dataset.where = byId("ctl-where", HTMLElement).dataset.where ?? "";
    // Chat-only works on no folder: no sandbox control and no location chip (P109).
    chip.hidden = controls.where === undefined || status?.chatOnly === true;
    byId("ctl-where", HTMLElement).hidden = status?.chatOnly === true;
}
function statusText(status) {
    if (usageHidden() || status === undefined || status.noModel || (!status.last && !status.turnRequests && !status.sessionCostUsd && !status.meters?.length))
        return "";
    const origin = status.last?.origin;
    const parts = [origin !== undefined ? originName(origin) : status.model];
    if (status.turnRequests > 0)
        parts.push(status.turnRequests === 1 ? t("statusRequest") : t("statusRequests", { n: status.turnRequests }));
    if (status.sessionCostUsd !== undefined && status.sessionCostUsd > 0) {
        parts.push(status.budgetUsd !== undefined ? t("statusCostCap", { c: spendUsd(status.sessionCostUsd), cap: spendUsd(status.budgetUsd) }) : t("statusCost", { c: spendUsd(status.sessionCostUsd) }));
    }
    // P76: a provider's meter near its limit, as the TUI footer shows it; the rest live in Sistema › Uso.
    parts.push(...statusMeterTexts(status.meters, { t, locale: lang() === "es" ? "es-ES" : "en-GB" }));
    return parts.join(" · ");
}
export function initProjectComposer(deps) {
    let typedAt;
    let model;
    let turnSince;
    let stopSince = 0;
    let ticker;
    let liveSay = "";
    let livePid;
    /** A message is on its way to the server: Enter and Send wait for it. */
    const sending = new Set();
    const recovery = draftRecovery(prompt(), boxChanged, key => sending.has(key));
    let stopSetup;
    const awaitingChoice = new Set();
    let refusedBy;
    let bound = "";
    function bind(key) {
        if (key === bound)
            return;
        stopSetup?.();
        stopSetup = undefined;
        refusedBy = undefined;
        const input = prompt();
        if (bound) {
            recovery.flush();
            if (input.value)
                drafts.set(bound, { text: input.value, typedAt });
            else
                drafts.delete(bound);
        }
        // A parked chat with no submitted messages has no file yet. Rebind its draft
        // only when the server identifies the exact replacement in this project.
        const from = key && model?.draftFrom && deps.pid() ? deps.pid() + "/" + model.draftFrom : undefined;
        if (from && from !== key && !drafts.has(key)) {
            recovery.rebind(from, key);
            const pending = drafts.get(from);
            if (pending) {
                drafts.set(key, pending);
                drafts.delete(from);
            }
        }
        const saved = drafts.get(key);
        input.value = saved?.text ?? "";
        typedAt = saved?.typedAt;
        bound = key;
        recovery.bind(key, saved);
        history.reset();
        picker.close();
        files.close();
        palette.close();
        slashAt = undefined;
        slashIds = [];
        if (key)
            boxChanged();
    }
    // A conversation switch (S6-R2-01) is an activity too, but brief and not stoppable: no Parar for it.
    const running = () => model?.turnActive === true || (model?.activity !== undefined && model.activity !== "session");
    let chatOnlyNow = false;
    // Per open tab and project, never a global account preference. Freeze it at submission.
    const choices = ["freevibe", "claude", "codex", "agy", "grok", "opencode", "muse"];
    const selected = new Map();
    // Remember only the visible client in this tab. A reload must not silently send a draft or an
    // attached skill to the default cloud route. Never restore grants, effort, sessions or paid modes.
    const sessionKey = (pid) => pid + "/" + (model?.sessionId ?? "");
    const choice = () => {
        const pid = deps.pid();
        if (chatOnlyNow || !pid)
            return "freevibe";
        const key = sessionKey(pid);
        if (!selected.has(key)) {
            const prior = model?.draftFrom ? pid + "/" + model.draftFrom : undefined;
            const previous = prior ? selected.get(prior) ?? sessionGet("fv.client." + prior) : undefined;
            const saved = sessionGet("fv.client." + key) ?? sentChoice(pid, model?.sessionId)?.who ?? model?.work?.owner ?? previous;
            if (prior && previous && saved === previous)
                sessionSet("fv.client." + key, previous);
            selected.set(key, choices.find(item => item === saved) ?? "freevibe");
        }
        return selected.get(key) ?? "freevibe";
    };
    const permissions = initAgentPermissions(renderAgents);
    const agentModels = initAgentModels(renderAgents);
    const addons = initAddons(deps.pid, renderSend);
    const acp = initAcp(chooseAgent);
    const meters = initLiveMeters();
    const material = initAttachments(prompt(), renderSend, () => sending.has(bound) || startingCopy(bound));
    const picker = initAgentChoice(choices);
    initUsageAccess();
    function chooseAgent(id) {
        const pid = deps.pid();
        if (!pid || chatOnlyNow)
            return;
        awaitingChoice.delete(sessionKey(pid));
        selected.set(sessionKey(pid), id);
        sessionSet("fv.client." + sessionKey(pid), id);
        renderAgents();
        renderQueue();
        renderSend();
        prompt().focus();
    }
    function renderAgents() {
        const pid = deps.pid();
        acp.render(pid && !chatOnlyNow ? { pid, session: model?.sessionId, sandbox: !!model?.status?.sandbox, plan: model?.status?.mode === "plan" } : undefined, choice());
        // An expired ACP session keeps the selected client. Sending reopens its model picker.
        const who = choice();
        const es = lang() === "es";
        byId("proj-agents", HTMLElement).hidden = chatOnlyNow || !pid;
        byId("proj-composer", HTMLElement).dataset.agent = who;
        byId("proj-agent-label", HTMLElement).textContent = es ? "Trabajar con" : "Work with";
        const usage = byId("proj-agent-usage", HTMLAnchorElement);
        usage.title = es ? "Consumo" : "Usage";
        usage.href = pid ? `#/uso/${pid}` : "#/uso";
        const copy = !!pid && (isCopy(pid) || !!model?.parallel);
        byId("proj-composer", HTMLElement).toggleAttribute("data-copy", copy);
        const setup = who === "freevibe" && model?.status?.noModel === true && !chatOnlyNow;
        byId("proj-composer", HTMLElement).toggleAttribute("data-setup", setup);
        picker.render(who, copy, setup, pid ?? "");
        const detail = permissions.render((who === "claude" || who === "codex") && pid && !copy ? { pid, who, sessionId: model?.sessionId,
            sandbox: model?.status?.sandbox !== undefined, plan: model?.status?.mode === "plan" } : undefined);
        agentModels.render((who === "claude" || who === "codex") && pid ? { pid, who, copy, session: model?.sessionId, automatic: permissions.choice().permission === "claude-auto" } : undefined);
        const selectedModel = who === "freevibe" ? model?.status?.model : isClient(who) ? acp.choice()?.model : agentModels.choice()?.id;
        const compatible = who === "freevibe" ? !!model?.status?.vision : isClient(who) ? acp.images() : agentModels.images();
        material.bind(bound, { who, model: selectedModel, compatible, setup }, model, model?.draftFrom && pid ? pid + "/" + model.draftFrom : undefined);
        if (pid && model)
            meters.show(bound, who, selectedModel, model);
        else
            meters.detach();
        const perms = permissions.choice().permission;
        addons.render([pid, model?.sessionId, who, chatOnlyNow].join("/"), copy || isClient(who) || !!model?.status?.sandbox || (who === "freevibe" ? model?.status?.mode === "plan" : !["ask", "auto-edit"].includes(perms)));
        const note = byId("proj-agent-note", HTMLElement);
        note.hidden = who === "freevibe" || copy;
        if (isClient(who)) {
            const message = who === "opencode" ? (es ? "El proveedor elegido en OpenCode puede gastar saldo de API." : "Your OpenCode provider may charge API credit.") : official(who) + (es ? " usa tu cuota. Puede modificar archivos sin volver a preguntar si su configuración lo permite." : " uses your quota. Its own settings may allow it to edit files without asking again.");
            if (note.textContent !== message)
                note.textContent = message;
        }
        else if (!note.hidden) {
            const name = who === "claude" ? "Claude" : "Codex";
            const text = (es ? `${name} recibe el chat y los archivos que lea. Usa tu plan. `
                : `${name} uses your plan and receives this chat and files it reads. `) + detail;
            if (note.textContent !== text)
                note.textContent = text;
        }
    }
    for (const id of choices)
        byId(`proj-agent-${id}`, HTMLButtonElement).addEventListener("click", () => {
            const pid = deps.pid();
            if (!pid || chatOnlyNow)
                return;
            picker.close();
            if (refusedBy && refusedBy.agent !== id) {
                const banner = byId("proj-banner", HTMLElement);
                if (banner.dataset.tone === "error" && banner.textContent === refusedBy.message)
                    deps.notify(undefined);
                refusedBy = undefined;
            }
            const original = bound;
            if (isClient(id)) {
                if (choice() !== id)
                    awaitingChoice.add(original);
                return void acp.open(id);
            }
            if (id === "claude" || id === "codex") {
                const state = picker.access(id);
                if (state !== "ready") {
                    awaitingChoice.add(original);
                    stopSetup = setupAccount(pid, id, state, () => {
                        if (pid === deps.pid() && bound === original && !chatOnlyNow)
                            chooseAgent(id);
                    });
                    return;
                }
            }
            chooseAgent(id);
            if (id === "freevibe" && model?.status?.noModel)
                deps.openModels();
        });
    let slashAt;
    let slashIds = [];
    /** `!` runs on the host unless a sandbox is on (P03): the hint says so while the box starts with `!`. */
    function renderShellHint() {
        const shell = !chatOnlyNow && model?.status?.sandbox === undefined && prompt().value.trimStart().startsWith("!");
        byId("proj-shell-hint", HTMLElement).hidden = !shell;
    }
    /**
     * The live region (a2#0): written only when the state changes (working, waiting, finished), so a screen
     * reader never hears the clock of the visible line, which is aria-hidden and ticks every second.
     */
    function renderLiveSay() {
        // Another project's turn is not this one's: opening an idle project must not say "finished".
        const pid = deps.pid();
        if (pid !== livePid)
            liveSay = "";
        livePid = pid;
        const next = nextLiveSay(liveSay, model === undefined ? undefined : { turnActive: model.turnActive, pending: model.pending.length });
        const text = next === "" ? "" : t(liveSayKey(next));
        liveSay = next;
        const region = byId("proj-live-say", HTMLElement);
        if (region.textContent !== text)
            region.textContent = text;
    }
    function renderLive() {
        renderLiveSay();
        const live = byId("proj-live", HTMLElement);
        if (model === undefined || (!model.turnActive && model.pending.length === 0)) {
            live.textContent = "";
            return;
        }
        if (model.pending.length > 0)
            live.textContent = t("liveWaiting");
        else
            live.textContent = t("liveWorking", { s: formatElapsed(performance.now() - (turnSince ?? performance.now()), lang()) });
    }
    function target() {
        return !bound || deps.offline?.() || chatOnlyNow || choice() !== "grok" || startingCopy(bound) || awaitingChoice.has(bound)
            ? undefined : liveTarget(model, acp.choice());
    }
    function directText() {
        const text = prompt().value.trim();
        const extra = addons.values();
        return !material.hasContent() && !extra.skill && !extra.mcp && simpleText(text) ? text : undefined;
    }
    const instant = byId("proj-steer", HTMLButtonElement);
    async function sendNow(key, itemId) {
        const dest = target();
        const chat = bound, pid = deps.pid();
        if (!dest || dest.turn !== key || !chat || !pid || sending.has(chat) || deps.cardPending())
            return;
        if (itemId && !model?.queue.some(row => row.id === itemId && row.steerable))
            return;
        const input = prompt();
        const text = itemId ? undefined : directText();
        if (!itemId && !text)
            return;
        const id = clientMsgId();
        sending.add(chat);
        const snapshot = text ? recovery.beforeSend(chat, text) : undefined;
        if (text) {
            drafts.delete(chat);
            input.value = "";
            boxChanged();
        }
        renderQueue();
        renderSend();
        if (snapshot)
            await snapshot;
        // Preserve the exact clicked conversation, grant and turn while the draft
        // write finishes. The host rejects a stale target without enqueuing it.
        const result = await planePost("/app/api/projects/" + pid + "/steer", {
            ...dest, clientMsgId: id, ...(itemId ? { itemId } : { text })
        }, confirmation).finally(() => { sending.delete(chat); });
        const delivery = result.ok ? result.data.delivery : undefined;
        const ok = delivery === "sent" || delivery === "received";
        if (text) {
            if (result.ok && ok)
                recovery.accepted(chat, result.data.draftPending === true, text);
            else if (chat === bound) {
                input.value = [text, input.value].filter(Boolean).join("\n");
                recovery.changed();
                boxChanged();
            }
            else {
                const held = [text, drafts.get(chat)?.text].filter(Boolean).join("\n");
                drafts.set(chat, { text: held, returned: true });
                recovery.returned(chat, held, false);
                void keepDraft(chat, held);
            }
        }
        if (chat !== bound || pid !== deps.pid())
            return;
        renderQueue();
        renderSend();
        const copy = steerCopy(lang());
        if (ok) {
            deps.notify(undefined);
            const live = byId("proj-steer-status", HTMLElement);
            live.textContent = delivery === "received" ? copy.received : copy.sent;
        }
        else {
            const message = !result.ok && result.message ? localized(result.message) :
                delivery === "refused" ? copy.refused : copy.unknown;
            deps.notify(message, "warn");
        }
    }
    instant.addEventListener("click", () => {
        if (instant.hidden || instant.disabled)
            return;
        void sendNow(instant.dataset.turn ?? "");
        prompt().focus({ preventScroll: true });
    });
    function renderSend() {
        const button = byId("proj-send", HTMLButtonElement);
        const stop = running() && !material.hasContent() && prompt().value.trim() === "";
        if ((button.dataset.state === "stop") !== stop && stop)
            stopSince = performance.now();
        const offer = target();
        const copy = steerCopy(lang());
        const immediate = !!offer && !!directText();
        instant.hidden = !immediate;
        instant.disabled = sending.has(bound);
        instant.dataset.turn = offer?.turn ?? "";
        instant.title = copy.tip;
        const label = instant.querySelector(".steer-label");
        if (label && label.textContent !== copy.now)
            label.textContent = copy.now;
        button.disabled = !stop && (startingCopy(bound) || sending.has(bound));
        button.dataset.state = stop ? "stop" : "send";
        const queue = immediate || (!stop && running() && !!prompt().value.trim() && !/^[!/]/u.test(prompt().value.trimStart()) && !material.hasContent());
        button.toggleAttribute("data-enqueue", queue);
        const queueLabel = button.querySelector(".enqueue-label");
        const queueTitle = lang() === "es" ? "A la cola" : "Queue";
        if (queueLabel && queueLabel.textContent !== queueTitle)
            queueLabel.textContent = queueTitle;
        if (queue)
            delete button.dataset.i18nAria;
        else
            button.dataset.i18nAria = stop ? "stop" : "send";
        button.title = queue ? copy.queue : t(stop ? "stop" : "send");
        button.setAttribute("aria-label", button.title);
        const icon = stop ? "stop" : queue ? "enqueue" : "up";
        if (button.querySelector(".ic")?.getAttribute("data-icon") !== icon)
            setIcon(button.querySelector(".ic"), icon);
        prompt().placeholder = t(placeholderKey(running(), chatOnlyNow, Boolean(model?.pending.length)));
    }
    let lastQueue = "", lastQueueChat = "";
    function renderQueue() {
        const items = model?.queue ?? [];
        const offer = target();
        const key = [bound, lang(), offer?.turn, sending.has(bound), ...items.map(item => item.id + (item.steerable ? "+" : ""))].join("/");
        if (lastQueue === key)
            return;
        lastQueue = key;
        const group = byId("proj-queue", HTMLDetailsElement);
        if (group.hidden || !items.length || lastQueueChat !== bound)
            group.open = true;
        lastQueueChat = bound;
        group.hidden = items.length === 0;
        byId("proj-queue-count", HTMLElement).replaceChildren(el("span", { text: t("queueCount", { n: items.length }) }), iconSpan("chevron"));
        byId("proj-queue-list", HTMLElement).replaceChildren(...items.map((item) => {
            const preview = item.text.length > QUEUE_PREVIEW ? `${item.text.slice(0, QUEUE_PREVIEW)}…` : item.text;
            const remove = el("button", { type: "button", className: "icon-btn queue-del", "aria-label": t("queueRemove", { text: preview }) }, [el("span", { className: "ic", dataset: { icon: "close" } })]);
            setIcon(remove.querySelector(".ic"), "close");
            const label = lang() === "es" ? "Sacar de la cola para editar" : "Take out of queue and edit";
            const edit = el("button", { type: "button", className: "queue-edit", title: label, "aria-label": label + " · " + preview, text: lang() === "es" ? "Editar" : "Edit" });
            const pid = deps.pid(), chat = bound;
            const withdraw = async () => {
                if (pid === undefined || pid !== deps.pid() || chat !== bound || remove.disabled)
                    return false;
                remove.disabled = edit.disabled = true;
                try {
                    const reply = await planeDelete(`/app/api/projects/${pid}/queue/${item.id}`, checks.any);
                    return reply.ok;
                }
                finally {
                    remove.disabled = edit.disabled = false;
                }
            };
            remove.addEventListener("click", () => void withdraw());
            edit.addEventListener("click", () => { if (chat === bound)
                void material.editQueued(item.text, withdraw); });
            const copy = steerCopy(lang());
            const now = item.steerable && offer ? el("button", { type: "button", className: "send-now queue-now", title: copy.tip,
                "aria-label": copy.now + " · " + preview }, [iconSpan("steer"), copy.now]) : null;
            if (now && offer) {
                now.disabled = sending.has(bound);
                now.addEventListener("click", () => {
                    if (chat !== bound || pid !== deps.pid() || edit.disabled || !now.isConnected)
                        return;
                    void sendNow(offer.turn, item.id);
                    prompt().focus({ preventScroll: true });
                });
            }
            edit.disabled = remove.disabled = sending.has(bound);
            return el("li", { className: "queue-item" }, [el("span", { className: "queue-text", text: preview, title: item.text }), now, edit, remove]);
        }));
    }
    /** The box changed under the user (sent, or a failed send put back): the `@` list, height, Send and the `!` hint follow. */
    function boxChanged() {
        files.refresh();
        grow();
        renderSend();
        renderShellHint();
    }
    /**
     * Enter empties the box at once, as the TUI's input does (S5-R3-05): a second Enter while the message is
     * on its way sends nothing, and keys typed meanwhile start the next message. A refused or failed send
     * puts its text back in front of anything typed since.
     */
    async function send() {
        const pid = deps.pid();
        const input = prompt();
        const text = input.value.trim();
        const chat = bound, sessionId = model?.sessionId;
        if (pid === undefined || !text && !material.hasContent() || !chat || sending.has(chat) || startingCopy(chat))
            return;
        if ((awaitingChoice.has(chat) || model?.status?.noModel && choice() === "freevibe") && !text.startsWith("/") && !text.startsWith("!")) {
            if (chatOnlyNow)
                deps.openModels();
            else
                picker.open();
            return;
        }
        const agent = choice();
        const personal = agent !== "freevibe" && !text.startsWith("!") && !/^\/[^/\s]*(?:\s|$)/u.test(text);
        const client = isClient(agent) ? acp.choice() : undefined;
        if (personal && isClient(agent) && !client)
            return void acp.open(agent);
        const rich = material.prepare(text, running());
        if (rich === false)
            return;
        sending.add(chat);
        const assignment = recovery.assignmentSelected(chat);
        const snapshot = recovery.beforeSend(chat, text);
        drafts.delete(chat);
        input.value = "";
        boxChanged();
        const id = clientMsgId();
        // Known before the POST: the command's `ui-open` frame can arrive on the stream before the reply does.
        if (text.startsWith("/")) {
            slashAt = performance.now();
            slashIds = [...slashIds, id].slice(-SLASH_IDS_KEPT);
        }
        const extra = addons.values();
        const sent = !text.startsWith("!") && !text.startsWith("/") ? deps.sending?.(pid) : undefined;
        const payload = { text: rich?.text ?? text, clientMsgId: id, ...(assignment ? { assignmentDraft: true } : {}), ...(sessionId ? { sessionId } : {}), ...extra, ...(personal ? (client ? { acp: client } : { agent, ...permissions.choice(), model: agentModels.choice() }) : {}) };
        if (snapshot)
            await snapshot;
        const route = "/app/api/projects/" + pid + (rich ? "/input-rich" : "/input");
        const result = await planePost(route, rich ? { submission: payload, ...rich.fields } : payload, inputAcceptedOf).finally(() => {
            sent?.();
            sending.delete(chat);
            if (chat === bound) {
                renderSend();
                renderQueue();
            }
        });
        rich?.settle(result.ok, id);
        if (result.ok)
            recovery.accepted(chat, result.data.draftPending === true, text, assignment);
        if (chat !== bound) {
            if (!result.ok) {
                const held = [text, drafts.get(chat)?.text].filter(Boolean).join("\n");
                drafts.set(chat, { text: held, returned: true });
                recovery.returned(chat, held, assignment);
                void keepDraft(chat, held, false, assignment);
            }
            return;
        }
        if (!result.ok) {
            const typed = input.value;
            input.value = typed === "" ? text : `${text}\n${typed}`;
            boxChanged();
            recovery.changed();
            const failure = result.message !== undefined ? localized(result.message) : t("sendFailed");
            if (personal && choice() !== agent)
                return;
            refusedBy = personal ? { agent, message: failure } : undefined;
            deps.notify(failure, "error");
            if (result.detail?.openModels === true)
                deps.openModels();
            return;
        }
        addons.sent(extra);
        deps.notify(undefined);
    }
    function abort() {
        const pid = deps.pid();
        if (pid !== undefined)
            void planePost(`/app/api/projects/${pid}/abort`, { sessionId: model?.sessionId, at: model?.work?.state === "running" ? model.work.at : undefined }, checks.any);
    }
    const files = initFileComplete({
        pid: deps.pid,
        chatOnly: () => chatOnlyNow,
        cardPending: deps.cardPending,
        changed: () => {
            recovery.changed();
            grow();
            renderSend();
        },
    });
    const input = prompt();
    onPhoneChange(renderSend);
    const changed = () => {
        recovery.changed();
        grow();
        renderSend();
        renderShellHint();
    };
    const palette = initSlashPalette(input, changed);
    const mode = initModeControl({ pid: deps.pid, cardPending: deps.cardPending, notify: deps.notify });
    const history = initInputHistory({
        pid: deps.pid, box: input, changed, cardPending: deps.cardPending,
        listOpen: () => palette.isOpen() || !byId("proj-files", HTMLElement).hidden,
    });
    input.addEventListener("input", () => {
        typedAt = performance.now();
        changed();
    });
    input.addEventListener("keydown", (event) => {
        const localMode = choice() === "freevibe" && !byId("proj-composer", HTMLElement).hasAttribute("data-copy");
        if (localMode && event.key === "Escape")
            mode.onComposerKey(event);
        if (event.defaultPrevented || event.key === "Escape")
            return;
        if ((localMode && mode.onComposerKey(event)) || history.onKey(event))
            return;
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            void send();
        }
    });
    byId("proj-send", HTMLButtonElement).addEventListener("click", () => {
        if (byId("proj-send", HTMLButtonElement).dataset.state !== "stop")
            return void send();
        if (performance.now() - stopSince >= STOP_GUARD_MS)
            abort();
    });
    return {
        detach() {
            bind("");
            model = undefined;
            if (ticker !== undefined) {
                clearInterval(ticker);
                ticker = undefined;
            }
            turnSince = undefined;
            meters.detach();
            material.bind("", { who: "freevibe", compatible: false, setup: true }, undefined);
            addons.render("", true);
            acp.render(undefined, "freevibe");
            permissions.render(undefined);
            agentModels.render(undefined);
        },
        render(next, chatOnly) {
            const started = next.turnActive && model?.turnActive !== true;
            model = next;
            bind(sessionKey(deps.pid() ?? ""));
            if (started) {
                turnSince = performance.now();
                byId("proj-steer-status", HTMLElement).textContent = "";
            }
            if (!next.turnActive)
                turnSince = undefined;
            if (next.turnActive && ticker === undefined)
                ticker = setInterval(renderLive, 1_000);
            if (!next.turnActive && ticker !== undefined) {
                clearInterval(ticker);
                ticker = undefined;
            }
            byId("proj-composer", HTMLElement).dataset.chatOnly = String(chatOnly);
            if (chatOnly !== chatOnlyNow) {
                chatOnlyNow = chatOnly;
                files.refresh();
                files.close();
            }
            renderControls(next.status, mode);
            renderAgents();
            byId("proj-status", HTMLElement).textContent = statusText(next.status);
            renderQueue();
            renderLive();
            renderSend();
            renderShellHint();
        },
        text: () => prompt().value,
        lastTypedAt: () => typedAt,
        noteTyped: () => {
            typedAt = performance.now();
        },
        element: prompt,
        restoreDraft(text) {
            const box = prompt();
            box.value = box.value.trim() === "" ? text : `${text}\n${box.value}`;
            recovery.changed();
            files.refresh();
            grow();
            renderSend();
        },
        abort,
        running,
        lastSlashAt: () => slashAt,
        sentSlashIds: () => slashIds,
        insertCommand(name) {
            const box = prompt();
            box.value = `${name} `;
            box.focus();
            box.setSelectionRange(box.value.length, box.value.length);
            changed();
        },
        openModeMenu() {
            const selectedAgent = choice();
            if (isClient(selectedAgent))
                return void acp.open(selectedAgent);
            if (selectedAgent !== "freevibe")
                return permissions.open();
            const control = byId("ctl-mode", HTMLButtonElement);
            if (!control.hidden && control.getAttribute("aria-expanded") !== "true")
                control.click();
        },
    };
}
