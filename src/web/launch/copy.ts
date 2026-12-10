/** Terminal copy of the launch flow (web spec §5.8: launch.*). */
import type { WireLang } from "../protocol.js";

type Copy = Readonly<Record<WireLang, string>>;

/** `{lang}` is ` --lang es|en` when this launch had the flag (web --lang), else empty: the command stays as typed. */
const PORT_TAKEN: Copy = {
  es: "Otro programa está usando el puerto {port}. Para la otra copia o usa `freevibe web --port {other}{lang}`.",
  en: "Another program is using port {port}. Stop it or use `freevibe web --port {other}{lang}`.",
};
const FREEVIBE_RUNNING: Copy = {
  es: "freevibe ya está funcionando en el puerto {port}, pero sin el panel web. Páralo (`freevibe stop`, o Ctrl+C en su terminal) y vuelve a ejecutar `freevibe web{lang}`, o usa `freevibe web --port {other}{lang}`.",
  en: "freevibe is already running on port {port}, but without the web panel. Stop it (`freevibe stop`, or Ctrl+C in its terminal) and run `freevibe web{lang}` again, or use `freevibe web --port {other}{lang}`.",
};
const NO_BROWSER: Copy = {
  es: "Si el navegador no se abre, ejecuta `freevibe web --code{lang}` y pega el código en la página.",
  en: "If the browser does not open, run `freevibe web --code{lang}` and paste the code into the page.",
};
/** `--no-open`: no browser was asked for, so the hint says how to get in by hand (a6#3). */
const OPEN_YOURSELF: Copy = {
  es: "Abre esa dirección en tu navegador. Para entrar ejecuta: freevibe web --code{lang}",
  en: "Open that address in your browser. To sign in run: freevibe web --code{lang}",
};
/** Printed only when this launch had to start the background gateway (a6#3). */
const BACKGROUND: Copy = {
  es: "freevibe sigue funcionando en segundo plano. Páralo con: freevibe stop",
  en: "freevibe keeps running in the background. Stop it with: freevibe stop",
};
const RETRY: Copy = {
  es: "freevibe no responde ahora mismo. Vuelve a ejecutar `freevibe web{lang}` en unos segundos.",
  en: "freevibe is not answering right now. Run `freevibe web{lang}` again in a few seconds.",
};
const CODE: Copy = {
  es: "Abre {url} y pega este código (caduca en 2 minutos): {code}",
  en: "Open {url} and paste this code (it expires in 2 minutes): {code}",
};
const OPENING: Copy = { es: "Panel de freevibe: {url}", en: "freevibe panel: {url}" };
const NOT_STARTED: Copy = {
  es: "No he podido arrancar freevibe. Prueba `freevibe serve` y mira el error.",
  en: "Could not start freevibe. Try `freevibe serve` and look at the error.",
};

function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (whole, key: string) => values[key] ?? whole);
}

/** The `--lang` a suggested `freevibe web` command repeats, so following it keeps the panel's language. */
function langFlag(panelLang: WireLang | undefined): string {
  return panelLang === undefined ? "" : ` --lang ${panelLang}`;
}

/** `lang` is the terminal's language; `panelLang` the `--lang` of this launch, repeated in the commands it suggests. */
export const launchCopy = {
  portTaken: (lang: WireLang, port: number, panelLang?: WireLang): string =>
    fill(PORT_TAKEN[lang], { port: String(port), other: String(port + 1), lang: langFlag(panelLang) }),
  freevibeRunning: (lang: WireLang, port: number, panelLang?: WireLang): string =>
    fill(FREEVIBE_RUNNING[lang], { port: String(port), other: String(port + 1), lang: langFlag(panelLang) }),
  noBrowser: (lang: WireLang, panelLang?: WireLang): string => fill(NO_BROWSER[lang], { lang: langFlag(panelLang) }),
  openYourself: (lang: WireLang, panelLang?: WireLang): string => fill(OPEN_YOURSELF[lang], { lang: langFlag(panelLang) }),
  background: (lang: WireLang): string => BACKGROUND[lang],
  retry: (lang: WireLang, panelLang?: WireLang): string => fill(RETRY[lang], { lang: langFlag(panelLang) }),
  code: (lang: WireLang, url: string, code: string): string => fill(CODE[lang], { url, code }),
  opening: (lang: WireLang, url: string): string => fill(OPENING[lang], { url }),
  notStarted: (lang: WireLang): string => NOT_STARTED[lang],
};
