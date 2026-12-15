import { el } from "../dom.js";
import { appName, cleanItem, createApp, defaults, maxBytes, recoverApp, specOf, validItems } from "./files.js";
import { mountMini } from "./mini.js";
import { readMoney } from "./math.js";
function edit(spec) {
    return { title: spec.title, skin: spec.skin, list: spec.kind === "plans" ? spec.items.join("\n") : spec.kind === "booking" ? spec.slots.join("\n") : "",
        busy: spec.kind === "booking" ? [...spec.busy] : [],
        people: spec.kind === "split" ? String(spec.people) : "",
        amount: spec.kind === "split" ? (spec.cents / 100).toFixed(2).replace(".", spec.lang === "es" ? "," : ".") : "",
        minutes: spec.kind === "timer" ? String(spec.minutes) : "" };
}
const drafts = new Map();
let kind = "plans";
let release = () => { };
let generation = 0;
const integer = (s) => /^\d{1,2}$/u.test(s.trim()) ? Number(s) : 0;
export function leaveCreator(host, forget = false) {
    generation++;
    release();
    release = () => { };
    host.replaceChildren();
    delete host.dataset.creator;
    if (forget) {
        drafts.clear();
        kind = "plans";
    }
}
function button(label, run, cls = "fc-button") {
    const b = el("button", { type: "button", className: cls, text: label });
    b.addEventListener("click", run);
    return b;
}
function download(spec) {
    const name = appName(spec.title);
    const blob = new Blob([createApp(spec)], { type: "text/html;charset=utf-8" });
    const address = URL.createObjectURL(blob);
    const a = el("a", { href: address, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(address), 30_000);
    return name;
}
/** One UI for the in-app route and the self-contained file. Templates and drafts stay in memory. */
export function showCreator(host, language, afterSave) {
    if (host.dataset.creator === language)
        return;
    leaveCreator(host);
    const turn = generation;
    host.dataset.creator = language;
    const tr = (es, en) => language === "en" ? en : es;
    const desktop = document.documentElement.dataset.desktop === "true";
    const note = (text) => el("p", { className: "fc-note", text });
    const templates = [
        ["plans", tr("Ruleta de planes", "Plan picker"), "✳"],
        ["split", tr("Dividir la cuenta", "Split the bill"), "÷"],
        ["timer", tr("Tiempo de foco", "Focus timer"), "◷"],
        ["booking", tr("Reservas", "Bookings"), "▦"],
    ];
    const skins = [["berry", tr("Uva", "Grape")], ["mint", tr("Menta", "Mint")], ["sun", tr("Coral", "Coral")]];
    const title = el("h1", { tabindex: "-1", text: tr("Crea tu app gratis", "Build a free app") });
    const input = el("input", { id: "fc-file", type: "file", accept: ".html,text/html", hidden: true });
    const reopen = button(tr("Abrir mi HTML", "Open my HTML"), () => input.click(), "fc-text");
    const imported = el("div", { className: "fc-open", role: "status" });
    const steps = el("div", { className: "fc-steps" });
    const store = el("div", { className: "fc-form" });
    const preview = el("div", { id: "fc-preview", className: "fc-preview", tabindex: "-1", "aria-label": tr("Tu app en directo", "Live app preview"), role: "region" });
    const result = el("div", { className: "fc-saved", role: "status" });
    function heading(n, label) {
        return el("h2", { className: "fc-step" }, [el("span", { "aria-hidden": "true", text: n }), label]);
    }
    const group = el("div", { className: "fc-templates", role: "group", "aria-label": tr("Plantilla", "Template") });
    const buttons = new Map();
    for (const [id, label, mark] of templates) {
        const b = button(label, () => {
            if (id === kind)
                return;
            kind = id;
            imported.replaceChildren();
            fields();
        }, "fc-template");
        b.prepend(el("span", { "aria-hidden": "true", text: mark }));
        b.dataset.kind = id;
        group.append(b);
        buttons.set(id, b);
    }
    steps.append(heading("1", tr("Elige una plantilla", "Choose a template")), group, store);
    const toPreview = button(tr("Probar mi app ↓", "Try my app ↓"), () => {
        preview.scrollIntoView({ block: "start" });
        preview.focus({ preventScroll: true });
    }, "fc-button fc-jump");
    const back = button(tr("↑ Volver a editar", "↑ Back to editor"), () => {
        steps.scrollIntoView({ block: "start" });
        store.querySelector("#fc-title")?.focus({ preventScroll: true });
    }, "fc-text fc-back");
    const previewSide = el("div", { className: "fc-right" }, [
        el("div", { className: "fc-view-label" }, [el("strong", { text: tr("Pruébala aquí", "Try it here") }), back]), preview,
    ]);
    const layout = el("div", { className: "fc-sheet" }, [
        el("div", { className: "fc-hero" }, [
            el("div", {}, [title, note(tr("Elige, personaliza y descarga. Todo funciona en este navegador, sin cuentas ni créditos.", "Pick, customize and download. Everything runs in this browser without an account or credits."))]),
            reopen, input,
        ]), imported, el("div", { className: "fc-workspace" }, [steps, previewSide]),
    ]);
    function fields() {
        const draft = drafts.get(kind) ?? edit(defaults(kind, language));
        for (const [k, b] of buttons)
            b.setAttribute("aria-pressed", String(k === kind));
        result.replaceChildren();
        const label = (name, ctrl) => el("label", { className: "fc-field" }, [el("span", { text: name }), ctrl]);
        const titleInput = el("input", { id: "fc-title", type: "text", maxlength: 42, value: draft.title, autocomplete: "off" });
        const custom = [];
        const play = el("textarea", { id: "fc-items", rows: 5, maxlength: 380, spellcheck: "false" });
        play.value = draft.list;
        const cost = el("input", { id: "fc-cost", inputmode: "decimal", maxlength: 8, value: draft.amount });
        const people = el("input", { id: "fc-people", inputmode: "numeric", maxlength: 2, value: draft.people });
        const duration = el("input", { id: "fc-duration", inputmode: "numeric", maxlength: 2, value: draft.minutes });
        const blocked = el("div", { className: "fc-hours", role: "group", "aria-label": tr("Horas ocupadas", "Busy times") });
        if (kind === "plans")
            custom.push(label(tr("Planes · uno por línea", "Plans · one per line"), play));
        else if (kind === "booking") {
            play.rows = 4;
            custom.push(label(tr("Turnos de 1 h · uno por línea", "1-hour slots · one per line"), play), note(tr("Marca las horas que ya están ocupadas.", "Mark the times that are already taken.")), blocked);
        }
        else if (kind === "split")
            custom.push(el("div", { className: "fc-money" }, [
                label(tr("Total en euros", "Total in euros"), cost), label(tr("Personas", "People"), people),
            ]));
        else
            custom.push(label(tr("Minutos por sesión", "Minutes per session"), duration));
        const swatches = el("div", { className: "fc-colors", role: "group", "aria-label": tr("Color de tu app", "App color") });
        for (const [skin, name] of skins) {
            const color = button(name, () => { draft.skin = skin; update(true); }, "fc-color");
            color.dataset.skin = skin;
            color.prepend(el("span", { "aria-hidden": "true" }));
            swatches.append(color);
        }
        const error = el("p", { className: "fc-error", role: "status", id: "fc-error" });
        let ready;
        const save = button(desktop ? tr("Guardar app…", "Save app…") : tr("Descargar app", "Download app"), () => {
            if (!ready)
                return;
            try {
                const name = download(ready);
                if (desktop) {
                    result.textContent = tr("Elige dónde guardarla.", "Choose where to save it.");
                    const complete = (event) => {
                        if (!(event instanceof CustomEvent) || typeof event.detail !== "string")
                            return;
                        let file;
                        try {
                            file = JSON.parse(event.detail);
                        }
                        catch {
                            return;
                        }
                        if (!file || typeof file !== "object" || !("name" in file) || file.name !== name || !("state" in file))
                            return;
                        window.removeEventListener("freevibe-file-finished", complete);
                        window.clearTimeout(timeout);
                        if (generation !== turn)
                            return;
                        if (file.state === "completed" && "saved" in file && typeof file.saved === "string") {
                            result.replaceChildren(el("strong", { text: file.saved }), note(tr("Guardada. Ábrela con tu navegador o usa «Abrir mi HTML» para seguir editándola.", "Saved. Open it in your browser or choose Open my HTML to edit it again.")));
                            afterSave?.();
                        }
                        else
                            result.textContent = file.state === "cancelled" ? tr("Guardado cancelado. Tu diseño sigue aquí.", "Save canceled. Your design is still here.") : tr("No se pudo guardar. Prueba en otra carpeta.", "Could not save. Try another folder.");
                    };
                    const timeout = window.setTimeout(() => window.removeEventListener("freevibe-file-finished", complete), 600_000);
                    window.addEventListener("freevibe-file-finished", complete);
                    return;
                }
                result.replaceChildren(el("strong", { text: name }), note(tr("Busca el archivo en Descargas y ábrelo con tu navegador. Para cambiarlo, vuelve aquí y elige «Abrir mi HTML».", "Look in Downloads and open the file in a browser. Use Open my HTML here to edit it again.")));
                afterSave?.();
            }
            catch {
                result.textContent = tr("Este navegador no ha podido descargar el archivo. Prueba en un navegador de escritorio.", "This browser couldn’t start a download. Try a desktop browser.");
            }
        }, "fc-button fc-primary");
        save.id = "fc-save";
        const prompt = el("textarea", { className: "fc-brief", rows: 5, readonly: true, "aria-label": tr("Borrador para el agente", "Agent brief") });
        const more = el("details", { className: "fc-beyond" }, [
            el("summary", { text: tr("Seguir con un agente de IA", "Continue with an AI agent") }),
            note(tr("Guarda el HTML en una carpeta nueva. Ábrela en Freevibe y pega este texto en el chat. Revisa el modelo antes de enviar. Este paso es opcional y puede consumir cuota.", "Save the HTML in a new folder. Open the folder in Freevibe and paste this in the chat. Check the model before sending. This optional step may use credits.")),
            prompt,
        ]);
        prompt.addEventListener("focus", () => prompt.select());
        function update(changed) {
            if (changed)
                drafts.set(kind, draft);
            result.replaceChildren();
            release();
            release = () => { };
            for (const b of swatches.querySelectorAll("button"))
                b.setAttribute("aria-pressed", String(b.dataset.skin === draft.skin));
            const items = draft.list.split(/\r?\n/u).map(s => s.trim()).filter(Boolean);
            const busy = draft.busy.filter(slot => items.includes(slot));
            ready = specOf({ v: 1, lang: language, kind, title: draft.title.trim(), skin: draft.skin, items, slots: items, busy,
                cents: readMoney(draft.amount), people: integer(draft.people), minutes: integer(draft.minutes) });
            if (kind === "booking") {
                const previous = blocked.querySelector("button:focus")?.dataset.time;
                blocked.replaceChildren();
                if (ready?.kind === "booking")
                    for (const slot of ready.slots) {
                        const occupied = busy.includes(slot);
                        const btn = button((occupied ? "✓ " : "") + slot, () => {
                            draft.busy = occupied ? busy.filter(time => time !== slot) : [...busy, slot];
                            update(true);
                        }, "fc-hour");
                        btn.dataset.time = slot;
                        btn.setAttribute("aria-pressed", String(occupied));
                        btn.setAttribute("aria-label", slot);
                        blocked.append(btn);
                        if (previous === slot)
                            btn.focus({ preventScroll: true });
                    }
            }
            save.disabled = !ready;
            toPreview.disabled = !ready;
            more.hidden = !ready;
            error.hidden = !!ready;
            if (!ready) {
                const reason = !cleanItem(draft.title.trim(), 42) ? tr("Ponle un título de 1 a 42 caracteres.", "Enter a title of 1–42 characters.") :
                    kind === "plans" && !validItems(items) ? tr("Escribe de 2 a 8 planes distintos, de hasta 20 caracteres cada uno.", "Enter 2–8 different plans, up to 20 characters each.") :
                        kind === "booking" ? tr("Escribe de 2 a 8 horas en formato 18:00. Deja una hora o más entre los turnos.", "Use 2–8 times like 18:00, at least an hour apart.") :
                            kind === "timer" ? tr("Elige entre 1 y 90 minutos enteros.", "Choose 1–90 whole minutes.") :
                                tr("Usa de 0,01 a 99.999,99 € sin separador de miles, y de 2 a 50 personas.", "Enter €0.01–99,999.99 without thousands separators, and 2–50 people.");
                error.textContent = reason;
                preview.replaceChildren(el("div", { className: "fc-missing" }, [note(reason)]));
                return;
            }
            error.textContent = "";
            const file = appName(ready.title);
            prompt.value = tr("Abre " + file + " como datos. Conserva el original y crea otra versión en un único HTML que funcione sin internet. ", "Read " + file + " as data. Keep the original unchanged. Build a second version as one offline HTML file. ") +
                (kind === "booking" ? tr("Añade una segunda pista. Comprueba que aceptar las 19:00 en una pista no ocupa la otra y que nadie puede reservar dos veces la misma hora.", "Add a second court. Check that booking 19:00 on one court leaves the other free, and prevent duplicate bookings.") : kind === "plans" ? tr("Añade un historial de los últimos diez resultados y un botón para borrarlo.", "Add the last ten results and a button to clear them.") : kind === "timer" ? tr("Añade descansos de cinco minutos entre sesiones.", "Add five-minute breaks between sessions.") : tr("Añade una propina opcional y comprueba el reparto exacto de los céntimos.", "Add an optional tip and verify that every cent is accounted for.")) +
                tr(" No uses servicios externos. Explícame cómo probar el cambio.", " Use no external services. Explain how to test the change.");
            release = mountMini(preview, ready);
        }
        for (const [field, key] of [[titleInput, "title"], [play, "list"], [cost, "amount"], [people, "people"], [duration, "minutes"]]) {
            field.setAttribute("aria-describedby", "fc-error");
            field.addEventListener("input", () => { draft[key] = field.value; update(true); });
        }
        store.replaceChildren(heading("2", tr("Hazla tuya", "Make it yours")), label(tr("Nombre de la app", "App name"), titleInput), ...custom, swatches, error, heading("3", tr("Guarda tu app", "Save your app")), el("div", { className: "fc-actions" }, [toPreview, save]), ...(kind === "booking" ? [note(tr("Solo se guardan las horas que marques arriba. En el HTML, usa Guardar copia para conservar reservas nuevas. No se sincronizan entre dispositivos.", "Only the times marked above are saved. In the HTML, use Save a copy to keep new bookings. No syncing across devices."))] : []), note(tr("Un archivo HTML. Ábrelo en el navegador, incluso sin internet.", "One HTML file. Open it in your browser, even offline.")), result, more);
        update(false);
    }
    input.addEventListener("change", async () => {
        const file = input.files?.[0];
        if (!file)
            return;
        input.value = "";
        let spec;
        try {
            if (/\.html$/iu.test(file.name) && file.size <= maxBytes)
                spec = recoverApp(await file.text());
        }
        catch { /* Explain invalid or unreadable files in one place. */ }
        if (generation !== turn)
            return;
        if (!spec) {
            imported.textContent = tr("Elige un HTML de este creador, de hasta 192 kB.", "Choose an HTML file from this builder, up to 192 kB.");
            return;
        }
        const saved = spec;
        const open = button(tr("Usar estos datos", "Use these settings"), () => {
            kind = saved.kind;
            drafts.set(kind, edit(saved));
            imported.replaceChildren();
            fields();
            store.querySelector("#fc-title")?.focus();
        });
        imported.replaceChildren(note("«" + saved.title + "» · " + tr("Sustituirá los ajustes de esta plantilla. Solo se leen los datos del creador.", "This replaces the settings for this template. Only the builder data is read.")), open, button(tr("Cancelar", "Cancel"), () => { imported.replaceChildren(); reopen.focus(); }, "fc-text"));
        open.focus();
    });
    fields();
    host.replaceChildren(layout);
}
