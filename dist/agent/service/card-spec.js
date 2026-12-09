const LOCALES = { en: "en-GB", es: "es-ES" };
/** A whole number as each language writes it (1.234 in es, 1,234 in en), as the TUI's count() does. */
export function formatCount(value, lang) {
    return new Intl.NumberFormat(LOCALES[lang], { useGrouping: "always", maximumFractionDigits: 0 }).format(Math.round(value));
}
function valueIn(value, lang) {
    if (typeof value === "number")
        return formatCount(value, lang);
    return typeof value === "string" ? value : value[lang];
}
/** Fills `{name}` placeholders in both languages; an unknown name stays as written. */
export function fill(template, values) {
    const one = (lang) => template[lang].replace(/\{(\w+)\}/gu, (whole, name) => {
        const value = values[name];
        return value === undefined ? whole : valueIn(value, lang);
    });
    return { en: one("en"), es: one("es") };
}
/** The same text in both languages (a name, a path, a number already formatted). */
export const same = (text) => ({ en: text, es: text });
/** Joins pairs language by language. */
export function joinLocalized(parts, separator = "") {
    const sep = typeof separator === "string" ? same(separator) : separator;
    return { en: parts.map((part) => part.en).join(sep.en), es: parts.map((part) => part.es).join(sep.es) };
}
