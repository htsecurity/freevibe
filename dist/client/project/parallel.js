import { planeGet, planePost } from "../api.js";
import { byId, el, iconSpan } from "../dom.js";
import { checks } from "../envelope.js";
import { lang, localized } from "../i18n.js";
import { knownProject, onProjects, renderProjects } from "./hub.js";
import { goToProject, openProject } from "./open.js";
import { tr } from "./pair-ui.js";
import { allCopies, copiesOf, copyOf, copyInfo, copyTitle, family, isCopy, projectStatus, registerCopies, recordDelivery, delivery, deliveryText } from "./parallel-data.js";
import { action, parallelForm } from "./parallel-form.js";
import { reviewCopy } from "./parallel-review.js";
import { submitCopy } from "./parallel-run.js";
import { glyph, shortModel, stateLamp } from "./thread-identity.js";
import { states } from "./work-model.js";
const root = (pid) => "/app/api/projects/" + pid;
const name = (copy) => copyTitle(copy.index, lang() === "es");
const problem = () => tr("No se pudo completar. Comprueba el estado antes de reintentar.", "Unable to complete. Check the current state before retrying.");
/** All work stays in normal project sessions. The local registry describes only their relationship. */
export function initParallel(deps) {
    const dialog = byId("parallel-dialog", HTMLDialogElement);
    const start = byId("parallel-new", HTMLButtonElement);
    const bar = byId("parallel-context", HTMLElement);
    let registryKey = "", description = "", version = 0, inFlight = false, screen = "", parent = "";
    function close() { if (dialog.open)
        dialog.close(); screen = ""; }
    function view(key, title, contents) {
        screen = key;
        const dismiss = action("", close, "fv-x");
        dismiss.setAttribute("aria-label", tr("Cerrar", "Close"));
        dismiss.append(iconSpan("close"));
        const heading = el("h2", { id: "parallel-title", tabindex: -1, text: title });
        dialog.replaceChildren(el("header", { className: "fv-dialog-head" }, [heading, dismiss]), contents);
        if (!dialog.open)
            dialog.showModal();
        dialog.scrollTop = 0;
        heading.focus({ preventScroll: true });
    }
    async function refresh() {
        const stamp = ++version;
        const result = await planeGet("/app/api/parallel", copiesOf);
        if (stamp !== version)
            return;
        if (result.ok) {
            registerCopies(result.data);
            renderProjects();
        }
        else
            registryKey = "";
        render();
    }
    function showError(text) {
        const status = dialog.querySelector("#parallel-status");
        if (!dialog.open || !status)
            return deps.warn(text);
        status.hidden = false;
        status.textContent = text;
        status.scrollIntoView({ block: "nearest" });
    }
    async function visit(copy) {
        const target = copy?.pid ?? parent;
        if (!target)
            return;
        if (knownProject(target)?.live !== "open") {
            if (copy) {
                const result = await planePost(root(target) + "/parallel/open", {}, copyOf);
                if (!result.ok)
                    return showError(result.message ? localized(result.message) : problem());
            }
            else {
                const result = await openProject({ pid: target, continueLast: true });
                if (result.kind === "waiting")
                    return close();
                if (result.kind !== "open")
                    return showError(result.text);
            }
        }
        close();
        if (!goToProject(target) && deps.current()?.pid !== target)
            deps.reload(target);
    }
    function review(copy) {
        parent = copy.parentPid;
        view("review", tr("Revisar cambios", "Review changes"), reviewCopy(copy, () => overview(copy.parentPid), () => void visit()));
    }
    function updateRows() {
        if (!dialog.open || screen !== "overview")
            return;
        for (const entry of dialog.querySelectorAll(".parallel-result")) {
            const pid = entry.dataset.pid ?? "";
            const copy = copyInfo(pid);
            if (!copy)
                continue;
            const p = knownProject(pid);
            const s = projectStatus(p);
            const report = delivery(pid, p);
            const checking = p?.checkingAccount && s === "quiet";
            const sending = checking || report?.state === "sending";
            const error = entry.querySelector(".fv-inline-error");
            const readout = entry.querySelector(".parallel-info");
            const stop = entry.querySelector(".parallel-stop");
            const open = entry.querySelector(".parallel-open");
            const reviewButton = entry.querySelector(".parallel-review");
            const removeButton = entry.querySelector(".parallel-remove");
            if (!error || !readout || !stop || !open || !reviewButton || !removeButton)
                continue;
            if (error.textContent !== (report?.message ?? ""))
                error.textContent = report?.message ?? "";
            error.hidden = !report?.message;
            const busy = !!(p?.running || p?.pendingPrompt);
            const state = checking ? tr("Comprobando cuenta…", "Checking account…") : s === "waiting" ? tr("Espera tu permiso", "Needs permission") : s === "quiet" ?
                (p?.live === "closed" ? tr("Cerrada", "Closed") : p?.live === "parked" ? tr("En pausa", "Paused") :
                    report ? deliveryText(report, lang() === "es") : tr("Sin actividad confirmada", "No confirmed activity")) :
                states[s][lang() === "es" ? 0 : 1];
            const info = p?.activity;
            const model = info ? shortModel(info) : report?.pick?.name ?? "";
            const changes = info?.files ? String(info.files) + tr(info.files === 1 ? " archivo cambiado" : " archivos cambiados", info.files === 1 ? " changed file" : " changed files") : "";
            const summary = [model, state, changes].filter(Boolean).join(" · ");
            if (readout.textContent !== summary) {
                readout.replaceChildren(stateLamp(sending ? "sending" : s, state), glyph(info?.owner ?? report?.pick.who), el("span", { text: summary }));
            }
            entry.dataset.state = s;
            stop.hidden = !busy;
            stop.disabled = !p?.currentSession || !info?.at;
            stop.dataset.session = p?.currentSession ?? "";
            stop.dataset.at = String(info?.at ?? "");
            open.textContent = s === "waiting" ? tr("Ver permiso", "View request") : tr("Abrir chat", "Open chat");
            reviewButton.disabled = busy || sending;
            removeButton.hidden = sending || p === undefined || p.live !== "closed";
        }
    }
    function overview(pid) {
        parent = pid;
        const summary = el("div", { className: "parallel-results" });
        let lastGroup = "";
        for (const copy of family(pid)) {
            if (lastGroup !== copy.group) {
                lastGroup = copy.group;
                const date = new Date(copy.createdAt).toLocaleString(lang() === "es" ? "es-ES" : "en-GB", { dateStyle: "short", timeStyle: "short" });
                summary.append(el("small", { className: "parallel-date", text: [date, copy.unknownInitialCount ? "" : tr("Al empezar, ", "At start, ") + copy.files + (copy.files === 1 ? tr(" archivo por copia", " file per copy") : tr(" archivos por copia", " files per copy")),
                        copy.skipped ? copy.skipped + tr(copy.skipped === 1 ? " omitido" : " omitidos", " skipped") : ""].filter(Boolean).join(" · ") }));
            }
            const stop = action(tr("Detener", "Stop"), () => {
                const project = knownProject(copy.pid);
                const sessionId = stop.dataset.session, at = Number(stop.dataset.at);
                if (!sessionId || !at || sessionId !== project?.currentSession || at !== project.activity?.at || stop.disabled || stop.hidden)
                    return;
                stop.disabled = true;
                void planePost(root(copy.pid) + "/abort", { sessionId, at }, checks.any).then(result => {
                    if (!result.ok)
                        showError(result.message ? localized(result.message) : problem());
                    updateRows();
                });
            }, "parallel-stop");
            const open = action("", () => void visit(copy), "parallel-open");
            const changes = action(tr("Revisar", "Review"), () => review(copy), "parallel-review");
            const remove = action(tr("Quitar copia", "Remove copy"), () => {
                const confirm = action(tr("Eliminar copia sin cambios", "Delete unchanged copy"), () => {
                    confirm.disabled = true;
                    void planePost(root(copy.pid) + "/parallel/remove", { confirm: true }, checks.any).then(async (r) => {
                        if (!r.ok) {
                            showError(r.message ? localized(r.message) : problem());
                            confirm.disabled = false;
                            return;
                        }
                        recordDelivery(copy.pid);
                        await refresh();
                        if (dialog.open && screen === "overview")
                            overview(pid);
                    });
                });
                row.append(el("div", { className: "fv-actions" }, [action(tr("Cancelar", "Cancel"), () => overview(pid)), confirm]));
                remove.disabled = true;
            }, "parallel-remove");
            const row = el("div", { className: "parallel-result", role: "group", "aria-label": name(copy), dataset: { pid: copy.pid } }, [
                el("strong", { text: name(copy) }), el("div", { className: "parallel-info", role: "status" }),
                el("p", { className: "fv-inline-error", hidden: true }),
                el("div", { className: "fv-actions" }, [stop, changes, open, remove]),
            ]);
            summary.append(row);
        }
        view("overview", tr("Trabajo en paralelo", "Parallel work"), el("div", {}, [
            el("p", { className: "fv-subtle", text: tr("Abre un chat para responder a un permiso o ver el resultado. Revisa antes de incorporar cambios al original.", "Open a chat for permissions or results. Review changes before applying them to the original.") }),
            el("p", { id: "parallel-status", role: "alert", className: "fv-inline-error", hidden: true }), summary,
            el("div", { className: "fv-actions" }, [action(tr("Ir al original", "Open original"), () => void visit()), action(tr("Cerrar", "Close"), close, "fv-primary")]),
        ]));
        updateRows();
    }
    function setup() {
        const project = deps.current();
        if (!project || inFlight || isCopy(project.pid, project.name))
            return;
        if (project.busy || project.sandbox)
            return deps.warn(project.sandbox ? tr("Solo puedes crear copias desde el proyecto original fuera del entorno aislado.", "Copies require the original project outside its sandbox.") : tr("Espera a que acabe la tarea antes de crear copias.", "Wait for the current task before making copies."));
        const pid = project.pid;
        parent = pid;
        const same = () => deps.current()?.pid === pid && deps.current()?.session === project.session;
        async function send(jobs) {
            if (inFlight || !same() || deps.current()?.busy)
                return problem();
            inFlight = true;
            start.disabled = true;
            if (jobs.length === 3)
                deps.pause(pid, () => overview(pid));
            try {
                const created = await planePost(root(pid) + "/parallel", { count: jobs.length, confirm: true }, copiesOf);
                if (!created.ok) {
                    if (jobs.length === 3) {
                        const message = created.message ? localized(created.message) : problem();
                        if (dialog.open && screen === "setup" && parent === pid) {
                            close();
                            deps.reload(pid);
                            deps.warn(message);
                        }
                        return;
                    }
                    return created.message ? localized(created.message) : problem();
                }
                const copies = created.data.sort((a, b) => a.index - b.index);
                if (copies.length !== jobs.length || copies.some((c, i) => c.parentPid !== pid || c.index !== i + 1 || c.group !== copies[0]?.group))
                    return problem();
                // Keep earlier groups visible while the next project list is arriving.
                version++;
                registerCopies([...copies, ...allCopies().filter(old => !copies.some(c => c.pid === old.pid))]);
                // Render each lane as it starts. A slow login must never hide an already
                // pending permission or prevent stopping one of the other lanes.
                const lanes = copies.map((copy, index) => ({ copy, job: jobs[index] }));
                for (const { copy, job } of lanes)
                    if (job)
                        recordDelivery(copy.pid, { state: "sending", pick: job.pick });
                renderProjects();
                render();
                if (dialog.open && screen === "setup" && parent === pid)
                    overview(pid);
                await Promise.allSettled(lanes.map(async ({ copy, job }) => {
                    if (!job)
                        return;
                    const report = await submitCopy(copy, job).catch(() => ({ state: "unknown", pick: job.pick, message: problem() }));
                    recordDelivery(copy.pid, report);
                    renderProjects();
                    updateRows();
                }));
                void refresh();
                return;
            }
            finally {
                inFlight = false;
                start.disabled = false;
            }
        }
        view("setup", tr("Trabajar en paralelo", "Work in parallel"), parallelForm(pid, project.draft, send, close));
        dialog.querySelector("textarea")?.focus({ preventScroll: true });
    }
    function render() {
        const current = deps.current();
        const isChild = !!current && isCopy(current.pid, current.name);
        const origin = current ? copyInfo(current.pid) : undefined;
        const related = current ? family(origin?.parentPid ?? current.pid) : [];
        start.hidden = !current || isChild;
        const key = [current?.pid, origin?.parentPid, related.map(c => c.pid).join(","), lang()].join("/");
        if (key !== description) {
            description = key;
            bar.hidden = !current || !related.length;
            bar.replaceChildren();
            if (current && related.length) {
                const id = origin?.parentPid ?? current.pid;
                const title = origin ? name(origin) + tr(" · Original protegido", " · Original protected") : tr("Trabajo en paralelo", "Parallel work");
                const show = action(tr("Ver copias", "View copies") + " (" + related.length + ")", () => overview(id));
                show.id = "parallel-results";
                bar.append(iconSpan("parallel"), el("span", { text: title }), show);
                if (origin) {
                    bar.append(action(tr("Revisar", "Review"), () => review(origin), "parallel-review"), action(tr("Ir al original", "Open original"), () => { parent = id; void visit(); }));
                }
            }
        }
        updateRows();
    }
    function projects(list) {
        const key = list.map(p => p.pid).sort().join("/");
        if (key !== registryKey) {
            registryKey = key;
            void refresh();
        }
        const active = deps.current();
        if (active && list.find(p => p.pid === active.pid)?.live === "parked" && (family(active.pid).length || parent === active.pid && inFlight))
            deps.pause(active.pid, () => overview(active.pid));
        render();
    }
    onProjects(projects);
    start.addEventListener("click", setup);
    // A saved copy opens only on an explicit visit. Listing a family never starts a client.
    byId("projects", HTMLElement).addEventListener("click", event => {
        if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
            return;
        const link = event.target instanceof Element ? event.target.closest(".parallel-row") : null;
        const copy = copyInfo(link?.dataset.pid ?? "");
        if (!copy || knownProject(copy.pid)?.live === "open")
            return;
        event.preventDefault();
        parent = copy.parentPid;
        void visit(copy);
    });
    dialog.addEventListener("close", () => { screen = ""; });
    return { render, close, overview, hasCopies: (pid) => family(pid).length > 0 };
}
