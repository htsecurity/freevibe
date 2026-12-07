export const SPANISH_REPLY_REMINDER = "[The user wrote in Spanish: reply in Spanish (Spain).]";
/** Common Spanish words that are not also everyday English words (no "no", "me", "a"). */
const SPANISH_WORDS = new Set([
    "que", "qué", "de", "del", "el", "la", "los", "las", "y", "en", "un", "una", "unos", "unas", "por", "para", "con", "es", "lo",
    "como", "cómo", "más", "mas", "pero", "su", "sus", "al", "ya", "este", "esta", "esto", "estos", "sí", "porque", "muy", "sin",
    "sobre", "también", "hasta", "hay", "donde", "dónde", "cuando", "quiero", "quieres", "puedes", "puedo", "haz", "hacer", "tengo",
    "tiene", "gracias", "todo", "toda", "todos", "mejor", "mejores", "menos", "durante", "dia", "día", "tarde", "ahora", "aquí",
    "bien", "eso", "ese", "esa", "mi", "tu", "se", "le", "les", "nos", "arregla", "añade", "crea", "usa", "utilizar", "programar",
    "programando", "funciona", "recomiendas", "necesito", "sigue", "vale", "pon", "quita", "cambia", "hazlo",
]);
/** Common English words, so mixed text leans to the language with more of them. */
const ENGLISH_WORDS = new Set([
    "the", "and", "is", "are", "to", "of", "it", "this", "that", "with", "for", "you", "please", "fix", "make", "use", "run", "now",
    "what", "how", "about", "from", "file", "files", "tests", "other", "can", "should", "would", "add", "remove", "change", "then",
]);
/** ¿ ¡ ñ: Spanish whatever the words. Accented vowels: a lighter hint. */
const STRONG_MARKS = /[¿¡ñÑ]/u;
const ACCENTS = /[áéíóúÁÉÍÓÚ]/u;
const STRONG_SCORE = 2;
const MIN_SCORE = 2;
/** Lines that read as code (assignments, calls, statements, comments) say nothing about the language. */
const CODE_LINE = /[;{}=<>]|\/\/|\w\(/u;
function prose(text) {
    return text
        .replace(/```[\s\S]*?(```|$)/gu, " ")
        .replace(/`[^`]*`/gu, " ")
        .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/giu, " ")
        .split("\n")
        .filter((line) => !CODE_LINE.test(line))
        .join("\n");
}
const words = (text) => text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
function scores(text) {
    const body = prose(text);
    const tokens = words(body);
    return {
        spanish: tokens.filter((token) => SPANISH_WORDS.has(token)).length + (STRONG_MARKS.test(body) ? STRONG_SCORE : 0) + (ACCENTS.test(body) ? 1 : 0),
        english: tokens.filter((token) => ENGLISH_WORDS.has(token)).length,
    };
}
/** True when the text is clearly Spanish prose. */
export function isSpanishText(text) {
    const { spanish, english } = scores(text);
    return spanish >= MIN_SCORE && spanish > english;
}
/** "es" when clearly Spanish, "other" when clearly English, undefined for short or unclear text ("sigue", "ok"). */
export function turnLanguage(text) {
    const { spanish, english } = scores(text);
    if (spanish >= MIN_SCORE && spanish > english)
        return "es";
    if (english >= MIN_SCORE && english > spanish)
        return "other";
    return undefined;
}
/** Whether the conversation is in Spanish after this turn: an unclear turn keeps the previous answer. */
export function spanishAfter(previous, text) {
    const language = turnLanguage(text);
    return language === undefined ? previous : language === "es";
}
/** Notes the agent adds as user messages (ledger, loop detector, summary, landing note) start with "[". */
const isNote = (text) => text.trimStart().startsWith("[");
/** The conversation language of a resumed history: the newest user message (not a note) that is clear. */
export function spanishHistory(history) {
    const own = history.flatMap((entry) => (entry.role === "user" && !isNote(entry.text) ? [entry.text] : []));
    return own.reduce(spanishAfter, false);
}
/**
 * The history to send, with SPANISH_REPLY_REMINDER after its latest user message when the conversation
 * is Spanish and either the UI language is not, or that message is an English note rather than the
 * user's own text. A copy: the stored history is never changed.
 */
export function withReplyReminder(history, input) {
    if (!input.spanish)
        return history;
    const last = history.findLastIndex((entry) => entry.role === "user" || entry.role === "note");
    const entry = history[last];
    if (entry === undefined || (entry.role !== "user" && entry.role !== "note"))
        return history;
    if (entry.role === "user" && input.lang === "es" && entry.text === input.ownText)
        return history;
    return history.map((item, i) => (i === last && (item.role === "user" || item.role === "note") ? { ...item, text: `${item.text}\n\n${SPANISH_REPLY_REMINDER}` } : item));
}
