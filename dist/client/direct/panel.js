import { usageHidden, setUsageHidden } from "./privacy.js";
import { hasAppSession, onSessionLost, planePost } from "../api.js";
import { byId, el, icon } from "../dom.js";
import { tr } from "../project/pair-ui.js";
import { isRecord } from "../project/wire-check.js";
import { copy, link } from "./cards.js";
import { activityChart, label, limitsChart, muted } from "./charts.js";
import { exampleHistory, historyOf, pair, panelOf, rememberPanel, sample, sources, tools } from "./metrics.js";
import { badge } from "./badge.js";
import { connections, clientLabel } from "./clients.js";
const endpoint = "/app/api/panel";
function press(id, txt, change, action) {
    const button = el("button", { type: "button", className: "qm-btn", id }, [action && icon(action), txt]);
    button.addEventListener("click", change);
    return button;
}
function group(name, title, options, current, choose) {
    return el("div", { className: "qm-group", role: "group", "aria-label": title, dataset: { group: name } }, options.map(([key, txt]) => {
        const button = press("qm-" + name + "-" + key, txt, () => choose(key));
        button.setAttribute("aria-pressed", String(key === current));
        return button;
    }));
}
export function mountPanel(root, live, open, portable = false, pid) {
    let mode = "limits";
    let filter = "all";
    const clients = connections(() => { if (!example && !left)
        draw(); }, false, pid);
    let privateView = usageHidden();
    let days = 7;
    let used = false;
    let example = !live;
    let current;
    let history;
    let error = false;
    let pending = false;
    let checkingClaude = false;
    let version = 0;
    let left = false;
    let bridge;
    let requesting = false;
    let last = 0;
    let exampleAt = Date.now();
    let tick;
    function pick(next) {
        const wasLimits = mode === "limits";
        mode = next;
        if (next === "limits" && (filter === "gateway" || example && (filter === "grok" || filter === "agy" || filter === "opencode" || filter === "muse")))
            filter = "all";
        if (wasLimits !== (next === "limits"))
            void refresh();
        else
            draw();
    }
    async function refresh() {
        const token = ++version;
        last = Date.now();
        error = false;
        pending = false;
        checkingClaude = false;
        if (!live || example || left) {
            draw();
            return;
        }
        pending = true;
        draw();
        if (mode === "limits") {
            void clients.check();
            const result = await planePost(endpoint, { action: "limits" }, panelOf);
            if (left || token !== version)
                return;
            if (result.ok) {
                const previous = current?.limits.claude;
                current = result.data;
                if (current.accounts.claude === "ready") {
                    const base = current;
                    if (previous?.report && (previous.week?.at ?? previous.session?.at ?? 0) > (base.limits.claude.week?.at ?? base.limits.claude.session?.at ?? 0)) {
                        current = { ...base, limits: { ...base.limits, claude: previous } };
                    }
                    checkingClaude = true;
                    draw();
                    const report = await planePost(endpoint, { action: "claude-report" }, v => pair(v) ? v : undefined);
                    if (left || token !== version)
                        return;
                    checkingClaude = false;
                    if (report.ok && Object.keys(report.data).length)
                        current = { ...base, limits: { ...base.limits, claude: report.data } };
                    else if (!report.ok)
                        error = true;
                }
            }
            else {
                error = true;
                current = undefined;
            }
            rememberPanel(current);
            if (current?.accounts.claude !== "ready")
                bridge = undefined;
        }
        else {
            const period = days;
            const result = await planePost(endpoint, { action: "activity", days: period }, v => historyOf(v, period));
            if (left || token !== version)
                return;
            if (result.ok)
                history = result.data;
            else {
                error = true;
                history = undefined;
            }
        }
        pending = false;
        draw();
    }
    async function prepareBridge() {
        if (requesting || !live || example || left)
            return;
        requesting = true;
        draw();
        const res = await planePost(endpoint, { action: "bridge" }, v => isRecord(v) && (v.command === null || typeof v.command === "string" && v.command.length <= 12_000) ?
            { command: v.command } : undefined);
        requesting = false;
        if (left || example || current?.accounts.claude !== "ready")
            return;
        bridge = res.ok && res.data.command ? res.data.command : "";
        draw();
        root.querySelector("#qm-command,#qm-bridge-error")?.focus({ preventScroll: true });
    }
    function connection() {
        const button = press("qm-prepare", requesting ? tr("Preparando…", "Preparing…") : tr("Ver comando", "Show command"), () => void prepareBridge());
        button.disabled = requesting;
        const how = el("details", { className: "qm-guide", id: "qm-bridge" }, [
            el("summary", { text: tr("Enlazar los límites de Claude Code", "Link Claude Code limits") }),
            muted(tr("Si Claude no envía sus porcentajes al responder, puedes leer su barra de estado. Abre otra sesión en la terminal con este comando. Solo sustituye la barra de esa sesión.", "If Claude doesn’t report usage in a reply, you can read its status line. Start a terminal session with this command. Only that session’s status line is replaced.")),
            muted(tr("Haz tu trabajo habitual en Claude y vuelve a Actualizar. Los planes compatibles envían la lectura después de una respuesta. Tus mensajes en Claude consumen cuota. El enlace solo guarda porcentajes y fechas en este ordenador.", "Use Claude as usual, then refresh here. Supported plans report limits after a reply. Claude messages use your plan. Only percentages and times are saved on this computer.")),
        ]);
        if (bridge === undefined)
            how.append(button);
        else if (bridge) {
            const clone = copy(bridge, tr("Copiar comando", "Copy command"));
            clone.id = "qm-copy";
            how.append(el("pre", { id: "qm-command", text: bridge, tabindex: "0", dir: "ltr" }), clone);
        }
        else
            how.append(el("p", { id: "qm-bridge-error", role: "status", tabindex: "-1", text: tr("No se pudo preparar el comando. Comprueba tu conexión. Este enlace requiere una terminal de macOS o Linux.", "Couldn’t prepare this command. Check your connection. This link requires a macOS or Linux terminal.") }));
        return how;
    }
    function draw() {
        if (left)
            return;
        const clock = Date.now();
        const now = example ? exampleAt : clock;
        const active = document.activeElement;
        const focus = root.contains(active) && active instanceof HTMLElement ? active.id : "";
        const details = Array.from(root.querySelectorAll("details[open]")).map(d => d.id);
        const y = root.scrollTop;
        const toggle = press("qm-demo", example ? tr("Ver mis datos", "My data") : tr("Ver ejemplo", "Try example"), () => {
            example = !example;
            if (filter === "grok" || filter === "agy" || filter === "opencode" || filter === "muse")
                filter = "all";
            bridge = undefined;
            current = undefined;
            history = undefined;
            exampleAt = Date.now();
            void refresh();
        }, example ? "accounts" : "playGlyph");
        const reload = press("qm-refresh", pending ? tr("Actualizando…", "Refreshing…") : tr("Actualizar", "Refresh"), () => { if (!pending)
            void refresh(); }, "refreshGlyph");
        reload.setAttribute("aria-disabled", String(pending));
        const page = el("div", { className: "qm-wrap", dataset: { sample: String(example), private: String(privateView && !example) } });
        const privacy = press("qm-privacy", privateView ? tr("Mostrar cifras", "Show numbers") : tr("Ocultar cifras", "Hide numbers"), () => { privateView = !privateView; setUsageHidden(privateView); draw(); });
        privacy.setAttribute("aria-pressed", String(privateView));
        const tabs = group("tab", tr("Ver consumo por", "Show usage by"), [
            ["limits", tr("Límites", "Limits")], ["tokens", "Tokens"], ["cost", tr("Coste", "Cost")],
        ], mode, pick);
        // Keep every available source directly selectable, including in the offline document.
        const selector = group("filter", tr("Filtrar por herramienta", "Filter by tool"), [
            ["all", tr("Todas", "All")],
            ...(mode === "limits" ? tools : sources).map(key => [key, label(key)]),
            ...(!example && mode === "limits" ? ["grok", "agy", "opencode", "muse"].map(key => [key, clientLabel(key)]) : []),
        ], filter, key => { filter = key; draw(); });
        const top = el("header", { className: "qm-top" }, [
            el("h1", { tabindex: "-1", id: "qm-title", text: tr("Consumo", "Usage") }),
            el("div", { className: "qm-actions" }, [!example && privacy, live && toggle, !example && reload]),
        ]);
        if (live && pid)
            page.append(el("div", { className: "qm-actions" }, [
                link(tr("← Volver al proyecto", "← Back to project"), "#/p/" + pid),
                link(tr("Mis cuentas", "My accounts"), "#/cuentas/" + pid),
            ]));
        page.append(top);
        if (example) {
            const message = el("div", { className: "qm-example", role: "status" }, [icon("playGlyph"), tr("Datos simulados", "Sample data")]);
            if (!live && !portable)
                message.append(link(tr("Conectar Freevibe", "Connect Freevibe"), "#/entrar"));
            top.insertBefore(message, top.lastChild);
        }
        page.append(el("div", { className: "qm-rail" }, [selector, tabs]));
        if (error && mode === "limits" && current)
            page.append(el("p", { className: "qm-fail", role: "alert", text: tr("No se pudo actualizar Claude. Pulsa Actualizar para volver a intentarlo.", "Claude could not refresh. Select Refresh to try again.") }));
        else if (error)
            page.append(el("p", { className: "qm-fail", role: "alert", text: tr("No se pudieron leer los datos. Comprueba la conexión y pulsa Actualizar.", "Couldn’t read these figures. Check your connection and refresh.") }));
        const values = example ? sample(now) : current;
        const log = example ? exampleHistory(days, now) : history;
        if (privateView && !example) {
            page.append(el("section", { className: "qm-card qm-shield", role: "status" }, [
                el("h2", { text: tr("Cifras ocultas", "Numbers hidden") }),
                muted(tr("Las cuotas, los reinicios y el coste no se muestran mientras compartes la pantalla.", "Quotas, reset times and cost are hidden while you share your screen.")),
                ...(mode === "limits" ? [clients.view(false, undefined, true)] : []),
                ...(mode === "limits" && values ? tools.map(who => el("p", { className: "qm-private-row", text: label(who) + " · " + badge(values.accounts[who]) })) : []),
            ]));
        }
        else if (mode === "limits") {
            const opt = group("view", tr("Cantidad de la barra", "Bar amount"), [[0, tr("Restante", "Remaining")], [1, tr("Usado", "Used")]], used ? 1 : 0, n => { used = n === 1; draw(); });
            page.append(el("div", { className: "qm-sub" }, [
                el("div", { className: "qm-legend" }, [el("span", { className: "qm-swatch" }), used ? tr("Cuota usada", "Quota used") : tr("Cuota libre", "Quota left"),
                    el("span", { className: "qm-rule" }), used ? tr("Tiempo transcurrido", "Time elapsed") : tr("Tiempo restante", "Time left")]), opt,
            ]));
            const external = filter === "agy" || filter === "grok" || filter === "opencode" || filter === "muse" ? filter : undefined;
            if (!example && (filter === "all" || external)) {
                page.append(clients.view(used, external));
                if (external)
                    page.append(muted(tr("Cuota comunicada por el cliente oficial. Las llamadas por API se contabilizan aparte.", "Quota reported by the official client. API usage is counted separately.")));
            }
            if (values && filter !== "agy" && filter !== "grok" && filter !== "muse" && filter !== "opencode") {
                page.append(limitsChart(values, filter, used, now, example, open, pid, checkingClaude));
                if (!example && !checkingClaude && values.accounts.claude === "ready" && !values.limits.claude.report && filter !== "codex")
                    page.append(connection());
                const explainer = el("details", { className: "qm-guide", id: "qm-guide" }, [
                    el("summary", { text: tr("Cómo leer las barras", "Reading the bars") }),
                    muted(tr("El color muestra la cuota de tu plan. La raya marca el tiempo hasta el reinicio como parte del periodo. Si queda menos color que tiempo, estás gastando más rápido que a un ritmo uniforme.", "Colour shows your plan allowance. The line marks time to reset as a share of the window. If less quota than time remains, you’re using it faster than an even pace.")),
                    muted(tr("El reloj indica cuánto falta para que se renueve cada límite. Un guion indica que el proveedor no ha enviado el dato. Después de un reinicio esperamos una nueva lectura.", "The clock shows how long until each limit resets. A dash means no provider figure. After a reset we wait for a fresh reading.")),
                    muted(tr("Codex informa de la cuenta de ChatGPT. Freevibe lee el informe de Claude Code al actualizar. Si no está disponible, utiliza la última lectura guardada en este ordenador.", "Codex reports your ChatGPT account. Freevibe reads the Claude Code report on refresh. If unavailable, it uses the last reading saved on this computer.")),
                ]);
                if (!example)
                    explainer.append(muted(tr("Freevibe comprueba los límites cada dos minutos mientras ves esta pantalla. No envía mensajes a los modelos.", "Freevibe checks limits every two minutes while you view this screen. It doesn’t send model prompts.")));
                page.append(explainer);
            }
        }
        else {
            page.append(group("days", tr("Periodo", "Period"), [[1, "24 h"], [7, "7 d"], [30, "30 d"]], days, n => { if (n !== days) {
                days = n;
                history = undefined;
                void refresh();
            } }));
            if (log)
                page.append(activityChart(log, filter, mode === "cost"));
        }
        if (pending && !(mode === "limits" ? values : log))
            page.append(el("div", { className: "qm-checking", role: "status" }, [
                icon("refreshGlyph"), tr("Consultando datos…", "Checking usage…"),
            ]));
        root.replaceChildren(page);
        for (const entry of page.querySelectorAll("details"))
            entry.open = details.includes(entry.id);
        if (focus)
            document.getElementById(focus)?.focus({ preventScroll: true });
        root.scrollTop = y;
    }
    function onTick() {
        if (left || document.visibilityState === "hidden" || example || pending)
            return;
        if (Date.now() - last >= 120_000)
            void refresh();
        else if (mode === "limits" && !root.contains(document.activeElement) && !root.querySelector("details[open]"))
            draw();
    }
    if (live) {
        tick = window.setInterval(onTick, 30_000);
        document.addEventListener("visibilitychange", onTick);
    }
    void refresh();
    return { draw, live, pid, close() {
            left = true;
            ++version;
            window.clearInterval(tick);
            document.removeEventListener("visibilitychange", onTick);
            root.replaceChildren();
        } };
}
let panel;
export function showUsage(visible, open, pid) {
    const live = hasAppSession();
    if (!visible || (panel && (panel.live !== live || panel.pid !== pid))) {
        panel?.close();
        panel = undefined;
    }
    if (visible) {
        if (panel)
            panel.draw();
        else
            panel = mountPanel(byId("uso", HTMLElement), live, open, false, pid);
    }
}
onSessionLost(() => { rememberPanel(); panel?.close(); panel = undefined; });
