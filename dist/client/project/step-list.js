import { el, iconSpan } from "../dom.js";
import { lang } from "../i18n.js";
import { states } from "./work-model.js";
const tr = (es, en) => lang() === "es" ? es : en;
const labels = {
    read: ["book", ["Leyendo", "Reading"], ["Leyó", "Read"], ["Lectura", "Read"]],
    search: ["find", ["Buscando", "Searching"], ["Buscó", "Searched"], ["Búsqueda", "Search"]],
    write: ["new", ["Editando", "Editing"], ["Editó", "Edited"], ["Edición", "Edit"]],
    command: ["prompt", ["Ejecutando", "Running"], ["Ejecutó", "Ran"], ["Comando", "Command"]],
    check: ["verify", ["Comprobando", "Checking"], ["Comprobó", "Checked"], ["Comprobación", "Check"]],
    connect: ["connect", ["Consultando MCP", "Calling MCP"], ["Consultó MCP", "Called MCP"], ["Consulta MCP", "MCP call"]],
    agent: ["routes", ["Subagente en curso", "Subagent running"], ["Subagente finalizado", "Subagent finished"], ["Subagente", "Subagent"]],
    workflow: ["routes", ["Coordinando tareas", "Coordinating tasks"], ["Coordinó tareas", "Coordinated tasks"], ["Coordinación", "Coordination"]],
    advisor: ["providers", ["Pidiendo consejo", "Getting advice"], ["Consultó al asesor", "Asked Advisor"], ["Asesor", "Advisor"]],
    tool: ["toolAction", ["Usando una herramienta", "Using a tool"], ["Usó una herramienta", "Used a tool"], ["Herramienta", "Tool"]],
};
const pending = (n) => n.state === "running" && n.queued;
function line(n) {
    const [icon, running, done, other] = labels[n.kind];
    const state = pending(n) ? tr("Pendiente", "Pending") : tr(...states[n.state]);
    const verb = n.state === "running" && !n.queued ? running : n.state === "done" ? done : other;
    const title = n.title && n.kind !== "workflow" ? n.title : "";
    const label = !title && n.kind === "read" ? tr("un archivo", "a file") :
        !title && n.kind === "write" ? tr("un archivo", "a file") :
            !title && n.kind === "check" ? tr("el proyecto", "the project") :
                !title && n.kind === "command" ? tr("un comando", "a command") : "";
    const complete = n.state === "done";
    const hideStatus = complete || n.state === "running" && !n.queued;
    const ms = n.duration ?? (n.updated !== undefined && n.started !== undefined && n.updated > n.started ? n.updated - n.started : 0);
    const duration = complete && ms >= 1000 ? (ms / 1000).toLocaleString(lang(), { maximumFractionDigits: 1 }) + " s" : "";
    const status = el("small", { className: hideStatus ? "sr-only" : "trace-state", text: state });
    const name = title ? el(n.kind === "agent" ? "span" : "code", { className: "trace-target", text: title }) : null;
    const content = el("div", { className: "trace-line", dataset: { status: n.state, kind: n.kind } }, [
        el("span", { className: "trace-dot", "aria-hidden": "true" }, [iconSpan(icon)]),
        el("span", { className: "trace-phrase" }, [
            el("span", { text: tr(...verb) + (label && hideStatus ? " " + label : "") }), name, status,
        ]),
        duration ? el("span", { className: "trace-duration", text: duration }) : null,
        complete ? el("span", { className: "trace-complete", "aria-hidden": "true" }, [iconSpan("check")]) : null,
    ]);
    if (n.kind === "agent" && n.result)
        content.append(el("small", { className: "trace-result", text: n.result }));
    return content;
}
/** Managed tools keep their approval, output and diff controls. Use the same
 * verbs and icons as native events, without fabricating a second operation. */
export function managedActivity(name, state) {
    const kinds = {
        read_file: "read", list_files: "read", list_dir: "read", grep: "search", search_files: "search",
        write_file: "write", edit_file: "write", run_command: "command", mcp_call: "connect",
        web_search: "search", web_fetch: "search", ask_advisor: "advisor",
    };
    const kind = Object.hasOwn(kinds, name) ? kinds[name] : undefined;
    if (!kind)
        return;
    const [icon, active, done, incomplete] = labels[kind];
    const label = state === "running" ? active : state === "ok" ? done : incomplete;
    const verb = name === "write_file" && state === "ok" ? tr("Guardó", "Saved") :
        name === "write_file" && state === "running" ? tr("Guardando", "Saving") :
            name === "list_files" || name === "list_dir" ?
                state === "running" ? tr("Explorando", "Exploring") : state === "ok" ? tr("Exploró", "Explored") : tr("Exploración", "Explore") : tr(...label);
    return { icon, verb };
}
function groupText(nodes) {
    const n = nodes.length;
    const files = new Set(nodes.map(r => r.title));
    if (nodes.every(r => r.kind === "read" && r.state === "done" && r.title) && files.size === n)
        return tr("Leyó " + n + " archivos", "Read " + n + " files");
    if (nodes.every(r => r.kind === "write" && r.state === "done" && r.title) && files.size === n)
        return tr("Editó " + n + " archivos", "Edited " + n + " files");
    if (nodes.every(r => r.kind === "check" && r.state === "done"))
        return tr("Pasó " + n + " comprobaciones", n + " checks passed");
    const errors = nodes.filter(r => r.state === "error" || r.state === "denied").length;
    const active = nodes.filter(r => r.state === "running").length;
    const steps = tr(n + " pasos", n + " steps");
    return steps + (errors ? tr(" · " + errors + " con problemas", " · " + errors + " with issues") : "") +
        (active ? tr(" · " + active + " en curso", " · " + active + " running") : "");
}
/** Collapse only uneventful history. Pending decisions, failures and the
 * current action stay readable in the conversation without opening a panel. */
export function stepList(item) {
    const rows = item.nodes;
    const wrap = el("div", { className: "msg trace", role: "group", "aria-label": tr("Pasos de la tarea", "Task steps") });
    if (item.omitted)
        wrap.append(el("small", { className: "trace-omitted", text: tr("Hay " + item.omitted + " pasos anteriores fuera de este registro.", item.omitted + " earlier steps are outside this log.") }));
    let start = 0;
    while (start < rows.length) {
        const row = rows[start];
        if (!row) {
            start++;
            continue;
        }
        if (row.state !== "done" || row.kind === "agent" || row.kind === "advisor" || row.kind === "workflow") {
            wrap.append(line(row));
            start++;
            continue;
        }
        let end = start + 1;
        while (end < rows.length) {
            const next = rows[end];
            if (!next || next.state !== "done" || ["agent", "advisor", "workflow"].includes(next.kind))
                break;
            end++;
        }
        const run = rows.slice(start, end);
        if (run.length < 3) {
            wrap.append(...run.map(line));
        }
        else {
            const history = run;
            const disclosure = el("details", { className: "trace-fold", dataset: { from: String(row.id) } }, [
                el("summary", {}, [iconSpan("steps"), el("span", { text: groupText(history) }), iconSpan("chevron")]),
                el("div", { className: "trace-history" }, history.map(line)),
            ]);
            wrap.append(disclosure);
        }
        start = end;
    }
    return wrap;
}
