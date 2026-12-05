let current = "en";
/**
 * Picks the interface language: --lang flag, FREEVIBE_LANG, the saved config, then the
 * system locale (LC_ALL, LC_MESSAGES, LANG, Intl). Anything starting with "es" is Spanish.
 */
export function detectLang(options = {}) {
    const env = options.env ?? process.env;
    const candidates = [
        options.flag,
        env.FREEVIBE_LANG,
        options.saved,
        env.LC_ALL,
        env.LC_MESSAGES,
        env.LANG,
        Intl.DateTimeFormat().resolvedOptions().locale,
    ];
    for (const candidate of candidates) {
        if (!candidate)
            continue;
        const lower = candidate.toLowerCase();
        if (lower.startsWith("es"))
            return "es";
        if (lower.startsWith("en"))
            return "en";
    }
    return "en";
}
export function setLang(lang) {
    current = lang;
}
export function getLang() {
    return current;
}
/** Translates an inline { en, es } pair (or a catalog Localized value). */
export function tr(text) {
    return text[current];
}
