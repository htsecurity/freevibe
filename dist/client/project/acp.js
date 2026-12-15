import { planePost } from "../api.js";
import { clientLabel, clientSite, official } from "../direct/clients.js";
import { badge } from "../direct/badge.js";
import { el, byId } from "../dom.js";
import { localized } from "../i18n.js";
import { tr } from "./pair-ui.js";
import { disposeDials } from "./agent-light.js";
import { addSoundSwitch } from "./agent-click.js";
import { dial } from "./agent-dial.js";
import { isRecord } from "./wire-check.js";
export const isClient = (value) => value === "grok" || value === "agy" || value === "muse" || value === "opencode";
const validId = (id) => typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9+.@_:/()-]{0,135}$/u.test(id);
function catalogOf(value) {
    const valid = (items, max = 100) => Array.isArray(items) && items.length <= max && items.every(i => isRecord(i) && validId(i.id) && typeof i.name === "string" && i.name.length <= 136);
    if (!isRecord(value) || !valid(value.models, 1024) || !valid(value.levels))
        return;
    if (value.model !== undefined && !validId(value.model) || value.level !== undefined && !validId(value.level))
        return;
    return { ...(value.images === true ? { images: true } : {}), models: value.models, levels: value.levels, ...(value.model ? { model: value.model } : {}), ...(value.level ? { level: value.level } : {}) };
}
const statusOf = (v) => isRecord(v) && typeof v.status === "string" && ["ready", "signed-out", "missing", "disabled", "unknown", "api"].includes(v.status) ? v.status : undefined;
function levelName(item) {
    if (!item)
        return tr("Del cliente", "Client");
    const names = {
        auto: ["Auto", "Auto"], minimal: ["Mínimo", "Minimal"], min: ["Mínimo", "Min"], none: ["Sin extra", "None"],
        low: ["Bajo", "Low"], medium: ["Medio", "Medium"], high: ["Alto", "High"], xhigh: ["Muy alto", "Extra high"],
        default: ["Estándar", "Default"], max: ["Máximo", "Max"], persistent: ["Persistente", "Persistent"],
    };
    const id = item.name.trim().toLowerCase();
    const name = Object.hasOwn(names, id) ? names[id] : undefined;
    return name ? tr(...name) : item.name;
}
const grantOf = (v) => isRecord(v) && typeof v.grant === "string" && /^[A-Za-z0-9_-]{43}$/u.test(v.grant) ? v.grant : undefined;
const action = (text, work, cls = "") => {
    const button = el("button", { type: "button", className: cls, text });
    button.addEventListener("click", work);
    return button;
};
export function initAcp(choose) {
    const opener = byId("proj-acp-model", HTMLButtonElement);
    const dialog = byId("agent-acp", HTMLDialogElement);
    addSoundSwitch(dialog);
    const title = byId("agent-acp-title", HTMLElement);
    const body = byId("agent-acp-body", HTMLElement);
    const close = () => dialog.close();
    // The provider item that opened this dialog disappears with the picker.
    // Restore focus synchronously, including after Check has replaced the focused button.
    const backToEditor = () => {
        if (!dialog.open)
            return;
        close();
        if (!document.querySelector("dialog[open]"))
            byId("proj-prompt", HTMLTextAreaElement).focus({ preventScroll: true });
    };
    dialog.addEventListener("cancel", event => {
        event.preventDefault();
        backToEditor();
    });
    byId("agent-acp-close", HTMLButtonElement).addEventListener("click", backToEditor);
    let current;
    let selection;
    const imageGrants = new WeakSet();
    let name = "", rev = 0, visibleClient = "";
    const scoped = new Map();
    const keyOf = (s) => s.pid + "/" + s.session;
    dialog.addEventListener("close", () => { if (!dialog.open) {
        rev++;
        disposeDials(body);
    } });
    function leave() {
        const prev = selection;
        if (current)
            scoped.delete(keyOf(current));
        if (prev && current)
            void planePost("/app/api/projects/" + current.pid + "/acp", { action: "leave", who: prev.who, sessionId: current.session, grant: prev.grant }, v => isRecord(v) && v.removed === true ? true : undefined);
        selection = undefined;
        name = "";
    }
    function render(next, who) {
        if (next?.pid !== current?.pid || next?.session !== current?.session || next?.sandbox !== current?.sandbox || next?.plan !== current?.plan) {
            // Navigating to a different project must not revoke the active turn in the first one.
            if (next && current && keyOf(next) === keyOf(current))
                leave();
            const prior = next && !next.sandbox && !next.plan ? scoped.get(keyOf(next)) : undefined;
            selection = prior?.selection.who === who ? prior.selection : undefined;
            name = selection && prior ? prior.name : "";
            rev++;
            if (dialog.open)
                close();
        }
        else if (selection && selection.who !== who)
            leave();
        current = next;
        visibleClient = who;
        opener.hidden = !next || !isClient(who);
        if (!opener.hidden)
            opener.textContent = (selection?.who === who ? name : tr("Elegir modelo", "Choose model")) + " ▾";
    }
    async function open(who) {
        const ctx = current;
        if (!ctx || dialog.open)
            return;
        const generation = ++rev, scopeKey = keyOf(ctx);
        const valid = () => dialog.open && generation === rev;
        title.textContent = official(who) + " · " + tr("Tu sesión", "Your session");
        const path = "/app/api/projects/" + ctx.pid + "/acp";
        const line = el("p", { className: "agent-plan-note", role: "status" });
        const content = el("div", { className: "acp-content" });
        body.replaceChildren(line, content);
        dialog.showModal();
        const paragraph = (text) => el("p", { text });
        const buttons = (...items) => el("div", { className: "addon-row" }, items);
        const back = action(tr("Cancelar", "Cancel"), backToEditor);
        const returnToTask = action(tr("Volver al mensaje", "Back to message"), backToEditor);
        if (ctx.sandbox || ctx.plan || !ctx.session) {
            line.textContent = ctx.plan ? tr("Cambia Solo lectura por Preguntar para usar el agente oficial.", "Switch Read only to Ask to use this agent.") :
                tr("Abre una conversación en una carpeta fuera del entorno aislado.", "Open a conversation in a folder outside the sandbox.");
            content.append(back);
            return;
        }
        const sessionId = ctx.session;
        let busy = false;
        const send = async (params, decode, message) => {
            if (busy || !valid())
                return;
            busy = true;
            content.inert = true;
            line.textContent = message;
            const result = await planePost(path, { who, ...params }, decode);
            busy = false;
            content.inert = false;
            if (!valid())
                return;
            if (!result.ok) {
                line.textContent = result.message ? localized(result.message) : tr("El cliente no respondió. Comprueba la conexión.", "The client didn't respond. Check the connection.");
                return;
            }
            line.textContent = "";
            return result.data;
        };
        const again = action(tr("Comprobar", "Check"), () => void connect(false));
        const label = official(who);
        const explicit = who === "muse" || who === "opencode";
        async function connect(login) {
            const status = await send(login ? { action: "login", confirm: true } : { action: "status" }, statusOf, login ? tr("Completa el acceso en el navegador…", "Complete sign-in in your browser…") : tr("Comprobando la sesión…", "Checking sign-in…"));
            if (!valid())
                return;
            if (status === "ready") {
                await list(selection?.who === who ? selection.model : undefined);
                return;
            }
            if (status === undefined) {
                content.replaceChildren(buttons(again, back));
                return;
            }
            const install = status === "missing";
            line.textContent = badge(status);
            const note = install ? tr("Instala el cliente oficial en este ordenador y vuelve a comprobarlo.", "Install the official client on this computer, then check again.") :
                who === "muse" ? tr(status === "api" ? "Muse está usando una clave de API. Comprueba tu suscripción en el cliente antes de continuar." : "Inicia sesión con muse login en el cliente oficial y pulsa Comprobar. Necesitas una versión con ACP habilitado.", status === "api" ? "Muse is using an API key. Check your subscription in the client before continuing." : "Sign in with muse login in the official client, then check again. A version with ACP enabled is required.") :
                    who === "opencode" ? tr("Actualiza OpenCode y usa /connect en el cliente para escoger tu proveedor. Después pulsa Comprobar.", "Update OpenCode and use /connect in the client to choose a provider. Then check again.") :
                        tr("El acceso se hace en el cliente oficial. Freevibe no recibe tu contraseña.", "Sign in through the official client. Freevibe never sees your password.");
            const act = status === "signed-out" && !explicit ? action(tr("Iniciar sesión", "Sign in"), () => void connect(true), "primary") :
                el("a", { href: clientSite(who, true), rel: "noreferrer noopener", target: "_blank", text: tr("Instalación oficial ↗", "Official setup ↗") });
            content.replaceChildren(paragraph(note), buttons(act, again, returnToTask), el("a", { href: "#/crear", text: tr("Plantillas sin cuenta", "Templates without an account") }));
            if (document.activeElement === document.body || document.activeElement === dialog)
                returnToTask.focus({ preventScroll: true });
        }
        let query = "";
        async function list(model) {
            disposeDials(content);
            const data = await send({ action: "models", model }, catalogOf, tr("Leyendo los modelos de tu cuenta…", "Reading your account models…"));
            if (!valid())
                return;
            if (!data || model && data.model !== model) {
                if (!line.textContent)
                    line.textContent = tr("El cliente no confirmó el modelo. Vuelve a comprobarlo.", "The client did not confirm the model. Check again.");
                content.replaceChildren(buttons(again, back));
                return;
            }
            line.textContent = who === "opencode" ? tr("Cliente disponible. Elige un proveedor y comprueba su precio.", "Client available. Choose a provider and check its price.") :
                who === "muse" ? tr("Muse Code · Cuota de suscripción detectada. Conexión experimental.", "Muse Code · Subscription allowance detected. Experimental connection.") :
                    tr("Conectado a ", "Connected to ") + label;
            const selected = model ?? (explicit ? undefined : data?.model);
            const modelName = data?.models.find(x => x.id === selected)?.name ?? tr("Modelo del cliente", "Client default");
            const levels = data?.levels ?? [];
            let level = selection?.who === who && selected === selection.model && levels.some(x => x.id === selection?.level) ? selection.level : undefined;
            const settings = el("div", { className: "acp-settings" });
            const long = data.models.length > 6;
            const tuning = el("div", { className: "acp-tuning" });
            if (data?.models.length) {
                const picks = el("div", { className: "acp-models", role: "group", "aria-label": tr("Modelo", "Model") });
                if (!selected && !explicit)
                    picks.append(el("small", { text: tr("Si no eliges, se usará la selección del cliente.", "Defaults to the client's current selection.") }));
                const direct = (entry) => explicit ? true : who === "grok" ? /^grok[- ]/iu.test(entry.id) : /^gemini[- ]/iu.test(entry.id);
                const first = data.models.filter(direct);
                const more = data.models.filter(m => !direct(m));
                let position = 0;
                for (const entry of [...first, ...more]) {
                    if (position === 0 || position === first.length) {
                        const name = position === first.length ? tr("Otros modelos · Comprueba el coste", "Other models · Check pricing") : clientLabel(who);
                        picks.append(el("h3", { text: name }));
                    }
                    ++position;
                    const pick = action(entry.name, () => { if (selected !== entry.id)
                        void list(entry.id); });
                    if (long && who === "opencode" && entry.name.includes(" / ")) {
                        const [source, ...rest] = entry.name.split(" / ");
                        pick.replaceChildren(el("span", { text: source }), el("strong", { text: rest.join(" / ") }));
                    }
                    pick.setAttribute("aria-pressed", String(entry.id === selected));
                    pick.dataset.clientModel = entry.id;
                    picks.append(pick);
                }
                if (long) {
                    const label = tr("Buscar un modelo", "Find a model");
                    const search = el("input", { type: "search", className: "agent-filter", placeholder: label, "aria-label": label });
                    const empty = el("p", { role: "status", text: tr("Sin coincidencias.", "No matches."), hidden: true });
                    search.value = query;
                    const filter = () => {
                        query = search.value;
                        const value = query.trim().toLowerCase();
                        for (const item of picks.querySelectorAll("button"))
                            item.hidden = !((item.dataset.clientModel + " " + item.textContent).toLowerCase().includes(value));
                        for (const h of picks.querySelectorAll("h3"))
                            h.hidden = !!value;
                        empty.hidden = !!picks.querySelector("button:not([hidden])");
                        picks.scrollTop = 0;
                    };
                    search.addEventListener("input", filter);
                    filter();
                    settings.append(search, empty);
                }
                settings.append(picks);
            }
            else
                settings.append(paragraph(tr("Se usará el modelo activo de " + label + ". El cliente no ha dado una lista.", "The current model in " + label + " will be used. No catalog was returned.")));
            if (selected && levels.length && levels.length <= 7) {
                const lookup = (id) => levelName(levels.find(x => x.id === id));
                tuning.append(el("div", { className: "acp-dials" }, [dial("effort", tr("Razonamiento", "Reasoning"), levels.map(x => x.id), level, lookup, x => { level = x; }, { client: true, model: modelName, reset: tr("Volver al ajuste del cliente", "Reset to client default") })]));
            }
            else if (selected && levels.length) {
                const select = el("select", { "aria-label": tr("Razonamiento", "Reasoning") }, [
                    el("option", { value: "", text: levelName() }), ...levels.map(item => el("option", { value: item.id, text: levelName(item) })),
                ]);
                select.value = level ?? "";
                select.addEventListener("change", () => { level = levels.find(entry => entry.id === select.value)?.id; });
                tuning.append(el("label", { className: "acp-select-level" }, [tr("Razonamiento", "Reasoning"), select]));
            }
            const note = paragraph(tr(label + " recibe tu tarea y el chat. Según sus permisos, puede editar sin preguntar. Usa cuota y puede tener coste.", label + " receives your task and chat. Its permissions may allow edits without asking. Uses quota and may cost extra."));
            if (who === "opencode")
                note.prepend(tr("OpenCode puede usar tu clave de API. Si «Use balance» está activo, puede gastar saldo al agotar la cuota. ", "OpenCode may use your API key. If Use balance is enabled, it may draw on your balance after quota runs out. "));
            const use = action(tr("Usar en esta conversación", "Use in this conversation"), async () => {
                const options = { ...(selected ? { model: selected } : {}), ...(level ? { level } : {}) };
                const grant = await send({ action: "use", confirm: true, sessionId, ...options }, grantOf, tr("Confirmando…", "Confirming…"));
                if (!grant || !valid())
                    return;
                selection = { who, grant, ...options };
                if (data.images)
                    imageGrants.add(selection);
                name = [modelName, level ? levelName(levels.find(x => x.id === level)) : undefined].filter(Boolean).join(" · ");
                scoped.set(scopeKey, { name, selection });
                close();
                choose(who);
            }, "primary");
            use.id = "agent-acp-use";
            use.disabled = explicit && !selected;
            const leaveClient = action(tr("Desconectar de esta conversación", "Disconnect from this conversation"), () => {
                leave();
                close();
                choose("freevibe");
            });
            const selectionNote = el("span", { text: explicit && !selected ? label : tr("Seleccionado", "Selected") });
            const selectedLabel = el("div", { className: "acp-choice" }, [
                el("strong", { text: explicit && !selected ? tr("Elige un modelo", "Choose a model") : modelName }),
                selectionNote,
            ]);
            if (who === "grok" && (!selected || !/^grok[- ]/iu.test(selected))) {
                selectedLabel.dataset.cost = "true";
                selectionNote.textContent = tr("Puede usar créditos aparte", "May use separate credits");
            }
            disposeDials(content);
            const controls = buttons(...(selection?.who === who ? [leaveClient] : []), back, use);
            if (long) {
                tuning.prepend(selectedLabel);
                tuning.append(note);
                content.replaceChildren(el("div", { className: "acp-columns" }, [settings, tuning]), controls);
            }
            else
                content.replaceChildren(selectedLabel, settings, tuning, note, controls);
            const active = content.querySelector('.acp-models [aria-pressed="true"]');
            if (model)
                active?.focus({ preventScroll: true });
            active?.scrollIntoView({ block: "nearest" });
        }
        await connect(false);
    }
    opener.addEventListener("click", () => { if (isClient(visibleClient))
        void open(visibleClient); });
    return { render, open, leave, choice: () => selection, images: () => !!selection && imageGrants.has(selection) };
}
