import { CONFIRM_COPY } from "../../agent/service/copy.js";
import { TOOLS_COPY } from "../../agent/service/copy-tools.js";
import { INIT_PROMPT } from "../../agent/service/session-tools.js";
import { parseEffort } from "../../agent/service/slash-dispatch.js";
import { entryChars, estimateTokens } from "../../agent/context.js";
import { AGENT_LOCAL_ROUTE, deriveAgentRoutes } from "../../agent/gateway/agent-routes.js";
import { formatUsd, formatUsdPrecise } from "../../agent/orchestrator/pricing.js";
import { MODEL_TEAM_COPY, teamOn } from "../../agent/orchestrator/model-team.js";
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
import { getLang, setLang } from "../../lib/lang.js";
import { isGoalClear, parseMaxcostArg, parseObjective } from "../../lib/objective.js";
import { stripTerminal } from "../../lib/sanitize.js";
import { EMPTY_SAFE, joinSafe, ui, uiFormat } from "../../lib/safe-text.js";
import { openUrl } from "../../lib/term.js";
import { ollamaModelOf } from "../../providers/local-api.js";
import { securityPanelLines } from "../views/security-panel.js";
import { keyInfoReading, OpenRouterKeyPoller } from "../../usage/openrouter-key.js";
import { modeFor, updateAppState } from "../app-state.js";
import { appUsageRows } from "../usage.js";
import { label as safeLabel, shortModel } from "../views/format.js";
import { helpFor } from "../views/help.js";
import { connectApi } from "./connect.js";
import { confirm, prose, select } from "./dialogs.js";
import { chooseModel } from "./model-select.js";
import { pickSavedMode, sessionModeCommand } from "./mode.js";
import { usagePlanCommand } from "./plan-usage.js";
import { privacyCommand } from "./privacy.js";
import { rolesCommand } from "./roles.js";
import { sandboxCommand } from "./sandbox.js";
import { stepCostSetting } from "./step-cost.js";
import { ADVANCED_SETTINGS, modelDetail, settingsRows } from "./settings-rows.js";
import { themeCommand } from "./theme.js";
import { keyDetailPrompt, keysPanelPrompt } from "../views/keys-panel.js";
import { fullDiffLines } from "../views/permission-prompt.js";
import { statsPanelLines, styledEffort } from "../views/stats-panel.js";
import { statusPanelLines } from "../views/status-panel.js";
import { toolGroupsPrompt, toolsPrompt } from "../views/tools-panel.js";
import { readyUsageRows, usageDetailLines, usagePanelLines, usagePanelPrompt } from "../views/usage-panel.js";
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
    const choice = selected ? { kind: "details", provider: selected.id } : await app.screen.choose(prose(keysPanelPrompt(rows, app.view())));
    if (choice.kind === "close")
        return;
    if (choice.kind === "add" || choice.kind === "remove") {
        const id = await select(app, ui({ en: "Choose a provider", es: "Elige un proveedor" }), providers.filter(({ keyEnv }) => keyEnv).map(({ id, name }) => ({ label: safeLabel(name), value: id })));
        if (!id)
            return;
        if (choice.kind === "remove" && !await confirm(app, uiFormat(CONFIRM_COPY.keyRemoveTitle, { p: safeLabel(id) })))
            return;
        await app.classic(keysCommand, [choice.kind, id], true);
    }
    else if (choice.kind === "details") {
        const provider = providers.find((item) => item.id === choice.provider);
        if (!provider)
            return;
        const detail = await app.screen.choose(prose(keyDetailPrompt(provider)));
        if (detail === "add" && provider.keyEnv)
            await app.classic(keysCommand, ["add", provider.id], true);
        if (detail === "open")
            await openAndSay(app, provider.urls.signup);
    }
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
        sayLocalWindow(app);
        return;
    }
    if (await localRoute(app))
        return;
    // A concrete model on this computer; the service saves an Ollama pick as config.localModel and restarts the gateway.
    await chooseModel(app, "", { runCommand: (id) => runSlash(app, id, "") }, { only: "local" });
}
/** The local model's context window, once the gateway restarted with it. */
function sayLocalWindow(app) {
    const window = app.gateway.localWindow();
    if (window !== undefined)
        app.commit(uiFormat({ en: "Local context: {n} tokens.", es: "Contexto local: {n} tokens." }, { n: window }));
}
/**
 * /local with the model team on and a local model it can use (localChoice): pick a usable Ollama model, save it as
 * config.localModel, restart, then the Solo local route. True when it ran (a cancel included); false when it does not
 * apply (team off, nothing usable).
 */
