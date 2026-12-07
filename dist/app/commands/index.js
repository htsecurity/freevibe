import { totalmem } from "node:os";
import { entryChars, estimateTokens } from "../../agent/context.js";
import { showOllamaModel } from "../../agent/gateway/ollama-live.js";
import { deriveAgentRoutes, isLocalOllamaModel } from "../../agent/gateway/agent-routes.js";
import { formatUsd, formatUsdPrecise } from "../../agent/orchestrator/pricing.js";
import { consultAdvisor } from "../../agent/tools/advisor.js";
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
import { listOllamaModels, OLLAMA_ORIGIN, recommendLocalModel } from "../../providers/ollama.js";
import { securityPanelLines } from "../views/security-panel.js";
import { keyInfoReading, OpenRouterKeyPoller } from "../../usage/openrouter-key.js";
import { modeFor, PERMISSION_MODES, updateAppState } from "../app-state.js";
import { gatewayPrivacyInput } from "../../agent/model-privacy.js";
import { helperModelFor } from "../helper-models.js";
import { appUsageRows } from "../usage.js";
import { label as safeLabel, shortModel } from "../views/format.js";
import { modeLabel } from "../views/footer.js";
import { helpFor } from "../views/help.js";
import { connectApi } from "./connect.js";
import { confirm, select } from "./dialogs.js";
import { chooseModel } from "./model-select.js";
import { sessionModeCommand } from "./mode.js";
import { usagePlanCommand } from "./plan-usage.js";
import { privacyCommand } from "./privacy.js";
import { rolesCommand } from "./roles.js";
import { sandboxCommand } from "./sandbox.js";
import { STEP_COST_LABEL, stepCostSetting } from "./step-cost.js";
import { keyDetailPrompt, keysPanelPrompt } from "../views/keys-panel.js";
import { fullDiffLines } from "../views/permission-prompt.js";
import { statsPanelLines, styledEffort } from "../views/stats-panel.js";
import { statusPanelLines } from "../views/status-panel.js";
import { toolGroupsPrompt, toolsPrompt } from "../views/tools-panel.js";
import { usageDetailLines, usagePanelPrompt } from "../views/usage-panel.js";
const back = ui({ en: "Back", es: "Volver" });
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
        app.commit(ui({ en: "Use ask, edit, auto, or plan.", es: "Usa preguntar, editar, auto o plan." }));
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
        { label: STEP_COST_LABEL, value: "cost" },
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
            app.setSessionMode(mode);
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
/** Why /advisor brought no advice, in the user's language (the consult's own `advice` text is for the model). */
function advisorFailure(failure) {
    if (failure === "empty")
        return ui({ en: "No guidance: the answer was empty.", es: "Sin recomendación: la respuesta llegó vacía." });
    return uiFormat({ en: "unavailable ({r}).", es: "no disponible ({r})." }, { r: safeLabel(failure ?? "error", 24) });
}
async function advisorCmd(app, arg) {
    const trimmed = arg.trim();
    if (trimmed === "on" || trimmed === "off") {
        const enabled = trimmed === "on";
        await save(app, { autoAdvisor: enabled });
        await app.open(app.session.history(), app.writer, true);
        app.commit(enabled ? ui({ en: "Advisor enabled.", es: "Asesor activado." }) : ui({ en: "Advisor disabled.", es: "Asesor desactivado." }));
        return;
    }
    if (trimmed === "auto") {
        await save(app, { autoAdvisor: true, roleModels: { ...app.state.roleModels, advisor: undefined } });
        await app.open(app.session.history(), app.writer, true);
        app.commit(uiFormat({ en: "Advisor set to auto ({m}).", es: "Asesor en automático ({m})." }, { m: safeLabel(app.resolveRole("advisor") ?? "none", 50) }));
        return;
    }
    if (trimmed && !trimmed.includes(" ") && trimmed.includes("/")) {
        await save(app, { autoAdvisor: true, roleModels: { ...app.state.roleModels, advisor: trimmed } });
        await app.open(app.session.history(), app.writer, true);
        app.commit(uiFormat({ en: "Advisor model set to {m}.", es: "Modelo del asesor cambiado a {m}." }, { m: safeLabel(trimmed, 60) }));
        return;
    }
    if (trimmed) {
        // A local-only or private session keeps the question there too (helper-models.ts).
        const model = helperModelFor(app.session.model(), app.resolveRole("advisor"), app.gateway.runtime(), {
            privacyOf: gatewayPrivacyInput(app.gateway).privacyOf, localInfo: app.gateway.localInfo(),
        });
        if (!model) {
            app.commit(ui({ en: "No advisor model ready. Connect an API with /apis.", es: "No hay ningún modelo de asesor listo. Conecta una API con /apis." }));
            return;
        }
        // Billed through the app's meter like ask_advisor: it counts towards /maxcost and the $5 checkpoint, and
        // whatever it billed is an /estadisticas row (role advisor), so the rows add up to the meter.
        const onRequestDone = (event) => app.stats.recordRequestDone(event, "advisor");
        const res = await app.activity((signal) => consultAdvisor({ transport: app.gateway.transport, model, question: trimmed, signal, billing: app.billing(), onRequestDone }));
        if (res.failure === "budget") {
            app.commit(ui({ en: "Advisor skipped: the session cost cap (/maxcost) is reached.", es: "Asesor omitido: se alcanzó el tope de gasto de la sesión (/maxcost)." }));
            return;
        }
        // Counted in /estadisticas like an ask_advisor consult (only when it answered); recorded directly, since
        // emitting the event would also print an "advisor" line above this command's own output.
        if (res.ok)
            app.stats.observeEvent({ type: "advisor", model: res.model, reason: "/advisor", advice: res.advice });
        app.commit(uiFormat({ en: "Advisor ({m}):", es: "Asesor ({m}):" }, { m: safeLabel(res.model, 50) }), res.ok ? safeLabel(res.advice, 2_000) : advisorFailure(res.failure));
        return;
    }
    const current = app.resolveRole("advisor") ?? "none";
    app.commit(uiFormat({ en: "Advisor: {s} · model: {m}", es: "Asesor: {s} · modelo: {m}" }, {
        s: app.state.autoAdvisor ? ui({ en: "on", es: "activo" }) : ui({ en: "off", es: "inactivo" }),
        m: safeLabel(current, 60),
    }), ui({ en: "Usage: /advisor <question> · /advisor <provider/model> · /advisor auto · /advisor on|off", es: "Uso: /advisor <pregunta> · /advisor <proveedor/modelo> · /advisor auto · /advisor on|off" }));
}
function parseEffort(raw) {
    switch (raw.trim().toLowerCase()) {
        case "low":
        case "bajo":
        case "min": return "low";
        case "medium":
        case "medio":
        case "med":
        case "normal": return "medium";
        case "high":
        case "alto": return "high";
        case "max":
        case "máx":
        case "xhigh":
        case "maximo":
        case "máximo": return "max";
        default: return undefined;
    }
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
    const sandbox = app.sandboxSession;
    const model = sandbox
        ? { kind: "sandbox", tier: sandbox.executor.lease?.tier ?? "unknown", grade: sandbox.executor.lease?.grade ?? "attended", network: sandbox.networkMode() }
        : { kind: "host" };
    app.commit(EMPTY_SAFE, ...securityPanelLines(model, app.view()), EMPTY_SAFE);
}
async function thoughtCmd(app, arg) {
    const n = Number.parseInt(arg.trim(), 10);
    app.showThought(Number.isFinite(n) && n > 0 ? n : 1);
}
async function statsCmd(app) {
    const snap = app.stats.snapshot({ effort: app.state.effort, budgetUsd: app.state.budgetUsd });
    app.commit(EMPTY_SAFE, ...statsPanelLines(snap, app.view(), (ref) => app.modelFacts(ref)), EMPTY_SAFE);
}
const GOAL_USAGE = { en: "Use: /goal <what to do> /maxcost 20 · or /maxcost 20 · or /goal <what to do> · /goal borrar", es: "Usa: /goal <qué hacer> /maxcost 20 · o /maxcost 20 · o /goal <qué hacer> · /goal borrar" };
const BUDGET_ERROR = { en: "The budget must be a number up to 10000, or off to remove it.", es: "El presupuesto debe ser un número hasta 10000, u off para quitarlo." };
const CAP_REMOVED = { en: "Cost cap removed: no spending limit.", es: "Tope eliminado: sin límite de gasto." };
const FREE_ONLY = {
    en: "● Free models only: paid requests stop, free models never do. Remove it with /maxcost off",
    es: "● Solo modelos gratis: las peticiones de pago se detienen y las gratis nunca. Quítalo con /maxcost off",
};
/** The current ceiling and spend; `withHint` adds how to remove it. */
function capStatusLine(app, withHint) {
    const current = app.spend.limit();
    if (current === undefined)
        return ui({ en: "No session cost limit. Set one with /maxcost 20", es: "Sin tope de gasto. Pon uno con /maxcost 20" });
    if (current === 0)
        return withHint ? ui(FREE_ONLY) : ui({ en: "Free models only (/maxcost 0)", es: "Solo modelos gratis (/maxcost 0)" });
    const values = { b: safeLabel(formatUsd(current), 14), s: safeLabel(formatUsd(app.session.spentUsd()), 14) };
    return withHint
        ? uiFormat({ en: "Session cost limit: {b} (spent ~{s}). Remove it with /maxcost off", es: "Tope de gasto de la sesión: {b} (gastado ~{s}). Quítalo con /maxcost off" }, values)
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
    if (objective.goal !== undefined)
        await app.setGoal(objective.goal);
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
        app.commit(enabled ? ui({ en: "Subtask delegation enabled.", es: "Delegación de subtareas activada." }) : ui({ en: "Subtask delegation disabled.", es: "Delegación de subtareas desactivada." }));
        return;
    }
    const worker = app.resolveRole("worker") ?? "none";
    app.commit(uiFormat({ en: "Subtasks: {s} · worker model: {m}", es: "Subtareas: {s} · modelo de subtareas: {m}" }, {
        s: app.state.autoSubtasks ? ui({ en: "on", es: "activas" }) : ui({ en: "off", es: "inactivas" }),
        m: safeLabel(worker, 60),
    }), ui({ en: "Change worker model in /roles or toggle with /subtareas on|off.", es: "Cambia el modelo de subtareas en /roles o activa/desactiva con /subtareas on|off." }));
}
async function loopsCmd(app) {
    const advisor = app.resolveRole("advisor") ?? "none";
    app.commit(ui({ en: "Loop Detector: active (exact-repeat · A↔B oscillation · error-thrash · no-progress · text-repeat)", es: "Detector de bucles: activo (repetición exacta · oscilación A↔B · bucle de error · sin progreso · texto repetido)" }), uiFormat({ en: "Automatic Advisor loop-break: {s} ({m})", es: "Recuperación automática con Asesor: {s} ({m})" }, {
        s: app.state.autoAdvisor ? ui({ en: "enabled", es: "activada" }) : ui({ en: "disabled", es: "desactivada" }),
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
        case "/modelo":
            await chooseModel(app, arg);
            break;
        case "/privado":
            await app.chooseModel("freevibe/agent-private");
            app.commit(ui({ en: "Private mode: your local model and providers that don't train on your data (such as Cloudflare, by its free-tier policy). It may answer in chat-only mode if there is no local model.", es: "Modo privado: tu modelo local y proveedores que no entrenan con tus datos (como Cloudflare, según la política de su plan gratis). Puede responder en modo solo chat cuando no tienes modelo local." }));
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
