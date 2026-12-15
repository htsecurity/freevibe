import { planePost } from "../api.js";
import { el } from "../dom.js";
import { isRecord } from "../project/wire-check.js";
import { tr } from "../project/pair-ui.js";
import { badge } from "./badge.js";
import { countdown } from "./metrics.js";
export const clientLabel = (who) => ({ agy: "Gemini", grok: "Grok", opencode: "OpenCode", muse: "Muse" })[who];
export const official = (who) => ({ agy: "Google Antigravity", grok: "Grok Build", opencode: "OpenCode", muse: "Muse Code" })[who];
export function clientSite(who, install = false) {
    if (who === "opencode")
        return install ? "https://opencode.ai/docs/cli/" : "https://opencode.ai/docs/cli/providers/";
    if (who === "muse")
        return install ? "https://dev.meta.ai/docs/muse-code" : "https://dev.meta.ai/docs/muse-code/subscriptions";
    return who === "agy"
        ? install ? "https://antigravity.google/docs/cli/getting-started/" : "https://antigravity.google/docs/cli/commands/usage/"
        : install ? "https://docs.grok.com/build/overview" : "https://grok.com/dashboard/usage";
}
export function report(v) {
    if (!isRecord(v) || typeof v.status !== "string" || !["ready", "signed-out", "missing", "disabled", "unknown", "api"].includes(v.status)
        || typeof v.at !== "number" || !Number.isSafeInteger(v.at) || !Array.isArray(v.limits) || v.limits.length > 96)
        return;
    if (!v.limits.every(q => isRecord(q) && typeof q.group === "string" && q.group.length <= 32 && typeof q.period === "string" &&
        ["five", "week", "day", "month", "other"].includes(q.period) && (q.reset === undefined || Number.isSafeInteger(q.reset)) &&
        (typeof q.left === "number" && q.left >= 0 && q.left <= 100 || typeof q.count === "number" && Number.isSafeInteger(q.count) && q.count >= 0)))
        return;
    return v;
}
const lang = () => tr("es-ES", "en-US");
const fmt = (n) => n.toLocaleString(lang(), { maximumFractionDigits: 2 });
const period = (q) => q.period === "five" ? "5 h" : q.period === "week" ? tr("Semana", "Weekly") :
    q.period === "month" ? tr("Mes", "Monthly") : q.period === "day" ? tr("Día", "Daily") : tr("Plan", "Plan");
