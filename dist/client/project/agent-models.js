import { setupAccount } from "./account-connect.js";
import { sentChoice } from "./parallel-data.js";
import { planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { lang, localized } from "../i18n.js";
import { disposeDials, settle } from "./agent-light.js";
import { addSoundSwitch, clickMode } from "./agent-click.js";
import { dial } from "./agent-dial.js";
const levels = {
    none: ["Sin razonamiento", "None"], minimal: ["Mínimo", "Minimal"], low: ["Bajo", "Low"], medium: ["Medio", "Medium"],
    high: ["Alto", "High"], xhigh: ["Muy alto", "Extra high"], max: ["Máximo", "Max"], ultra: ["Ultra", "Ultra"], persistent: ["Persistente", "Persistent"],
};
const speeds = { priority: ["Rápida", "Fast"], ultrafast: ["Ultrarrápida", "Ultrafast"] };
const guidance = {
    none: ["Responde directamente, sin razonamiento adicional.", "Respond directly with no extra reasoning."],
    minimal: ["Para consultas breves y cambios muy sencillos.", "For short questions and very simple edits."],
    low: ["Para cambios pequeños y preguntas concretas.", "For small edits and focused questions."],
    medium: ["Equilibra tiempo y detalle para el trabajo diario.", "Balance time and detail for everyday work."],
    high: ["Para depurar errores y valorar varias soluciones.", "For debugging and comparing solutions."],
    xhigh: ["Para investigar problemas entre varios archivos. Usa más cuota.", "For issues across files. Uses more quota."],
    max: ["Para problemas complejos. Puede tardar más y usar más cuota.", "For complex problems. May take longer and use more quota."],
    ultra: ["Análisis en profundidad. Puede consumir mucha cuota.", "In-depth analysis. May use substantial quota."],
    persistent: ["Para tareas largas. Mantén Freevibe abierto. Pulsa Parar para interrumpir. Puede gastar mucha cuota.", "For long tasks. Keep Freevibe open. Use Stop to interrupt. May use substantial quota."],
};
export function modelsOf(data) {
    if (!data || typeof data !== "object" || !("models" in data) || !Array.isArray(data.models) || !data.models.length || data.models.length > 100)
        return;
    const valid = data.models.every(row => row && typeof row === "object" && typeof row.id === "string" && /^[a-z0-9][a-z0-9._-]{0,89}$/u.test(row.id)
        && typeof row.label === "string" && row.label.length <= 90 && typeof row.recommended === "boolean" && typeof row.auto === "boolean"
        && (row.advisors === undefined || Array.isArray(row.advisors) && row.advisors.length <= 2 && row.advisors.every((id) => id === "claude-opus-5-5" || id === "claude-sonnet-5-5"))
        && (row.workflow === undefined || ["session", "xhigh", "upgrade", "disabled", "model", "unknown"].includes(row.workflow))
        && Array.isArray(row.speeds) && row.speeds.every((key) => typeof key === "string" && Object.hasOwn(speeds, key))
        && Array.isArray(row.levels) && row.levels.every((key) => typeof key === "string" && Object.hasOwn(levels, key)));
    return valid ? data.models : undefined;
}
const keyOf = ({ pid, who, session }) => `${pid}/${session ?? ""}/${who}`;
/** A selection belongs to this project and agent in this tab. The saved choice changes only on Apply. */
export function initAgentModels(redraw) {
    const button = byId("proj-agent-model", HTMLButtonElement);
    const dialog = byId("agent-models", HTMLDialogElement);
    addSoundSwitch(dialog);
    const title = byId("agent-models-title", HTMLElement);
    const body = byId("agent-models-body", HTMLElement);
    const picks = new Map();
    let context;
    let revision = 0;
    let stopSetup;
    const selected = () => context ? picks.get(keyOf(context)) : undefined;
    function render(next) {
        if (context?.pid !== next?.pid || context?.who !== next?.who || context?.automatic !== next?.automatic || context?.session !== next?.session) {
            // A costly opt-in never follows a switch to a different agent or conversation.
            const saved = selected();
            if ((saved?.model.ultracode || saved?.model.advisor || saved?.model.speed || saved?.model.effort === "persistent") && context) {
                const { id, effort, ultracode } = saved.model;
                picks.set(keyOf(context), { label: saved.label, model: { id, ...(effort && effort !== "persistent" && ultracode !== "xhigh" ? { effort } : {}) } });
            }
            revision++;
            stopSetup?.();
            stopSetup = undefined;
            if (dialog.open)
                dialog.close();
        }
        context = next;
        button.hidden = !context;
        if (!context)
            return;
        const parallel = sentChoice(context.pid, context.session);
        if (parallel?.id && parallel.who === context.who && !picks.has(keyOf(context)))
            picks.set(keyOf(context), { label: parallel.name, model: { id: parallel.id } });
        const es = lang() === "es";
        const pick = selected();
        const level = pick?.model.effort;
        const speed = pick?.model.speed;
        const label = pick ? [pick.label, level ? levels[level][es ? 0 : 1] : undefined, speed ? speeds[speed][es ? 0 : 1] : undefined, pick.model.ultracode ? "Ultracode" : undefined, pick.model.advisor ? "Advisor" : undefined].filter(Boolean).join(" · ") : es ? "Elegir modelo" : "Choose model";
        button.textContent = `${label} ▾`;
        button.title = es ? "Modelo, razonamiento y velocidad" : "Model, reasoning and speed";
        button.setAttribute("aria-label", `${button.title} · ${label}`);
        button.dataset.model = pick?.model.id ?? "default";
    }
    async function open() {
        if (!context)
            return;
        const { pid, who, automatic, copy } = context;
        const key = keyOf(context);
        const current = ++revision;
        const active = () => current === revision && dialog.open;
        const es = lang() === "es";
        const name = who === "claude" ? "Claude" : "Codex";
        title.textContent = es ? `Modelo de ${name}` : `${name} model`;
        const loading = el("p", { role: "status", text: es ? "Consultando modelos…" : "Loading models…" });
        body.replaceChildren(loading);
        if (!dialog.open)
            dialog.showModal();
        const reset = () => { picks.delete(key); dialog.close(); redraw(); };
        const result = await planePost(`/app/api/projects/${pid}/agent-models`, { agent: who }, modelsOf);
        if (!active())
            return;
        if (!result.ok) {
            const error = result.message ? localized(result.message) : es ? "No se pudo cargar la lista." : "Could not load models.";
            dialog.close();
            stopSetup = setupAccount(pid, who, undefined, () => { if (context && keyOf(context) === key)
                void open(); }, error);
            return;
        }
        const catalog = result.data;
        title.textContent = name + (es ? " · Modelo y modos" : " · Model and modes");
        const tr = (spanish, english) => es ? spanish : english;
        const original = selected()?.model;
        let chosen = catalog.find(row => row.id === original?.id);
        let effort = chosen ? original?.effort : undefined;
        let speed = chosen ? original?.speed : undefined;
        const defaults = catalog.find(row => row.recommended);
        let workflow = chosen?.workflow === original?.ultracode ? original?.ultracode : undefined;
        let advisor = original?.advisor && chosen?.advisors?.includes(original.advisor) ? original.advisor : undefined;
        const activeName = el("strong", { className: "agent-selected-name" });
        const usage = el("span", { className: "agent-plan-note", text: tr("Usa tu plan de ", "Uses your ") + name + (es ? "" : " plan") });
        const workflowBox = el("div", { className: "agent-workflow", hidden: copy || who !== "claude" });
        const workflowTitle = el("strong", { id: "agent-ultra-title", text: "Ultracode" });
        const workflowNote = el("span", { id: "agent-ultra-note" });
        const toggle = el("button", { id: "agent-ultracode", type: "button", role: "switch", "aria-checked": "false", "aria-labelledby": workflowTitle.id, "aria-describedby": workflowNote.id });
        workflowBox.append(el("div", {}, [workflowTitle, workflowNote]), toggle);
        const help = el("p", { id: "agent-advisor-note" });
        const consult = el("select", { id: "claude-advisor", "aria-describedby": help.id });
        const second = el("div", { className: "agent-advisor", hidden: copy || who !== "claude" }, [
            el("label", { for: consult.id, text: tr("Advisor · Segunda opinión", "Advisor · Second opinion") }), consult, help,
        ]);
        const advisorChoices = (row) => {
            const list = catalog.filter(m => row?.advisors?.includes(m.id));
            consult.replaceChildren(el("option", { value: "", text: tr("Del cliente", "Client default") }), ...list.map(m => el("option", { value: m.id, text: m.label })));
            consult.disabled = !!copy || unavailable(row) || !list.length;
            consult.value = advisor ?? "";
            help.textContent = consult.disabled ? tr("El cliente no ofrece otra pareja compatible para este modelo.", "The client does not offer a compatible second model.")
                : advisor ? tr("Claude elige cuándo pedir consejo. El asesor recibe el chat y los resultados de herramientas. Usa más cuota y puede tener coste.", "Claude decides when to consult. The advisor receives the chat and tool results. Uses extra quota and may cost more.")
                    : tr("Claude puede consultar a otro modelo antes de decidir.", "Claude can consult another model before making a decision.");
            second.dataset.on = String(!!advisor);
        };
        consult.addEventListener("change", () => {
            const row = chosen ?? defaults;
            if (consult.disabled || !row)
                return;
            advisor = row.advisors?.includes(consult.value) ? consult.value : undefined;
            if (advisor)
                chosen = row;
            update();
            settle(second, [{ opacity: .79 }, { opacity: 1 }], 160);
        });
        const summary = el("div", { className: "agent-summary" }, [activeName, usage]);
        const options = el("div", { id: "agent-model-list", role: "group", "aria-labelledby": title.id });
        const controls = el("div", { id: "agent-dials" });
        const hint = el("p", { id: "agent-model-hint", role: "status" });
        const apply = el("button", { type: "button", id: "agent-model-apply", className: "agent-apply" });
        const cancel = el("button", { type: "button", text: es ? "Cancelar" : "Cancel" });
        const unavailable = (row) => automatic && row !== undefined && !row.auto;
        function update(activate = false) {
            controls.dataset.workflow = String(!!workflow);
            for (const control of controls.children)
                control.dispatchEvent(new CustomEvent("agent-mode", { detail: activate }));
            const row = chosen ?? defaults;
            activeName.textContent = row?.levels.length ? tr("Razonamiento", "Reasoning") : row?.label ?? tr("Predeterminado", "Default");
            summary.classList.toggle("is-effort", !!row?.levels.length);
            const supported = row?.workflow;
            if (who === "claude") {
                advisorChoices(row);
                toggle.disabled = !!copy || (supported !== "session" && supported !== "xhigh") || unavailable(row);
                toggle.setAttribute("aria-checked", String(!!workflow));
                workflowNote.textContent = unavailable(row) ? tr("Elige otro modelo o cambia los permisos.", "Choose another model or change permissions.")
                    : supported === "upgrade" ? tr("Actualiza Claude Code a la versión 2.1.203 o posterior.", "Update Claude Code to 2.1.203 or later.")
                        : supported === "disabled" ? tr("Claude Code tiene los flujos desactivados.", "Workflows are disabled in Claude Code.")
                            : supported === "model" ? tr("Elige un modelo que admita razonamiento muy alto.", "Choose a model with extra-high reasoning.")
                                : supported === "session" ? tr("Claude puede repartir una tarea compleja entre varios agentes. Consume más cuota.", "Claude can split a complex task across agents. Uses more quota.")
                                    : supported === "xhigh" ? tr("Esta versión usa varios agentes con razonamiento muy alto. Consume más cuota.", "This version uses multiple agents with extra-high reasoning. Uses more quota.")
                                        : tr("El cliente no indica si admite este modo. Comprueba tu versión.", "This client did not report support. Check your version.");
            }
            const invalid = !!advisor && !row?.advisors?.includes(advisor) || !!workflow && workflow !== supported || unavailable(row) || (effort !== undefined && !row?.levels.includes(effort)) || (speed !== undefined && !row?.speeds.includes(speed));
            for (const item of options.querySelectorAll("button"))
                item.setAttribute("aria-pressed", String(item.dataset.model === (chosen?.id ?? "default")));
            apply.disabled = invalid;
            const extra = who === "claude" && speed === "priority";
            apply.textContent = extra ? (es ? "Aplicar con coste extra" : "Apply with extra cost") : workflow ? tr("Aplicar con Ultracode", "Apply with Ultracode") : (es ? "Aplicar" : "Apply");
            const info = effort ? guidance[effort][es ? 0 : 1] : (es ? "El modelo decide cuánto razonar." : "The model decides how much to reason.");
            const cost = !speed ? "" : extra ? (es ? "Claude requiere créditos de pago aparte." : "Claude requires separately billed credits.")
                : (es ? "La velocidad extra también consume cuota." : "Higher speed also uses quota.");
            const pair = speed && !extra && effort === "persistent" ? (es ? "Mantén Freevibe abierto. Pulsa Parar para interrumpir. Esta combinación puede gastar mucha cuota." : "Keep Freevibe open. Use Stop to interrupt. This combination may use substantial quota.")
                : speed && !extra && effort && ["xhigh", "max", "ultra"].includes(effort) ? (es ? "Análisis en profundidad a mayor velocidad. Esta combinación puede gastar mucha cuota." : "Deeper reasoning at higher speed. This combination may use substantial quota.")
                    : [info, cost].filter(Boolean).join(" ");
            hint.textContent = invalid ? (es ? "Revisa el modelo, el razonamiento o los permisos." : "Check your model, reasoning level or permissions.") : [pair, workflow ? tr("Al enviar autorizas la coordinación automática de agentes en esta tarea.", "Sending allows automatic agent orchestration for this task.") : ""].filter(Boolean).join(" ");
            hint.classList.toggle("meter-cost", extra || invalid);
        }
        function adjust() {
            if (effort || speed || workflow)
                chosen ??= defaults;
            update();
        }
        function instruments(activate = false) {
            const row = chosen ?? defaults;
            disposeDials(controls);
            controls.replaceChildren();
            if (row?.levels.length)
                controls.append(dial("effort", es ? "Razonamiento" : "Reasoning", row.levels, effort, level => level ? levels[level][es ? 0 : 1] : "Auto", value => { effort = value; if (workflow === "xhigh" && value !== "xhigh")
                    workflow = undefined; adjust(); }, { model: row.label, reset: tr("Volver a razonamiento automático", "Reset to automatic reasoning") }));
            if (row?.speeds.length)
                controls.append(dial("speed", es ? "Velocidad" : "Speed", row.speeds, speed, value => value ? speeds[value][es ? 0 : 1] : (es ? "Estándar" : "Standard"), value => { speed = value; adjust(); }));
            update(activate);
        }
        toggle.addEventListener("click", event => {
            const row = chosen ?? defaults;
            if (toggle.disabled || !row || (row.workflow !== "session" && row.workflow !== "xhigh"))
                return;
            if (workflow === "xhigh")
                effort = undefined;
            workflow = workflow ? undefined : row.workflow;
            if (workflow === "xhigh")
                effort = "xhigh";
            if (workflow && event.isTrusted)
                clickMode("ultracode");
            chosen ??= row;
            if (row.workflow === "xhigh")
                instruments(!!workflow);
            else
                update(!!workflow);
            settle(toggle, workflow ? [
                { transform: "scale(1)" }, { transform: "scale(.94)", offset: .2 },
                { transform: "scale(1.075)", offset: .54 }, { transform: "scale(1)" },
            ] : [{ transform: "scale(.97)" }, { transform: "scale(1)" }], workflow ? 365 : 170);
        });
        const group = (s) => options.append(el("h3", { text: s }));
        group(tr("Tu cuenta", "Your account"));
        let other = false, incompatible = false;
        for (const row of [undefined, ...catalog.filter(c => !unavailable(c)), ...catalog.filter(c => unavailable(c))]) {
            if (row && !unavailable(row) && !other) {
                group(tr("Modelos", "Models"));
                other = true;
            }
            if (row && unavailable(row) && !incompatible) {
                group(tr("Otros permisos", "Other permissions"));
                incompatible = true;
            }
            const autoLabel = es ? "Predeterminado" : "Default";
            const label = row?.label ?? autoLabel;
            const item = el("button", { type: "button", dataset: { model: row?.id ?? "default" }, text: label, title: row?.id ?? autoLabel });
            if (!row && defaults)
                item.append(el("span", { text: defaults.label }));
            if (row && !unavailable(row)) {
                const label = !copy && (row.workflow === "session" || row.workflow === "xhigh") ? "Ultracode" : row.levels.includes("persistent") ? levels.persistent[es ? 0 : 1] : "";
                const badges = [label, row.speeds.length ? tr("Velocidad ajustable", "Adjustable speed") : ""].filter(Boolean);
                if (badges.length)
                    item.append(el("span", { text: badges.join(" · ") }));
            }
            if (unavailable(row)) {
                item.disabled = true;
                item.append(el("span", { text: es ? "Sin modo automático" : "Auto mode unavailable" }));
            }
            item.addEventListener("click", () => {
                if (!row || row.id !== chosen?.id) {
                    effort = undefined;
                    speed = undefined;
                    workflow = undefined;
                    advisor = undefined;
                }
                chosen = row;
                instruments();
                settle(controls, [{ opacity: .78, transform: "translateY(4px)" }, { opacity: 1, transform: "translateY(0)" }], 230);
            });
            options.append(item);
        }
        apply.addEventListener("click", () => {
            if (!active() || apply.disabled)
                return;
            const row = chosen;
            if (!row)
                return reset();
            picks.set(key, { label: row.label, images: row.images, model: { id: row.id, ...(effort ? { effort } : {}), ...(speed ? { speed } : {}), ...(workflow ? { ultracode: workflow } : {}), ...(advisor ? { advisor } : {}) } });
            dialog.close();
            redraw();
        });
        cancel.addEventListener("click", () => dialog.close());
        const filter = el("input", { className: "agent-filter", type: "search", placeholder: tr("Buscar modelo", "Find a model"), "aria-label": tr("Buscar modelo", "Find a model"), hidden: catalog.length < 6 });
        const none = el("p", { role: "status", hidden: true, text: tr("Ningún modelo coincide.", "No matching model.") });
        filter.addEventListener("input", () => {
            const query = filter.value.trim().toLowerCase();
            for (const opt of options.querySelectorAll("button"))
                opt.hidden = !((opt.textContent ?? "") + " " + opt.title).toLowerCase().includes(query);
            for (const h of options.querySelectorAll("h3"))
                h.hidden = !!query;
            none.hidden = !!options.querySelector("button:not([hidden])");
        });
        const select = el("div", { className: "agent-catalog" }, [filter, options, none]);
        const settings = el("div", { className: "agent-settings" }, [summary, controls, workflowBox, second, hint]);
        body.replaceChildren(el("div", { className: "agent-tuning" }, [select, settings]), el("div", { className: "agent-confirm" }, [cancel, apply]));
        instruments();
        if (original && !chosen)
            hint.textContent = es ? "El modelo anterior ya no aparece. Elige otro o usa el predeterminado." : "The previous model is unavailable. Select another one or use the default.";
        const pressed = options.querySelector('[aria-pressed="true"]');
        pressed?.focus({ preventScroll: true });
        pressed?.scrollIntoView({ block: "nearest" });
    }
    byId("agent-models-close", HTMLButtonElement).addEventListener("click", () => dialog.close());
    button.addEventListener("click", () => void open());
    return { render, choice: () => selected()?.model, images: () => selected()?.images !== false };
}
