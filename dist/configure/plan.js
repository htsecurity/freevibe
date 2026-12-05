import { parseJsonObject, renderJson, stringifyJson } from "./formats/json.js";
import { TOKEN_ENV } from "./types.js";
export function plannedFile(ctx, path, before, after) {
    return { path, before, after, sensitive: after.includes(ctx.token) };
}
export function tokenEnv(ctx) {
    return [{ name: TOKEN_ENV, value: ctx.token }];
}
export function modelLabel(alias) {
    return `freevibe ${alias}`;
}
/** Whether to (re)write a tool setting that may already hold a value: when it is empty, or with --default. */
export function shouldSetDefault(ctx, unset) {
    return unset || ctx.makeDefault;
}
export const KEPT_DEFAULT_NOTE = {
    en: "Your current default model was kept. Re-run with --default to make freevibe the default.",
    es: "Se ha mantenido tu modelo por defecto. Vuelve a ejecutarlo con --default para que freevibe sea el modelo por defecto.",
};
export function defaultState(unset, ourAlias) {
    if (unset)
        return { kind: "unset" };
    return ourAlias === undefined ? { kind: "theirs" } : { kind: "ours", alias: ourAlias };
}
/** The alias after `prefix` ("freevibe/coder" → "coder"), or undefined when the value is not freevibe's. */
export function aliasAfter(value, prefix) {
    return typeof value === "string" && value.startsWith(prefix) && value.length > prefix.length ? value.slice(prefix.length) : undefined;
}
/**
 * Sets our default when none is set or with --default. Otherwise the current default stays: the user's own
 * gets the "kept" note; freevibe's own default stays silently (or with a hint when --model asked for another alias).
 */
export function chooseDefault(ctx, state) {
    if (state.kind === "unset" || ctx.makeDefault)
        return { set: true, notes: [] };
    if (state.kind === "theirs")
        return { set: false, notes: [KEPT_DEFAULT_NOTE] };
    if (state.alias === ctx.alias)
        return { set: false, notes: [] };
    return {
        set: false,
        notes: [
            {
                en: `freevibe is already the default model (freevibe ${state.alias}) and it stays. Re-run with --default to switch it to freevibe ${ctx.alias}.`,
                es: `freevibe ya es el modelo por defecto (freevibe ${state.alias}) y se mantiene. Vuelve a ejecutarlo con --default para cambiarlo a freevibe ${ctx.alias}.`,
            },
        ],
    };
}
export const LITERAL_TOKEN_NOTE = {
    en: "The file stores your local freevibe token. It only works against the gateway on this computer.",
    es: "El archivo guarda tu token local de freevibe. Solo sirve contra el gateway de este ordenador.",
};
/** Plan for a strict-JSON config file; JSONC or broken files switch the run to print-only. */
export function jsonPlan(input) {
    const { ctx, path, before } = input;
    const base = { env: input.env ?? [], ...(input.run ? { run: input.run } : {}), ...(input.runHint ? { runHint: input.runHint } : {}) };
    const snippet = { path, language: "json", text: stringifyJson(input.snippet) };
    const parsed = parseJsonObject(before, path);
    if (!parsed.ok) {
        return { ...base, status: "print-only", files: [], snippet, notes: [parsed.problem, ...(input.notes ?? [])] };
    }
    const merged = input.merge(parsed.value);
    const after = renderJson(before, parsed, merged.value);
    return {
        ...base,
        status: "writes",
        files: [plannedFile(ctx, path, before, after)],
        snippet,
        notes: [...merged.notes, ...(input.notes ?? [])],
    };
}
/** Picks the existing file among candidates (first wins), or the first candidate for a new file. */
export function pickExisting(files, candidates) {
    const found = candidates.find((path) => files.get(path) !== undefined);
    return found ?? candidates[0] ?? "";
}
