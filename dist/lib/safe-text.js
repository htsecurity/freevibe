import { tr } from "./lang.js";
/**
 * Marks a string as safe without checking it. Only these files may call it (a test enforces
 * the list): src/lib/safe-text.ts, src/lib/sanitize.ts and src/tui/theme.ts.
 */
export function trustAsSafeText(text) {
    return text;
}
/** One of freevibe's own static `{ en, es }` strings, in the current interface language. */
export function ui(text) {
    return trustAsSafeText(tr(text));
}
/**
 * Fills `{name}` placeholders in one of freevibe's own strings. Values must already be
 * SafeText (or numbers), so untrusted text cannot sneak in through a placeholder.
 */
export function uiFormat(text, values) {
    const filled = tr(text).replace(/\{(\w+)\}/g, (whole, name) => {
        const value = values[name];
        return value === undefined ? whole : String(value);
    });
    return trustAsSafeText(filled);
}
/** Joins safe parts; the separator is safe too, so the result stays safe. */
export function joinSafe(parts, separator = trustAsSafeText("")) {
    return trustAsSafeText(parts.join(separator));
}
/** A number formatted for the current language (1.234 in es, 1,234 in en) is always safe. */
export function safeNumber(value, options) {
    return trustAsSafeText(new Intl.NumberFormat(tr({ en: "en-GB", es: "es-ES" }), options).format(value));
}
export const EMPTY_SAFE = trustAsSafeText("");
