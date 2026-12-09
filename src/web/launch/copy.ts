/** Terminal copy of the launch flow (web spec §5.8: launch.*). */
import type { WireLang } from "../protocol.js";

type Copy = Readonly<Record<WireLang, string>>;

const PORT_TAKEN: Copy = {
  es: "Otro programa está usando el puerto {port}. Para la otra copia o usa `freevibe web --port {other}`.",
  en: "Another program is using port {port}. Stop it or use `freevibe web --port {other}`.",
};
const FREEVIBE_RUNNING: Copy = {
  es: "freevibe ya está funcionando en el puerto {port}, pero sin el panel web. Páralo (`freevibe stop`, o Ctrl+C en su terminal) y vuelve a ejecutar `freevibe web`, o usa `freevibe web --port {other}`.",
  en: "freevibe is already running on port {port}, but without the web panel. Stop it (`freevibe stop`, or Ctrl+C in its terminal) and run `freevibe web` again, or use `freevibe web --port {other}`.",
};
const NO_BROWSER: Copy = {
  es: "Si el navegador no se abre, ejecuta `freevibe web --code` y pega el código en la página.",
  en: "If the browser does not open, run `freevibe web --code` and paste the code into the page.",
};
const RETRY: Copy = {
  es: "freevibe no responde ahora mismo. Vuelve a ejecutar `freevibe web` en unos segundos.",
  en: "freevibe is not answering right now. Run `freevibe web` again in a few seconds.",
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

export const launchCopy = {
  portTaken: (lang: WireLang, port: number): string => fill(PORT_TAKEN[lang], { port: String(port), other: String(port + 1) }),
  freevibeRunning: (lang: WireLang, port: number): string => fill(FREEVIBE_RUNNING[lang], { port: String(port), other: String(port + 1) }),
  noBrowser: (lang: WireLang): string => NO_BROWSER[lang],
  retry: (lang: WireLang): string => RETRY[lang],
  code: (lang: WireLang, url: string, code: string): string => fill(CODE[lang], { url, code }),
  opening: (lang: WireLang, url: string): string => fill(OPENING[lang], { url }),
  notStarted: (lang: WireLang): string => NOT_STARTED[lang],
};
