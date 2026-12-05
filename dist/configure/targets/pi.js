import { childObject, isUnset, parseJsonObject, renderJson, stringifyJson } from "../formats/json.js";
import { envDir, joinFor, userHome } from "../paths.js";
import { chooseDefault, defaultState, LITERAL_TOKEN_NOTE, modelLabel, plannedFile } from "../plan.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL_ALIASES } from "../types.js";
const PROVIDER_ID = "freevibe";
function agentDir(ctx) {
    return envDir(ctx, "PI_CODING_AGENT_DIR", joinFor(ctx, userHome(ctx), ".pi", "agent"));
}
function paths(ctx) {
    const dir = agentDir(ctx);
    return { models: joinFor(ctx, dir, "models.json"), settings: joinFor(ctx, dir, "settings.json") };
}
function provider(ctx) {
    return {
        name: "freevibe",
        baseUrl: ctx.baseUrl,
        api: "openai-completions",
        apiKey: ctx.token,
        models: MODEL_ALIASES.map((alias) => ({ id: alias, name: modelLabel(alias), contextWindow: CONTEXT_WINDOW, maxTokens: MAX_OUTPUT_TOKENS })),
    };
}
function planPi(ctx, files) {
    const { models, settings } = paths(ctx);
    const modelsBefore = files.get(models);
    const settingsBefore = files.get(settings);
    const snippet = { path: models, language: "json", text: stringifyJson({ providers: { [PROVIDER_ID]: provider(ctx) } }) };
    const run = `pi --provider ${PROVIDER_ID} --model ${ctx.alias}`;
    const parsedModels = parseJsonObject(modelsBefore, models);
    const parsedSettings = parseJsonObject(settingsBefore, settings);
    if (!parsedModels.ok || !parsedSettings.ok) {
        const problems = [parsedModels, parsedSettings].flatMap((item) => (item.ok ? [] : [item.problem]));
        return { status: "print-only", files: [], snippet, env: [], run, notes: problems };
    }
    const current = parsedModels.value;
    const mergedModels = {
        ...(Object.keys(current).length === 0 ? { $schema: "https://pi.dev/schemas/models.schema.json" } : {}),
        ...current,
        providers: { ...childObject(current, "providers"), [PROVIDER_ID]: provider(ctx) },
    };
    const currentSettings = parsedSettings.value;
    const ours = currentSettings.defaultProvider === PROVIDER_ID && typeof currentSettings.defaultModel === "string" ? currentSettings.defaultModel : undefined;
    // A user who set only defaultProvider (pi then picks that provider's model) has a default of their own.
    const unset = isUnset(currentSettings, "defaultModel") && isUnset(currentSettings, "defaultProvider");
    const choice = chooseDefault(ctx, defaultState(unset, ours));
    const setDefault = choice.set;
    const mergedSettings = setDefault ? { ...parsedSettings.value, defaultProvider: PROVIDER_ID, defaultModel: ctx.alias } : parsedSettings.value;
    const settingsFiles = setDefault ? [plannedFile(ctx, settings, settingsBefore, renderJson(settingsBefore, parsedSettings, mergedSettings))] : [];
    return {
        status: "writes",
        files: [plannedFile(ctx, models, modelsBefore, renderJson(modelsBefore, parsedModels, mergedModels)), ...settingsFiles],
        snippet,
        env: [],
        run: setDefault || ours !== undefined ? "pi" : run,
        notes: [...choice.notes, LITERAL_TOKEN_NOTE],
    };
}
export const piTarget = {
    id: "pi",
    name: "Pi coding agent",
    kind: "agent-cli",
    mode: "writes",
    verifiedEndToEnd: true,
    executables: ["pi"],
    knownPaths: () => [],
    inputs: (ctx) => Object.values(paths(ctx)),
    plan: planPi,
};
