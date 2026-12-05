import { isDeepStrictEqual } from "node:util";
const BOM = "\uFEFF";
export function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** Comments or trailing commas: valid JSONC that we refuse to rewrite (it would lose them). */
function looksLikeJsonc(text) {
    return /(^|[^:"'])\/\/|\/\*[\s\S]*?\*\/|,\s*[}\]]/.test(text);
}
function detectIndent(text) {
    const match = /\n([ \t]+)\S/.exec(text);
    return match?.[1] ?? "  ";
}
/** Parses a config file strictly. An empty or missing file is an empty object. */
export function parseJsonObject(source, path) {
    const bom = source?.startsWith(BOM) ?? false;
    const text = bom ? source?.slice(BOM.length) : source;
    if (text === undefined || text.trim().length === 0)
        return { ok: true, value: {}, indent: "  ", bom };
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        return looksLikeJsonc(text)
            ? {
                ok: false,
                problem: {
                    en: `${path} has comments or trailing commas (JSONC). freevibe will not rewrite it, so nothing is lost: paste the snippet below into it yourself.`,
                    es: `${path} tiene comentarios o comas finales (JSONC). freevibe no lo reescribe para no perder nada: pega tú el fragmento de abajo.`,
                },
            }
            : {
                ok: false,
                problem: {
                    en: `${path} is not valid JSON. Fix it first, or paste the snippet below by hand.`,
                    es: `${path} no es un JSON válido. Corrígelo primero o pega a mano el fragmento de abajo.`,
                },
            };
    }
    if (!isRecord(raw)) {
        return {
            ok: false,
            problem: { en: `${path} does not contain a JSON object.`, es: `${path} no contiene un objeto JSON.` },
        };
    }
    return { ok: true, value: raw, indent: detectIndent(text), bom };
}
export function stringifyJson(value, indent = "  ") {
    return `${JSON.stringify(value, null, indent)}\n`;
}
/** Returns `record[key]` as an object, or an empty one. */
export function childObject(record, key) {
    const value = record[key];
    return isRecord(value) ? value : {};
}
/** True when the key is missing, null or an empty string. */
export function isUnset(record, key) {
    const value = record[key];
    return value === undefined || value === null || value === "";
}
/**
 * The new file text: unchanged (byte for byte) when the merged value equals what was there,
 * so a second run never reformats the user's file.
 */
export function renderJson(before, parsed, merged) {
    if (before !== undefined && isDeepStrictEqual(parsed.value, merged))
        return before;
    return `${parsed.bom === true ? BOM : ""}${stringifyJson(merged, parsed.indent)}`;
}
/** Replaces (or appends) the array item whose `key` equals `id`. */
export function upsertBy(items, key, id, item) {
    const index = items.findIndex((entry) => isRecord(entry) && entry[key] === id);
    if (index < 0)
        return [...items, item];
    return items.map((entry, position) => (position === index ? item : entry));
}
export function arrayAt(record, key) {
    const value = record[key];
    return Array.isArray(value) ? value : [];
}
