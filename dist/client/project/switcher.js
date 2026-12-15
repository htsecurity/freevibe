import { hasAppSession, onSessionLost } from "../api.js";
import { byId, el, iconSpan } from "../dom.js";
import { onLangChange, t } from "../i18n.js";
import { downloadPortable } from "../portable.js";
import { closeDrawer } from "../views/shell.js";
import { onProjects } from "./hub.js";
import { tr } from "./pair-ui.js";
import { promptLine } from "./side-sessions-model.js";
import { sessionMatches } from "./side-sessions.js";
import { revealText } from "./reveal.js";
import { compareSolutions } from "./proposals.js";
const fold = (s) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
function destinations(projects) {
    const link = (name, detail, icon, href) => ({
        name, detail, icon, go() { window.location.hash = href; },
    });
    const primary = [
        link(t("usagePanel"), tr("Límites · Coste · Tokens de Codex y Claude", "Limits · Cost · Codex and Claude tokens"), "usage", "#/uso"),
        link(t("connectedChat"), tr("Mis cuentas · Codex y Claude Code", "My accounts · Codex and Claude Code"), "accounts", "#/cuentas"),
        link(t("createApp"), tr("Ruleta, cuenta y temporizador gratis", "Free plan picker, bill splitter and timer"), "create", "#/crear"),
        link(t("guardTeam"), tr("Proyectos, avisos y comparaciones", "Projects, alerts and comparisons"), "team", "#/equipo"),
        link(t("guardName"), tr("Codex, Claude y revisión local", "Codex, Claude and local review"), "guardian", "#/guardian"),
    ];
    const folders = [];
    const comparisons = [];
    const threads = [];
    const active = byId("guard-open", HTMLButtonElement);
    if (!active.hidden)
        primary.unshift({
            name: tr("Abrir Guardián aquí", "Open Guardian here"), detail: byId("proj-path", HTMLElement).textContent, icon: "guardian", go: () => active.click(),
        });
    for (const project of projects) {
        const { pid } = project;
        const name = revealText(project.name);
        const folder = link(name, revealText(project.displayPath), "folder", "#/p/" + pid);
        if (project.pendingPrompt)
            primary.unshift({ ...folder, detail: tr("Espera tu respuesta", "Needs your reply") + " · " + folder.detail });
        else
            folders.push(folder);
        if (project.heldBy || project.chatOnly)
            continue;
        if (project.live === "open")
            comparisons.push({
                name: tr("Comparar soluciones", "Compare solutions"), detail: name + " · Codex + Claude", icon: "compare", go: () => { window.location.hash = "#/equipo"; compareSolutions(pid, name); },
            });
        for (const session of sessionMatches(pid)) {
            const title = promptLine(session.firstPrompt);
            if (!title)
                continue;
            threads.push(link(title.slice(0, 200), name + tr(" · Solo lectura", " · Read only"), "chat", "#/p/" + pid + "/s/" + session.id));
        }
    }
    return [
        ...primary, ...folders,
        link(t("navHome"), t("openFolder"), "folder", "#/"),
        link(t("navQuickChat"), t("quick"), "chat", "#/chat"),
        link(t("navArena"), t("todayTitle"), "arena", "#/arena"),
        link(t("navCompareModels"), "Freevibe", "compare", "#/comparar"),
        link(t("navProviders"), "Freevibe", "providers", "#/proveedores"),
        link(t("navSettings"), t("guardTeam") + " · " + t("navProviders"), "settings", "#/ajustes/general"),
        { name: t("portableTitle"), detail: tr("Compartir · HTML sin tus datos", "Share · HTML without your data"), icon: "download", go: () => void downloadPortable() },
        ...comparisons, ...threads,
    ];
}
/** Cached project and session titles only. Opening a conversation here is read-only. */
export function initSwitcher() {
    const modal = byId("quick", HTMLDialogElement);
    const input = byId("quick-input", HTMLInputElement);
    const results = byId("quick-results", HTMLElement);
    const status = byId("quick-status", HTMLElement);
    const opener = byId("quick-open", HTMLButtonElement);
    byId("quick-key", HTMLElement).textContent = /Mac|iPhone|iPad/u.test(navigator.platform) ? "⌘ K" : "Ctrl K";
    let projects = [];
    let options = [];
    let cursor = -1;
    function select(index) {
        cursor = index;
        for (const [i, row] of Array.from(results.children).entries())
            row.setAttribute("aria-selected", String(i === index));
        const selected = results.children.item(cursor);
        if (!selected)
            input.removeAttribute("aria-activedescendant");
        else {
            input.setAttribute("aria-activedescendant", selected.id);
            selected.scrollIntoView({ block: "nearest" });
        }
    }
    function choose(index) {
        const picked = options[index];
        if (!picked)
            return;
        modal.close();
        picked.go();
    }
    function draw() {
        const query = fold(input.value.trim());
        const words = query.split(/\s+/u);
        const all = destinations(projects);
        const matches = all.filter(o => words.every(w => fold(o.name + " " + o.detail).includes(w)));
        if (query)
            matches.sort((a, b) => Number(fold(b.name).startsWith(query)) - Number(fold(a.name).startsWith(query)));
        options = matches.slice(0, 40);
        results.replaceChildren(...options.map((entry, i) => {
            const row = el("div", { role: "option", id: "quick-result-" + i }, [
                iconSpan(entry.icon),
                el("div", {}, [el("strong", { text: entry.name }), el("span", { text: entry.detail })]),
            ]);
            row.addEventListener("mousedown", event => event.preventDefault());
            row.addEventListener("click", () => choose(i));
            return row;
        }));
        status.textContent = matches.length === 0 ? tr("Sin resultados", "No results") :
            (matches.length > 40 ? tr("Primeros 40 de ", "First 40 of ") : "") + matches.length +
                tr(" · ↑ ↓ para elegir · Intro para abrir", " · ↑ ↓ to select · Enter to open");
        select(options.length ? 0 : -1);
    }
    function open() {
        if (!hasAppSession() || opener.hidden || document.querySelector("dialog[open]"))
            return;
        closeDrawer(true);
        input.value = "";
        modal.showModal();
        input.focus();
        draw();
    }
    for (const id of ["quick", "guard-dialog", "proposals"]) {
        // Esc must close the foreground dialog without aborting an agent or answering a prompt behind it.
        byId(id, HTMLDialogElement).addEventListener("keydown", event => event.stopPropagation());
    }
    onProjects(list => { projects = list; });
    onSessionLost(() => { projects = []; if (modal.open)
        modal.close(); });
    onLangChange(() => { if (modal.open)
        draw(); });
    opener.addEventListener("click", open);
    byId("quick-close", HTMLButtonElement).addEventListener("click", () => modal.close());
    modal.addEventListener("close", () => { input.value = ""; options = []; results.replaceChildren(); });
    input.addEventListener("input", draw);
    input.addEventListener("keydown", event => {
        if (event.isComposing || !options.length)
            return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            select((cursor + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
        }
        else if (event.key === "Enter") {
            event.preventDefault();
            choose(cursor);
        }
    });
    document.addEventListener("keydown", event => {
        if (event.isComposing || event.defaultPrevented || event.repeat || event.shiftKey || event.altKey || !(event.metaKey || event.ctrlKey) ||
            event.key.toLowerCase() !== "k" || opener.hidden || document.querySelector("dialog[open]"))
            return;
        event.preventDefault();
        open();
    });
}