function meter(q, who, used) {
    const now = Date.now();
    const expired = q.reset !== undefined && q.reset <= now;
    const remaining = q.left;
    const value = remaining === undefined ? undefined : used ? 100 - remaining : remaining;
    const main = q.group === clientLabel(who);
    const title = (main ? "" : q.group + " · ") + period(q);
    const text = expired ? tr("Actualiza", "Refresh") : value !== undefined ? fmt(value) + "%" : q.count !== undefined ? fmt(q.count) + " " + tr("libres", "left") : "—";
    const reset = q.reset && !expired ? el("time", { dateTime: new Date(q.reset).toISOString(),
        title: new Date(q.reset).toLocaleString(lang()), text: tr("En ", "In ") + countdown(q.reset - now) }) :
        el("span", { text: expired ? tr("Pendiente de renovar", "Awaiting reset") : tr("Sin fecha", "No reset time") });
    const bar = el("div", { className: "qm-client-line" }, [el("div", { className: "qm-client-reading" }, [
            el("span", { text: title }), el("strong", { text }), reset,
        ])]);
    if (!expired && value !== undefined)
        bar.append(el("progress", { max: 100, value, "aria-label": clientLabel(who) + " · " + title + " · " + tr(used ? "Usado" : "Restante", used ? "Used" : "Left"), "aria-valuetext": text }));
    return bar;
}
function stateHint(r) {
    if (!r)
        return tr("Consultando el cliente oficial…", "Checking the official client…");
    switch (r.status) {
        case "ready": return tr("El cliente no ha facilitado una cuota. Compruébala en el proveedor.", "The client did not report a quota. Check with the provider.");
        case "missing": return tr("Falta el cliente oficial en este ordenador.", "The official client is missing on this computer.");
        case "signed-out": return tr("Entra con tu cuenta en el navegador para ver los límites.", "Sign in through your browser to see limits.");
        case "disabled": return tr("Activa las herramientas locales en Ajustes.", "Enable local tools in Settings.");
        case "api": return tr("El acceso por API tiene otro consumo.", "API usage is billed separately.");
        default: return tr("El cliente no respondió. Vuelve a comprobarlo.", "Client did not respond. Check again.");
    }
}
export function connections(redraw, compact = false, pid) {
    const values = new Map();
    const checking = new Set();
    const agents = ["grok", "agy", "opencode", "muse"];
    const signing = new Set();
    const fetchOne = async (who, login = false) => {
        if (checking.has(who))
            return;
        if (login)
            signing.add(who);
        checking.add(who);
        if (login)
            redraw(who);
        try {
            const result = await planePost("/app/api/panel", login ? { action: "signin", who, confirm: true } : { action: "client", who, statusOnly: compact }, report);
            values.set(who, result.ok ? result.data : { status: "unknown", limits: [], at: Date.now() });
        }
        finally {
            checking.delete(who);
            signing.delete(who);
        }
        redraw(who);
        if (login && values.get(who)?.status === "ready" && !compact)
            void fetchOne(who);
    };
    function card(who, used, hidden) {
        const data = values.get(who);
        const signed = data?.status === "ready";
        const pending = signing.has(who);
        const name = clientLabel(who);
        const block = el("section", { className: "qm-client", id: "qm-client-" + who, dataset: { client: who, state: data?.status ?? "checking" } });
        block.append(el("header", {}, [el("div", {}, [el("strong", { text: name }), official(who) !== name ? el("span", { text: official(who) }) : null]),
            el("small", { text: pending ? tr("En el navegador…", "In browser…") : signed && (who === "opencode" || compact && who === "muse") ? tr("Instalado", "Installed") : badge(data?.status) })]));
        if (hidden) { /* No quotas or expiry details in public view. */ }
        else if (!compact && data?.limits.length) {
            const main = data.limits.filter(q => q.group === name);
            const primary = main.length ? main : data.limits.slice(0, 2);
            const extra = data.limits.filter(q => !primary.includes(q));
            for (const q of primary)
                block.append(meter(q, who, used));
            if (extra.length)
                block.append(el("details", { id: "client-more-" + who }, [
                    el("summary", { text: tr("Otros modelos del plan", "Other plan models") }), ...extra.map(q => meter(q, who, used)),
                ]));
        }
        else if (!compact || !signed)
            block.append(el("p", { text: pending ? tr("Termina el acceso en el navegador.", "Finish signing in through your browser.") : who === "muse" && data?.status === "signed-out" ? tr("Inicia sesión con muse login en el cliente oficial.", "Sign in with muse login in the official client.") :
                    who === "opencode" && signed ? tr("Elige la conexión en OpenCode con /connect. La cuota y el precio dependen del proveedor.", "Choose the connection with /connect in OpenCode. Quota and price depend on the provider.") : stateHint(data) }));
        const links = el("footer");
        if (data?.status === "signed-out" && who !== "opencode" && who !== "muse") {
            const b = el("button", { type: "button", text: tr("Iniciar sesión", "Sign in"), disabled: pending });
            b.addEventListener("click", () => void fetchOne(who, true));
            links.append(b);
        }
        const install = data?.status === "missing";
        if (signed && compact)
            links.append(el("a", { href: pid ? "#/p/" + pid : "#/", text: pid ? tr("Volver al proyecto", "Back to project") : tr("Abrir un proyecto", "Open a project") }));
        const txt = install ? tr("Descargar cliente", "Get official client") : who === "opencode" ? tr("Configurar proveedor", "Configure provider") : who === "grok" ? tr("Ver en Grok", "View on Grok") : tr("Cómo ver mi cuota", "Check my quota");
        if (data?.status === "disabled")
            links.append(el("a", { href: "#/ajustes/agente", text: tr("Ajustes", "Settings") }));
        else
            links.append(el("a", { href: clientSite(who, install), target: "_blank", rel: "noreferrer noopener", text: txt + " ↗" }));
        block.append(links);
        return block;
    }
    return {
        async check() { for (const who of agents)
            await fetchOne(who); },
        view(used = false, filter, hidden = false) {
            const grid = el("div", { className: "qm-clients", dataset: { compact: String(compact) } });
            for (const who of agents)
                if (!filter || filter === who)
                    grid.append(card(who, used, hidden));
            return grid;
        },
    };
}
