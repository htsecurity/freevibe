import { imported, from, importAction, result as importResult, summaryCard } from "./addon-import.js";
import { planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { lang, localized } from "../i18n.js";
import { isRecord } from "./wire-check.js";
const key = (v) => typeof v === "string" && /^[a-f0-9]{32}$/u.test(v);
function skill(v, preview = false) {
    return isRecord(v) && (preview || key(v.id)) && typeof v.name === "string" && typeof v.description === "string"
        && typeof v.revision === "string" && /^[a-f0-9]{12}$/u.test(v.revision);
}
function server(v) {
    return isRecord(v) && key(v.id) && typeof v.name === "string" && typeof v.endpoint === "string" && typeof v.version === "string" && typeof v.lastCheck === "number"
        && Array.isArray(v.tools) && v.tools.every(t => isRecord(t) && typeof t.name === "string" && typeof t.description === "string");
}
function shelf(v) {
    if (!isRecord(v) || typeof v.native !== "boolean" || typeof v.enabled !== "boolean" || !Array.isArray(v.skills) || !Array.isArray(v.servers)
        || !v.skills.every(item => skill(item)) || !v.servers.every(server))
        return;
    const links = v.links ?? [];
    if (!Array.isArray(links) || !links.every(imported))
        return;
    return { links, skills: v.skills, servers: v.servers, enabled: v.enabled, native: v.native };
}
const tr = (es, en) => lang() === "es" ? es : en;
const text = (value) => el("p", { text: value });
const title = (value) => el("h3", { text: value, tabindex: -1 });
function button(label, action, cls = "") {
    const b = el("button", { type: "button", className: cls, text: label });
    b.addEventListener("click", () => void action());
    return b;
}
const row = (...nodes) => el("div", { className: "addon-row" }, nodes);
function sample() {
    return lang() === "es" ? [
        "---", "name: Revisión antes de entregar", "description: Busca un fallo que se escape a las pruebas habituales.", "---",
        "Elige un caso normal, uno justo en el límite y uno que debería rechazarse.",
        "Comprueba si se ha omitido alguna prueba. Usa datos inventados.",
        "Distingue lo que has verificado de lo que falta por confirmar. Sugiere el cambio más pequeño posible.",
    ].join("\n") : [
        "---", "name: Before shipping", "description: Look for a bug that the usual checks might miss.", "---",
        "Choose a regular case, one right at the boundary, and one that should be refused.",
        "Check for skipped tests. Use fictional data.",
        "Separate what you verified from what is still uncertain. Suggest the smallest possible change.",
    ].join("\n");
}
/** Selected only for the next task. Never persist the prompt, file or MCP bearer in browser storage. */
export function initAddons(projectId = () => undefined, changed) {
    const launch = byId("addons-open", HTMLButtonElement);
    const label = byId("addons-label", HTMLElement);
    const picked = byId("addons-picked", HTMLElement);
    const dialog = byId("addons", HTMLDialogElement);
    const body = byId("addons-body", HTMLElement);
    const status = byId("addons-status", HTMLElement);
    const skills = byId("addons-skills", HTMLButtonElement);
    const mcp = byId("addons-mcp", HTMLButtonElement);
    let tab = "skills";
    let library = { links: [], skills: [], servers: [], native: false, enabled: false };
    let report;
    let active;
    let attached;
    let context = "", reason = "", generation = 0, busy = false;
    const note = (s, error = false) => { status.textContent = s; status.dataset.state = error ? "error" : "info"; };
    function show(...items) {
        body.replaceChildren(...items);
        dialog.scrollTop = 0;
        body.querySelector("h3")?.focus({ preventScroll: true });
    }
    function chips() {
        const n = library.servers.length;
        label.textContent = "Skills · MCP" + (n ? " (" + n + ")" : "");
        launch.title = tr("Añadir instrucciones o conectar herramientas", "Add instructions or connect tools");
        launch.dataset.connected = String(n > 0);
        picked.replaceChildren();
        picked.hidden = !active && !attached;
        if (!picked.hidden)
            picked.append(el("small", { text: tr("Solo este mensaje", "This message only") }));
        const chip = (name, clear) => {
            const b = button(name + "  ×", () => { clear(); chips(); launch.focus(); });
            b.setAttribute("aria-label", tr("Quitar del mensaje · ", "Remove from message · ") + name);
            b.title = b.getAttribute("aria-label") ?? "";
            picked.append(b);
        };
        if (active)
            chip(active.name, () => { active = undefined; });
        if (attached)
            chip(attached.name + " · " + attached.tool, () => { attached = undefined; });
        changed?.();
    }
    function finish() { chips(); dialog.close(); byId("proj-prompt", HTMLTextAreaElement).focus(); }
    function lock(value) {
        busy = value;
        skills.disabled = mcp.disabled = value;
        body.inert = value;
        body.setAttribute("aria-busy", String(value));
    }
    async function send(input, check, word = tr("Comprobando…", "Checking…")) {
        if (busy || !dialog.open)
            return;
        const rev = ++generation;
        lock(true);
        note(word);
        const pid = projectId();
        const result = await planePost("/app/api/addons", pid && isRecord(input) ? { ...input, pid } : input, check);
        if (rev !== generation || !dialog.open)
            return;
        lock(false);
        note("");
        if (!result.ok) {
            note(result.message ? localized(result.message) : tr("No se pudo completar. Comprueba los datos.", "Could not complete the request. Check the details."), true);
            return;
        }
        return result.data;
    }
    const back = () => button(tr("Volver", "Back"), () => load());
    async function read(source, item, link) {
        const value = await send(source ? { action: "preview", source } : link ? { action: "review", id: link.id } : { action: "read", id: item?.id }, v => skill(v, !!source) && typeof v.body === "string" ? v : undefined);
        if (!value)
            return;
        const use = button(source ? tr("Guardar y usar", "Save and use") : tr("Usar en mi mensaje", "Use in message"), async () => {
            const saved = source ? await send({ action: "save", source, revision: value.revision }, v => skill(v) ? v : undefined) : value;
            if (saved) {
                active = saved;
                finish();
            }
        }, "primary");
        use.id = "addons-use";
        const actions = row(back());
        if (source)
            actions.append(button(tr("Solo guardar", "Save only"), async () => {
                if (await send({ action: "save", source, revision: value.revision }, v => skill(v) ? v : undefined))
                    void load(tr("Copia guardada en este equipo.", "Saved a local copy."));
            }));
        actions.append(use);
        show(title(value.name), text(value.description), el("pre", { tabindex: "0", text: value.body }), link ? text(from(link) + tr(" · Solo se comparte este texto en el próximo mensaje.", " · Only this text is shared on the next message.")) : text(tr("Al usarla, estas instrucciones se envían al modelo con tu próxima tarea. La importación solo guarda texto en tu equipo.", "When you use it, these instructions go to the model with your next task. Importing only saves text on this computer.")), actions);
    }
    async function importFile(list, folder) {
        if (!list?.length)
            return;
        const files = Array.from(list).filter(f => !folder || f.webkitRelativePath.split("/").length === 2 && f.name.toLowerCase() === "skill.md");
        const file = files[0];
        if (files.length !== 1 || !file || !/\.md$/iu.test(file.name) || file.size > 32 * 1024)
            return note(tr("Elige un archivo Markdown de hasta 32 KB o una carpeta con SKILL.md en la raíz.", "Choose a Markdown file up to 32 KB or a folder with SKILL.md at its root."), true);
        const rev = generation;
        try {
            const source = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
            if (!source.trim())
                throw Error();
            if (rev === generation && dialog.open)
                await read(source);
        }
        catch {
            note(tr("No se pudo leer el archivo. Usa texto UTF-8.", "Could not read the file. Use UTF-8 text."), true);
        }
    }
    function addSkills() {
        const file = (folder) => {
            const input = el("input", { type: "file", accept: folder ? undefined : ".md", hidden: true });
            if (folder)
                input.setAttribute("webkitdirectory", "");
            input.id = folder ? "addons-dir" : "addons-file";
            input.addEventListener("change", () => { void importFile(input.files, folder); input.value = ""; });
            return input;
        };
        const f = file(false), d = file(true);
        const items = library.skills.map(s => {
            const use = button(s.id === active?.id ? tr("Quitar del mensaje", "Unselect") : tr("Usar", "Use"), () => { active = s.id === active?.id ? undefined : s; finish(); }, "primary");
            const remove = button(tr("Quitar copia", "Remove copy"), () => {
                const yes = button(tr("Quitar de Freevibe", "Remove from Freevibe"), async () => {
                    if (await send({ action: "remove", id: s.id }, v => isRecord(v) && v.removed === true ? true : undefined)) {
                        if (active?.id === s.id)
                            active = undefined;
                        chips();
                        await load(tr("Copia retirada. El original se conserva.", "Removed the copy. Original kept."));
                    }
                });
                show(title(s.name), text(tr("Solo se eliminará la copia de Freevibe. Tu archivo original se conserva.", "Only the Freevibe copy will be removed. Your original file is kept.")), row(back(), yes));
            });
            return el("article", {}, [el("strong", { text: s.name }), text(s.description), el("small", { text: "#" + s.revision }),
                row(button(tr("Ver instrucciones", "Read instructions"), () => read(undefined, s)), remove, use)]);
        });
        show(title(tr("Dale instrucciones a tu agente", "Give your agent instructions")), text(tr("Una skill es una receta de trabajo. Revísala y añádela solo al mensaje que elijas.", "A skill is a set of instructions. Review it and add it to one message at a time.")), row(button(tr("Añadir SKILL.md", "Add SKILL.md"), () => f.click(), "primary"), button(tr("Elegir carpeta", "Choose folder"), () => d.click()), button(tr("Probar ejemplo", "Try example"), () => read(sample()))), f, d, ...linked(true), ...items);
    }
    async function scan() {
        const outcome = await send({ action: "import" }, importResult, tr("Buscando en este equipo…", "Searching this computer…"));
        if (outcome) {
            report = outcome;
            await load();
        }
    }
    async function reviewServer(link) {
        const definition = await send({ action: "inspect", id: link.id }, v => imported(v) ? v : undefined);
        if (!definition)
            return;
        const local = definition.kind === "stdio";
        if (definition.state === "setup") {
            show(title(link.name), text(from(link)), text(tr("El original necesita permisos, parámetros o credenciales que Freevibe no copia. Revisa el proveedor y configura una conexión nueva si es compatible.", "The source needs permissions, parameters or credentials Freevibe does not copy. Check the provider and set up a new connection if supported.")), row(back(), button(tr("Configurar manualmente", "Set up manually"), () => configuration(local), "primary")));
            return;
        }
        const token = el("input", { type: "password", id: "addons-once", autocomplete: "new-password", maxlength: 4096, required: definition.state === "auth", spellcheck: "false" });
        const go = el("button", { type: "submit", id: "addons-activate", className: "primary", text: local ? tr("Revisar programa", "Review program") : tr("Conectar y probar", "Connect and test") });
        const form = el("form", { autocomplete: "off" }, [
            text(from(link)),
            ...(local ? [text(tr("Revisa el programa y sus argumentos en la siguiente ventana. Solo se ejecutará si lo confirmas.", "Check the program and arguments in the next window. It will only run if you approve."))] :
                [el("pre", { text: definition.url ?? "" }), el("label", {}, [el("span", { text: definition.state === "auth" ? tr("Token de acceso · solo esta sesión", "Access token · this session only") : tr("Token opcional · solo esta sesión", "Optional bearer token · this session only") }), token]),
                    text(tr("Comprueba la dirección antes de conectar. No se reutiliza el inicio de sesión del otro cliente.", "Check the address before connecting. The other client's sign-in is not reused."))]),
            row(back(), go)
        ]);
        form.addEventListener("submit", event => {
            event.preventDefault();
            const bearer = token.value.trim();
            token.value = "";
            void send({ action: "activate", id: link.id, ...(bearer ? { token: bearer } : {}) }, v => server(v) ? v : undefined, tr("Comprobando herramientas…", "Checking tools…"))
                .then(async (s) => { if (s)
                await load(tr("Conectado · ", "Connected · ") + s.name); });
        });
        show(title(link.name), form);
    }
    function linked(isSkill) {
        return library.links.filter(link => (link.kind === "skill") === isSkill && !library.servers.some(s => s.link === link.id)).map(link => {
            const remove = button(tr("Quitar", "Remove"), () => {
                const yes = button(tr("Quitar de Freevibe", "Remove from Freevibe"), async () => {
                    if (await send({ action: "unlink", id: link.id }, v => isRecord(v) && v.removed === true ? true : undefined)) {
                        if (active?.id === link.id)
                            active = undefined;
                        report = undefined;
                        chips();
                        await load(tr("El original sigue en su sitio.", "Original kept."));
                    }
                });
                show(title(link.name), text(tr("Solo se quitará el enlace de Freevibe. El original se conserva.", "Only the Freevibe link will be removed. The original stays in place.")), row(back(), yes));
            });
            const role = isSkill ? tr("Revisar skill", "Review skill") : link.state === "setup" ? tr("Configurar", "Set up") : tr("Conectar", "Connect");
            const use = button(role, () => { report = undefined; return isSkill ? read(undefined, undefined, link) : reviewServer(link); }, "primary");
            use.disabled = !isSkill && !library.enabled;
            const state = isSkill ? tr("Solo instrucciones", "Instructions only") : link.state === "auth" ? tr("Necesita acceso", "Sign-in needed") :
                link.state === "setup" ? tr("Requiere configuración", "Setup needed") : tr("Sin conectar", "Not connected");
            return el("article", { className: "addon-ref", dataset: { source: link.source, state: link.state } }, [
                el("div", {}, [el("strong", { text: link.name }), el("small", { text: from(link) + " · " + (isSkill ? "" : link.kind.toUpperCase() + " · ") + state })]),
                row(remove, use)
            ]);
        });
    }
    async function connect(spec) {
        const value = await send({ action: "connect", server: spec }, v => server(v) ? v : undefined, tr("Conectando y comprobando herramientas…", "Connecting and checking tools…"));
        if (value)
            await load(tr("Conectado · ", "Connected · ") + value.name);
    }
    function configuration(local) {
        note("");
        const name = el("input", { type: "text", required: true, maxlength: 64, placeholder: tr("Mi calendario", "My calendar"), autocomplete: "off" });
        const target = el("input", { type: local ? "text" : "url", required: true, maxlength: local ? 960 : 650, autocomplete: "off", spellcheck: "false", placeholder: local ? tr("Ruta absoluta del programa", "Full path to the executable") : "https://example.org/mcp" });
        const secret = el("input", { type: "password", autocomplete: "new-password", maxlength: 4096, spellcheck: "false", placeholder: tr("Solo si tu servidor lo requiere", "Only if your server needs it") });
        const args = el("textarea", { rows: 3, spellcheck: "false", placeholder: "/…/server.mjs" });
        const field = (s, node) => el("label", {}, [el("span", { text: s }), node]);
        const go = el("button", { type: "submit", className: "primary", text: local ? tr("Revisar antes de iniciar", "Review before running") : tr("Conectar y probar", "Connect and test") });
        const form = el("form", { autocomplete: "off" }, [
            field(tr("Nombre", "Name"), name),
            field(local ? tr("Ejecutable instalado", "Installed executable") : tr("URL del servidor MCP", "MCP server URL"), target),
            local ? field(tr("Argumentos · uno por línea", "Arguments · one per line"), args) : field(tr("Token opcional · solo esta sesión", "Optional bearer token · this session only"), secret),
            text(local ? tr("Usa solo programas de confianza. Se abrirá una confirmación del sistema antes de ejecutar. No pegues secretos.", "Choose trusted programs only. Review the system confirmation before launch. Do not paste secrets.") :
                tr("HTTP con respuestas JSON o eventos. Usa HTTPS excepto en localhost. La sesión termina al desconectar o cerrar Freevibe.", "HTTP with JSON or event streams. Use HTTPS except on localhost. Disconnect or quit Freevibe to end the session.")),
            row(back(), go),
        ]);
        form.addEventListener("submit", event => {
            event.preventDefault();
            const bearer = secret.value.trim();
            secret.value = "";
            const info = { name: name.value.trim() };
            void connect(local ? { ...info, type: "stdio", file: target.value.trim(), args: args.value.split("\n").filter(x => x.length > 0) } : { ...info, type: "http", url: target.value.trim(), ...(bearer ? { token: bearer } : {}) });
        });
        show(title(local ? tr("Servidor local · stdio", "Local server · stdio") : tr("Servidor HTTP", "HTTP server")), form);
    }
    function addTools() {
        const tools = [];
        for (const s of library.servers) {
            const reconnect = button(tr("Probar conexión", "Test connection"), async () => {
                const result = await send({ action: "test", id: s.id }, v => server(v) ? v : undefined);
                if (result)
                    await load(tr("Conexión comprobada · ", "Connection tested · ") + s.name);
                else if (dialog.open)
                    await load(tr("Conexión perdida. Conecta el servidor de nuevo.", "Connection lost. Connect the server again."), true);
            });
            const remove = button(tr("Desconectar", "Disconnect"), async () => {
                if (await send({ action: "disconnect", id: s.id }, v => isRecord(v) && v.removed === true ? true : undefined)) {
                    if (attached?.id === s.id)
                        attached = undefined;
                    chips();
                    await load(tr("Servidor desconectado.", "Server disconnected."));
                }
            });
            const list = el("div", { className: "addon-tools" });
            for (const tool of s.tools) {
                const selected = attached?.id === s.id && attached.tool === tool.name;
                const pick = button(selected ? tr("Quitar", "Remove") : tr("Usar", "Use"), () => {
                    attached = selected ? undefined : { id: s.id, name: s.name, tool: tool.name };
                    finish();
                }, "primary");
                pick.disabled = !!reason || !library.enabled;
                list.append(el("section", {}, [el("div", {}, [el("strong", { text: tool.name }), text(tool.description)]), pick]));
            }
            const now = new Date(s.lastCheck).toLocaleTimeString(lang() === "es" ? "es-ES" : "en-US", { hour: "2-digit", minute: "2-digit" });
            tools.push(el("article", {}, [el("strong", { text: s.name }), el("small", { text: tr("Comprobado a las ", "Checked at ") + now + " · " + s.version }),
                text(s.endpoint), list, row(reconnect, remove)]));
        }
        const items = [title(tr("Conecta una herramienta", "Connect a tool")),
            text(tr("MCP permite que la IA consulte un servicio externo. Elige una herramienta para el próximo mensaje. Verás los datos antes de aprobar cada envío.", "MCP lets the AI consult another service. Pick a tool for your next message. Review the data before approving each call."))];
        if (reason)
            items.push(text(reason));
        if (!library.enabled)
            items.push(text(tr("Activa las herramientas locales en Ajustes.", "Enable local tools in Settings.")));
        else {
            const buttons = [button(tr("Añadir URL", "Add URL"), () => configuration(false), "primary")];
            if (library.native)
                buttons.push(button(tr("Programa local", "Local program"), () => configuration(true)));
            if (!library.servers.some(s => s.type === "demo"))
                buttons.push(button(tr("Probar ejemplo", "Try example"), () => connect({ type: "demo" })));
            items.push(row(...buttons));
        }
        show(...items, ...tools, ...linked(false));
    }
    async function load(message, error = false) {
        const data = await send({ action: "list" }, shelf);
        if (!data)
            return;
        library = data;
        if (active && !data.skills.some(s => s.id === active?.id) && !data.links.some(s => s.id === active?.id))
            active = undefined;
        if (attached && !data.servers.some(s => s.id === attached?.id && s.tools.some(t => t.name === attached?.tool)))
            attached = undefined;
        chips();
        skills.setAttribute("aria-pressed", String(tab === "skills"));
        mcp.setAttribute("aria-pressed", String(tab === "mcp"));
        mcp.textContent = "MCP" + (data.servers.length ? " · " + data.servers.length : "");
        if (tab === "skills")
            addSkills();
        else
            addTools();
        if (data.native) {
            body.prepend(importAction(() => void scan()));
            if (report) {
                const card = summaryCard(report, next => { tab = next; report = undefined; void load(); });
                body.prepend(card);
                card.focus({ preventScroll: true });
            }
            else if (!message)
                body.querySelector("#addons-import")?.focus({ preventScroll: true });
        }
        note(message ?? "", error);
    }
    launch.addEventListener("click", () => {
        if (dialog.open)
            return;
        byId("addons-title", HTMLElement).textContent = tr("Skills y conexiones", "Skills and connections");
        dialog.showModal();
        void load();
    });
    skills.addEventListener("click", () => { report = undefined; tab = "skills"; void load(); });
    mcp.addEventListener("click", () => { report = undefined; tab = "mcp"; void load(); });
    byId("addons-close", HTMLButtonElement).addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => { generation++; report = undefined; lock(false); body.replaceChildren(); note(""); });
    return {
        render(scope, blocked = false) {
            if (context !== scope) {
                if (dialog.open)
                    dialog.close();
                context = scope;
                active = undefined;
                attached = undefined;
                chips();
            }
            reason = blocked ? tr("Para usar MCP selecciona Freevibe o una cuenta con el permiso Preguntar, fuera del entorno aislado.", "For MCP, use Freevibe or a connected account in Ask mode, outside the sandbox.") : "";
        },
        values() { return { ...(active ? { skill: active.id } : {}), ...(attached ? { mcp: { id: attached.id, tool: attached.tool } } : {}) }; },
        sent(prev) {
            if (prev.skill === active?.id)
                active = undefined;
            if (prev.mcp?.id === attached?.id && prev.mcp?.tool === attached?.tool)
                attached = undefined;
            chips();
        },
    };
}
