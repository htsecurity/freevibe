import { brokenBlockProblem, hasBrokenBlock, outsideBlock, tomlString, upsertBlock } from "../formats/block.js";
import { joinFor, userHome } from "../paths.js";
import { aliasAfter, chooseDefault, defaultState, plannedFile, tokenEnv } from "../plan.js";
import { CONTEXT_WINDOW, MODEL_ALIASES, TOKEN_ENV } from "../types.js";
const PROVIDER_ID = "freevibe";
/** Our provider or model aliases already defined by the user outside the managed block. */
const USER_DEFINES_OURS = /^\s*(name\s*=\s*"freevibe"|alias\s*=\s*"freevibe-)/m;
/** `active_model = "x"`, 'x' or a bare value; groups 1 to 3 hold the value. */
const ACTIVE_MODEL_ASSIGNMENT = /^[ \t]*active_model[ \t]*=[ \t]*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s#]*))[^\n]*$/m;
const TABLE_HEADER = /^[ \t]*\[/m;
function configPath(ctx) {
    return joinFor(ctx, userHome(ctx), ".vibe", "config.toml");
}
function modelAlias(alias) {
    return `${PROVIDER_ID}-${alias}`;
}
/** Only [[tables]]: appended at the end of the file they can never capture the user's top-level keys. */
export function vibeBlockLines(ctx) {
    const provider = [
        "[[providers]]",
        `name = ${tomlString(PROVIDER_ID)}`,
        `api_base = ${tomlString(ctx.baseUrl)}`,
        `api_key_env_var = ${tomlString(TOKEN_ENV)}`,
        `api_style = "openai"`,
        `backend = "generic"`,
    ];
    const models = MODEL_ALIASES.flatMap((alias) => [
        "",
        "[[models]]",
        `name = ${tomlString(alias)}`,
        `provider = ${tomlString(PROVIDER_ID)}`,
        `alias = ${tomlString(modelAlias(alias))}`,
        `max_context_length = ${CONTEXT_WINDOW}`,
    ]);
    return [...provider, ...models];
}
/** The top-level part of the user's file: everything before the first [table] header, outside our block. */
function topLevel(text) {
    const outside = outsideBlock(text);
    const header = TABLE_HEADER.exec(outside);
    return header ? outside.slice(0, header.index) : outside;
}
/**
 * Sets the top-level active_model: rewrites the existing line in place, or puts a new one at the very top
 * of the file (a key above every table is top-level, whatever follows it).
 */
function withActiveModel(text, activeLine) {
    const top = topLevel(text);
    const match = ACTIVE_MODEL_ASSIGNMENT.exec(top);
    if (!match)
        return `${activeLine}\n\n${text}`;
    const start = text.indexOf(match[0]);
    return text.slice(0, start) + activeLine + text.slice(start + match[0].length);
}
function activeModelState(before) {
    if (before === undefined)
        return defaultState(true, undefined);
    const match = ACTIVE_MODEL_ASSIGNMENT.exec(topLevel(before));
    const value = match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
    return defaultState(match === null || value.length === 0, aliasAfter(value, `${PROVIDER_ID}-`));
}
function planVibe(ctx, files) {
    const path = configPath(ctx);
    const before = files.get(path);
    const lines = vibeBlockLines(ctx);
    const activeLine = `active_model = ${tomlString(modelAlias(ctx.alias))}`;
    const env = tokenEnv(ctx);
    const runWithModel = `VIBE_ACTIVE_MODEL=${modelAlias(ctx.alias)} vibe`;
    const usageNote = {
        en: "Mistral Vibe needs token usage in streamed replies. freevibe passes each provider's stream through as is, so with some providers usage may be missing and Vibe may complain.",
        es: "Mistral Vibe necesita el uso de tokens en las respuestas en streaming. freevibe reenvía el stream de cada proveedor tal cual, así que con algunos proveedores puede faltar y Vibe puede quejarse.",
    };
    const snippet = { path, language: "toml", text: [activeLine, "", ...lines].join("\n") };
    if (before !== undefined && hasBrokenBlock(before)) {
        return { status: "print-only", files: [], snippet, env, run: runWithModel, notes: [brokenBlockProblem(path), usageNote] };
    }
    if (before !== undefined && USER_DEFINES_OURS.test(outsideBlock(before))) {
        return {
            status: "print-only",
            files: [],
            snippet,
            env,
            run: runWithModel,
            notes: [
                {
                    en: `${path} already defines a "freevibe" provider or model outside freevibe's block. To avoid duplicates nothing is written: update it by hand.`,
                    es: `${path} ya define un proveedor o modelo "freevibe" fuera del bloque de freevibe. Para no duplicarlo no se escribe nada: actualízalo a mano.`,
                },
                usageNote,
            ],
        };
    }
    // The block holds only tables (appended at the end); active_model is the one top-level key, set above every table.
    const withBlock = upsertBlock(before, lines);
    const state = activeModelState(before);
    const choice = chooseDefault(ctx, state);
    const after = choice.set ? withActiveModel(withBlock, activeLine) : withBlock;
    return {
        status: "writes",
        files: [plannedFile(ctx, path, before, after)],
        snippet,
        env,
        run: choice.set || state.kind === "ours" ? "vibe" : runWithModel,
        notes: [
            ...choice.notes,
            ...(choice.set || state.kind === "ours" ? [] : [{ en: `Or start Vibe with ${runWithModel}, or pick a freevibe model with /model.`, es: `O arranca Vibe con ${runWithModel}, o elige un modelo de freevibe con /model.` }]),
            usageNote,
            { en: "For a fully local setup also set enable_telemetry = false.", es: "Para un uso totalmente local pon también enable_telemetry = false." },
        ],
    };
}
export const mistralVibeTarget = {
    id: "mistral-vibe",
    name: "Mistral Vibe",
    kind: "agent-cli",
    mode: "writes",
    verifiedEndToEnd: false,
    executables: ["vibe"],
    knownPaths: () => [],
    inputs: (ctx) => [configPath(ctx)],
    plan: planVibe,
};
