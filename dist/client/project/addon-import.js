import { el } from "../dom.js";
import { lang } from "../i18n.js";
import { isRecord } from "./wire-check.js";
const tr = (a, b) => lang() === "es" ? a : b;
function origin(v) {
    return isRecord(v) && typeof v.name === "string" && typeof v.source === "string" && typeof v.kind === "string" && typeof v.project === "boolean";
}
export function imported(v) {
    return isRecord(v) && typeof v.id === "string" && /^[a-f0-9]{32}$/u.test(v.id) && typeof v.state === "string" && (v.url === undefined || typeof v.url === "string") && origin(v);
}
export function result(v) {
    if (!isRecord(v) || !Array.isArray(v.details) || !v.details.every(item => isRecord(item) && typeof item.outcome === "string" && origin(item)))
        return;
    if (!["skills", "servers", "duplicates", "conflicts", "skipped", "auth", "setup"].every(k => typeof v[k] === "number" && Number.isInteger(v[k]) && Number(v[k]) >= 0))
        return;
    return v;
}
export function from(link) {
    const name = link.source === "codex" ? "Codex" : link.source === "shared" ? tr("Skills compartidas", "Shared skills") : link.source === "desktop" ? "Claude Desktop" : "Claude Code";
    return name + (link.project ? tr(" · Este proyecto", " · This project") : tr(" · Personal", " · Personal"));
}
export function importAction(run) {
    const b = el("button", { id: "addons-import", type: "button", className: "primary" }, [
        el("span", { "aria-hidden": "true", className: "addon-down", text: "↓" }),
        el("strong", { text: tr("Importar desde Claude y Codex", "Import from Claude and Codex") }),
    ]);
    b.addEventListener("click", run);
    return el("div", { className: "addon-quick" }, [b, el("small", { text: tr("Busca tus skills y servidores MCP. Nada se inicia ni se activa.", "Find your skills and MCP servers. Nothing starts or turns on.") })]);
}
export function summaryCard(s, go) {
    const n = s.skills + s.servers;
    const metric = (label, num) => el("div", {}, [el("strong", { text: String(num) }), el("small", { text: label })]);
    const details = el("details", { className: "addon-info" }, [el("summary", { text: tr("Ver procedencia y detalles", "See sources and details") })]);
    const outcomes = { added: tr("Añadido", "Added"), duplicate: tr("Ya estaba", "Already here"), conflict: tr("Mismo nombre · se conserva el anterior", "Same name · original kept"), auth: tr("Necesita acceso", "Sign-in needed"), setup: tr("Necesita configuración", "Setup needed"), limit: tr("Sin espacio", "Library full") };
    for (const item of s.details)
        details.append(el("section", {}, [
            el("div", {}, [el("strong", { text: item.name }), el("small", { text: (item.kind === "skill" ? "Skill" : "MCP") + " · " + from(item) })]),
            el("span", { text: outcomes[item.outcome] ?? "" })
        ]));
    if (s.skipped)
        details.append(el("p", { text: tr("Se omitieron entradas incompatibles, desactivadas, no legibles o con datos sensibles.", "Unsupported, disabled, unreadable or sensitive entries were skipped.") }));
    const select = (tab, label) => {
        const b = el("button", { type: "button", text: label });
        b.addEventListener("click", () => go(tab));
        return b;
    };
    const empty = !n && !s.duplicates && !s.conflicts;
    const status = el("article", { id: "addons-report", tabindex: -1 }, [
        el("strong", { role: "status", text: empty ? tr("Sin elementos compatibles", "No compatible items") : n ?
                tr("Añadidos a Freevibe · ", "Added to Freevibe · ") + n : tr("Tu biblioteca sigue igual", "Your library is unchanged") }),
        el("p", { text: tr("Los originales se conservan. Tú decides qué usar.", "Originals stay in place. You choose what to use.") }),
        el("div", { className: "addon-metrics" }, [
            metric("Skills", s.skills), metric("MCP", s.servers), metric(tr("Repetidos", "Duplicates"), s.duplicates),
            metric(tr("Conflictos", "Conflicts"), s.conflicts), metric(tr("Omitidos", "Skipped"), s.skipped)
        ]),
        ...(s.auth || s.setup ? [el("small", { text: tr("Necesitan acceso · ", "Sign-in needed · ") + s.auth + tr("    Ajustes pendientes · ", "    Setup needed · ") + s.setup })] : []),
        ...(s.details.length || s.skipped ? [details] : []),
        el("div", { className: "addon-row" }, [select("skills", tr("Ver skills", "View skills")), select("mcp", tr("Ver MCP", "View MCP"))])
    ]);
    return status;
}
