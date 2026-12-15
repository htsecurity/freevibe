import { hasAppSession, onSessionLost } from "../api.js";
import { byId, el } from "../dom.js";
import { onLangChange, t } from "../i18n.js";
import { onProjects } from "./hub.js";
import { agentName } from "./pair-demo.js";
import { action, canPause, phaseLabel, tr } from "./pair-ui.js";
import { badges, compareSolutions, initProposals, openSample } from "./proposals.js";
import { startWatchingFolder } from "./picker.js";
import { closeFolders, copiesButton } from "./worktrees.js";
import { revealText } from "./reveal.js";
let tools;
let meters = [];
let projects = [];
let visible = false;
let search = "";
let filter = "all";
const host = () => byId("equipo", HTMLElement);
function laneOf(p, w, c) {
    if (c?.fresh || c?.issue)
        return "attention";
    if (p?.pendingPrompt || w?.error || w?.errors || w?.fresh || (w?.parallel && ["blocked", "failed", "expired", "exhausted"].includes(w.parallel.phase)))
        return "attention";
    if (p?.running || w || c?.running)
        return "running";
    return "idle";
}
function entries() {
    const available = new Map(projects.filter(p => !p.chatOnly).map(p => [p.pid, p]));
    const watches = new Map(meters.map(w => [w.pid, w]));
    const comparisons = new Map(badges().map(c => [c.pid, c]));
    return Array.from(new Set([...watches.keys(), ...comparisons.keys(), ...available.keys()]), pid => {
        const project = available.get(pid);
        const watch = watches.get(pid);
        const comparison = comparisons.get(pid);
        const title = revealText(project?.name ?? watch?.name ?? comparison?.name ?? "");
        const location = revealText(project?.displayPath ?? "");
        const person = watch?.parallel && watch.writer ? agentName(watch.writer) + " → " + agentName(watch.parallel.reviewer) :
            watch ? tr("Guardián local", "Local Guardian") : project?.running ? "Freevibe" : "";
        return { pid, title, location, person, project, watch, comparison, lane: laneOf(project, watch, comparison) };
    });
}
function task(item) {
    const { pid, title, location, project: p, watch: w, comparison: c, person, lane } = item;
    const stats = el("div", { className: "team-stats" });
    const chip = (text, tone = "") => stats.append(el("span", { text, dataset: { tone } }));
    if (c)
        chip(c.issue ? tr("Comprueba las propuestas", "Check proposals") : c.running ? tr("Preparando 2 propuestas", "Preparing 2 proposals") : c.fresh ? tr("Propuestas listas", "Proposals ready") : tr("Comparación guardada en esta pestaña", "Comparison in this tab"), c.issue || c.fresh ? "warn" : "active");
    if (p?.pendingPrompt)
        chip(tr("Espera tu respuesta", "Needs your reply"), "warn");
    if (p?.running)
        chip(tr("Freevibe está trabajando", "Freevibe is working"), "active");
    if (w?.error)
        chip(t("guardProblem"), "warn");
    if (w?.errors)
        chip(w.errors === 1 ? t("guardSingle") : t("guardAlert", { n: w.errors }), "warn");
    if (w?.parallel)
        chip(phaseLabel(w.parallel) + " · " + w.parallel.used + "/" + w.parallel.limit, w.fresh ? "warn" : "active");
    if (w && !w.parallel)
        chip(w.changed ? tr("Cambios", "Edits") + " · " + w.changed : tr("Esperando cambios", "Watching for edits"), "active");
    if (!stats.childElementCount && p)
        chip(p.heldBy ? t("projHeldBadge") : p.live === "open" ? tr("Disponible", "Available") :
            p.live === "parked" ? t("projParked") : tr("Cerrado", "Closed"));
    const actions = el("div", { className: "guard-actions" });
    const make = (text, id, run, primary = false) => {
        const control = action(text, run, primary);
        control.dataset.key = id + "-" + pid;
        actions.append(control);
        return control;
    };
    if (c || p?.live === "open" && !p.heldBy) {
        make(c ? tr("Ver comparación", "View comparison") : tr("Comparar soluciones", "Compare solutions"), "compare", () => compareSolutions(pid, title), !!c?.fresh);
    }
    if (w?.parallel && canPause(w.parallel))
        make(tr("Pausar", "Pause"), "pause", () => tools.pause(pid)).disabled = !!w.busy;
    if (w) {
        if (w.error)
            make(t("guardStop"), "stop", () => tools.stop(pid));
        make(tr("Ver revisión", "View review"), "detail", () => tools.open(pid), lane === "attention" && !p?.pendingPrompt);
    }
    else if (p?.live === "open" && !p.heldBy) {
        make(tr("Activar Guardián", "Set up Guardian"), "start", () => tools.open(pid));
    }
    const link = el("a", { className: p?.pendingPrompt ? "btn btn-primary" : "btn", href: "#/p/" + pid, dataset: { key: "go-" + pid },
        text: p?.pendingPrompt ? tr("Responder", "Reply") : tr("Abrir", "Open") });
    actions.append(link);
    return el("article", { className: "team-item", dataset: { pid, lane }, "aria-label": title }, [
        el("div", { className: "team-info" }, [
            el("div", { className: "team-title" }, [el("h3", { text: title }), person && el("strong", { text: person })]),
            location && el("p", { className: "team-location", text: location }),
            w?.goal && el("p", { className: "team-goal", text: revealText(w.goal) }),
            c?.task && el("p", { className: "team-goal", text: tr("Comparar", "Compare") + " · " + revealText(c.task) }),
            stats,
            p?.live === "open" && !p.heldBy && copiesButton(pid, title, tools.open),
        ]), actions,
    ]);
}
const lanes = () => [
    ["attention", tr("Necesita tu atención", "Needs your attention")],
    ["running", tr("En marcha", "In progress")],
    ["idle", tr("Otros proyectos", "Other projects")],
];
function refresh() {
    const all = entries();
    const urgent = all.filter(item => item.lane === "attention").length;
    const count = byId("nav-team-count", HTMLElement);
    const marker = urgent ? String(urgent) : meters.length ? "· " + meters.length : "";
    if (count.textContent !== marker)
        count.textContent = marker;
    count.dataset.tone = urgent ? "warn" : "";
    const quick = byId("home-team-copy", HTMLElement);
    const running = all.filter(item => item.lane === "running").length;
    const label = urgent ? t("guardTeam") + " · " + urgent + tr(" para revisar", " to review") :
        running ? t("guardTeam") + " · " + running + tr(" en marcha", " in progress") : t("guardJoin");
    if (quick.textContent !== label)
        quick.textContent = label;
    if (!visible || !hasAppSession())
        return;
    const list = byId("team-list", HTMLElement);
    const key = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.key : undefined;
    const q = search.trim().toLowerCase();
    const hits = all.filter(({ title, location, person, watch, comparison }) => [title, location, person, watch?.goal ?? "", comparison?.task ?? "", comparison ? "Codex Claude Code" : ""].join(" ").toLowerCase().includes(q));
    const parts = [];
    const controls = byId("team-filters", HTMLElement);
    const filters = [["all", tr("Todo", "All")], ...lanes()];
    controls.replaceChildren(...filters.map(([id, label]) => {
        const n = id === "all" ? hits.length : hits.filter(item => item.lane === id).length;
        const b = action(label + " · " + n, () => { filter = id; refresh(); });
        b.dataset.key = "filter-" + id;
        b.setAttribute("aria-pressed", String(filter === id));
        return b;
    }));
    const watchFolder = byId("team-add", HTMLButtonElement);
    watchFolder.textContent = meters.length ? tr("Vigilar otra carpeta", "Watch another folder") : tr("Vigilar una carpeta", "Watch a folder");
    const pause = byId("team-pause", HTMLButtonElement);
    pause.hidden = !meters.some(m => m.parallel && canPause(m.parallel));
    for (const [lane, title] of lanes()) {
        if (filter !== "all" && lane !== filter)
            continue;
        const items = hits.filter(item => item.lane === lane);
        if (!items.length)
            continue;
        parts.push(el("section", { className: "team-lane", dataset: { group: lane } }, [
            el("h2", { text: title }), ...items.map(task),
        ]));
    }
    if (!parts.length)
        parts.push(el("div", { className: "team-empty" }, [
            el("h2", { text: !all.length ? tr("Empieza con una carpeta", "Start with a folder") :
                    q ? tr("Sin coincidencias", "No matches") : filter === "attention" ? tr("Todo al día", "All caught up") : tr("Sin proyectos en este grupo", "No projects in this group") }),
            el("p", { text: !all.length ? tr("Puedes abrir varios proyectos, vigilar cada uno y volver aquí para revisar los avisos.", "Open several projects, start a review for each and come back here to check alerts.") :
                    tr("Prueba otro filtro para ver el resto.", "Choose another filter to see more.") }),
            !all.length && el("a", { href: "#/guardian", className: "btn", text: tr("Ver cómo funciona", "See how it works") }),
        ]));
    list.replaceChildren(...parts);
    if (key && /^(team|filter|pause|detail|start|go|stop|compare|copies)-/u.test(key)) {
        const target = Array.from(host().querySelectorAll("[data-key]")).find(element => element.dataset.key === key);
        (target ?? byId("team-search", HTMLElement)).focus({ preventScroll: true });
    }
}
export function updateTeam(next) {
    meters = next;
    refresh();
}
export function showTeam(show) {
    visible = show;
    if (!show) {
        closeFolders();
        host().replaceChildren();
        return;
    }
    const title = el("h1", { tabindex: "-1", text: t("guardTeam") });
    if (!hasAppSession()) {
        host().replaceChildren(title, el("a", { href: "#/entrar", className: "btn", text: tr("Conecta Freevibe para abrir proyectos", "Connect Freevibe to open projects") }));
        return;
    }
    const pause = action(tr("Pausar todos los revisores", "Pause all reviewers"), () => {
        for (const m of meters)
            if (m.parallel && canPause(m.parallel))
                tools.pause(m.pid);
    });
    pause.id = "team-pause";
    pause.dataset.key = "team-pause";
    const add = action(tr("Vigilar otra carpeta", "Watch another folder"), () => {
        window.location.hash = "#/";
        startWatchingFolder();
    }, true);
    add.id = "team-add";
    const label = tr("Buscar por proyecto, objetivo o agente", "Search by project, goal or agent");
    const input = el("input", { id: "team-search", type: "search", className: "text-input", placeholder: label, "aria-label": label, autocomplete: "off" });
    input.value = search;
    input.addEventListener("input", () => { search = input.value; refresh(); });
    host().replaceChildren(el("div", { className: "team-wrap" }, [
        el("div", { className: "team-heading" }, [title, el("div", { className: "guard-actions" }, [el("a", { className: "btn", href: "#/uso", text: tr("Ver límites", "View limits") }), pause, add])]),
        el("p", { className: "team-copy", text: tr("Aquí aparecen las preguntas de tus agentes, las revisiones nuevas y los posibles fallos. Mantén esta pestaña abierta para vigilar varias carpetas a la vez.", "See agent questions, new reviews and possible mistakes here. Keep this tab open to watch several folders at once.") }),
        el("div", { className: "team-split" }, [
            el("div", {}, [
                el("strong", { text: tr("Dos soluciones para la misma tarea", "Two solutions to the same task") }),
                el("p", { text: tr("Abre un proyecto y pulsa «Comparar soluciones». Codex y Claude trabajan por separado sobre el mismo archivo.", "Open a project and choose Compare solutions. Codex and Claude work independently on the same file.") }),
            ]),
            action(tr("Probar ejemplo", "Try example"), openSample),
        ]),
        input, el("div", { id: "team-filters", role: "group", "aria-label": tr("Filtrar proyectos", "Filter projects") }),
        el("div", { id: "team-list" }),
    ]));
    refresh();
}
export function initTeam(handlers) {
    tools = handlers;
    initProposals(refresh);
    onProjects(list => { projects = list; refresh(); });
    onLangChange(() => { closeFolders(); if (visible)
        showTeam(true);
    else
        refresh(); });
    onSessionLost(() => { closeFolders(); meters = []; projects = []; search = ""; filter = "all"; refresh(); });
}
