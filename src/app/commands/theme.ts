import type { Localized } from "../../catalog/schema.js";
import { ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import type { ChoiceOption } from "../../tui/screen.js";
import { isThemeChoice, THEME_CHOICES, themeChoice, type ThemeChoice } from "../../tui/theme.js";
import { select, type DialogApp } from "./dialogs.js";

/** The part of the app /theme needs, so it can be tested with fakes. */
export interface ThemeCommandApp extends DialogApp {
  readonly state: { readonly theme?: ThemeChoice };
  commit(...lines: SafeText[]): void;
  saveTheme(theme: ThemeChoice): Promise<void>;
}

export const THEME_TITLE: Localized = { en: "Colours", es: "Colores" };

export function themeLabel(choice: ThemeChoice): SafeText {
  switch (choice) {
    case "auto": return ui({ en: "Automatic", es: "Automático" });
    case "dark": return ui({ en: "Dark background", es: "Fondo oscuro" });
    case "light": return ui({ en: "Light background", es: "Fondo claro" });
    case "high-contrast": return ui({ en: "High contrast", es: "Alto contraste" });
    case "none": return ui({ en: "No colours", es: "Sin colores" });
  }
}

function themeDetail(choice: ThemeChoice): SafeText {
  switch (choice) {
    case "auto": return ui({ en: "Light when the terminal says its background is light; otherwise dark", es: "Claro si la terminal indica que su fondo es claro; si no, oscuro" });
    case "dark": return ui({ en: "For a black or dark terminal (the colours freevibe always had)", es: "Para una terminal negra u oscura (los colores de siempre)" });
    case "light": return ui({ en: "For a white or pale terminal: darker colours that can be read on it", es: "Para una terminal blanca o clara: colores más oscuros que se leen bien" });
    case "high-contrast": return ui({ en: "No grey or coloured text: your terminal's own text colour, with bold", es: "Sin texto gris ni de colores: el color de texto de tu terminal, con negrita" });
    case "none": return ui({ en: "Plain text without any colour", es: "Texto sin ningún color" });
  }
}

/** Words accepted after /theme, in either language. */
const THEME_WORDS: Readonly<Record<string, ThemeChoice>> = {
  auto: "auto", automatic: "auto", automatico: "auto", "automático": "auto",
  dark: "dark", oscuro: "dark",
  light: "light", claro: "light",
  "high-contrast": "high-contrast", contrast: "high-contrast", "alto-contraste": "high-contrast", contraste: "high-contrast",
  none: "none", off: "none", ninguno: "none", "sin-colores": "none", "no-colours": "none", "no-colors": "none",
};

/** The theme a typed argument names ("light", "claro", "high contrast"), if any. */
export function parseThemeArg(arg: string): ThemeChoice | undefined {
  const word = arg.trim().toLowerCase().replace(/[\s_]+/gu, "-");
  if (!Object.hasOwn(THEME_WORDS, word)) return undefined;
  return THEME_WORDS[word];
}

const USAGE: Localized = {
  en: "Themes: auto, dark, light, high-contrast, none. Example: /theme light",
  es: "Temas: auto, oscuro, claro, alto-contraste, ninguno. Ejemplo: /tema claro",
};
const SAVED: Localized = {
  en: "Colours: {theme}. They apply the next time you open freevibe.",
  es: "Colores: {theme}. Se aplican la próxima vez que abras freevibe.",
};
const ENV_WINS: Localized = {
  en: "Note: FREEVIBE_THEME={value} is set in this terminal and wins over this setting.",
  es: "Aviso: FREEVIBE_THEME={value} está definida en esta terminal y manda sobre este ajuste.",
};

/** /theme [name]: saves the colour theme (app.json). With no name it opens a picker. */
export async function themeCommand(app: ThemeCommandApp, arg: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<void> {
  const typed = arg.trim();
  const named = parseThemeArg(typed);
  if (typed !== "" && named === undefined) { app.commit(ui(USAGE)); return; }
  const current = app.state.theme ?? "auto";
  const order: readonly ThemeChoice[] = [current, ...THEME_CHOICES.filter((choice) => choice !== current)];
  const options: readonly ChoiceOption<ThemeChoice>[] = order.map((choice) => ({ value: choice, label: themeLabel(choice), detail: themeDetail(choice) }));
  const theme = named ?? await select(app, ui(THEME_TITLE), options);
  if (theme === undefined) return;
  await app.saveTheme(theme);
  app.commit(uiFormat(SAVED, { theme: themeLabel(theme) }));
  const fromEnv = env.FREEVIBE_THEME?.trim().toLowerCase();
  if (isThemeChoice(fromEnv) && themeChoice(env, theme) !== theme) app.commit(uiFormat(ENV_WINS, { value: stripTerminal(fromEnv) }));
}
