import { byId, el, iconSpan } from "../dom.js";
import { stepByStep } from "./conversation-view.js";
import { usageHidden } from "../direct/privacy.js";
import { lang } from "../i18n.js";
import { activityNow, digital, failureText } from "./work-now.js";
import { owner, jobs, states, modelTitle } from "./work-model.js";
const tr = (es, en) => lang() === "es" ? es : en;
const meta = (r) => {
    const facts = [tr(...states[r.state])];
    if (r.duration !== undefined)
        facts.push((r.duration / 1000).toLocaleString(lang(), { maximumFractionDigits: 1 }) + " s");
    if (r.tokens !== undefined && r.tokens > 0 && !usageHidden())
        facts.push(r.tokens.toLocaleString(lang()) + " tokens");
    if (r.calls !== undefined && r.calls > 0)
        facts.push(tr("herramientas ", "tools ") + r.calls);
    return facts.join(" · ");
};
let last;
let prevPending = false, prevLang = "";
let chosen;
let handle;
let id = "";
function row(r, index) {
    const job = tr(...jobs[r.kind]) + (r.kind === "agent" ? " " + index : "");
    const title = r.kind === "workflow" ? tr("Flujo de Claude", "Claude workflow") : r.title ?? job;
    const label = r.title && r.kind !== "workflow" && r.kind !== "agent" ? job + " · " : "";
    const mark = el("span", { className: "run-mark", "aria-hidden": "true", text: r.state === "done" ? "✓" : r.state === "error" ? "!" : r.state === "denied" || r.state === "cancelled" ? "×" : r.state === "running" ? "" : "?" });
    return el("li", { className: "run-row", dataset: { kind: r.kind, status: r.state } }, [
        index === 0 && r.updated !== undefined && el("time", { text: digital(r.updated) }), mark, el("div", { className: "run-copy" }, [el("strong", { text: title }),
            r.result && r.result !== r.title && r.kind !== "workflow" && el("p", { text: r.result }),
            el("small", { text: r.kind === "agent" ? tr(...states[r.state]) : label + meta(r) })]),
    ]);
}
let prevOffline = false;
let aborting = "";
function chip(n, changed) {
    const job = tr(...jobs[n.kind]);
    const name = n.title && n.kind !== "workflow" ? n.title : job;
    const state = n.queued ? tr("Pendiente", "Pending") : tr(...states[n.state]);
    const stateIcon = n.state === "running" ? n.queued ? "…" : "" : n.state === "done" ? "✓" : n.state === "error" ? "!" : n.state === "unconfirmed" ? "?" : "×";
    return el("span", { className: "run-chip", title: job + " · " + name + " · " + state, dataset: { status: n.state, fresh: String(changed) } }, [
        el("i", { text: stateIcon, "aria-hidden": "true" }), el("span", { text: name }),
        el("span", { className: "sr-only", text: state }),
    ]);
}
/** Independent of the text stream. Never construct a branch from a model's answer. */
export function showWork(board, pending, session, controls) {
    const panel = byId("proj-work", HTMLElement);
    const offline = controls?.offline === true;
    const timeline = stepByStep();
    const viewChanged = panel.dataset.steps !== String(timeline);
    panel.dataset.steps = String(timeline);
    if (!viewChanged && last === board && prevPending === pending && prevLang === lang() && prevOffline === offline && panel.hidden === !board)
        return;
    const previous = last;
    last = board;
    prevPending = pending;
    prevLang = lang();
    prevOffline = offline;
    if (handle !== undefined) {
        clearInterval(handle);
        handle = undefined;
    }
    panel.hidden = !board;
    if (!board) {
        panel.replaceChildren();
        id = "";
        return;
    }
    const nextId = String(session) + "/" + board.at;
    const first = nextId !== id;
    if (first) {
        chosen = undefined;
        aborting = "";
        id = nextId;
    }
    const focused = panel.contains(document.activeElement) ? document.activeElement?.id : "";
    const wasOpen = !!panel.querySelector(".run-more[open]") && !first;
    const running = board.state === "running";
    const children = board.nodes.filter(r => r.kind === "agent");
    const files = board.files;
    const name = modelTitle(board);
    const clock = el("time", { className: "run-clock", "aria-hidden": "true" });
    const branchesActive = children.filter(n => n.state === "running").length;
    const count = children.length;
    const totalSteps = board.nodes.length + (board.omitted ?? 0);
    const reports = [
        timeline && totalSteps ? totalSteps === 1 ? tr("1 paso", "1 step") : totalSteps + tr(" pasos", " steps") : undefined,
        board.mode === "ultracode" ? "Ultracode" : undefined,
        board.advisor && !board.nodes.some(n => n.kind === "advisor") ? tr("Advisor configurado", "Advisor configured") : undefined,
        count ? tr(count === 1 ? "1 subagente" : count + " subagentes", count === 1 ? "1 subagent" : count + " subagents") : undefined,
        files && running ? tr(files === 1 ? "1 archivo" : files + " archivos", files === 1 ? "1 file" : files + " files") : undefined,
    ].filter(Boolean);
    const stateTitle = el("strong", { className: "run-verb" });
    const hint = el("span", { className: "run-hint", ...(running ? { "aria-hidden": "true" } : {}) });
    const mark = el("span", { className: "run-core", "aria-hidden": "true" }, [
        running ? el("span", { className: "run-beacon" }, [el("i"), el("i"), el("i"), el("i"), el("i")]) :
            board.state === "done" ? iconSpan("check") : el("b", { text: board.state === "cancelled" ? "■" : "!" }),
    ]);
    const title = el("span", { className: "run-title" }, [stateTitle, el("span", { className: "run-byline" }, [el("b", { text: name }), hint])]);
    const header = el("button", { type: "button", id: "run-button", "aria-controls": "run-detail" }, [
        mark, title, el("span", { className: "run-total", text: reports.join(" · ") }), clock,
        el("span", { className: "run-details-word", text: tr("Detalles", "Details") }), el("span", { className: "run-chevron", "aria-hidden": "true" }, [iconSpan("chevron")]),
    ]);
    const stop = running && controls ? el("button", { type: "button", id: "run-stop", "aria-label": tr("Detener tarea", "Stop task") }, [iconSpan("stop"), el("span", { text: tr("Detener", "Stop") })]) : undefined;
    const lastChange = (n) => !previous?.nodes.some(old => old.id === n.id && old.state === n.state);
    const recent = board.nodes.filter(n => n.kind !== "workflow" && n.kind !== "agent").sort((a, b) => (a.updated ?? a.id) - (b.updated ?? b.id)).slice(-3);
    const status = el("span", { className: "run-last" });
    const steps = el("div", { className: "run-steps" }, [
        !!totalSteps && el("span", { className: "run-step-count", text: (totalSteps === 1 ? tr("1 paso", "1 step") : totalSteps + tr(" pasos", " steps")) +
                ((board.runningTotal ?? 0) > 1 ? " · " + board.runningTotal + tr(" en curso", " active") : "") }),
        ...recent.map(n => chip(n, lastChange(n))), status,
    ]);
    if (stop) {
        stop.disabled = offline || aborting === id;
        const setStopping = () => {
            stop.disabled = true;
            stop.setAttribute("aria-label", tr("Deteniendo la tarea", "Stopping task"));
            stop.replaceChildren(el("span", { text: tr("Deteniendo…", "Stopping…") }));
        };
        if (aborting === id)
            setStopping();
        stop.addEventListener("click", () => {
            if (!stop.isConnected || id !== nextId || aborting === id || offline)
                return;
            aborting = id;
            setStopping();
            controls?.stop();
            // A refused local request must not lock Stop for the rest of the turn.
            setTimeout(() => {
                if (aborting !== nextId)
                    return;
                aborting = "";
                const button = panel.querySelector("#run-stop");
                if (id === nextId && button) {
                    button.disabled = prevOffline;
                    button.setAttribute("aria-label", tr("Detener tarea", "Stop task"));
                    button.replaceChildren(iconSpan("stop"), el("span", { text: tr("Detener", "Stop") }));
                }
            }, 3500);
        });
    }
    let branch = 0;
    const prev = new Map(Array.from(panel.querySelectorAll(".run-row")).map(node => [node.dataset.id, node.dataset.status]));
    const rows = board.nodes.map(n => {
        const ref = String(n.id), line = row(n, n.kind === "agent" ? ++branch : 0);
        line.dataset.id = ref;
        if (!first && prev.get(ref) !== n.state)
            line.dataset.fresh = "true";
        return line;
    });
    const actions = rows.filter(n => n.dataset.kind !== "agent");
    const visible = actions.filter(r => !children.length || r.dataset.kind !== "workflow" || ["error", "cancelled", "denied"].includes(r.dataset.status ?? ""));
    const writes = board.nodes.filter(r => r.kind === "write" && r.state === "done");
    const file = files === 1 ? board.recentFiles?.at(0) ?? (writes.length === 1 ? writes[0]?.title : undefined) : undefined;
    const others = visible.reverse();
    const branches = rows.filter(n => n.dataset.kind === "agent");
    const list = el("ul", { className: "run-branches", dataset: { pair: String(branches.length === 2) } }, branches);
    const regular = el("ul", { className: "run-actions" }, others);
    const note = board.mode === "ultracode" && !count ? tr("Ultracode activo. Claude aún no ha confirmado subagentes.", "Ultracode enabled. No subagents confirmed by Claude.") :
        running && !board.requests ? tr("Preparando la tarea…", "Preparing the task…") :
            running ? tr("Esperando la respuesta del agente…", "Waiting for the agent…") :
                tr("No se registraron acciones de herramientas.", "No tool actions were recorded.");
    const problem = failureText(board, tr);
    const interrupted = !running && board.state !== "done";
    const reveal = board.files && !running ? el("button", { type: "button", id: "run-open", className: "run-open-changes", "aria-haspopup": "dialog" }, [
        file && el("span", { text: file }),
        el("strong", { text: file && !interrupted ? tr("Ver archivo", "View file") : tr("Ver cambios", "View changes") }),
        el("span", { text: "↗", "aria-hidden": "true" }),
    ]) : undefined;
    const facts = board.nodes.filter(n => n.kind === "agent" || n.kind === "workflow").map(n => el("p", {
        text: (n.kind === "workflow" ? tr("Flujo de Claude", "Claude workflow") : n.title ?? tr("Subagente", "Subagent")) + " · " + meta(n),
    }));
    if (board.advisor)
        facts.unshift(el("p", { text: tr("Advisor configurado", "Advisor configured") + " · " + modelTitle({ model: board.advisor, owner: "claude" }) }));
    if (board.model)
        facts.unshift(el("p", { text: owner[board.owner] + " · " + board.model }));
    if (board.partial)
        facts.unshift(el("p", { text: tr("La lista puede estar incompleta. Revisa la carpeta.", "This list may be incomplete. Check your folder.") }));
    if (!board.lastSignal)
        facts.push(el("p", { text: tr("Registro anterior. Puede que falten pasos o tiempos.", "Earlier record. Some actions or times may be missing.") }));
    if (board.recentFiles?.length)
        facts.push(el("p", { text: tr("Archivos con cambios", "Files changed") + " · " + board.recentFiles.join(" · ") }));
    const details = facts.length ? el("details", { className: "run-more" }, [el("summary", { id: "run-summary", text: tr("Datos de la tarea", "Task information") }), ...facts]) : undefined;
    if (details)
        details.open = wasOpen;
    reveal?.addEventListener("click", () => controls ? controls.open(file) : byId("proj-changes", HTMLButtonElement).click());
    const prepare = interrupted && controls ? el("button", { type: "button", id: "run-continue", title: tr("Prepara un borrador para revisar. Tú decides si enviarlo.", "Prepare a draft for review. You decide whether to send it."), text: tr("Preparar continuación", "Draft follow-up") }) : undefined;
    prepare?.addEventListener("click", () => { if (prepare.isConnected && nextId === id)
        controls?.prepare(); });
    const result = reveal || prepare ? el("div", { className: "run-outcome" }, [reveal, prepare]) : undefined;
    const underBranches = !interrupted && !!branches.length;
    const detail = el("div", { id: "run-detail", tabindex: "0", "aria-label": tr("Registro de la tarea", "Task history") }, [
        !branches.length && board.mode === "ultracode" && el("p", { text: note }),
        !!branches.length && list, underBranches && result,
        !rows.length && !board.mode && el("p", { text: note }),
        !!others.length && el("div", { className: "run-log-heading", text: tr("Últimas acciones", "Recent actions") }),
        !!others.length && regular,
        !!board.omitted && el("small", { text: tr("Registro limitado a 64 pasos.", "History limited to 64 steps.") }), details,
    ]);
    const expanded = () => {
        const auto = !timeline && window.innerHeight > 660 && !pending && !!branches.length;
        const active = chosen ?? auto;
        detail.hidden = !active;
        header.setAttribute("aria-expanded", String(active));
        panel.dataset.expanded = String(active);
        if (underBranches && result) {
            if (active)
                list.after(result);
            else
                detail.before(result);
        }
    };
    header.addEventListener("click", () => { chosen = !!detail.hidden; expanded(); });
    const prior = first ? 0 : panel.querySelector("#run-detail")?.scrollTop ?? 0;
    panel.dataset.status = board.state;
    panel.dataset.pending = String(pending);
    panel.dataset.parallel = String(branchesActive > 1);
    panel.dataset.fresh = String(first || previous?.lastSignal !== board.lastSignal);
    const top = el("div", { className: "run-top" }, [header, stop]);
    const region = panel.querySelector("#run-announcement") ?? el("span", { id: "run-announcement", className: "sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    if (!region.isConnected)
        panel.append(region);
    for (const node of Array.from(panel.children))
        if (node !== region)
            node.remove();
    panel.append(top);
    if (running && !pending && (!branches.length || offline) && (!timeline || offline))
        panel.append(steps);
    if (problem)
        panel.append(el("div", { className: "run-reason", text: problem }));
    if (!underBranches && result)
        panel.append(result);
    panel.append(detail);
    expanded();
    detail.scrollTop = prior;
    if (focused)
        (document.getElementById(focused) ?? header).focus({ preventScroll: true });
    const paint = () => {
        const now = Date.now();
        const view = activityNow(board, pending, offline, now, tr);
        if (panel.dataset.tone !== view.tone)
            panel.dataset.tone = view.tone;
        if (stateTitle.textContent !== view.label) {
            stateTitle.textContent = view.label;
            stateTitle.title = view.label;
            const phrase = name + ". " + view.label;
            if (region.textContent !== phrase)
                region.textContent = phrase;
        }
        const timer = digital(board.duration ?? now - board.at);
        if (clock.textContent !== timer)
            clock.textContent = timer;
        if (hint.textContent !== view.hint)
            hint.textContent = view.hint;
        const summary = offline ? tr("Último dato recibido", "Last update") + " · " + view.detail :
            !recent.length || view.tone === "quiet" ? view.recent : board.files ? board.recentFiles?.at(-1) ?? view.recent : "";
        status.hidden = !summary;
        if (status.textContent !== summary)
            status.textContent = summary;
    };
    paint();
    if (running)
        handle = window.setInterval(() => {
            if (!clock.isConnected) {
                clearInterval(handle);
                handle = undefined;
                return;
            }
            paint();
        }, 1000);
}