async function localRoute(app) {
    if (!teamOn(app.state))
        return false;
    // The listing is refreshed when /local opens (localChoice reads it).
    const listed = await app.localModels().catch(() => undefined);
    if (app.localChoice() === undefined)
        return false;
    const runtime = app.gateway.runtime();
    const usable = (listed?.models ?? []).filter((row) => row.unusable === undefined && row.toolsUnknown !== true && ollamaModelOf(row.ref, runtime) !== undefined);
    if (usable.length === 0)
        return false;
    const model = await select(app, ui({ en: "Choose an Ollama model", es: "Elige un modelo de Ollama" }), usable.map((row) => ({ label: safeLabel(row.id), value: row.id, detail: row.recommended ? ui({ en: "recommended", es: "recomendado" }) : undefined })));
    if (!model)
        return true;
    await updateConfig({ localModel: model });
    await app.restartGateway();
    await app.chooseModel(AGENT_LOCAL_ROUTE);
    sayLocalWindow(app);
    return true;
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
    // The table is printed once, like /stats; only the short "which provider?" menu is a card.
    let rows = appUsageRows(app.gateway);
    app.commit(...usagePanelLines(rows, app.view()));
    // Nothing set up yet: the panel says to connect a provider, and there is no provider to detail.
    if (readyUsageRows(rows).length === 0)
        return;
    for (;;) {
        const selection = await app.screen.choose(usagePanelPrompt(rows));
        if (selection.kind === "close")
            return;
        if (selection.kind === "detail") {
            const row = rows.find(({ usage }) => usage.provider === selection.provider);
            if (row)
                app.commit(...usageDetailLines(row, app.view()));
        }
        else {
            await app.gateway.usage().refresh();
            await poller.poll("usage-panel");
            rows = appUsageRows(app.gateway);
            app.commit(...usagePanelLines(rows, app.view()));
        }
    }
}
/** Under this estimate a summary is longer than what it replaces, so /compact spends a request to grow the context. */
const MIN_COMPACT_TOKENS = 1_000;
async function compact(app) {
    const estimate = () => estimateTokens(app.session.history().reduce((sum, item) => sum + entryChars(item), 0));
    const before = estimate();
    if (before < MIN_COMPACT_TOKENS) {
        app.commit(ui({ en: "Nothing to compact yet.", es: "Aún no hay nada que compactar." }));
        return;
    }
    let cancelled = false;
    const done = await app.activity(async (signal) => {
        const compacted = await app.session.compact(signal);
        cancelled = signal.aborted;
        return compacted;
    }, "compact");
    if (done)
        app.commit(uiFormat({ en: "Context estimate: ~{before} → ~{after} tokens.", es: "Contexto estimado: ~{before} → ~{after} tokens." }, { before, after: estimate() }));
    else if (cancelled)
        app.commit(ui({ en: "Compaction cancelled.", es: "Compactación cancelada." }));
    else
        app.commit(ui({ en: "Could not compact the conversation.", es: "No se pudo compactar la conversación." }));
}
/** /new and /clear: a clean screen and one line that says what happened (the old session stays in /resume). */
async function newSession(app) {
    app.pendingNote = undefined;
    await app.open();
    app.screen.clear?.();
    app.commit(app.chatOnly
        ? ui({ en: "New session started.", es: "Sesión nueva." })
        : ui({ en: "New session started. The previous one is in /resume.", es: "Sesión nueva. La anterior está en /reanudar." }));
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
    if (code === 0 && !await probeGateway(app.gateway.runtime().config) && await confirm(app, ui(CONFIRM_COPY.gatewayStartTitle)))
        await app.classic(startCommand);
}
function toolItem(item) {
    const id = "id" in item && typeof item.id === "string" ? item.id : item.name;
    const url = "url" in item && typeof item.url === "string" ? item.url : "urls" in item && typeof item.urls === "object" && item.urls && "signup" in item.urls && typeof item.urls.signup === "string" ? item.urls.signup : undefined;
    return { id, name: item.name, url, configurator: findTarget(id) ? id : undefined };
}
/** Opens a page the user asked for and says so: a browser opening behind the terminal is easy to miss. */
async function openAndSay(app, url) {
    const shown = safeLabel(url, 200);
    app.commit(await openUrl(url)
        ? uiFormat({ en: "Opened {url} in your browser", es: "Abierto {url} en tu navegador" }, { url: shown })
        : uiFormat({ en: "Could not open the browser. Open {url} yourself.", es: "No se ha podido abrir el navegador. Abre {url} tú." }, { url: shown }));
}
async function tools(app) {
    const catalog = app.gateway.runtime().catalog;
    const group = await app.screen.choose(prose(toolGroupsPrompt(TOOL_GROUPS.map((group) => ({ group, items: groupItems(catalog, group).length })))));
    if (!group)
        return;
    const result = await app.screen.choose(prose(toolsPrompt(group, groupItems(catalog, group).map(toolItem), app.view())));
    if (result.kind === "configure")
        await configure(app, result.id);
    if (result.kind === "open")
        await openAndSay(app, result.url);
}
async function permissions(app) {
    if (app.service.grants().length === 0) {
        app.commit(ui({ en: "No command permissions granted this session.", es: "No has dado permisos de comandos en esta sesión." }));
        return;
    }
    const command = await select(app, ui({ en: "Revoke a session command grant", es: "Quita un permiso de comando de la sesión" }), app.service.grants().map((command) => ({ label: safeLabel(command, 200), value: command })), [ui({ en: "Grants are for exactly one command. Protected paths and unsafe combinations still ask.", es: "Los permisos valen para un comando exacto. Las rutas protegidas y las combinaciones inseguras siguen preguntando." })]);
    if (command)
        app.service.revokeGrant(command);
}
async function pickMode(app, arg) {
    const mode = arg ? modeFor(arg) : await pickSavedMode(app);
    if (arg && !mode)
        app.commit(ui({ en: "Use ask, edit, auto, or plan.", es: "Usa preguntar, editar, auto o plan." }));
    return mode;
}
async function language(app, arg) {
    const choices = [{ value: "es", label: ui({ en: "Español", es: "Español" }) }, { value: "en", label: ui({ en: "English", es: "English" }) }];
    const lang = arg === "es" || arg === "en" ? arg : await select(app, ui({ en: "Language", es: "Idioma" }), choices);
    if (!lang)
        return;
    setLang(lang);
    await updateConfig({ lang });
    await app.restartGateway();
}
function theme(app, arg) {
    return themeCommand({ screen: app.screen, state: app.state, commit: (...lines) => app.commit(...lines), saveTheme: (choice) => save(app, { theme: choice }) }, arg);
}
/** A page of /ajustes; the Modelo row names the session's model, which only the controller knows. */
function settingsPage(app, page) {
    return settingsRows(app.state, page).map((row) => (row.value === "model" ? { ...row, detail: modelDetail(app.session.model(), teamOn(app.state), app.modelFacts(app.session.model())) } : row));
}
/** A page of /ajustes. No Cancelar row: Esc closes it, as on /modelo and /modo. */
function settingsPicker(app, title, options) {
    return app.screen.choose({ title, body: [], bodyWrap: "words", options, initialIndex: 0, cancelValue: undefined, tone: "normal", hint: ui(CONFIRM_COPY.pickerHint) });
}
/**
 * /ajustes: the five basics, then "Avanzado…" (page 2, also typed as avanzado/advanced); a typed key goes straight to its setting.
 * Words after a typed avanzado/advanced name the setting (`/ajustes avanzado equipo on`), so they never reach a row picked on page 2.
 */
