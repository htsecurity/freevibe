/**
 * "Dónde trabaja" on the project composer (web spec §7.1, owner rule §12 ~17:30): the live place from the
 * snapshot (Tu ordenador · sin aislamiento / Sandbox · sin internet / Sandbox · con internet), always
 * shown and selectable on desktop and mobile. A menu offers the three places; choosing one enters
 * (`POST /sandbox/enter`, 202, progress from `sandbox-progress`, Cancelar = the project's abort), leaves
 * (`POST /sandbox/exit`, then "Has vuelto a tu ordenador · modo {m}") or switches the network live (fail
 * closed: a refusal snaps back). With the sandbox on it also offers the §7.5 review. A failed or refused
 * enter shows its §7.3 card with the action that kind offers. Text only, in text nodes; colours are tokens.
 * S9b: the menu opens the sandbox panel (sandbox-panel.ts) and the location chip the security panel; the
 * switch reads `GET /sandbox/availability` (Unknown while it loads, Unavailable with no engine: the sandbox
 * places open the no-engine card instead of a request), shows Lost after a `sandbox-lost` notice with
 * "Volver a entrar", and the failure cards add the docs link, the details and "Comprobar otra vez".
 */
import { planeGet, planePost, planePut } from "../api.js";
import { byId, closestFrom, el, iconSpan } from "../dom.js";
import { checks } from "../envelope.js";
import { localized, t } from "../i18n.js";
import { controlsOf } from "./labels.js";
import { createSandboxPanel, diffOf } from "./sandbox-panel.js";
import { applyStartOf, availabilityOf, enterAcceptedOf, exitOf, failureActions, moveOf, networkOf, progressKey, resetOf, sandboxStateOf, whereOf, } from "./sandbox-model.js";
import { isRecord } from "./wire-check.js";
/** Where the §7.3 failure cards' docs link points (the README's sandbox section). */
export const SANDBOX_DOCS_URL = "https://github.com/htsecurity/freevibe#privacy-and-the-sandbox";
/** The no-engine card the switch shows itself when availability says there is no engine (§7.1 Unavailable). */
const NO_ENGINE = {
    status: "failed", kind: "no-engine",
    text: { es: "Para aislar el trabajo necesitas Colima (recomendado en Mac) o Docker.", en: "To isolate the work you need Colima (recommended on Mac) or Docker." },
};
/** A `sandbox-lost` notice in an agent frame (§7.1 Lost). */
const isLostFrame = (frame) => {
    const e = frame.e;
    if (e.type !== "agent")
        return false;
    const event = e["event"];
    return isRecord(event) && event.type === "notice" && isRecord(event.notice) && event.notice.kind === "sandbox-lost";
};
const PLACES = [
    ["host", "locHost", "whereHostNote"],
    ["offline", "locSandboxOffline", "whereOfflineNote"],
    ["online", "locSandboxOnline", "whereOnlineNote"],
];
const button = () => byId("ctl-where", HTMLButtonElement);
export function initSandboxSwitch(deps) {
    let state;
    let revision = 0;
    let total;
    let checking = false;
    let reviewing = false;
    let exitDialog;
    const resume = el("button", { type: "button", className: "btn", id: "copy-resume", hidden: true });
    resume.addEventListener("click", () => void choose("offline"));
    const summary = byId("copy-summary", HTMLElement);
    const previews = el("div", { className: "copy-images" });
    summary.append(resume, previews);
    const viewer = el("dialog", { className: "copy-viewer" });
    document.body.append(viewer);
    function thumbnail(path, src) {
        const trigger = el("button", { type: "button", title: path }, [el("img", { alt: path, src })]);
        trigger.addEventListener("click", () => {
            const close = el("button", { type: "button", className: "btn", text: t("browseClose") });
            close.addEventListener("click", () => viewer.close());
            viewer.setAttribute("aria-label", path);
            viewer.replaceChildren(el("img", { alt: path, src }), el("p", { text: path }), close);
            viewer.showModal();
        });
        return trigger;
    }
    const review = byId("copy-review", HTMLButtonElement);
    async function countChanges(ticket, pid) {
        const result = await planeGet(`/app/api/projects/${pid}/sandbox/diff`, diffOf);
        if (ticket !== revision || pid !== deps.pid())
            return;
        checking = false;
        if (result.ok)
            previews.replaceChildren(...result.data.entries.flatMap((entry) => entry.preview ? [thumbnail(entry.path, entry.preview)] : []));
        total = result.ok && Number.isSafeInteger(result.data.total) && result.data.total >= 0
            ? result.data.total : undefined;
        render();
    }
    let progress;
    let dismissed;
    let lastNetwork = "offline";
    let busy = false;
    let availability;
    let lost = false;
    /** A card the switch drew itself (no engine), and the answer to "Comprobar otra vez". */
    let local;
    let recheckNote;
    const menu = el("div", { className: "menu where-menu", id: "where-menu", role: "menu", "aria-label": t("whereMenu"), hidden: true });
    const card = el("div", { className: "sbx-card", id: "sbx-card", role: "region", "aria-live": "polite", hidden: true });
    byId("proj-composer", HTMLElement).append(menu);
    byId("proj-dock", HTMLElement).insertBefore(card, byId("proj-composer", HTMLElement));
    button().removeAttribute("aria-disabled");
    button().setAttribute("aria-haspopup", "menu");
    button().setAttribute("aria-expanded", "false");
    button().setAttribute("aria-controls", "where-menu");
    const where = () => whereOf(deps.status(), state?.opening === true);
    const panel = createSandboxPanel({
        pid: deps.pid,
        state: () => state,
        notify: deps.notify,
        act: (action) => act(action),
        setNetwork: async (network) => {
            const result = await planePut(`${base()}/network`, { network }, networkOf);
            if (!result.ok)
                failed(result.message);
            await refresh();
        },
        refresh: () => refresh(),
    });
    const base = () => `/app/api/projects/${deps.pid() ?? ""}/sandbox`;
    async function refresh() {
        const pid = deps.pid();
        if (pid === undefined)
            return;
        const ticket = ++revision;
        const result = await planeGet(`/app/api/projects/${pid}/sandbox`, sandboxStateOf);
        if (ticket !== revision || pid !== deps.pid())
            return;
        previews.replaceChildren();
        total = undefined;
        checking = false;
        if (!result.ok) {
            render();
            return;
        }
        state = result.data;
        if (state.on && !state.opening && !lost) {
            checking = true;
            void countChanges(ticket, pid);
        }
        if (!state.opening)
            progress = undefined;
        if (!state.on)
            lost = false;
        render();
        panel.render();
    }
    async function loadAvailability() {
        const result = await planeGet("/app/api/sandbox/availability", availabilityOf);
        availability = result.ok ? result.data : undefined;
        render();
    }
    /** §7.1 Unavailable: no engine on this computer (only once availability said so). */
    const unavailable = () => availability?.engine === "none";
    function menuItems() {
        return [...menu.querySelectorAll(".menu-item:not([disabled])")];
    }
    function buildMenu() {
        const now = where();
        const item = (place, label, note) => el("button", { type: "button", className: "menu-item where-item", role: "menuitemradio", "aria-checked": String(now === place), tabindex: "-1", dataset: { place } }, [
            iconSpan("check"),
            el("span", { className: "where-item-text" }, [el("span", { className: "where-item-label", text: t(label) }), el("span", { className: "where-item-note", text: t(note) })]),
        ]);
        const action = (id, label) => el("button", { type: "button", className: "menu-item where-action", role: "menuitem", tabindex: "-1", dataset: { action: id } }, [iconSpan("chevron"), el("span", { text: t(label) })]);
        const sandboxOn = now === "online" || now === "offline";
        const reset = sandboxOn || (now === "host" && state?.existingCopy === true) ? [action("reset", "whereReset")] : [];
        const reenter = lost ? [action("reenter", "sbxReenter")] : [];
        const extras = now === "opening" ? [action("cancel", "whereCancel")] : [...reenter, ...(sandboxOn ? [action("apply", "whereApply")] : []), ...reset, action("panel", "wherePanel")];
        // Without an engine the sandbox places say so; choosing one shows how to get one (§7.1 Unavailable).
        const places = PLACES.map(([place, label, note]) => item(place, label, place !== "host" && unavailable() ? "whereUnavailableNote" : note));
        menu.replaceChildren(el("p", { className: "menu-label", "aria-hidden": "true", text: t("whereMenu") }), ...(now === "opening" ? [] : places), ...extras);
    }
    function openMenu() {
        buildMenu();
        menu.hidden = false;
        button().setAttribute("aria-expanded", "true");
        const items = menuItems();
        (items.find((node) => node.getAttribute("aria-checked") === "true") ?? items[0])?.focus();
    }
    function closeMenu(restoreFocus) {
        if (menu.hidden)
            return;
        menu.hidden = true;
        button().setAttribute("aria-expanded", "false");
        if (restoreFocus)
            button().focus();
    }
    const failed = (message) => {
        deps.notify(t("whereFailed", { r: message !== undefined ? localized(message) : t("pickerFailed") }), "error");
    };
    async function enter(network) {
        lastNetwork = network;
        dismissed = undefined;
        local = undefined;
        recheckNote = undefined;
        const result = await planePost(`${base()}/enter`, { network }, enterAcceptedOf);
        if (!result.ok)
            return failed(result.message);
        state = { ...(state ?? { on: false, existingCopy: false, chatOnly: false }), opening: result.data.accepted === "started" };
        render();
    }
    function exitChoice(known) {
        const dialog = el("dialog", { className: "copy-exit", id: "copy-exit", "aria-labelledby": "copy-title" }, [
            el("h2", { id: "copy-title", text: t("copyExit") }),
            el("p", { text: t(known ? "copyBefore" : "copyCheckFailed") }),
        ]);
        exitDialog = dialog;
        const add = (value, key, primary = false) => {
            const option = el("button", { type: "button", id: "copy-" + value, className: primary ? "btn btn-primary" : "btn", text: t(key) });
            option.addEventListener("click", () => dialog.close(value));
            dialog.append(option);
        };
        add("apply", "copyReview", true);
        add("keep", "copyKeep");
        if (known)
            add("reset", "copyDrop");
        add("stay", "copyStay");
        document.body.append(dialog);
        return new Promise((resolve) => {
            dialog.addEventListener("close", () => {
                dialog.remove();
                if (exitDialog === dialog) {
                    exitDialog = undefined;
                    button().focus();
                }
                resolve(dialog.returnValue);
            }, { once: true });
            dialog.showModal();
        });
    }
    async function choose(place) {
        const move = moveOf(where(), place);
        if (move === undefined || busy)
            return;
        if (move.kind === "enter" && unavailable()) {
            local = NO_ENGINE;
            dismissed = undefined;
            recheckNote = undefined;
            return render();
        }
        busy = true;
        try {
            if (move.kind === "enter")
                return await enter(move.network);
            if (move.kind === "exit") {
                const pid = deps.pid();
                const resultDiff = await planeGet(base() + "/diff", diffOf);
                if (!pid || pid !== deps.pid() || !state?.on)
                    return;
                // The copy may have changed since the last turn. Keep the dialog and its background in sync.
                revision++;
                checking = false;
                total = resultDiff.ok ? resultDiff.data.total : undefined;
                render();
                if (!resultDiff.ok || resultDiff.data.total !== 0) {
                    const choice = await exitChoice(resultDiff.ok);
                    if (pid !== deps.pid() || !state?.on)
                        return;
                    if (choice === "apply" || choice === "reset")
                        return await act(choice);
                    if (choice !== "keep")
                        return;
                }
                // The server tells every open tab where the session went (an info line, P58).
                const result = await planePost(`${base()}/exit`, {}, exitOf);
                if (!result.ok)
                    failed(result.message);
                return;
            }
            // Fail closed: a refused network leaves the sandbox as it was, and the label snaps back to it.
            const result = await planePut(`${base()}/network`, { network: move.network }, networkOf);
            if (!result.ok)
                failed(result.message);
        }
        finally {
            busy = false;
            await refresh();
        }
    }
    async function act(action) {
        if (action === "panel")
            return openPanel("sandbox");
        if (action === "reenter") {
            const left = await planePost(`${base()}/exit`, {}, exitOf);
            if (!left.ok)
                return failed(left.message);
            lost = false;
            return enter(lastNetwork);
        }
        if (action === "cancel") {
            await planePost(`/app/api/projects/${deps.pid() ?? ""}/abort`, {}, checks.any);
            return;
        }
        if (action === "reset") {
            const reset = await planePost(`${base()}/reset`, {}, resetOf);
            if (!reset.ok)
                return failed(reset.message);
            if (reset.data.status === "none")
                deps.notify(t("whereNoCopy"), "info");
            return;
        }
        const result = await planePost(`${base()}/apply`, {}, applyStartOf);
        if (!result.ok)
            return failed(result.message);
        if (result.data.status === "empty")
            deps.notify(t("whereNoChanges"), "info");
    }
    /** The last enter's failure, while it is the latest news (not dismissed, nothing opening or open). */
    function failure() {
        const last = local ?? state?.last;
        if (last === undefined || last === dismissed || state?.opening === true || state?.on === true)
            return undefined;
        return last.status === "failed" || last.status === "in-use" || last.status === "error" ? last : undefined;
    }
    function renderCard() {
        const last = failure();
        card.hidden = last === undefined;
        if (last === undefined) {
            card.replaceChildren();
            return;
        }
        const actions = failureActions(last);
        const retry = actions.retry !== undefined ? el("button", { type: "button", className: "btn btn-primary", dataset: { sbx: "retry" }, text: t(actions.retry) }) : null;
        retry?.addEventListener("click", () => void enter(lastNetwork));
        const dismiss = el("button", { type: "button", className: "btn btn-ghost", dataset: { sbx: "dismiss" }, text: t("sbxDismiss") });
        dismiss.addEventListener("click", () => {
            dismissed = last;
            renderCard();
            button().focus();
        });
        const install = actions.install !== undefined ? installNode(actions.install) : null;
        const docker = actions.dockerLink !== undefined ? el("a", { className: "link-btn", href: actions.dockerLink, target: "_blank", rel: "noopener noreferrer", text: `${t("sbxDockerLink")} ↗` }) : null;
        const kind = last.status === "failed" ? last.kind : last.status;
        // §7.3 extras: the docs (remote engine), what failed (probe), and checking again for an engine.
        const docs = kind === "remote-engine" || kind === "no-engine"
            ? el("a", { className: "link-btn", dataset: { sbx: "docs" }, href: SANDBOX_DOCS_URL, target: "_blank", rel: "noopener noreferrer", text: `${t("sbxDocsLink")} ↗` })
            : null;
        const details = kind === "probe" ? detailsNode(localized(last.text)) : null;
        const check = kind === "no-engine" ? el("button", { type: "button", className: "btn", dataset: { sbx: "check" }, text: t("sbxCheckAgain") }) : null;
        check?.addEventListener("click", () => void recheck());
        card.dataset.kind = kind;
        card.replaceChildren(...[
            el("p", { className: "sbx-card-title", text: t("sbxCardTitle") }),
            el("p", { className: "sbx-card-text", text: localized(last.text) }),
            details,
            install,
            // The links scroll with the text; only the buttons are pinned, so the row stays one short line on a phone.
            docker !== null || docs !== null ? el("p", { className: "sbx-card-links" }, [docker, docs]) : null,
            recheckNote !== undefined ? el("p", { className: "sbx-card-note", role: "status", text: t(recheckNote) }) : null,
            el("div", { className: "sbx-card-actions" }, [retry, check, dismiss]),
        ].filter((node) => node !== null));
    }
    function detailsNode(text) {
        const item = /\(([^)]+)\)/u.exec(text)?.[1] ?? "";
        return el("details", { className: "sbx-details", dataset: { sbx: "details" } }, [el("summary", { text: t("sbxDetails") }), el("p", { text: t("sbxDetailsProbe", { i: item }) })]);
    }
    /** "Comprobar otra vez" (no-engine): reads availability again; with an engine now, the card goes. */
    async function recheck() {
        await loadAvailability();
        if (availability !== undefined && availability.engine !== "none") {
            local = undefined;
            recheckNote = undefined;
            deps.notify(t("sbxEngineFound"), "info");
        }
        else
            recheckNote = "sbxStillNone";
        render();
    }
    function installNode(command) {
        const copy = el("button", { type: "button", className: "btn", dataset: { sbx: "copy" }, text: t("sbxCopy") });
        copy.addEventListener("click", () => {
            void navigator.clipboard?.writeText(command).then(() => { copy.textContent = t("sbxCopied"); }, () => undefined);
        });
        return el("div", { className: "sbx-install" }, [el("span", { className: "sbx-install-hint", text: t("sbxInstallHint") }), el("code", { className: "sbx-install-cmd", text: command }), copy]);
    }
    function render() {
        const now = where();
        const control = button();
        control.dataset.state = now;
        // The label is the live place from the snapshot; only an opening start overrides it (a failed or
        // cancelled one must not leave its progress line behind).
        const live = controlsOf(deps.status()).where;
        const isLost = lost && (now === "online" || now === "offline");
        byId("ctl-where-value", HTMLElement).textContent = now === "opening" ? t(progress ?? "whereOpening") : isLost ? t("sbxLost") : live === undefined ? t("ctlNone") : t(live);
        if (now === "opening")
            control.dataset.where = "opening";
        else
            control.dataset.where = now === "unknown" ? "" : isLost ? "lost" : now === "host" ? "host" : "sandbox";
        if (isLost)
            control.dataset.state = "lost";
        const saved = now === "host" && state?.existingCopy === true && !state.on;
        resume.hidden = !saved;
        resume.textContent = t("copyResume");
        summary.hidden = !saved && (isLost || (now !== "online" && now !== "offline"));
        if (!summary.hidden) {
            const note = byId("copy-note", HTMLElement);
            const label = saved ? t("copySaved") : checking ? t("copyChecking") : total === undefined ? t("copyCheckFailed")
                : total === 0 ? t("copyEmpty") : total === 1 ? t("copyOne") : t("copyPending", { n: total });
            if (note.textContent !== label)
                note.textContent = label;
            review.hidden = saved || total === 0;
            review.disabled = checking || reviewing;
        }
        // §7.1: Unknown while availability loads, a warning dot when there is no engine.
        control.dataset.avail = availability === undefined ? "loading" : availability.engine === "none" ? "none" : "ok";
        const value = byId("ctl-where-value", HTMLElement).textContent ?? "";
        control.title = t("whereTitle", { value });
        control.setAttribute("aria-busy", String(now === "opening"));
        if (!menu.hidden)
            buildMenu();
        renderCard();
    }
    control();
    function openPanel(view) {
        deps.beforePanel?.();
        panel.open(view);
    }
    function control() {
        async function startReview() {
            if (summary.hidden || review.disabled || state?.on !== true)
                return;
            const pid = deps.pid();
            reviewing = true;
            review.disabled = true;
            try {
                await act("apply");
            }
            finally {
                reviewing = false;
                if (pid === deps.pid()) {
                    review.disabled = false;
                    void refresh();
                }
            }
        }
        review.addEventListener("click", () => void startReview());
        // P67: the location chip opens the security panel.
        byId("proj-loc", HTMLElement).addEventListener("click", () => openPanel("security"));
        button().addEventListener("click", () => {
            if (menu.hidden)
                openMenu();
            else
                closeMenu(true);
        });
        menu.addEventListener("click", (event) => {
            const item = closestFrom(event.target, ".menu-item");
            if (item === null)
                return;
            closeMenu(true);
            const place = item.dataset.place;
            if (place === "host" || place === "offline" || place === "online")
                void choose(place);
            else if (item.dataset.action !== undefined)
                void act(item.dataset.action);
        });
        menu.addEventListener("keydown", (event) => {
            const items = menuItems();
            const index = items.indexOf(document.activeElement);
            const focusAt = (next) => items[(next + items.length) % items.length]?.focus();
            if (event.key === "ArrowDown")
                focusAt(index + 1);
            else if (event.key === "ArrowUp")
                focusAt(index - 1);
            else if (event.key === "Home")
                focusAt(0);
            else if (event.key === "End")
                focusAt(items.length - 1);
            else if (event.key === "Escape")
                closeMenu(true);
            else if (event.key === "Tab")
                return closeMenu(false);
            else
                return;
            event.preventDefault();
            event.stopPropagation();
        });
        document.addEventListener("click", (event) => {
            if (event.target instanceof Node && !menu.contains(event.target) && !button().contains(event.target))
                closeMenu(false);
        });
    }
    return {
        load() {
            state = undefined;
            progress = undefined;
            dismissed = undefined;
            local = undefined;
            recheckNote = undefined;
            lost = false;
            closeMenu(false);
            void refresh();
            void loadAvailability();
        },
        onFrame(frame) {
            const e = frame.e;
            if (e.type === "info" && state?.on)
                void refresh();
            if (e.type === "sandbox-progress") {
                progress = progressKey(e["event"]) ?? progress;
                render();
            }
            else if (isLostFrame(frame)) {
                lost = true;
                render();
            }
            else if (e.type === "activity" && e["state"] === "end" && (e["kind"] === "shell" || e["kind"] === "turn" || e["kind"] === "sandbox-exit" || e["kind"] === "sandbox-network" || e["kind"] === "sandbox-apply" || e["kind"] === "sandbox-reset")) {
                void refresh();
            }
            else if (e.type === "activity" && e["kind"] === "sandbox-open") {
                if (e["state"] === "start")
                    state = { ...(state ?? { on: false, existingCopy: false, chatOnly: false }), opening: true };
                else
                    void refresh();
                render();
            }
        },
        render,
        close() {
            viewer.close();
            viewer.replaceChildren();
            previews.replaceChildren();
            exitDialog?.close();
            exitDialog = undefined;
            revision++;
            checking = false;
            total = undefined;
            summary.hidden = true;
            closeMenu(false);
            panel.close();
            card.hidden = true;
            state = undefined;
        },
        openPanel(view) {
            closeMenu(false);
            openPanel(view);
        },
    };
}
