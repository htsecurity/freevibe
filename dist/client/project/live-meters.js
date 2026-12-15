import { hasAppSession, onSessionLost, planePost } from "../api.js";
import { onUsagePrivacy, usageHidden } from "../direct/privacy.js";
import { byId, el } from "../dom.js";
import { lang } from "../i18n.js";
import { contextFace, contextNow, weeklyFace } from "./meter-text.js";
import { owner, weekOf } from "./work-model.js";
import { isRecord } from "./wire-check.js";
const tr = (a, b) => lang() === "es" ? a : b;
const lifetime = 120_000;
const period = 70_000;
const valid = (r, now) => r.at <= now + 5000 && now - r.at < lifetime && (!r.reset || r.reset > now);
function weekReply(v) {
    if (isRecord(v) && (v.week === undefined || weekOf(v.week)))
        return v.week ? { week: v.week } : {};
    return;
}
function indicator() {
    const ring = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    ring.setAttribute("viewBox", "0 0 24 24");
    ring.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 2; i++) {
        const circle = document.createElementNS(ring.namespaceURI, "circle");
        circle.setAttribute("cx", "12");
        circle.setAttribute("cy", "12");
        circle.setAttribute("r", "9");
        circle.setAttribute("pathLength", "100");
        ring.append(circle);
    }
    const label = el("span"), value = el("b"), suffix = el("span", { className: "lm-unit" });
    const node = el("span", { className: "lm-item" }, [ring, label, value, suffix]);
    const title = el("h3"), note = el("p");
    const block = el("section", null, [title, note]);
    function update(name, face) {
        label.textContent = name;
        value.textContent = face.value;
        suffix.textContent = face.percent === undefined ? "" : tr("usado", "used");
        const amount = face.percent;
        node.dataset.level = amount === undefined ? "na" : amount >= 95 ? "full" : amount >= 80 ? "near" : "normal";
        if (amount === undefined)
            ring.lastElementChild?.removeAttribute("stroke-dasharray");
        else
            ring.lastElementChild?.setAttribute("stroke-dasharray", Math.min(amount, 100) + " 100");
        title.textContent = name + " · " + face.meaning;
        note.textContent = face.detail;
    }
    return { node, block, update };
}
export function initLiveMeters() {
    const button = byId("live-meters", HTMLButtonElement);
    const panel = byId("meter-detail", HTMLDialogElement);
    const context = indicator(), weekly = indicator();
    button.replaceChildren(context.node, weekly.node);
    const title = el("h2", { id: "meter-title" });
    const close = el("button", { type: "button", className: "btn" });
    const check = el("button", { type: "button", className: "btn btn-ghost", id: "meter-refresh" });
    const status = el("span", { role: "status", className: "sr-only" });
    panel.replaceChildren(title, context.block, weekly.block, status, el("div", { className: "lm-actions" }, [check, close]));
    let current;
    let reading;
    let since = 0, lastEvent = 0, checked = 0;
    let request;
    let timer;
    let signature = "";
    const eligible = (v) => v.who !== "freevibe" && v.who !== "opencode" && !usageHidden() && hasAppSession();
    function draw() {
        const v = current;
        const es = lang() === "es";
        const priv = usageHidden() || !v;
        button.hidden = !v;
        const hidden = { value: "••", meaning: tr("Oculto", "Hidden"), detail: tr("Activa «Mostrar cifras» en Consumo para ver los datos.", "Select Show numbers in Usage to view the readings.") };
        const a = priv ? hidden : contextFace(contextNow(v.chat, v.who, v.modelId), es);
        const b = priv ? hidden : weeklyFace(reading, v.who, es, !!request);
        const sig = JSON.stringify([v?.who, a, b, es, !!request, priv]);
        if (sig === signature)
            return;
        signature = sig;
        const contextName = tr("Contexto", "Context");
        const weekName = tr("Uso semanal", "Weekly usage");
        const who = v ? owner[v.who] : "";
        const label = who + " · " + contextName + " " + a.meaning + " · " + weekName + " " + b.meaning;
        button.title = label;
        button.setAttribute("aria-label", label + " · " + tr("Ver detalles", "Details"));
        button.toggleAttribute("data-private", priv);
        context.update(contextName, a);
        weekly.update(weekName, b);
        title.textContent = tr("Uso de ", "Usage · ") + who;
        close.textContent = tr("Cerrar", "Close");
        check.hidden = priv || !eligible(v);
        check.textContent = request ? tr("Consultando…", "Checking…") : v?.who === "claude" ? tr("Consultar /usage", "Request /usage") : tr("Actualizar", "Refresh");
        check.setAttribute("aria-disabled", String(!!request));
        status.textContent = panel.open ? weekName + " " + b.meaning : "";
    }
    function stop() {
        window.clearTimeout(timer);
        timer = undefined;
        request?.abort();
        request = undefined;
    }
    function reset() {
        stop();
        reading = undefined;
        checked = 0;
        lastEvent = 0;
        since = Date.now();
    }
    function schedule() {
        window.clearTimeout(timer);
        timer = undefined;
        const v = current;
        if (!v || !eligible(v) || request || document.hidden)
            return;
        const due = reading ? Math.min(reading.at + lifetime, reading.reset ?? Infinity) : Infinity;
        const next = v.who === "claude" ? Infinity : checked ? checked + period : Date.now() + 320;
        const then = Math.min(due, next);
        if (!Number.isFinite(then))
            return;
        timer = window.setTimeout(() => {
            if (reading && !valid(reading, Date.now())) {
                reading = undefined;
                draw();
            }
            if (next <= Date.now())
                void refresh(false);
            else
                schedule();
        }, Math.max(1, then - Date.now()));
    }
    async function refresh(manual) {
        const v = current;
        if (!v || !eligible(v) || request || v.who === "claude" && !manual)
            return;
        window.clearTimeout(timer);
        const ctl = request = new AbortController();
        const issued = Date.now();
        const event = lastEvent;
        if (manual)
            reading = undefined;
        draw();
        const result = await planePost("/app/api/panel", { action: "weekly", who: v.who,
            ...(v.who === "agy" && v.modelId ? { model: v.modelId } : {}), ...(manual ? { manual: true } : {}) }, weekReply, false, ctl.signal);
        if (ctl !== request || ctl.signal.aborted || current?.key !== v.key)
            return;
        request = undefined;
        checked = Date.now();
        if (event === lastEvent) {
            const value = result.ok ? result.data.week : undefined;
            reading = value && value.at >= issued - 5000 && valid(value, checked) ? value : undefined;
        }
        draw();
        schedule();
    }
    function invalidate() {
        if (!current)
            return;
        reset();
        draw();
        schedule();
    }
    function detach() {
        reset();
        current = undefined;
        if (panel.open)
            panel.close();
        draw();
    }
    function show(chat, who, modelId, model) {
        if (!chat || !hasAppSession()) {
            detach();
            return;
        }
        const key = JSON.stringify([chat, who, modelId]);
        const now = Date.now();
        const changed = current?.key !== key;
        const transition = !changed && current?.chat.turnActive !== model.turnActive;
        if (changed) {
            reset();
            if (panel.open)
                panel.close();
        }
        current = { key, who, modelId, chat: model };
        const board = model.work;
        const week = board?.week;
        if (eligible(current) && board?.owner === who && week && week.at >= since && week.at > lastEvent && valid(week, now)) {
            reading = week;
            lastEvent = week.at;
        }
        if (reading && !valid(reading, now))
            reading = undefined;
        if (transition && checked && (!model.turnActive || now - checked > 8000))
            checked = 0;
        draw();
        if (changed || transition || !timer && !request || week && week.at === lastEvent)
            schedule();
    }
    button.addEventListener("click", () => { if (current && !panel.open) {
        panel.showModal();
        close.focus();
    } });
    close.addEventListener("click", () => panel.close());
    check.addEventListener("click", () => void refresh(true));
    panel.addEventListener("close", () => { status.textContent = ""; });
    onSessionLost(detach);
    onUsagePrivacy(invalidate);
    window.addEventListener("focus", invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return { show, detach };
}
