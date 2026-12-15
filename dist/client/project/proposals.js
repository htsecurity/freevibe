import { onSessionLost, planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { lang, localized, onLangChange, t } from "../i18n.js";
import { advice, boundaryNote } from "../guardian/protocol.js";
import { sampleEdits } from "./vote.js";
import { checkPatch } from "../guardian/patch.js";
import { isRecord } from "./wire-check.js";
import { agentName } from "./pair-demo.js";
import { action, oneOffPlan, tr } from "./pair-ui.js";
import { revealText } from "./reveal.js";
import { rowsOf } from "./review-book.js";
import { batchOf, catalogOf, patchOf, preparedOf } from "./proposal-wire.js";
const tasks = new Map();
const dialog = () => byId("proposals", HTMLDialogElement);
const content = () => byId("proposals-content", HTMLElement);
const paragraph = (text) => el("p", { className: "guard-note", text });
const actions = (...buttons) => el("div", { className: "guard-actions" }, buttons);
const url = (job) => "/app/api/projects/" + job.pid + "/proposals";
const running = (job) => !!job.batch?.lanes.some(l => l.phase === "working");
const valid = (job) => job.demo || tasks.get(job.pid) === job;
let active;
let teamChanged = () => { };
let draft;
export function badges() {
    return Array.from(tasks.values()).filter(job => job.batch || job.prepared || job.error).map(job => ({
        pid: job.pid, name: job.name, task: job.task, running: running(job), fresh: !!job.batch && !job.read && !running(job),
        issue: !!job.error || !!job.batch?.lanes.some(l => l.phase === "invalid" || l.phase === "failed"),
    }));
}
export function proposalDraft(pid) {
    const match = draft?.pid === pid ? draft.text : undefined;
    draft = undefined;
    return match;
}
function closeRemote(job) {
    window.clearTimeout(job.poll);
    if (job.ticket && !job.demo)
        void planePost(url(job), { action: "cancel", ticket: job.ticket }, data => isRecord(data) ? true : undefined, true);
}
function reset(job) {
    closeRemote(job);
    tasks.delete(job.pid);
    dialog().close();
    teamChanged();
}
function problem(job, result) {
    job.error = result.message ? localized(result.message) : tr("No se pudo completar. Comprueba la conexión e inténtalo de nuevo.", "Couldn’t finish. Check the connection and try again.");
}
async function list(job) {
    job.busy = true;
    job.error = undefined;
    draw(job);
    const result = await planePost(url(job), { action: "files" }, catalogOf);
    if (!valid(job))
        return;
    job.busy = false;
    if (!result.ok)
        problem(job, result);
    else {
        job.catalog = result.data;
        if (!result.data.files.includes(job.path))
            job.path = result.data.files.length === 1 ? result.data.files[0] ?? "" : "";
    }
    draw(job);
}
async function prepare(job) {
    if (job.busy || !job.path || !job.task.trim())
        return;
    job.error = undefined;
    job.busy = true;
    draw(job);
    const result = await planePost(url(job), { action: "prepare", path: job.path, task: job.task, lang: lang() }, preparedOf);
    job.busy = false;
    if (!valid(job)) {
        if (result.ok)
            closeRemote({ ...job, ticket: result.data.ticket });
        return;
    }
    if (result.ok) {
        job.prepared = result.data;
        job.ticket = result.data.ticket;
    }
    else
        problem(job, result);
    draw(job, true);
}
async function advance(job, initial = false, planOnly = true) {
    if (!valid(job) || !job.ticket || (initial && (!job.prepared || job.busy)))
        return;
    window.clearTimeout(job.poll);
    if (initial) {
        job.busy = true;
        job.error = undefined;
        draw(job);
    }
    const ticket = job.ticket;
    const result = await planePost(url(job), { action: initial ? "run" : "poll", ticket, confirm: initial ? true : undefined, planOnly: initial ? planOnly : undefined }, batchOf);
    if (!valid(job) || job.ticket !== ticket)
        return;
    if (initial)
        job.busy = false;
    if (!result.ok || result.data.ticket !== ticket) {
        // A disconnected response is ambiguous. Never retry a charge, even on a network failure.
        job.prepared = undefined;
        problem(job, !result.ok ? result : {});
        draw(job);
        return;
    }
    job.prepared = undefined;
    const changed = job.error || JSON.stringify(job.batch) !== JSON.stringify(result.data);
    job.error = undefined;
    job.batch = result.data;
    if (changed)
        draw(job, initial);
    if (running(job))
        job.poll = window.setTimeout(() => void advance(job), 1450);
}
async function choose(job, who, mode) {
    if (job.demo || job.busy || !job.ticket)
        return;
    job.busy = true;
    job.picked = who;
    job.blind = false;
    job.error = undefined;
    draw(job);
    const result = await planePost(url(job), { action: "take", ticket: job.ticket, who }, patchOf);
    if (!valid(job))
        return;
    job.busy = false;
    if (!result.ok) {
        problem(job, result);
        draw(job);
        return;
    }
    if (mode === "download") {
        const address = URL.createObjectURL(new Blob([result.data], { type: "text/plain;charset=utf-8" }));
        el("a", { download: "freevibe-" + who + ".diff", href: address }).click();
        window.setTimeout(() => URL.revokeObjectURL(address), 30_000);
        draw(job);
    }
    else {
        draft = { pid: job.pid, text: tr("Revisa este parche antes de aplicarlo. Confirma la versión y comprueba el resultado. Objetivo", "Review this patch before applying. Verify the input version and check the result. Goal") +
                " · " + job.task.trim() + "\n\n" + result.data };
        dialog().close();
        window.location.hash = "#/p/" + job.pid;
    }
}
function chooseFile(job) {
    const files = job.catalog;
    const elements = [
        el("h3", { text: tr("Una tarea, dos soluciones", "One task, two solutions") }),
        el("p", { text: tr("Codex y Claude Code reciben la misma versión. Cada uno propone un cambio por separado y Guardián busca posibles fallos en ambos. Tú eliges qué conservar.", "Codex and Claude Code get the same version. Each proposes an independent change and Guardian checks both for possible mistakes. You choose what to keep.") }),
    ];
    if (!files) {
        if (!job.busy)
            elements.push(action(t("retry"), () => void list(job)));
        return elements;
    }
    if (files.reviewers.length < 2 || !files.files.length) {
        const message = files.reviewers.length < 2 ? tr("Necesitas Codex y Claude Code en la terminal, con sesión iniciada y el acceso desde Freevibe habilitado.", "You need both Codex and Claude Code signed in on the command line and enabled in Freevibe.") :
            tr("No hay archivos de código aptos en esta carpeta.", "There are no eligible source files in this folder.");
        elements.push(el("p", { className: "guard-stale", text: message }));
    }
    else {
        const picker = el("select", { id: "proposal-file", className: "text-input" });
        const search = el("input", { type: "search", className: "text-input", id: "proposal-search", placeholder: tr("Filtrar archivos…", "Filter files…"), "aria-label": tr("Filtrar archivos", "Filter files") });
        const task = el("textarea", { id: "proposal-task", maxlength: 360, rows: 3, className: "text-input", autocomplete: "off",
            placeholder: tr("Por ejemplo, aplica envío gratis desde 50 € y conserva el resto de tarifas.", "For example, offer free shipping from €50. Keep the other rates unchanged.") });
        task.value = job.task;
        const next = action(tr("Ver qué se enviará", "Preview what will be sent"), () => void prepare(job), true);
        next.id = "proposal-prepare";
        const sync = () => { next.disabled = job.busy || !job.path || !job.task.trim(); };
        const filter = () => {
            const list = files.files.filter(file => file.toLowerCase().includes(search.value.trim().toLowerCase()));
            picker.replaceChildren(el("option", { value: "", text: list.length ? tr("Elige un archivo", "Select a file") + " · " + list.length : tr("Sin resultados", "No results") }), ...list.map(file => el("option", { value: file, text: file })));
            if (!list.includes(job.path))
                job.path = "";
            picker.value = job.path;
            sync();
        };
        search.addEventListener("input", filter);
        picker.addEventListener("change", () => { job.path = picker.value; sync(); });
        task.addEventListener("input", () => { job.task = task.value; sync(); });
        filter();
        elements.push(el("label", { for: picker.id, text: tr("Archivo que quieres mejorar", "File to improve") }));
        if (files.files.length > 8)
            elements.push(search);
        elements.push(picker, el("label", { for: task.id, text: tr("¿Qué quieres cambiar?", "What should change?") }), task, next);
    }
    elements.push(paragraph(tr("Un archivo de hasta 8.000 caracteres y 200 líneas. Se omiten archivos sensibles y líneas de más de 360 caracteres. No se toca el original.", "One file up to 8,000 characters and 200 lines. Sensitive files and lines longer than 360 characters are excluded. Your original stays intact.")));
    if (files.partial)
        elements.push(paragraph(tr("Algunos archivos no se han podido leer.", "Some files could not be read.")));
    elements.push(actions(action(tr("Ver ejemplo local", "Try local example"), () => openSample()), action(tr("Actualizar archivos", "Refresh files"), () => void list(job))));
    return elements;
}
function preview(job, prepared) {
    const blind = el("input", { id: "proposal-blind", type: "checkbox", checked: job.blind });
    blind.addEventListener("change", () => { job.blind = blind.checked; });
    const plan = oneOffPlan("proposal-plan");
    const authorize = action(tr("Autorizar 2 consultas", "Authorize 2 requests"), () => void advance(job, true, plan.box.checked), true);
    authorize.id = "proposal-approve";
    authorize.setAttribute("aria-describedby", "proposal-warning");
    return [
        el("h3", { text: job.path }),
        el("p", { id: "proposal-warning", className: "guard-stale", text: tr("Se enviará el texto de abajo, con el archivo completo, a Codex y Claude Code. Una consulta por cuenta. Puede consumir cuota o generar cargos. Revisa si hay datos privados.", "The text below, including the full file, goes to Codex and Claude Code. One request per account. Usage or fees may apply. Check for private data.") }),
        el("pre", { className: "guard-patch", tabindex: "0", text: prepared.packet }),
        paragraph(tr("La autorización caduca a los dos minutos. Las respuestas se preparan en carpetas temporales separadas, sin permisos de edición.", "This approval expires in two minutes. Answers are generated in separate temporary folders without editing permissions.")),
        plan.view,
        el("label", { className: "guard-freeze" }, [blind, tr("Comparar a ciegas. Ocultar los nombres hasta que elija.", "Compare blind. Hide names until I choose.")]),
        actions(authorize, action(tr("Editar tarea", "Edit task"), () => {
            closeRemote(job);
            job.ticket = undefined;
            job.prepared = undefined;
            draw(job, true);
        })),
    ];
}
function laneCard(job, lane, index) {
    const hide = job.blind || job.demo;
    const name = hide ? tr("Opción ", "Option ") + (index === 0 ? "A" : "B") : agentName(lane.who);
    const card = el("section", { className: "solution", dataset: { state: lane.phase, selected: String(job.picked === lane.who), color: (hide ? index === 0 : lane.who === "codex") ? "violet" : "gold" }, "aria-label": name }, [
        el("h3", { text: name + (job.picked === lane.who ? tr(" · elegida", " · selected") : "") }),
    ]);
    if (!lane.report || !lane.text || !lane.summary) {
        card.append(paragraph(lane.phase === "working" ? tr("Preparando propuesta…", "Preparing proposal…") : lane.phase === "invalid" ?
            tr("La respuesta no contiene un cambio que se pueda reconstruir con seguridad.", "The reply did not contain an unambiguous change.") :
            tr("Sin respuesta. Comprueba la sesión de la herramienta.", "No response. Check the tool’s sign-in.")));
        return card;
    }
    const report = lane.report;
    const change = report.changes[0];
    const count = report.findings.length;
    card.append(el("p", { text: revealText(lane.summary) }), el("div", { className: "solution-tally" }, [
        el("strong", { text: count ? tr("Avisos", "Alerts") + " · " + count : tr("Sin avisos locales", "No local alerts") }),
        change && el("code", { text: "+" + change.added + " −" + change.removed }),
    ]));
    const edits = el("div", { className: "guard-patch guard-diff", tabindex: "0", "aria-label": tr("Cambios de ", "Changes by ") + name });
    for (const row of rowsOf(lane.text, 1))
        edits.append(el("span", { dataset: { diff: row.anchor?.side ?? "file" }, text: row.text }));
    card.append(edits);
    if (report.partial)
        card.append(paragraph(t("guardDiffShort")));
    for (const f of report.findings)
        card.append(el("div", { className: "guard-issue", dataset: { severity: f.severity } }, [
            el("code", { text: revealText(f.path) + (f.line ? ":" + f.line : "") }),
            f.proof && el("strong", { className: "guard-proof", text: boundaryNote(f.proof, lang()) }),
            el("p", { text: advice[f.rule][lang()] }),
        ]));
    if (job.demo) {
        const select = action(tr("Elegir ", "Choose ") + name, () => { job.picked = lane.who; draw(job); });
        select.setAttribute("aria-pressed", String(job.picked === lane.who));
        card.append(select);
    }
    else {
        const take = action(tr("Pasar al borrador", "Add to draft"), () => void choose(job, lane.who, "draft"), true);
        const save = action(tr("Descargar .diff", "Download .diff"), () => void choose(job, lane.who, "download"));
        save.dataset.focus = "save-" + lane.who;
        take.dataset.focus = "add-" + lane.who;
        card.append(actions(take, save));
    }
    return card;
}
function output(job, batch) {
    const group = el("div", { className: "solutions" });
    const lanes = job.flip ? [...batch.lanes].reverse() : batch.lanes;
    lanes.forEach((lane, i) => group.append(laneCard(job, lane, i)));
    const parts = [
        el("div", { className: "solution-task" }, [
            el("strong", { text: revealText(job.task) }),
            el("code", { text: job.path }),
        ]), group,
    ];
    if (job.demo) {
        if (job.picked)
            parts.push(el("p", { role: "status", className: "guard-overview", text: job.picked === "claude" ?
                    tr("Con la opción B, un pedido de 50 € sigue teniendo envío gratis. Compruébalo también por debajo y por encima.", "With option B, a €50 order still ships for free. Check just below and above too.") :
                    tr("Con la opción A, justo a 50 € se cobran 4,99 €. Mira la diferencia entre > y >=.", "With option A, an order of exactly €50 costs €4.99 to ship. Look at > versus >=.") }));
        parts.push(paragraph(tr("Ejemplo local con dos propuestas preparadas. Sin consultas ni cambios en tus archivos.", "Local example with two prewritten proposals. No requests and no changes to your files.")));
        parts.push(action(tr("Volver", "Back"), () => { dialog().close(); }));
        return parts;
    }
    const blind = action(job.blind ? tr("Mostrar nombres", "Show names") : tr("Ocultar nombres", "Hide names"), () => {
        job.blind = !job.blind;
        draw(job);
    });
    blind.dataset.focus = "blind";
    const controls = actions(blind);
    if (running(job))
        controls.append(action(tr("Seguir en segundo plano", "Continue in background"), () => dialog().close()));
    if (job.error)
        controls.append(action(tr("Consultar estado", "Check status"), () => void advance(job)));
    controls.append(action(running(job) ? tr("Detener comparación", "Stop comparison") : tr("Descartar resultados", "Discard results"), () => reset(job)));
    parts.splice(1, 0, controls);
    parts.push(paragraph(tr("No se han ejecutado las pruebas. Verifica el cambio antes de aplicarlo. Los resultados caducan a los 10 minutos.", "Tests have not been run. Verify before applying. Results expire in 10 minutes.")));
    return parts;
}
function draw(job, top = false) {
    const opened = dialog().open && active === job;
    if (opened && job.batch && !running(job))
        job.read = true;
    teamChanged();
    if (!opened)
        return;
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.focus : undefined;
    const scrolls = Array.from(content().querySelectorAll(".guard-patch"), e => e.scrollTop);
    const parts = [paragraph(job.name)];
    if (job.error)
        parts.push(el("p", { className: "guard-stale", role: "alert", text: job.error }));
    if (job.batch)
        parts.push(...output(job, job.batch));
    else if (job.prepared)
        parts.push(...preview(job, job.prepared));
    else if (job.ticket)
        parts.push(actions(action(tr("Consultar estado", "Check status"), () => void advance(job)), action(tr("Cerrar tarea", "Close task"), () => reset(job))));
    else
        parts.push(...chooseFile(job));
    if (job.busy)
        parts.unshift(el("p", { role: "status", text: t("guardBusy") }));
    dialog().dataset.results = String(!!job.batch);
    byId("proposals-title", HTMLElement).textContent = job.demo ? tr("Comparación de ejemplo", "Sample comparison") : tr("Comparar soluciones", "Compare solutions");
    content().replaceChildren(...parts);
    if (job.busy)
        for (const node of content().querySelectorAll("button,input,select,textarea"))
            node.disabled = true;
    if (top) {
        dialog().scrollTop = 0;
        byId("proposals-title", HTMLElement).focus();
    }
    else {
        content().querySelectorAll(".guard-patch").forEach((el, i) => { el.scrollTop = scrolls[i] ?? 0; });
        if (focus)
            Array.from(content().querySelectorAll("[data-focus]")).find(el => el.dataset.focus === focus)?.focus({ preventScroll: true });
    }
}
export function openSample() {
    const { path, a, b } = sampleEdits(lang());
    const sample = (who) => {
        const example = who === "claude" ? b : a;
        const local = checkPatch(example.raw);
        return { who, phase: "ready", summary: who === "claude" ? tr("Da un nombre a la tarifa.", "Name the delivery fee.") : tr("Modifica la condición del envío.", "Adjust the shipping condition."),
            text: example.numbered,
            report: { revision: 1, watched: 1, skipped: 0, total: 1, findings: local.issues, partial: local.partial, changes: [{ path, kind: "edit", added: example.added.length, removed: 1 }] } };
    };
    active = { pid: "", demo: true, blind: true, flip: false, name: tr("Ejemplo sin conexión", "Offline example"), task: tr("Simplifica el código sin cambiar el envío gratis desde 50 €.", "Simplify the code. Keep free shipping from €50."), path,
        batch: { ticket: "", lanes: [sample("codex"), sample("claude")] } };
    if (!dialog().open)
        dialog().showModal();
    draw(active, true);
}
export function compareSolutions(pid, name) {
    const job = tasks.get(pid) ?? { pid, name, task: "", path: "", blind: false, flip: Math.random() < 0.5 };
    tasks.set(pid, job);
    active = job;
    if (!dialog().open)
        dialog().showModal();
    draw(job, true);
    if (!job.catalog && !job.busy && !job.ticket)
        void list(job);
}
export function initProposals(refresh) {
    teamChanged = refresh;
    byId("proposals-close", HTMLElement).addEventListener("click", () => dialog().close());
    dialog().addEventListener("close", () => {
        if (dialog().open)
            return;
        if (active && !active.demo && !active.ticket && !active.task.trim() && !active.busy)
            tasks.delete(active.pid);
        active = undefined;
        content().replaceChildren();
        teamChanged();
    });
    const clear = (release) => {
        if (dialog().open)
            dialog().close();
        for (const job of tasks.values()) {
            if (release)
                closeRemote(job);
            else
                window.clearTimeout(job.poll);
        }
        active = undefined;
        tasks.clear();
        draft = undefined;
        content().replaceChildren();
    };
    window.addEventListener("pagehide", () => clear(true));
    onSessionLost(() => clear(false));
    onLangChange(() => { if (active?.demo)
        openSample();
    else if (active)
        draw(active); });
}
