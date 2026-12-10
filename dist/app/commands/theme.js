import { ui, uiFormat } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import { isThemeChoice, THEME_CHOICES, themeChoice } from "../../tui/theme.js";
import { select } from "./dialogs.js";
export const THEME_TITLE = { en: "Colours", es: "Colores" };
export function themeLabel(choice) {
    switch (choice) {
        case "auto": return ui({ en: "Automatic", es: "Automático" });
        case "dark": return ui({ en: "Dark background", es: "Fondo oscuro" });
        case "light": return ui({ en: "Light background", es: "Fondo claro" });
        case "high-contrast": return ui({ en: "High contrast", es: "Alto contraste" });
        case "none": return ui({ en: "No colours", es: "Sin colores" });
    }
}
function themeDetail(choice) {
    switch (choice) {
        case "auto": return ui({ en: "Light when the terminal says its background is light; otherwise dark", es: "Claro si la terminal indica que su fondo es claro; si no, oscuro" });
        case "dark": return ui({ en: "For a black or dark terminal (the colours freevibe always had)", es: "Para una terminal negra u oscura (los colores de siempre)" });
        case "light": return ui({ en: "For a white or pale terminal: darker colours that can be read on it", es: "Para una terminal blanca o clara: colores más oscuros que se leen bien" });
        case "high-contrast": return ui({ en: "No grey or coloured text: your terminal's own text colour, with bold", es: "Sin texto gris ni de colores: el color de texto de tu terminal, con negrita" });
        case "none": return ui({ en: "Plain text without any colour", es: "Texto sin ningún color" });
    }
}
/** Words accepted after /theme, in either language. */
const THEME_WORDS = {
    auto: "auto", automatic: "auto", automatico: "auto", "automático": "auto",
    dark: "dark", oscuro: "dark",
    light: "light", claro: "light",
    "high-contrast": "high-contrast", contrast: "high-contrast", "alto-contraste": "high-contrast", contraste: "high-contrast",
    none: "none", off: "none", ninguno: "none", "sin-colores": "none", "no-colours": "none", "no-colors": "none",
};
/** The theme a typed argument names ("light", "claro", "high contrast"), if any. */
export function parseThemeArg(arg) {
    const word = arg.trim().toLowerCase().replace(/[\s_]+/gu, "-");
    if (!Object.hasOwn(THEME_WORDS, word))
        return undefined;
    return THEME_WORDS[word];
}
const USAGE = {
    en: "Themes: auto, dark, light, high-contrast, none. Example: /theme light",
    es: "Temas: auto, oscuro, claro, alto-contraste, ninguno. Ejemplo: /tema claro",
};
const SAVED = {
    en: "Colours: {theme}. They apply the next time you open freevibe.",
    es: "Colores: {theme}. Se aplican la próxima vez que abras freevibe.",
};
const ENV_WINS = {
    en: "Note: FREEVIBE_THEME={value} is set in this terminal and wins over this setting.",
    es: "Aviso: FREEVIBE_THEME={value} está definida en esta terminal y manda sobre este ajuste.",
};
/** /theme [name]: saves the colour theme (app.json). With no name it opens a picker. */
export async function themeCommand(app, arg, env = process.env) {
    const typed = arg.trim();
    const named = parseThemeArg(typed);
    if (typed !== "" && named === undefined) {
        app.commit(ui(USAGE));
        return;
    }
    const current = app.state.theme ?? "auto";
    const order = [current, ...THEME_CHOICES.filter((choice) => choice !== current)];
    const options = order.map((choice) => ({ value: choice, label: themeLabel(choice), detail: themeDetail(choice) }));
    const theme = named ?? await select(app, ui(THEME_TITLE), options);
    if (theme === undefined)
        return;
    await app.saveTheme(theme);
    app.commit(uiFormat(SAVED, { theme: themeLabel(theme) }));
    const fromEnv = env.FREEVIBE_THEME?.trim().toLowerCase();
    if (isThemeChoice(fromEnv) && themeChoice(env, theme) !== theme)
        app.commit(uiFormat(ENV_WINS, { value: stripTerminal(fromEnv) }));
}
