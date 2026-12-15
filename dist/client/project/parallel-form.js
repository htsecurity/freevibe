import { el, iconSpan } from "../dom.js";
import { lang } from "../i18n.js";
import { tr } from "./pair-ui.js";
import { copyTitle } from "./parallel-data.js";
import { listModels } from "./parallel-run.js";
import { glyph } from "./thread-identity.js";
import { owner } from "./work-model.js";
export function action(text, run, style = "") {
    const control = el("button", { type: "button", className: "fv-action " + style, text });
    control.addEventListener("click", run);
    return control;
}
export function parallelForm(pid, draft, send, close) {
    const es = lang() === "es";
    const loaded = new Map();
    const entries = [];
    const request = el("textarea", { id: "parallel-request", rows: 3, maxlength: 12000,
        placeholder: tr("Por ejemplo, crea un horario con las pistas libres.", "For example, build a timetable of available courts.") });
    request.value = draft;
    const split = el("input", { id: "parallel-split", type: "checkbox" });
    const general = el("label", { className: "parallel-task" }, [
        el("span", { text: tr("Una petición para todos", "One request for everyone") }), request,
    ]);
    const rows = el("div", { className: "parallel-entries" });
    const add = action("", () => {
        if (entries.length === 3) {
            entries.pop()?.box.remove();
            sync();
        }
        else
            addRow("freevibe");
    });
    add.id = "parallel-add";
    const warning = el("p", { className: "fv-inline-error", role: "alert", hidden: true });
    const submit = action("", () => void start(), "fv-primary");
    submit.id = "parallel-submit";
    const details = el("details", { className: "fv-explainer" }, [
        el("summary", { text: tr("Qué se copia y qué se envía", "What is copied and sent") }),
        el("p", { text: tr("Hasta 600 archivos de texto compatibles (4 MiB en total). Se omiten enlaces, archivos privados reconocidos y formatos no compatibles. Cada IA recibe su petición y los datos que lea en su copia. Revisa antes si hay información privada.", "Up to 600 supported text files (4 MiB total). Links, recognized private files and unsupported formats are skipped. Each AI receives its task and what it reads from its own copy. Check for private information first.") }),
        el("p", { text: tr("En las copias puedes usar Claude Code, Codex y modelos de Freevibe. Cada IA usa su propia cuota. Freevibe pide permiso para editar y no admite comandos ni MCP aquí. Grok, Antigravity, OpenCode y Muse pueden escribir por su cuenta. Úsalos en el chat del proyecto.", "Copies support Claude Code, Codex and Freevibe models. Each uses its own quota. Freevibe asks before editing and disables commands and MCP here. Grok, Antigravity, OpenCode and Muse can write directly. Use them in the project chat.") })
    ]);
    const status = el("span", { className: "fv-subtle", role: "status" });
    const cancel = action(tr("Cancelar", "Cancel"), close);
    const controls = el("fieldset", { className: "parallel-fields" }, [
        general, el("label", { className: "fv-check" }, [split, tr("Dar a cada IA una tarea distinta", "Give each AI a separate task")]),
        rows, el("div", { className: "parallel-extra" }, [add, el("a", { href: "#/cuentas/" + pid, text: tr("Mis cuentas", "My accounts") })]),
        details, el("p", { className: "fv-subtle", text: tr("Cada IA usa su propia cuota o saldo. Solo se incorpora al original lo que tú apruebes.", "Each AI uses its own quota or balance. Only changes you approve go into the original.") }),
        warning, el("div", { className: "fv-actions" }, [status, cancel, submit]),
    ]);
    function showError(text) {
        warning.hidden = false;
        warning.textContent = text;
        warning.scrollIntoView({ block: "nearest" });
    }
    function tasks() {
        return entries.flatMap(row => {
            const pick = row.pick();
            const text = (split.checked ? row.sub.value : request.value).trim();
            return pick && text ? [{ pick, text }] : [];
        });
    }
    function sync() {
        if (controls.disabled)
            return;
        const n = entries.length;
        general.hidden = split.checked;
        for (const entry of entries)
            entry.sub.hidden = !split.checked;
        add.textContent = n === 3 ? tr("Quitar tercera IA", "Remove third AI") : tr("+ Añadir otra IA", "+ Add another AI");
        submit.textContent = es ? "Crear " + n + " copias y enviar" : "Create " + n + " copies and send";
        submit.disabled = tasks().length !== n;
        warning.hidden = true;
        status.textContent = "";
    }
    async function start() {
        const jobs = tasks();
        if (controls.disabled || jobs.length < 2 || jobs.length !== entries.length)
            return;
        if (jobs.some(j => j.text.length > 12000 || /^[/!]/u.test(j.text)))
            return showError(tr("Usa una petición en lenguaje natural de hasta 12.000 caracteres, sin comandos.", "Use plain language up to 12,000 characters, without commands."));
        controls.disabled = true;
        warning.hidden = true;
        status.textContent = tr("Preparando las copias…", "Preparing copies…");
        const error = await send(jobs);
        if (error) {
            controls.disabled = false;
            sync();
            showError(error);
        }
    }
    function addRow(initial) {
        const index = entries.length + 1;
        const label = copyTitle(index, es);
        const client = el("select", { "aria-label": tr("Cuenta de ", "Account for ") + label, className: "parallel-client" });
        const picks = ["claude", "codex", "freevibe"];
        for (const id of picks)
            client.append(el("option", { value: id, text: id === "freevibe" ? tr("Local o proveedor", "Local or provider") : owner[id] }));
        client.value = initial;
        const models = el("select", { "aria-label": tr("Modelo de ", "Model for ") + label, className: "parallel-model" });
        const issue = el("p", { className: "fv-inline-error", role: "status", hidden: true });
        const sub = el("textarea", { className: "parallel-subtask", rows: 2, maxlength: 12000, hidden: !split.checked,
            placeholder: tr("¿Qué le encargas a esta IA?", "What should this AI do?"), "aria-label": tr("Tarea de ", "Task for ") + label });
        const brand = el("span", { className: "parallel-mark" });
        const box = el("div", { className: "parallel-entry", role: "group", "aria-label": label, dataset: { index: String(index) } }, [
            el("span", { className: "parallel-label" }, [brand, label]), client, models, sub, issue,
        ]);
        let catalog = [];
        let revision = 0;
        async function list() {
            const mine = ++revision;
            const who = picks.find(key => key === client.value);
            if (!who) {
                catalog = [];
                models.disabled = true;
                models.replaceChildren();
                sync();
                return;
            }
            brand.replaceChildren(glyph(who));
            catalog = [];
            issue.hidden = true;
            models.disabled = true;
            models.replaceChildren(el("option", { text: tr("Buscando modelos…", "Checking models…") }));
            sync();
            const request = loaded.get(who) ?? listModels(pid, who);
            loaded.set(who, request);
            const data = await request;
            if (revision !== mine || !entries.some(entry => entry.box === box))
                return;
            catalog = data.rows;
            if (!catalog.length) {
                loaded.delete(who);
                issue.textContent = data.error ?? tr("No hay modelos compatibles.", "No compatible models.");
                issue.hidden = false;
                models.replaceChildren(el("option", { text: tr("Sin modelos", "No models") }));
            }
            else {
                const options = catalog.map(row => el("option", { value: row.id, text: row.name }));
                // Choosing a gateway provider, including a potentially paid API, must always be explicit.
                if (who === "freevibe")
                    options.unshift(el("option", { value: "", text: tr("Elegir modelo…", "Choose model…") }));
                models.replaceChildren(...options);
                models.disabled = false;
            }
            sync();
        }
        client.addEventListener("change", () => void list());
        models.addEventListener("change", sync);
        sub.addEventListener("input", sync);
        entries.push({ box, sub, pick: () => catalog.find(row => row.id === models.value) });
        rows.append(box);
        void list();
    }
    split.addEventListener("change", () => {
        if (split.checked && entries[0] && !entries[0].sub.value)
            entries[0].sub.value = request.value;
        sync();
        (split.checked ? entries[0]?.sub : request)?.focus();
    });
    request.addEventListener("input", sync);
    controls.querySelector("a")?.addEventListener("click", close);
    addRow("claude");
    addRow("codex");
    return el("div", {}, [
        el("p", { className: "fv-lede" }, [iconSpan("parallel"), tr("Cada IA trabaja en una copia separada de tu proyecto.", "Each AI works in a separate copy of your project.")]),
        controls,
    ]);
}
