import { totalmem } from "node:os";
import { entryChars, estimateTokens } from "../../agent/context.js";
import { showOllamaModel } from "../../agent/gateway/ollama-live.js";
import { deriveAgentRoutes, isLocalOllamaModel } from "../../agent/gateway/agent-routes.js";
import { configureCommand } from "../../commands/configure.js";
import { doctorCommand } from "../../commands/doctor.js";
import { probeGateway, startCommand, stopCommand } from "../../commands/gateway.js";
import { ideCommand } from "../../commands/ide.js";
import { keysCommand, keyRows } from "../../commands/keys.js";
import { setupCommand } from "../../commands/setup.js";
import { testCommand } from "../../commands/test.js";
import { groupItems, TOOL_GROUPS } from "../../commands/tools.js";
import { updateCommand } from "../../commands/update.js";
import { findTarget } from "../../configure/registry.js";
import { updateConfig } from "../../lib/config.js";
import { setLang } from "../../lib/lang.js";
import { stripTerminal } from "../../lib/sanitize.js";
import { ui, uiFormat } from "../../lib/safe-text.js";
import { openUrl } from "../../lib/term.js";
import { listOllamaModels, OLLAMA_ORIGIN, recommendLocalModel } from "../../providers/ollama.js";
import { hasKey, readyProviders } from "../../providers/readiness.js";
import { keyInfoReading, OpenRouterKeyPoller } from "../../usage/openrouter-key.js";
import { privacyOf } from "../../usage/view.js";
import { modeFor, PERMISSION_MODES, updateAppState } from "../app-state.js";
import { appUsageRows } from "../usage.js";
import { label as safeLabel } from "../views/format.js";
import { modeLabel } from "../views/footer.js";
import { helpDetailLines, helpLines } from "../views/help.js";
import { keyDetailPrompt, keysPanelPrompt } from "../views/keys-panel.js";
import { isAgentRoute, modelPickerPrompt } from "../views/model-picker.js";
import { fullDiffLines } from "../views/permission-prompt.js";
import { statusPanelLines } from "../views/status-panel.js";
import { toolGroupsPrompt, toolsPrompt } from "../views/tools-panel.js";
import { usageDetailLines, usagePanelPrompt } from "../views/usage-panel.js";
async function select(app, title, choices, body = []) {
    const back = { label: ui({ en: "Cancel", es: "Cancelar" }), value: undefined };
    return app.screen.choose({ title, body, options: [...choices, back], initialIndex: choices.length, cancelValue: undefined, tone: "normal" });
}
const back = ui({ en: "Back", es: "Volver" });
async function confirm(app, title, body = []) {
    return (await select(app, title, [{ label: ui({ en: "Yes", es: "Sí" }), value: true }], body)) === true;
}
async function save(app, change) {
    app.state = await updateAppState((state) => ({ ...state, ...change }));
}
async function launchKeys(app, arg) {
    const runtime = app.gateway.runtime();
    const state = appUsageRows(app.gateway);
    const providers = runtime.catalog.providers;
    const rows = keyRows(runtime.catalog, runtime.keys).flatMap((row) => {
        const provider = providers.find((item) => item.name === row.provider || item.keyEnv === row.envName || item.extraEnv.some(({ name }) => name === row.envName));
        return provider ? [{ ...row, providerId: provider.id, state: state.find(({ usage }) => usage.provider === provider.id)?.usage.state }] : [];
    });
    const selected = arg && providers.find((provider) => provider.id === arg);
    const choice = selected ? { kind: "details", provider: selected.id } : await app.screen.choose(keysPanelPrompt(rows, app.view()));
    if (choice.kind === "close")
        return;
    if (choice.kind === "add" || choice.kind === "remove") {
        const id = await select(app, ui({ en: "Choose a provider", es: "Elige un proveedor" }), providers.filter(({ keyEnv }) => keyEnv).map(({ id, name }) => ({ label: safeLabel(name), value: id })));
        if (!id)
            return;
        if (choice.kind === "remove" && !await confirm(app, uiFormat({ en: "Remove the stored key for {p}?", es: "¿Quitar la clave guardada de {p}?" }, { p: safeLabel(id) })))
            return;
        await app.classic(keysCommand, [choice.kind, id], true);
    }
    else if (choice.kind === "details") {
        const provider = providers.find((item) => item.id === choice.provider);
        if (!provider)
            return;
        const detail = await app.screen.choose(keyDetailPrompt(provider));
        if (detail === "add" && provider.keyEnv)
            await app.classic(keysCommand, ["add", provider.id], true);
        if (detail === "open")
            await openUrl(provider.urls.signup);
    }
}
async function chooseModel(app, arg) {
    const runtime = app.gateway.runtime();
    const models = readyProviders(runtime).flatMap((provider) => {
        const local = provider.kind === "local";
        const model = runtime.config.localModel;
        const privacy = privacyOf(provider, model);
        if (local)
            return model ? [{ provider: provider.id, model, privacy, tools: app.gateway.localInfo()?.capabilities.includes("tools") === true, keyState: "local" }] : [];
        return provider.models.map((model) => ({ provider: provider.id, model: model.id, privacy, tools: model.tags.includes("tools"), keyState: hasKey(provider, runtime) ? "key" : "keyless" }));
    });
    if (arg && !isAgentRoute(arg) && !models.some(({ provider, model }) => `${provider}/${model}` === arg)) {
        app.commit(ui({ en: "Choose a currently available model with /model.", es: "Elige un modelo disponible con /modelo." }));
        return;
    }
    const model = arg || await app.screen.choose(modelPickerPrompt({ current: app.session.model(), models }, app.view()));
    if (model)
        await app.chooseModel(model);
}
async function local(app, arg) {
    const ctx = /^(?:contexto|context)\s+(\d+)$/i.exec(arg);
    if (ctx) {
        const length = Number(ctx[1]);
        if (length < 4_096 || length > 1_048_576) {
            app.commit(ui({ en: "Choose a context between 4096 and 1048576 tokens.", es: "Elige un contexto entre 4096 y 1048576 tokens." }));
            return;
        }
        await save(app, { localNumCtx: length });
        await app.restartGateway();
    }
    else {
        const status = await listOllamaModels({ timeoutMs: 1_500 });
        if (!status.running) {
            app.commit(ui({ en: "Open Ollama, then try /local again.", es: "Abre Ollama y vuelve a probar /local." }));
            return;
        }
        const infos = await Promise.all(status.models.slice(0, 40).map(async (model) => ({ model, info: await showOllamaModel(`${OLLAMA_ORIGIN}/v1`, model.name) })));
        const eligible = infos.filter(({ model, info }) => isLocalOllamaModel(model.name) && (model.sizeBytes ?? Infinity) <= totalmem() && info?.capabilities.includes("tools"));
        const recommendation = recommendLocalModel(app.gateway.runtime().catalog.localModels, totalmem())?.name;
        if (!eligible.length) {
            app.commit(ui({ en: "No installed local model with tool support fits your memory.", es: "Ningún modelo local instalado con herramientas cabe en tu memoria." }));
            return;
        }
        const model = await select(app, ui({ en: "Choose an Ollama model", es: "Elige un modelo de Ollama" }), eligible.map(({ model }) => ({ label: safeLabel(model.name), value: model.name, detail: model.name === recommendation ? ui({ en: "recommended", es: "recomendado" }) : undefined })));
        if (!model)
            return;
        await updateConfig({ localModel: model });
        await app.restartGateway();
        await app.chooseModel("freevibe/agent-local");
    }
    const window = app.gateway.localWindow();
    if (window !== undefined)
        app.commit(uiFormat({ en: "Local context: {n} tokens.", es: "Contexto local: {n} tokens." }, { n: window }));
}
async function usage(app) {
    const poller = new OpenRouterKeyPoller({
        fetchImpl: fetch, clock: Date.now,
        getKey() {
            const runtime = app.gateway.runtime();
            const provider = runtime.catalog.providers.find(({ id }) => id === "openrouter");
            return provider?.keyEnv ? runtime.keys[provider.keyEnv]?.value : undefined;
        },
        onInfo(info) {
            const reading = keyInfoReading(info);
            if (reading)
                app.gateway.usage().recordLive("openrouter", undefined, "openrouter-key", reading);
        },
    });
    for (;;) {
        const rows = appUsageRows(app.gateway);
        const selection = await app.screen.choose(usagePanelPrompt(rows, app.view()));
        if (selection.kind === "close")
            return;
        if (selection.kind === "detail") {
            const row = rows.find(({ usage }) => usage.provider === selection.provider);
            if (row)
                await app.screen.choose({ title: safeLabel(row.usage.name), body: usageDetailLines(row, app.view()), options: [{ label: back, value: true }], initialIndex: 0, cancelValue: true, tone: "normal" });
        }
        else {
            await app.gateway.usage().refresh();
            await poller.poll("usage-panel");
        }
    }
}
async function status(app) {
    const runtime = app.gateway.runtime();
    const version = await probeGateway(runtime.config);
    app.commit(...statusPanelLines({
        gateway: { port: app.gateway.port(), routes: [...new Set([...Object.keys(runtime.config.routes), ...Object.keys(deriveAgentRoutes(runtime, app.gateway.localInfo()))])], benches: app.gateway.cooldowns().active() },
        daemon: { port: runtime.config.port, running: Boolean(version), version },
        folder: app.displayRoot, mode: app.session.mode(), shell: app.session.executor.shellLabel, sessionId: app.writer?.id ?? "chat", instructions: app.instructions,
    }, app.view()));
}
async function configure(app, arg) {
    const id = arg || await select(app, ui({ en: "Connect a tool", es: "Conecta una herramienta" }), app.gateway.runtime().catalog.tools.filter(({ id }) => findTarget(id) !== undefined).map(({ id, name }) => ({ label: safeLabel(name), value: id })));
    if (!id)
        return;
    const code = await app.classic(configureCommand, [id]);
    if (code === 0 && !await probeGateway(app.gateway.runtime().config) && await confirm(app, ui({ en: "This tool uses the background gateway. Start it now?", es: "Esta herramienta usa el gateway de fondo. ¿Arrancarlo ahora?" })))
        await app.classic(startCommand);
}
function toolItem(item) {
    const id = "id" in item && typeof item.id === "string" ? item.id : item.name;
    const url = "url" in item && typeof item.url === "string" ? item.url : "urls" in item && typeof item.urls === "object" && item.urls && "signup" in item.urls && typeof item.urls.signup === "string" ? item.urls.signup : undefined;
    return { id, name: item.name, url, configurator: findTarget(id) ? id : undefined };
}
async function tools(app) {
    const catalog = app.gateway.runtime().catalog;
    const group = await app.screen.choose(toolGroupsPrompt(TOOL_GROUPS.map((group) => ({ group, items: groupItems(catalog, group).length }))));
    if (!group)
        return;
    const result = await app.screen.choose(toolsPrompt(group, groupItems(catalog, group).map(toolItem), app.view()));
    if (result.kind === "configure")
        await configure(app, result.id);
    if (result.kind === "open")
        await openUrl(result.url);
}
async function permissions(app) {
    const command = await select(app, ui({ en: "Revoke a session command grant", es: "Quita un permiso de comando de la sesión" }), app.session.grants.list().map((command) => ({ label: safeLabel(command, 200), value: command })), [ui({ en: "Grants are for exactly one command. Protected paths and unsafe combinations still ask.", es: "Los permisos valen para un comando exacto. Las rutas protegidas y las combinaciones inseguras siguen preguntando." })]);
    if (command)
        app.session.grants.revoke(command);
}
async function pickMode(app, arg) {
    const mode = arg ? modeFor(arg) : await select(app, ui({ en: "Permission mode", es: "Modo de permisos" }), PERMISSION_MODES.map((value) => ({ label: modeLabel(value), value })));
    if (arg && !mode)
        app.commit(ui({ en: "Use ask, edit, or plan.", es: "Usa preguntar, editar o plan." }));
    return mode;
}
async function language(app, arg) {
    const choices = [{ value: "es", label: ui({ en: "Spanish", es: "Español" }) }, { value: "en", label: ui({ en: "English", es: "Inglés" }) }];
    const lang = arg === "es" || arg === "en" ? arg : await select(app, ui({ en: "Language", es: "Idioma" }), choices);
    if (!lang)
        return;
    setLang(lang);
    await updateConfig({ lang });
    await app.restartGateway();
}
async function settings(app, argument) {
    const [field, ...args] = argument.split(/\s+/u);
    const key = field || await select(app, ui({ en: "Settings", es: "Ajustes" }), [
        { label: ui({ en: "Default mode", es: "Modo por defecto" }), value: "mode" },
        { label: ui({ en: "Step limit", es: "Límite de pasos" }), value: "steps" },
        { label: ui({ en: "Local context", es: "Contexto local" }), value: "context" },
        { label: ui({ en: "Local thinking", es: "Pensamiento local" }), value: "thinking" },
        { label: ui({ en: "Interface", es: "Interfaz" }), value: "ui" },
        { label: ui({ en: "Shell executable", es: "Ejecutable de la shell" }), value: "shell" },
        { label: ui({ en: "Language", es: "Idioma" }), value: "lang" },
    ]);
    const arg = args.join(" ");
    if (key === "mode") {
        const mode = await pickMode(app, arg);
        if (mode) {
            await save(app, { mode });
            app.session.setMode(mode);
        }
    }
    else if (key === "steps" || key === "context") {
        const value = Number(arg || await app.screen.readLine(ui({ en: "Enter a number:", es: "Introduce un número:" })));
        const range = key === "steps" ? [1, 200] : [4_096, 1_048_576];
        if (!Number.isInteger(value) || value < range[0] || value > range[1]) {
            app.commit(uiFormat({ en: "Enter a number between {min} and {max}.", es: "Introduce un número entre {min} y {max}." }, { min: range[0], max: range[1] }));
            return;
        }
        await save(app, key === "steps" ? { stepCap: value } : { localNumCtx: value });
        await app.restartGateway();
    }
    else if (key === "thinking")
        await think(app, arg);
    else if (key === "lang")
        await language(app, arg);
    else if (key === "shell") {
        const shell = arg || await app.screen.readLine(ui({ en: "Absolute path to the executable (auto resets):", es: "Ruta absoluta al ejecutable (auto restablece):" }));
        if (shell) {
            await save(app, { shell: shell === "auto" ? undefined : shell });
            await app.restartGateway();
        }
    }
    else if (key === "ui") {
        const mode = arg === "plain" || arg === "rich" || arg === "auto" ? arg : await select(app, ui({ en: "Interface", es: "Interfaz" }), [
            { label: ui({ en: "Auto", es: "Automática" }), value: "auto" }, { label: ui({ en: "Plain", es: "Simple" }), value: "plain" }, { label: ui({ en: "Rich", es: "Rica" }), value: "rich" },
        ]);
        if (mode) {
            await save(app, { ui: mode });
            app.commit(ui({ en: "The new interface applies the next time you open freevibe.", es: "La nueva interfaz se aplica la próxima vez que abras freevibe." }));
        }
    }
}
async function think(app, arg) {
    const thinking = /^(?:on|si|sí|yes)$/iu.test(arg) || (!arg && !app.state.thinking);
    await save(app, { thinking });
    await app.restartGateway();
    app.commit(thinking ? ui({ en: "Local thinking on when the model supports it.", es: "Pensamiento local activado cuando el modelo lo admite." }) : ui({ en: "Local thinking off.", es: "Pensamiento local desactivado." }));
}
async function resume(app) {
    if (app.chatOnly)
        return;
    const rows = await app.store.list(app.root);
    const id = await select(app, ui({ en: "Resume a session", es: "Reanuda una sesión" }), rows.map((row) => ({
        label: safeLabel(new Date(row.updatedAt).toLocaleString()), value: row.id,
        detail: uiFormat({ en: "{p} · {n} requests", es: "{p} · {n} peticiones" }, { p: safeLabel(row.firstPrompt), n: row.requests }),
    })));
    if (id)
        await app.resume(id);
}
async function undo(app) {
    const journal = app.journal;
    const plan = await journal?.plan();
    if (!journal || !plan) {
        app.commit(ui({ en: "There are no file edits to undo.", es: "No hay cambios de archivos que deshacer." }));
        return;
    }
    const body = [ui({ en: "This only restores changes made by agent file tools.", es: "Esto solo restaura los cambios de las herramientas de archivo." }), ...plan.files.map(({ rel, state }) => uiFormat({ en: "{path} · {state}", es: "{path} · {state}" }, { path: safeLabel(rel), state: safeLabel(state) }))];
    if (!await confirm(app, ui({ en: "Undo the last turn’s file edits?", es: "¿Deshacer los cambios de archivo del último turno?" }), body))
        return;
    const overwriteChanged = plan.files.some(({ state }) => state === "changed") && await confirm(app, ui({ en: "Overwrite files that changed again after the turn?", es: "¿Sobrescribir los archivos que cambiaron después del turno?" }));
    const result = await journal.undo(plan.id, { overwriteChanged });
    for (const file of result.restored) {
        app.changed.delete(file);
        app.diffs.delete(file);
    }
    app.commit(uiFormat({ en: "Restored: {r} · skipped: {s}", es: "Restaurados: {r} · omitidos: {s}" }, { r: result.restored.length, s: result.skipped.length }));
}
async function diff(app) {
    const path = await select(app, ui({ en: "Files changed in this session", es: "Archivos cambiados en esta sesión" }), [...app.changed.values()].map(({ path, added, removed }) => ({
        label: uiFormat({ en: "{p} +{a} −{r}", es: "{p} +{a} −{r}" }, { p: safeLabel(path), a: added, r: removed }), value: path,
    })));
    const item = path ? app.diffs.get(path) : undefined;
    if (item)
        app.commit(...fullDiffLines(item, app.view()));
}
export async function runSlash(app, name, arg) {
    switch (name) {
        case "/ayuda":
            app.commit(...(arg ? helpDetailLines(arg, app.view()) : helpLines(app.view())));
            break;
        case "/setup":
            await app.classic(setupCommand, [], true);
            break;
        case "/claves":
            await launchKeys(app, arg);
            break;
        case "/modelo":
            await chooseModel(app, arg);
            break;
        case "/privado":
            await app.chooseModel("freevibe/agent-private");
            app.commit(ui({ en: "In private mode only your local model works with tools. Cloudflare’s free tier policies say it does not train. It may answer in chat-only mode if there is no local model.", es: "En modo privado solo tu modelo local trabaja con herramientas. La política del plan gratis de Cloudflare dice que no entrena. Puede responder en modo solo chat cuando no tienes modelo local." }));
            if (!app.gateway.localInfo()?.capabilities.includes("tools") && await confirm(app, ui({ en: "Set up a local model?", es: "¿Configurar un modelo local?" })))
                await local(app, "");
            break;
        case "/local":
            await local(app, arg);
            break;
        case "/pensar":
            await think(app, arg);
            break;
        case "/uso":
            await usage(app);
            break;
        case "/estado":
            await status(app);
            break;
        case "/herramientas":
            await tools(app);
            break;
        case "/configurar":
            await configure(app, arg);
            break;
        case "/ide":
            await app.classic(ideCommand);
            break;
        case "/gateway":
            if (["start", "iniciar"].includes(arg))
                await app.classic(startCommand);
            else if (["stop", "parar"].includes(arg))
                await app.classic(stopCommand);
            else
                await status(app);
            break;
        case "/modo": {
            const mode = await pickMode(app, arg);
            if (mode)
                app.session.setMode(mode);
            break;
        }
        case "/permisos":
            await permissions(app);
            break;
        case "/ajustes":
            await settings(app, arg);
            break;
        case "/contexto": {
            const estimated = estimateTokens(app.session.history().reduce((sum, item) => sum + entryChars(item), 0));
            const limit = app.gateway.localWindow();
            app.commit(uiFormat({ en: "History estimate: ~{n} tokens", es: "Estimación del historial: ~{n} tokens" }, { n: estimated }));
            if (limit !== undefined)
                app.commit(uiFormat({ en: "Local context window: {n} tokens", es: "Ventana de contexto local: {n} tokens" }, { n: limit }));
            break;
        }
        case "/compactar": {
            const chars = () => estimateTokens(app.session.history().reduce((sum, item) => sum + entryChars(item), 0));
            const before = chars();
            if (await app.activity((signal) => app.session.compact(signal)))
                app.commit(uiFormat({ en: "Context estimate: ~{before} → ~{after} tokens.", es: "Contexto estimado: ~{before} → ~{after} tokens." }, { before, after: chars() }));
            else
                app.commit(ui({ en: "Could not compact the conversation.", es: "No se pudo compactar la conversación." }));
            break;
        }
        case "/nuevo":
            app.changed.clear();
            app.diffs.clear();
            app.pendingNote = undefined;
            await app.open();
            break;
        case "/reanudar":
            await resume(app);
            break;
        case "/deshacer":
            await undo(app);
            break;
        case "/diff":
            await diff(app);
            break;
        case "/salida":
            app.commit(app.rawCommandOutput ? stripTerminal(app.rawCommandOutput) : ui({ en: "No command output yet.", es: "Aún no hay salida de comandos." }));
            break;
        case "/init":
            if (!app.chatOnly)
                await app.turn("Create or update AGENTS.md at the root of this project. Inspect this project and describe its build, test commands, and repository conventions. Ask before changing files when the mode requires it.");
            break;
        case "/probar":
            if (await confirm(app, ui({ en: "Run the test? It spends one request per provider.", es: "¿Hacer la prueba? Gasta una petición por proveedor." })))
                await app.classic(testCommand);
            break;
        case "/doctor":
            await app.classic(doctorCommand);
            break;
        case "/actualizar":
            await app.classic(updateCommand, [], true);
            break;
        case "/idioma":
            await language(app, arg);
            break;
        case "/salir":
            app.stop();
            break;
    }
}