async function settings(app, argument) {
    const [field, ...args] = argument.trim().split(/\s+/u);
    if ((field === ADVANCED_SETTINGS || field === "avanzado") && args.length > 0) {
        await settings(app, args.join(" "));
        return;
    }
    const picked = field || await settingsPicker(app, ui({ en: "Settings", es: "Ajustes" }), settingsPage(app, "basic"));
    const key = picked === ADVANCED_SETTINGS || picked === "avanzado"
        ? await settingsPicker(app, ui({ en: "Settings · Advanced", es: "Ajustes · Avanzado" }), settingsPage(app, "advanced"))
        : picked;
    // Empty whenever a page was shown: only a typed key carries a value.
    const arg = args.join(" ");
    if (key === "model" || key === "modelo")
        await chooseModel(app, arg, { runCommand: (id) => runSlash(app, id, "") });
    else if (key === "team" || key === "equipo")
        await modelTeamSetting(app, arg);
    else if (key === "mode") {
        const mode = await pickMode(app, arg);
        if (mode) {
            await save(app, { mode });
            await app.setSessionMode(mode);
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
    else if (key === "cost" || key === "coste")
        await stepCostSetting(app, arg);
    else if (key === "effort" || key === "esfuerzo")
        await effortCmd(app, arg);
    else if (key === "advisor" || key === "asesor") {
        const picked = arg || await pickOnOff(app, ui({ en: "Advisor", es: "Asesor" }));
        if (picked)
            await advisorCmd(app, picked);
    }
    else if (key === "subtasks" || key === "subtareas") {
        const picked = arg || await pickOnOff(app, ui({ en: "Subtasks", es: "Subtareas" }));
        if (picked)
            await subtasksCmd(app, picked);
    }
    else if (key === "net" || key === "red") {
        const network = arg === "online" || arg === "offline" ? arg : await select(app, ui({ en: "Sandbox network", es: "Red del sandbox" }), [
            { label: ui({ en: "Online", es: "Con conexión" }), value: "online" }, { label: ui({ en: "Offline", es: "Sin conexión" }), value: "offline" },
        ]);
        if (network)
            await sandboxCommand(app, `net ${network}`, { saveNetwork: (sandboxNetwork) => save(app, { sandboxNetwork }) });
    }
    else if (key === "budget" || key === "tope") {
        const typed = arg || await app.screen.readLine(ui({ en: "Spend cap in USD (for example 5):", es: "Tope de gasto en USD (por ejemplo 5):" }));
        if (typed)
            await maxcostCmd(app, typed);
    }
    else if (key === "thinking")
        await think(app, arg);
    else if (key === "lang")
        await language(app, arg);
    else if (key === "theme" || key === "tema")
        await theme(app, arg);
    else if (key === "shell") {
        const shell = arg || await app.screen.readLine(ui({ en: "Absolute path to the executable (auto resets):", es: "Ruta absoluta al ejecutable (auto restablece):" }));
        if (shell) {
            await save(app, { shell: shell === "auto" ? undefined : shell });
            await app.restartGateway();
        }
    }
    else if (key === "ui") {
        const mode = arg === "plain" || arg === "rich" || arg === "auto" ? arg : await select(app, ui({ en: "Screen mode", es: "Modo de pantalla" }), [
            { label: ui({ en: "Automatic", es: "Automático" }), value: "auto", detail: ui({ en: "Rich on a normal terminal, simple text where it cannot be drawn", es: "Completo en una terminal normal, texto simple donde no se puede dibujar" }) },
            { label: ui({ en: "Simple text", es: "Texto simple" }), value: "plain", detail: ui({ en: "No animations, boxes or redrawing: for screen readers and old terminals (same as --plain)", es: "Sin animaciones, recuadros ni redibujado: para lectores de pantalla y terminales antiguas (igual que --plain)" }) },
            { label: ui({ en: "Rich", es: "Completo" }), value: "rich", detail: ui({ en: "Boxes, colours and a live status line", es: "Recuadros, colores y línea de estado en vivo" }) },
        ]);
        if (mode) {
            await save(app, { ui: mode });
            app.commit(ui({ en: "The new screen mode applies the next time you open freevibe.", es: "El nuevo modo de pantalla se aplica la próxima vez que abras freevibe." }));
        }
    }
}
/** Equipo de modelos: on or off (setModelTeam saves it, reopens the session and says so in one line). */
async function modelTeamSetting(app, arg) {
    const picked = arg.trim() || await pickOnOff(app, ui({ en: "Model team", es: "Equipo de modelos" }));
    if (!picked)
        return;
    if (picked !== "on" && picked !== "off") {
        app.commit(ui({ en: "Use: /settings team on|off", es: "Usa: /ajustes equipo on|off" }));
        return;
    }
    await app.setModelTeam(picked === "on");
}
function pickOnOff(app, title) {
    return select(app, title, [{ label: ui({ en: "On", es: "Activado" }), value: "on" }, { label: ui({ en: "Off", es: "Desactivado" }), value: "off" }]);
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
    if (rows.length === 0) {
        app.commit(ui({ en: "No earlier sessions in this project.", es: "No hay sesiones anteriores en este proyecto." }));
        return;
    }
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
    const body = [ui(CONFIRM_COPY.undoBody), ...plan.files.map(({ rel, state }) => uiFormat({ en: "{path} · {state}", es: "{path} · {state}" }, { path: safeLabel(rel), state: safeLabel(state) }))];
    if (!await confirm(app, ui(CONFIRM_COPY.undoTitle), body))
        return;
    const overwriteChanged = plan.files.some(({ state }) => state === "changed") && await confirm(app, ui(CONFIRM_COPY.undoOverwriteTitle));
    // Undo can restore what an earlier turn wrote: the service notes the tracker before it writes (F2).
    const result = await app.service.applyUndo(plan.id, overwriteChanged);
    app.commit(uiFormat({ en: "Restored: {r} · skipped: {s}", es: "Restaurados: {r} · omitidos: {s}" }, { r: result.restored.length, s: result.skipped.length }));
}
async function diff(app) {
    const changed = app.service.changedFiles();
    if (changed.length === 0) {
        app.commit(ui({ en: "No files changed in this session yet.", es: "Aún no hay archivos cambiados en esta sesión." }));
        return;
    }
    const index = await select(app, ui({ en: "Files changed in this session", es: "Archivos cambiados en esta sesión" }), changed.map(({ index, path, added, removed }) => ({
        label: uiFormat({ en: "{p} +{a} −{r}", es: "{p} +{a} −{r}" }, { p: safeLabel(path), a: added, r: removed }), value: index,
    })));
    const item = index === undefined ? undefined : app.service.diffAt(index);
    if (item)
        app.commit(...fullDiffLines(item, app.view()));
}
/** Why /advisor brought no advice, in the user's language (the consult's own `advice` text is for the model). */
function advisorFailure(failure) {
    if (failure === "empty")
        return ui({ en: "No guidance: the answer was empty.", es: "Sin recomendación: la respuesta llegó vacía." });
    return uiFormat({ en: "unavailable ({r}).", es: "no disponible ({r})." }, { r: safeLabel(failure ?? "error", 24) });
}
/** A team setting saved with the team off: one line saying when it applies. */
function teamLater(app) {
    return teamOn(app.state) ? [] : [ui(MODEL_TEAM_COPY.appliesWithTeam)];
}
async function advisorCmd(app, arg) {
    const trimmed = arg.trim();
    if (trimmed === "on" || trimmed === "off") {
        const enabled = trimmed === "on";
        await save(app, { autoAdvisor: enabled });
        await app.open(app.session.history(), app.writer, true);
        app.commit(enabled ? ui({ en: "Advisor enabled.", es: "Asesor activado." }) : ui({ en: "Advisor disabled.", es: "Asesor desactivado." }), ...teamLater(app));
        return;
    }
    if (trimmed === "auto") {
        await save(app, { autoAdvisor: true, roleModels: { ...app.state.roleModels, advisor: undefined } });
        await app.open(app.session.history(), app.writer, true);
        app.commit(uiFormat({ en: "Advisor set to auto ({m}).", es: "Asesor en automático ({m})." }, { m: safeLabel(app.resolveRole("advisor") ?? "none", 50) }), ...teamLater(app));
        return;
    }
    if (trimmed && !trimmed.includes(" ") && trimmed.includes("/")) {
        await save(app, { autoAdvisor: true, roleModels: { ...app.state.roleModels, advisor: trimmed } });
        await app.open(app.session.history(), app.writer, true);
        app.commit(uiFormat({ en: "Advisor model set to {m}.", es: "Modelo del asesor cambiado a {m}." }, { m: safeLabel(trimmed, 60) }), ...teamLater(app));
        return;
    }
    if (trimmed) {
        // The service keeps the question within the session's privacy, bills it and counts it (advisor-control.ts).
        const res = await app.askAdvisor(trimmed);
        if (res.status === "refused" && res.code === "no-advisor") {
            app.commit(ui({ en: "No advisor model ready. Connect an API with /connect.", es: "No hay ningún modelo de asesor listo. Conecta una API con /conectar." }));
            return;
        }
        if (res.status === "refused" && res.code === "paid-advisor") {
            app.commit(ui({ en: "Advisor not asked: it is paid and this session uses only free models with no /maxcost cap. Set /maxcost or pick a free advisor with /roles.", es: "Asesor no consultado: es de pago y esta sesión solo usa modelos gratis sin tope de gasto (/presupuesto). Pon un tope con /presupuesto o elige un asesor gratis con /roles." }));
            return;
        }
        if (res.status === "refused" && res.code === "budget") {
            app.commit(ui({ en: "Advisor skipped: the session cost cap (/maxcost) is reached.", es: "Asesor omitido: se alcanzó el tope de gasto de la sesión (/presupuesto)." }));
            return;
        }
        if (res.status === "refused")
            return;
        app.commit(uiFormat({ en: "Advisor ({m}):", es: "Asesor ({m}):" }, { m: safeLabel(res.model, 50) }), res.status === "answered" ? safeLabel(res.advice, 2_000) : advisorFailure(res.failure));
        return;
    }
    const current = app.resolveRole("advisor") ?? "none";
    app.commit(uiFormat({ en: "Advisor: {s} · model: {m}", es: "Asesor: {s} · modelo: {m}" }, {
        s: app.state.autoAdvisor ? ui({ en: "on", es: "activo" }) : ui({ en: "off", es: "inactivo" }),
        m: safeLabel(current, 60),
    }), ui({ en: "Usage: /advisor <question> · /advisor <provider/model> · /advisor auto · /advisor on|off", es: "Uso: /advisor <pregunta> · /advisor <proveedor/modelo> · /advisor auto · /advisor on|off" }));
}
async function effortCmd(app, arg) {
    const direct = arg.trim() ? parseEffort(arg) : undefined;
    if (arg.trim() && !direct) {
        app.commit(ui({ en: "Use: /effort low | medium | high | max", es: "Usa: /esfuerzo bajo | medio | alto | max" }));
        return;
    }
    const picked = direct ?? await select(app, ui({ en: "Reasoning effort level", es: "Nivel de esfuerzo y razonamiento" }), [
        { label: ui({ en: "Low · fastest & lowest cost", es: "Bajo · más rápido y mínimo coste" }), value: "low" },
        { label: ui({ en: "Medium · balanced daily coding (default)", es: "Medio · equilibrado para programar (defecto)" }), value: "medium" },
        { label: ui({ en: "High · deeper reasoning & extended thinking", es: "Alto · razonamiento profundo y extended thinking" }), value: "high" },
        { label: ui({ en: "Max · maximum depth for hard bugs & architecture", es: "Máx · máxima profundidad para bugs duros y arquitectura" }), value: "max" },
    ]);
    if (!picked)
        return;
    await app.setEffort(picked);
    app.commit(joinSafe([ui({ en: "✓ Effort set to ", es: "✓ Esfuerzo cambiado a " }), styledEffort(picked, app.view())]));
}
async function securityCmd(app) {
    app.commit(EMPTY_SAFE, ...securityPanelLines(app.service.security(), app.view()), EMPTY_SAFE);
}
async function thoughtCmd(app, arg) {
    const n = Number.parseInt(arg.trim(), 10);
    app.showThought(Number.isFinite(n) && n > 0 ? n : 1);
}
async function statsCmd(app) {
    const snap = app.service.stats() ?? app.stats.snapshot({ effort: app.state.effort, budgetUsd: app.state.budgetUsd });
    app.commit(EMPTY_SAFE, ...statsPanelLines(snap, app.view(), (ref) => app.modelFacts(ref)), EMPTY_SAFE);
}
const GOAL_USAGE = { en: "Use: /goal <what to do> /maxcost 20 · or /maxcost 20 · or /goal <what to do> · /goal clear", es: "Usa: /objetivo <qué hacer> /presupuesto 20 · o /presupuesto 20 · o /objetivo <qué hacer> · /objetivo borrar" };
const BUDGET_ERROR = { en: "The budget must be a number up to 10000, or off to remove it.", es: "El presupuesto debe ser un número hasta 10000, u off para quitarlo." };
const CAP_REMOVED = { en: "Cost cap removed: no spending limit.", es: "Tope eliminado: sin límite de gasto." };
const FREE_ONLY = {
    en: "● Free models only: paid requests stop, free models never do. Remove it with /maxcost off",
    es: "● Solo modelos gratis: las peticiones de pago se detienen y las gratis nunca. Quítalo con /presupuesto off",
};
const GOAL_TOO_LONG = {
    en: "The goal is too long (2,000 characters at most): it was not saved and nothing started.",
    es: "El objetivo es demasiado largo (máximo 2.000 caracteres): no se ha guardado ni se ha empezado.",
};
/** The current ceiling and spend; `withHint` adds how to remove it. */
function capStatusLine(app, withHint) {
    const current = app.spend.limit();
    if (current === undefined)
        return ui({ en: "No session cost limit. Set one with /maxcost 20", es: "Sin tope de gasto. Pon uno con /presupuesto 20" });
    if (current === 0)
        return withHint ? ui(FREE_ONLY) : ui({ en: "Free models only (/maxcost 0)", es: "Solo modelos gratis (/presupuesto 0)" });
    const values = { b: safeLabel(formatUsd(current), 14), s: safeLabel(formatUsd(app.session.spentUsd()), 14) };
    return withHint
        ? uiFormat({ en: "Session cost limit: {b} (spent ~{s}). Remove it with /maxcost off", es: "Tope de gasto de la sesión: {b} (gastado ~{s}). Quítalo con /presupuesto off" }, values)
        : uiFormat({ en: "Session cost limit: {b} (spent ~{s})", es: "Tope de gasto de la sesión: {b} (gastado ~{s})" }, values);
}
/** `/maxcost [n|0|off]`: shows, sets or removes the ceiling (0: free models only; off removes it; free models never stop at it). */
export async function maxcostCmd(app, arg) {
    const parsed = parseMaxcostArg(arg);
    switch (parsed.kind) {
        case "show":
            app.commit(capStatusLine(app, true));
            return;
        case "error":
            app.commit(ui(BUDGET_ERROR), ui(GOAL_USAGE));
            return;
        case "clear":
            await app.setBudget(undefined);
            app.commit(ui(CAP_REMOVED));
            return;
        case "set":
            await app.setBudget(parsed.usd);
            if (parsed.usd === 0) {
                app.commit(ui(FREE_ONLY));
                return;
            }
            app.commit(uiFormat({ en: "● Cost ceiling: {b} per session (spent ~{s}).", es: "● Tope de gasto: {b} por sesión (gastado ~{s})." }, {
                b: safeLabel(formatUsdPrecise(parsed.usd), 16),
                s: safeLabel(formatUsdPrecise(app.session.spentUsd()), 16),
            }));
    }
}
/** `/goal <text> [/maxcost n]`: saves the goal (and ceiling) and starts it; `/goal borrar|off` clears it. */
export async function goalCmd(app, arg) {
    if (isGoalClear(arg)) {
        await app.setGoal(undefined);
        app.commit(ui({ en: "Goal cleared.", es: "Objetivo borrado." }));
        return;
    }
    const { objective, error } = parseObjective(arg);
    if (error === "budget") {
        app.commit(ui(BUDGET_ERROR), ui(GOAL_USAGE));
        return;
    }
    if (objective.goal === undefined && objective.budgetUsd === undefined) {
        app.commit(uiFormat({ en: "Goal: {g}", es: "Objetivo: {g}" }, { g: safeLabel(app.state.goal ?? (getLang() === "es" ? "ninguno" : "none"), 160) }), capStatusLine(app, false), ui(GOAL_USAGE));
        return;
    }
    // `/goal X /maxcost 0` means free models only, as `/maxcost 0` does.
    if (objective.budgetUsd !== undefined)
        await app.setBudget(objective.budgetUsd);
    const saved = objective.goal !== undefined ? await app.setGoal(objective.goal) : undefined;
    if (saved?.status === "refused") {
        // The service keeps the web's 2,000-character rule (S7-R1-09): nothing saved, nothing started.
        app.commit(saved.code === "invalid-goal" ? ui(GOAL_TOO_LONG) : ui({ en: "The goal was not saved.", es: "El objetivo no se ha guardado." }));
        return;
    }
    app.commit(...goalSummary(app, objective.goal));
    if (objective.goal !== undefined) {
        app.commit(ui({ en: "Working on it. I will stop before the ceiling.", es: "Manos a la obra. Me detendré antes del tope." }));
        await app.turn(objective.goal);
    }
}
function goalSummary(app, goal) {
    const limit = app.spend.limit();
    const ceiling = limit === 0 ? ui({ en: "free models only", es: "solo modelos gratis" }) : safeLabel(formatUsd(limit ?? 0), 14);
    return [
        ...(goal !== undefined ? [uiFormat({ en: "● Goal: {g}", es: "● Objetivo: {g}" }, { g: safeLabel(goal, 200) })] : []),
        ...(limit !== undefined
            ? [uiFormat({ en: "● Cost ceiling: {b} · effort {e} · roles {r}", es: "● Tope de gasto: {b} · esfuerzo {e} · roles {r}" }, {
                    b: ceiling,
                    e: styledEffort(app.state.effort, app.view()),
                    r: safeLabel(shortModel(app.resolveRole("coder") ?? "auto", 24), 26),
                })]
            : []),
    ];
}
async function subtasksCmd(app, arg) {
    const trimmed = arg.trim().toLowerCase();
    if (trimmed === "on" || trimmed === "off") {
        const enabled = trimmed === "on";
        await save(app, { autoSubtasks: enabled });
        await app.open(app.session.history(), app.writer, true);
        app.commit(enabled ? ui({ en: "Subtask delegation enabled.", es: "Delegación de subtareas activada." }) : ui({ en: "Subtask delegation disabled.", es: "Delegación de subtareas desactivada." }), ...teamLater(app));
        return;
    }
    const worker = app.resolveRole("worker") ?? "none";
    app.commit(uiFormat({ en: "Subtasks: {s} · worker model: {m}", es: "Subtareas: {s} · modelo de subtareas: {m}" }, {
        s: app.state.autoSubtasks ? ui({ en: "on", es: "activas" }) : ui({ en: "off", es: "inactivas" }),
        m: safeLabel(worker, 60),
    }), ui({ en: "Change worker model in /roles or toggle with /subtasks on|off.", es: "Cambia el modelo de subtareas en /roles o activa/desactiva con /subtareas on|off." }));
}
async function loopsCmd(app) {
    const loops = app.service.loops();
    const advisor = loops.advisorModel ?? "none";
    app.commit(ui({ en: "Loop Detector: active (exact-repeat · A↔B oscillation · error-thrash · no-progress · text-repeat)", es: "Detector de bucles: activo (repetición exacta · oscilación A↔B · bucle de error · sin progreso · texto repetido)" }), uiFormat({ en: "Automatic Advisor loop-break: {s} ({m})", es: "Recuperación automática con Asesor: {s} ({m})" }, {
        s: loops.autoAdvisor ? ui({ en: "enabled", es: "activada" }) : ui({ en: "disabled", es: "desactivada" }),
        m: safeLabel(advisor, 60),
    }));
}
export async function runSlash(app, name, arg) {
    switch (name) {
        case "/ayuda":
            app.commit(...helpFor(arg, app.view()));
            break;
        case "/setup":
            await app.classic(setupCommand, [], true);
            break;
        case "/apis":
            await connectApi(app, arg, { onLocal: () => local(app, "") });
            break;
        case "/roles":
            await rolesCommand(app, arg);
            break;
        case "/advisor":
            await advisorCmd(app, arg);
            break;
        case "/plan-uso":
            await usagePlanCommand(app, arg);
            break;
        case "/goal":
            await goalCmd(app, arg);
            break;
        case "/maxcost":
            await maxcostCmd(app, arg);
            break;
        case "/esfuerzo":
            await effortCmd(app, arg);
            break;
        case "/estadisticas":
            await statsCmd(app);
            break;
        case "/pensamiento":
            await thoughtCmd(app, arg);
            break;
        case "/seguridad":
            if (/^(?:privacidad|privacy|datos|data)$/iu.test(arg.trim()))
                await privacyCommand(app, { onLocal: () => local(app, "") });
            else
                await securityCmd(app);
            break;
        case "/privacidad":
            await privacyCommand(app, { onLocal: () => local(app, "") });
            break;
        case "/subtareas":
            await subtasksCmd(app, arg);
            break;
        case "/sandbox":
            await sandboxCommand(app, arg, { saveNetwork: (sandboxNetwork) => save(app, { sandboxNetwork }) });
            break;
        case "/loops":
            await loopsCmd(app);
            break;
        case "/claves":
            await launchKeys(app, arg);
            break;
        // Conectar and Avanzado's rows run their command through this switch (model-select.ts cannot import it).
        case "/modelo":
            await chooseModel(app, arg, { runCommand: (id) => runSlash(app, id, "") });
            break;
        case "/privado":
            await app.setPrivate();
            app.commit(ui({ en: "Private: your local model and providers that don't train on your data (such as Cloudflare).", es: "Privado: tu modelo local y proveedores que no entrenan con tus datos (como Cloudflare)." }), ui({ en: "It may answer in chat-only mode if you have no local model.", es: "Puede responder en modo solo chat si no tienes modelo local." }));
            if (!app.gateway.localInfo()?.capabilities.includes("tools") && await confirm(app, ui(CONFIRM_COPY.localSetupTitle)))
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
        case "/modo":
            await sessionModeCommand(app, arg);
            break;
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
        case "/compactar":
            await compact(app);
            break;
        case "/nuevo":
            await newSession(app);
            break;
        case "/reanudar":
            await resume(app);
            break;
        case "/continuar":
            if (!app.chatOnly && !await app.continueLatest())
                app.commit(ui({ en: "No earlier session in this project.", es: "No hay una sesión anterior en este proyecto." }));
            break;
        case "/deshacer":
            await undo(app);
            break;
        case "/diff":
            await diff(app);
            break;
        case "/salida": {
            const output = app.service.output();
            app.commit(output ? stripTerminal(output) : ui(TOOLS_COPY.noOutput));
            break;
        }
        case "/init":
            if (!app.chatOnly)
                await app.turn(INIT_PROMPT);
            break;
        case "/probar":
            if (await confirm(app, ui(CONFIRM_COPY.providersTestTitle)))
                await app.classic(testCommand);
            break;
        case "/doctor":
            await app.classic(doctorCommand);
            break;
        case "/actualizar":
            await app.classic(updateCommand, [], true);
            break;
        case "/tema":
            await theme(app, arg);
            break;
        case "/idioma":
            await language(app, arg);
            break;
        case "/salir":
            app.stop();
            break;
    }
}
