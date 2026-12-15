import { el, icon } from "../dom.js";
import { tr } from "../project/pair-ui.js";
import { badge } from "./badge.js";
import { bands, countdown, gauge, sources, tools } from "./metrics.js";
const locale = () => tr("es-ES", "en-US");
const number = (n) => n.toLocaleString(locale(), { maximumFractionDigits: 2 });
const percent = (n) => number(n) + "%";
const money = (n) => n > 0 && n < .0001 ? "< $0.0001" : n.toLocaleString(locale(), { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 });
const time = (t, date = false) => new Date(t).toLocaleString(locale(), { hour: "2-digit", minute: "2-digit", ...(date ? { day: "numeric", month: "short" } : {}) });
export const label = (w) => w === "gateway" ? tr("API y locales", "API and local") : w === "codex" ? "Codex" : w === "agy" ? "Gemini" : w === "grok" ? "Grok" : w === "opencode" ? "OpenCode" : w === "muse" ? "Muse" : "Claude";
export const muted = (text) => el("p", { className: "qm-muted", text });
function mark(w) {
    return el("span", { className: "qm-mark", "aria-hidden": "true" }, [icon(w === "gateway" ? "usage" : w === "codex" ? "promptGlyph" : "rays")]);
}
function fill(value, pace) {
    const inner = el("span", { className: "qm-fill" });
    inner.style.setProperty("--level", String(Math.max(0, Math.min(value, 100))) + "%");
    const track = el("div", { className: "qm-track", "aria-hidden": "true" }, [inner]);
    if (pace !== undefined) {
        const line = el("span", { className: "qm-tick" });
        line.style.setProperty("--pace", String(pace) + "%");
        track.append(line);
    }
    return track;
}
const modelWeeks = ["fable", "opus", "sonnet"];
function meter(w, name, reading, used, now, report = false) {
    const title = name === "session" ? (w === "claude" ? tr("Sesión · 5 h", "Session · 5h") : tr("Sesión", "Session")) :
        name === "week" ? tr("Semana", "Weekly") : name.charAt(0).toUpperCase() + name.slice(1) + tr(" · 7 d", " · 7d");
    const mode = used ? tr("usado", "used") : tr("libre", "left");
    const measure = gauge(reading, used, now);
    const titleNode = el("span", { className: "qm-kind", text: title });
    const column = el("div", { className: "qm-level" }, [titleNode]);
    const lane = el("div", { className: "qm-lane", dataset: { band: name, state: measure.status } }, [column]);
    if (!("left" in measure)) {
        const why = measure.status === "expired" ? tr("Pendiente de renovar", "Awaiting an update") : report ? tr("Claude no lo indica", "Not reported by Claude") : tr("Sin dato", "No data");
        column.append(el("strong", { text: "—", "aria-hidden": "true" }));
        lane.append(el("div", { className: "qm-gap" }, [el("span", { text: why })]));
        return lane;
    }
    const { percent: p, left, pace, reset, status } = measure;
    const text = percent(p) + " " + mode;
    const paceText = pace === undefined ? "" : tr("Tiempo ", "Time ") + (used ? tr("transcurrido ", "elapsed ") : tr("restante ", "left ")) + percent(pace);
    const phrase = tr("Se renueva el ", "Resets on ");
    column.append(el("div", { className: "qm-value" }, [el("strong", { text: percent(p) }), el("span", { text: mode })]));
    const bar = el("div", { className: "qm-meter", role: "meter", "aria-label": label(w) + " · " + title,
        "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": p, "aria-valuetext": text + (paceText ? ", " + paceText : ""),
        title: paceText ? text + " · " + paceText : text }, [fill(p, pace)]);
    const eta = reset ? el("time", { className: "qm-eta", datetime: new Date(reset).toISOString(),
        title: phrase + time(reset, true), "aria-label": phrase + time(reset, true) }, [
        el("span", {}, [icon("refreshGlyph"), countdown(reset - now)]),
        el("small", { text: time(reset, new Date(reset).toDateString() !== new Date(now).toDateString()) }),
    ]) : el("span", { className: "qm-eta", text: "—",
        title: tr("Sin hora de renovación", "No reset time") });
    lane.append(bar, eta);
    if (left === 0)
        lane.dataset.empty = "true";
    if (status === "stale" && reading)
        lane.append(el("small", { className: "qm-age", text: tr("Última lectura · ", "Last reported · ") + time(reading.at, true) }));
    return lane;
}
function status(w, data, now) {
    const fresh = bands.map(b => gauge(data.limits[w][b], false, now)).filter(x => x.status === "fresh");
    if (fresh.some(x => "left" in x && x.left === 0))
        return tr("Límite alcanzado", "Limit reached");
    if (fresh.some(x => "left" in x && x.left <= 15))
        return tr("Queda poco", "Running low");
    if (fresh.length === 0 && data.accounts[w] === "ready")
        return tr("Sin lectura reciente", "No recent data");
    return badge(data.accounts[w]);
}
export function limitsChart(data, filter, used, now, example, open, pid, checkingClaude = false) {
    const list = el("div", { className: "qm-accounts" });
    for (const w of tools) {
        if (filter !== "all" && filter !== w)
            continue;
        const access = data.accounts[w];
        const values = data.limits[w];
        const visible = w === "claude" ? [...bands, ...modelWeeks.filter(k => values[k] !== undefined)] : bands;
        const recent = Math.max(...visible.map(k => values[k]?.at ?? 0));
        const present = visible.map(key => gauge(values[key], false, now)).some(x => "left" in x);
        const state = w === "claude" && checkingClaude ? tr("Actualizando…", "Refreshing…") : status(w, data, now);
        const spent = bands.some(b => { const v = gauge(values[b], false, now); return v.status === "fresh" && v.left === 0; });
        const control = el("a", { id: "qm-go-" + w, href: access === "disabled" ? "#/ajustes/agente" : "#/cuentas" + (pid ? "/" + pid : ""), className: "qm-link",
            text: (access === "disabled" ? tr("Ajustes", "Settings") : spent ? tr("Mi cuenta", "Account") :
                access === "ready" ? tr("Usar ", "Use ") + label(w) : tr("Conectar ", "Connect ") + label(w)) + " ↗" });
        if (access !== "disabled")
            control.addEventListener("click", () => open(w));
        const heading = el("header", { className: "qm-brand" }, [mark(w), el("h2", { text: label(w) }),
            el("span", { className: "qm-status", text: state }),
            recent > 0 && present && !example ? el("span", { className: "qm-read", text: (w === "codex" ? "ChatGPT" : "Claude Code") + " · " + time(recent, new Date(recent).toDateString() !== new Date(now).toDateString()) }) : null,
            !example && control]);
        const area = el("section", { className: "qm-card", dataset: { tool: w }, "aria-label": label(w) }, [heading]);
        if (access === "ready") {
            if (w === "claude" && checkingClaude) {
                area.append(el("p", { className: "qm-meta", role: "status", text: present ?
                        tr("Actualizando Claude… Se muestra la última lectura.", "Refreshing Claude… Showing the last reading.") :
                        tr("Consultando tu plan de Claude… Puede tardar unos segundos.", "Checking your Claude plan… This may take a few seconds.") }));
                if (!present) {
                    list.append(area);
                    continue;
                }
            }
            for (const b of visible)
                area.append(meter(w, b, values[b], used, now, values.report));
            if (w === "claude" && values.report && values.week && "left" in gauge(values.week, used, now))
                area.append(muted(tr("Semana incluye todos los modelos. ", "Weekly covers all models. ") +
                    tr("Llevas ", "You’ve used ") + percent(values.week.used) + tr(" usado · queda ", " · left ") + percent(Math.round((100 - values.week.used) * 100) / 100)));
            if (!present)
                area.append(el("p", { className: "qm-meta", text: w === "codex" ?
                        tr("Codex no ha comunicado tus porcentajes. Vuelve a actualizar en unos minutos.", "Codex did not report your percentages. Refresh in a few minutes.") :
                        tr("Enlaza la barra de estado de Claude Code para recibir su próxima lectura.", "Link the Claude Code status line to receive its next reading.") }));
        }
        else {
            area.append(muted(access === "disabled" ? tr("Los comandos web están desactivados.", "Web commands are disabled.") :
                tr("Conecta la cuenta para ver sus límites de sesión y semana.", "Connect your account to see its session and weekly limits.")));
        }
        list.append(area);
    }
    return list;
}
function breakdown(t, billing) {
    if (!t.reports && t.unmetered)
        return tr("El cliente no ha comunicado los tokens.", "The client did not report token counts.");
    if (!t.reports)
        return tr("Sin registros en este periodo", "No records for this period");
    if (billing) {
        if (!t.priced)
            return tr("Sin precio conocido", "No known price");
        return tr("Con precio en ", "Priced for ") + number(t.priced) + tr(" de ", " of ") + number(t.reports) + tr(" respuestas", " replies");
    }
    return tr("Entrada ", "Input ") + number(t.input) + tr(" · Salida ", " · Output ") + number(t.output) +
        (t.cached ? tr(" · En caché ", " · Cached ") + number(t.cached) : "");
}
export function activityChart(data, filter, billing) {
    const who = sources.filter(x => filter === "all" || filter === x);
    const title = billing ? tr("Coste de referencia", "Reference cost") : tr("Tokens en Freevibe", "Tokens in Freevibe");
    const period = data.days === 1 ? tr("Últimas 24 h", "Last 24 hours") : tr("Últimos ", "Last ") + data.days + tr(" días", " days");
    const rows = who.map(key => data.data[key]);
    const amount = (t) => billing ? t.usd : t.input + t.output;
    const reported = (t) => billing ? t.priced : t.reports;
    const total = rows.reduce((s, t) => s + amount(t), 0);
    const has = rows.some(t => reported(t) > 0);
    const partial = data.partial || rows.some(t => t.unmetered) || (billing && rows.some(t => t.priced < t.reports));
    const size = data.days === 1 ? 24 : data.days;
    const fmt = billing ? money : number;
    const slot = (t, i) => (billing ? t.cost[i] : t.tokens[i]) ?? 0;
    const sums = Array.from({ length: size }, (_, i) => rows.reduce((s, t) => s + slot(t, i), 0));
    const max = Math.max(...sums, 1e-8);
    const from = data.now - data.days * 86_400_000;
    const span = data.days === 1 ? 3_600_000 : 86_400_000;
    const short = (t) => data.days === 1 ? time(t) : new Date(t).toLocaleDateString(locale(), { day: "numeric", month: "short" });
    const main = el("section", { className: "qm-history", "aria-label": title });
    const header = el("div", { className: "qm-total" }, [
        el("h2", { text: title }), el("strong", { text: has ? fmt(total) : "—" }),
        el("span", { text: period + (partial ? tr(" · Datos parciales", " · Partial data") : "") }),
    ]);
    if (!has)
        header.append(muted(billing ? tr("No hay importes disponibles para esta selección.", "No prices available for this selection.") :
            tr("Cuando una respuesta indique sus tokens, aparecerán aquí.", "Replies that report tokens will show up here.")));
    main.append(header);
    if (has) {
        const plot = el("div", { className: "qm-plot", "aria-hidden": "true" });
        const table = el("tbody");
        sums.forEach((v, i) => {
            const start = from + span * i;
            const title = time(start, true) + " – " + time(start + span, true);
            const group = el("div", { className: "qm-stack", title: title + " · " + fmt(v) });
            for (const key of who) {
                const part = el("span", { dataset: { tool: key } });
                part.style.setProperty("--height", String(slot(data.data[key], i) * 100 / max) + "%");
                group.append(part);
            }
            plot.append(group);
            table.append(el("tr", {}, [el("th", { scope: "row", text: title }), el("td", { text: fmt(v) })]));
        });
        main.append(plot, el("div", { className: "qm-axis" }, [el("span", { text: short(from) }), el("span", { text: short(from + span * size / 2) }), el("span", { text: short(data.now) })]), el("details", { className: "qm-table", id: "qm-totals" }, [
            el("summary", { text: data.days === 1 ? tr("Detalle por hora", "Hourly breakdown") : tr("Detalle por día", "Daily breakdown") }),
            el("table", {}, [el("thead", {}, [el("tr", {}, [el("th", { scope: "col", text: tr("Intervalo local", "Local period") }), el("th", { scope: "col", text: title })])]), table]),
        ]));
    }
    for (const key of who) {
        const t = data.data[key];
        const value = amount(t);
        const head = el("div", { className: "qm-brand" }, [mark(key), el("h3", { text: label(key) }),
            el("strong", { className: "qm-price", text: reported(t) ? fmt(value) : "—" })]);
        const line = el("div", { className: "qm-cost-row", dataset: { tool: key } }, [head, muted(breakdown(t, billing))]);
        if (key === "agy" || key === "grok" || key === "muse" || key === "opencode") {
            const client = key === "agy" ? "Google Antigravity" : "Grok Build";
            const missing = t.unmetered ?? 0, n = missing + t.reports;
            if (n)
                line.append(el("small", { className: "qm-reviews", text: client + " · " +
                        (n === 1 ? tr("1 tarea desde Freevibe", "1 task via Freevibe") : number(n) + tr(" tareas desde Freevibe", " tasks via Freevibe")) +
                        (missing ? " · " + number(missing) + tr(" sin desglose", " without counts") : "") }));
        }
        if (t.guardian && t.guardian.reports) {
            const g = t.guardian;
            const part = billing ? (g.priced ? money(g.usd) : "—") : number(g.tokens) + " tokens";
            line.append(el("small", { className: "qm-reviews", text: tr("De Guardián y Comparar · ", "Guardian and Compare · ") + part }));
        }
        if (total && reported(t))
            line.append(fill(value * 100 / total));
        main.append(line);
    }
    main.append(muted(tr("Solo actividad observada desde Freevibe. Para ver la cuota de toda la cuenta, abre Límites. Las llamadas por API y a modelos locales se agrupan aparte.", "Activity observed in Freevibe only. For account-wide quotas, see Limits. API calls and local models are grouped separately.")));
    if (billing)
        main.append(muted(tr("Estimación en USD con el valor comunicado por Claude o las tarifas conocidas del modelo. Los planes, la caché y los descuentos pueden cambiar la factura. El guion indica que falta el precio.", "USD estimates use Claude’s reference value or known model rates. Subscriptions, caching and discounts can change your bill. A dash means no price is available.")));
    return main;
}
