const PORT_TAKEN = {
    es: "Otro programa está usando el puerto {port}. Para la otra copia o usa `freevibe web --port {other}`.",
    en: "Another program is using port {port}. Stop it or use `freevibe web --port {other}`.",
};
const FREEVIBE_RUNNING = {
    es: "freevibe ya está funcionando en el puerto {port}, pero sin el panel web. Páralo (`freevibe stop`, o Ctrl+C en su terminal) y vuelve a ejecutar `freevibe web`, o usa `freevibe web --port {other}`.",
    en: "freevibe is already running on port {port}, but without the web panel. Stop it (`freevibe stop`, or Ctrl+C in its terminal) and run `freevibe web` again, or use `freevibe web --port {other}`.",
};
const NO_BROWSER = {
    es: "Si el navegador no se abre, ejecuta `freevibe web --code` y pega el código en la página.",
    en: "If the browser does not open, run `freevibe web --code` and paste the code into the page.",
};
const RETRY = {
    es: "freevibe no responde ahora mismo. Vuelve a ejecutar `freevibe web` en unos segundos.",
    en: "freevibe is not answering right now. Run `freevibe web` again in a few seconds.",
};
const CODE = {
    es: "Abre {url} y pega este código (caduca en 2 minutos): {code}",
    en: "Open {url} and paste this code (it expires in 2 minutes): {code}",
};
const OPENING = { es: "Panel de freevibe: {url}", en: "freevibe panel: {url}" };
const NOT_STARTED = {
    es: "No he podido arrancar freevibe. Prueba `freevibe serve` y mira el error.",
    en: "Could not start freevibe. Try `freevibe serve` and look at the error.",
};
function fill(template, values) {
    return template.replace(/\{(\w+)\}/gu, (whole, key) => values[key] ?? whole);
}
export const launchCopy = {
    portTaken: (lang, port) => fill(PORT_TAKEN[lang], { port: String(port), other: String(port + 1) }),
    freevibeRunning: (lang, port) => fill(FREEVIBE_RUNNING[lang], { port: String(port), other: String(port + 1) }),
    noBrowser: (lang) => NO_BROWSER[lang],
    retry: (lang) => RETRY[lang],
    code: (lang, url, code) => fill(CODE[lang], { url, code }),
    opening: (lang, url) => fill(OPENING[lang], { url }),
    notStarted: (lang) => NOT_STARTED[lang],
};
