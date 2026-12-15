/**
 * Ajustes, Sistema, onboarding and Ayuda from the browser (web spec §5.6, §5.7, §11 S8 E2E; rows P12, P13,
 * P37, P42, P43, P68, P76, P79, P81, P89, P98, P99): the first-run language card, the one-time Spanish
 * offer, onboarding with no keys, Privacidad, the Agente and General settings, Ayuda with every command,
 * Uso y cuotas, Diagnóstico, the connection details, and "Apagar freevibe" ending on the closed page.
 */
import { expect, test, type Page } from "@playwright/test";
import { launchWithCli } from "./cli-launch.js";
import { answerCard, BAD_KEY, GOOD_KEY, KEYLESS_NAME, signInAdmin, startAdminApp, type AdminE2eOptions, type AdminE2eRig } from "./admin-rig.js";

let rig: AdminE2eRig | undefined;

test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function boot(page: Page, hash: string, options: AdminE2eOptions = {}): Promise<AdminE2eRig> {
  rig = await startAdminApp(options);
  await signInAdmin(page, rig, hash);
  return rig;
}

/* ───────── onboarding (§5.7) ───────── */

test("a first visit with no keys lands on the welcome page; the language card preselects the browser's, and Esc saves nothing", { tag: ["@P12", "@P37"] }, async ({ page }) => {
  const target = await boot(page, "#/", { keys: [] });
  await expect(page).toHaveURL(/#\/bienvenida$/);
  const card = page.locator("#welcome-lang");
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Español" })).toHaveAttribute("aria-pressed", "true");
  await expect(card.getByRole("button", { name: "Español" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  expect(target.config().lang).toBeUndefined();
});

test("signing in with the pasted code (`freevibe web --code`) also reaches the welcome page and the admin actions", { tag: ["@P37", "@P89"] }, async ({ page }) => {
  rig = await startAdminApp({ keys: [] });
  await page.goto(`${rig.origin}/#/entrar`);
  await page.locator("#code-input").fill(await rig.code());
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/#\/bienvenida$/);
  await expect(page.locator("#welcome-choices")).toContainText(KEYLESS_NAME);
  await page.goto(`${rig.origin}/#/proveedores`);
  await expect(page.locator("#prov-actions")).toBeVisible();
});

test("choosing a language on the welcome page saves it for the terminal too; Saltar saves nothing", { tag: "@P12" }, async ({ page }) => {
  const target = await boot(page, "#/bienvenida", { keys: [] });
  await page.locator("#welcome-lang").getByRole("button", { name: "Saltar" }).click();
  await expect(page.locator("#welcome-lang")).toBeHidden();
  expect(target.config().lang).toBeUndefined();
  await page.reload();
  await page.locator("#welcome-lang").getByRole("button", { name: "English" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Welcome to Freevibe" })).toBeVisible();
  await expect.poll(() => target.config().lang).toBe("en");
});

test("onboarding with no keys offers the keyless provider, OpenRouter and local AI; starting free is remembered", { tag: ["@P37", "@P89"] }, async ({ page }) => {
  const target = await boot(page, "#/", { keys: [] });
  await expect(page).toHaveURL(/#\/bienvenida$/);
  const choices = page.locator("#welcome-choices");
  await expect(choices.getByRole("button", { name: `Empezar ya con ${KEYLESS_NAME}, sin clave` })).toBeVisible();
  // §5.7 step 2, then the keyless card's facts: hourly limit, shared network, may train.
  await expect(page.locator("#welcome-how-works")).toContainText("freevibe envía tus tareas a modelos de IA gratuitos o baratos.");
  await expect(page.locator("#welcome-how-works")).toContainText("Con la IA local nada sale de tu ordenador.");
  await expect(choices).toContainText("Hasta 200 peticiones por hora, compartidas con tu red.");
  await expect(choices).toContainText("Puede entrenar con tus datos.");
  await expect(choices.getByRole("button", { name: "Cuenta gratuita de OpenRouter (recomendado)" })).toBeVisible();
  // The local card when Ollama is missing: the download page in a new tab, then Comprobar asks again.
  await expect(choices).toContainText("Ollama no está en marcha");
  const download = choices.getByRole("link", { name: /Descargar Ollama/u });
  await expect(download).toHaveAttribute("href", "https://ollama.com/download");
  await expect(download).toHaveAttribute("target", "_blank");
  await expect(choices).toContainText("Después pulsa Comprobar.");
  const asked = page.waitForRequest((request) => request.url().endsWith("/app/api/onboarding"));
  await choices.getByRole("button", { name: "Comprobar", exact: true }).click();
  await asked;
  await choices.getByRole("button", { name: `Empezar ya con ${KEYLESS_NAME}, sin clave` }).click();
  await expect(page).not.toHaveURL(/#\/bienvenida$/);
  await expect.poll(() => target.app().webOnboarded).toBe(true);
  await page.goto(`${target.origin}/#/`);
  await expect(page.locator('[data-page="home"]')).toBeVisible();
  await expect(page).toHaveURL(/#\/$/);
});

test("onboarding connects OpenRouter in the Conectar dialog, and Ajustes › General runs it again", { tag: ["@P37", "@P89"] }, async ({ page }) => {
  const target = await boot(page, "#/bienvenida", { keys: [] });
  await page.locator("#welcome-choices").getByRole("button", { name: "Cuenta gratuita de OpenRouter (recomendado)" }).click();
  await expect(page.locator("#kd-title")).toHaveText("Conectar OpenRouter");
  await page.locator("#kd-key").fill(GOOD_KEY);
  await page.locator("#kd-save").click();
  await expect(page.locator("#key-dialog")).toBeHidden();
  expect(target.saved).toEqual(["openrouter"]);
  await expect(page.locator("#welcome-choices")).toContainText("OpenRouter ya está conectado.");
  await page.goto(`${target.origin}/#/ajustes/general`);
  await page.locator('[data-settings="general"]').getByRole("link", { name: "Volver a ver la bienvenida" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bienvenido a freevibe" })).toBeVisible();
});

test("three rejected OpenRouter keys on the welcome page close the dialog and say why there", { tag: ["@P37", "@P89"] }, async ({ page }) => {
  const target = await boot(page, "#/bienvenida", { keys: [] });
  await page.locator("#welcome-choices").getByRole("button", { name: "Cuenta gratuita de OpenRouter (recomendado)" }).click();
  for (const n of [1, 2, 3]) {
    await page.locator("#kd-key").fill(`${BAD_KEY}${n}`);
    await page.locator("#kd-save").click();
    if (n < 3) await expect(page.locator("#kd-status")).toContainText(String(3 - n));
  }
  await expect(page.locator("#key-dialog")).toBeHidden();
  await expect(page.locator("#welcome-note")).toBeVisible();
  await expect(page.locator("#welcome-note")).toContainText("OpenRouter ha rechazado esa clave");
  await expect(page.locator("#welcome-note")).toContainText("Has probado 3 claves");
  expect(target.saved).toEqual([]);
});

// Onboarding steps 4–6 (Tu carpeta, Confirmar carpeta, a working project home with the keyless provider)
// run on a real hub in tests/e2e/onboarding-keyless.spec.ts.

test("an English panel in a Spanish browser offers Spanish once", { tag: "@P13" }, async ({ page }) => {
  const target = await boot(page, "#/", { config: { lang: "en" } });
  const offer = page.locator("#spanish-offer");
  await expect(offer).toBeVisible();
  await expect(offer).toContainText("¿Prefieres la interfaz en español?");
  await offer.getByRole("button", { name: "Sí, en español" }).click();
  await expect(offer).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  await expect.poll(() => target.app().spanishOffered).toBe(true);
  await page.reload();
  await expect(page.locator('[data-page="home"]')).toBeVisible();
  await expect(offer).toBeHidden();
});

test("the Spanish offer sits in the page's flow, waits on Bienvenida, and a language chosen meanwhile answers it (S8-R2-08)", { tag: "@P13" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const target = await boot(page, "#/", { config: { lang: "en" } });
  const offer = page.locator("#spanish-offer");
  await expect(offer).toBeVisible();
  // In the flow: whatever the page shows starts below it, so nothing is covered.
  const box = await offer.boundingBox();
  const home = await page.locator('[data-page="home"]').boundingBox();
  expect(box !== null && home !== null && box.y + box.height <= home.y).toBe(true);
  await page.goto(page.url().replace(/#.*$/u, "#/bienvenida"));
  await expect(page.locator("#welcome-h1")).toBeVisible();
  await expect(offer).toBeHidden();
  await page.goto(page.url().replace(/#.*$/u, "#/"));
  await expect(offer).toBeVisible();
  await page.locator("#menu").click();
  await page.locator('.side-foot [data-lang="en"]').click();
  await page.locator('.side-foot [data-lang="es"]').click();
  await expect(offer).toBeHidden();
  await expect.poll(() => target.app().spanishOffered).toBe(true);
});

/* ───────── Ajustes ───────── */

test("Privacidad shows each provider's training verdict, its note and policy, and a way to local AI", { tag: "@P68" }, async ({ page }) => {
  await boot(page, "#/ajustes/privacidad");
  const rows = page.locator("#privacy-rows");
  const keyless = rows.locator("li", { has: page.getByRole("heading", { name: KEYLESS_NAME }) });
  await expect(keyless).toContainText("Puede entrenar con tus datos");
  await expect(keyless).toContainText("Nota de privacidad de Kilo");
  await expect(page.locator('[data-settings="privacidad"]').getByRole("link", { name: "Configurar IA local" })).toBeVisible();
});

// "Usar solo IA local" on an open project (S7's Privado route) is tests/e2e/ops-commands.spec.ts.

test("Ajustes saves the default mode, the step cap, the shell from the detected list and the language", { tag: "@P79" }, async ({ page }) => {
  const target = await boot(page, "#/ajustes/general");
  await page.locator("#mode-group").getByRole("button", { name: "Solo planear" }).click();
  await expect(page.locator("#mode-group").getByRole("button", { name: "Solo planear" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => target.app().mode).toBe("plan");
  await page.goto(`${target.origin}/#/ajustes/agente`);
  // The page fills its fields once settings and the shell list arrive; type after that.
  await expect(page.locator("#agent-shell option")).toHaveCount(3);
  await expect(page.locator("#agent-webshell")).toBeChecked();
  await page.locator("#agent-stepcap").fill("40");
  await page.locator("#agent-stepcap").blur();
  await expect(page.locator("#agent-note")).toHaveText("Guardado.");
  await page.locator("#agent-shell").selectOption("/bin/bash");
  await expect.poll(() => target.app().shell).toBe("/bin/bash");
  await page.reload();
  await expect(page.locator("#agent-stepcap")).toHaveValue("40");
  await expect(page.locator("#agent-shell")).toHaveValue("/bin/bash");
  await page.goto(`${target.origin}/#/ajustes/general`);
  await page.locator('[data-settings="general"]').getByRole("button", { name: "English" }).click();
  await expect.poll(() => target.config().lang).toBe("en");
});

test("Agente: an out-of-range step cap says it was not saved, and a language switch words the shell list again (S8-R2-05)", { tag: "@P79" }, async ({ page }) => {
  const target = await boot(page, "#/ajustes/agente");
  await expect(page.locator("#agent-shell option")).toHaveCount(3);
  const stepcap = page.locator("#agent-stepcap");
  await stepcap.fill("40");
  await stepcap.blur();
  await expect(page.locator("#agent-note")).toHaveText("Guardado.");
  await stepcap.fill("500");
  await stepcap.blur();
  await expect(page.locator("#stepcap-error")).toHaveText("No se ha guardado: escribe un número del 1 al 200.");
  await expect(stepcap).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#agent-note")).toBeHidden();
  expect(target.app().stepCap).toBe(40);
  await stepcap.fill("60");
  await stepcap.blur();
  await expect(page.locator("#stepcap-error")).toBeHidden();
  await expect(stepcap).not.toHaveAttribute("aria-invalid", "true");
  await expect.poll(() => target.app().stepCap).toBe(60);
  await expect(page.locator("#agent-shell option").first()).toHaveText("Automático");
  await switchLang(page, "en");
  await expect(page.locator("#agent-shell option").first()).toHaveText("Automatic");
});

test("Ajustes › IA local saves the context size and thinking through the admin settings (S7's page, S8's route)", { tag: ["@P79", "@P25", "@P27"] }, async ({ page }) => {
  const target = await boot(page, "#/ajustes/ia-local", { localModels: { fetchImpl: async () => { throw new Error("ECONNREFUSED"); }, owner: async () => "me" as const } });
  await expect(page.locator("#local-state")).toHaveText("Ollama no está en marcha en este ordenador.");
  await page.locator("#local-ctx").fill("32.768");
  await page.locator("#local-ctx-form button[type='submit']").click();
  await expect(page.locator("#local-settings-note")).toContainText("Guardado.");
  await expect.poll(() => target.app().localNumCtx).toBe(32_768);
  await page.locator("#local-think").check();
  await expect.poll(() => target.app().thinking).toBe(true);
  await expect(page.locator("#local-settings-note")).not.toHaveAttribute("data-tone", "error");
  // S8's route audits the field names, as for every other Ajustes field.
  const changes = target.auditLines().filter((line) => line.includes('"settings.change"'));
  expect(changes.some((line) => line.includes("localNumCtx"))).toBe(true);
  expect(changes.some((line) => line.includes("thinking"))).toBe(true);
});

const tokenOf = (page: Page, name: string): Promise<string> => page.evaluate((token) => getComputedStyle(document.documentElement).getPropertyValue(token).trim(), name);
const themeColor = (page: Page, scheme: "dark" | "light"): Promise<string | null> => page.locator(`meta[name="theme-color"][media*="${scheme}"]`).getAttribute("content");

test("Ajustes › General › Tema overrides the system scheme on every page and after a reload (S8-R2-03, §5.6)", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await boot(page, "#/ajustes/general");
  const theme = page.getByRole("group", { name: "Tema" });
  await expect(theme.getByRole("button", { name: "Sistema" })).toHaveAttribute("aria-pressed", "true");
  expect(await tokenOf(page, "--bg")).toBe("#fcfcfc");
  await theme.getByRole("button", { name: "Oscuro" }).click();
  await expect(theme.getByRole("button", { name: "Oscuro" })).toHaveAttribute("aria-pressed", "true");
  expect(await tokenOf(page, "--bg")).toBe("#101113");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
  expect(await themeColor(page, "light")).toBe("#101113");
  await expect(page.locator(".side .logo-on-dark")).toHaveCSS("display", "block");
  await expect(page.locator(".side .logo-on-light")).toHaveCSS("display", "none");
  await page.goto(page.url().replace(/#.*$/u, "#/proveedores"));
  expect(await tokenOf(page, "--bg")).toBe("#101113");
  await page.reload();
  await expect(page.locator("#prov-actions")).toBeVisible();
  expect(await tokenOf(page, "--bg")).toBe("#101113");
  expect(await page.evaluate(() => localStorage.getItem("freevibe.theme"))).toBe("dark");
  // The other way round: a dark system with Claro chosen.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(page.url().replace(/#.*$/u, "#/ajustes/general"));
  await page.getByRole("group", { name: "Tema" }).getByRole("button", { name: "Claro" }).click();
  expect(await tokenOf(page, "--bg")).toBe("#fcfcfc");
  expect(await themeColor(page, "dark")).toBe("#fcfcfc");
  await page.getByRole("group", { name: "Tema" }).getByRole("button", { name: "Sistema" }).click();
  expect(await tokenOf(page, "--bg")).toBe("#101113");
  expect(await themeColor(page, "dark")).toBe("#101113");
  expect(await page.evaluate(() => localStorage.getItem("freevibe.theme"))).toBeNull();
});

/* ───────── Ayuda ───────── */

test("? opens Ayuda: the short help, every command grouped, and a command's detail with its aliases", { tag: "@P81" }, async ({ page }) => {
  await boot(page, "#/");
  await page.keyboard.press("?");
  const help = page.locator("#help-dialog");
  await expect(help).toBeVisible();
  // a2#12: the first steps come first; the commands are folded under "Comandos (opcional)".
  await expect(help.locator(".help-steps li")).toHaveText(["Abre una carpeta.", "Escribe lo que quieres con tus palabras.", "freevibe pregunta antes de cambiar un archivo; pulsa 1 para decir que sí."]);
  await expect(help.locator("#help-commands")).toBeHidden();
  await help.getByText("Comandos (opcional)").click();
  await expect(help.locator("#help-commands")).toContainText("Empezar");
  await expect(help.locator("#help-commands")).toContainText("/modelo");
  await expect(help.locator("#help-commands")).not.toContainText("/doctor");
  await help.getByRole("button", { name: "Ver todos" }).click();
  await expect(help.locator("#help-commands")).toContainText("Diagnóstico del sistema y Ollama");
  await help.getByRole("button", { name: "/doctor" }).click();
  await expect(help.locator("#help-detail")).toContainText("/revisar");
  await expect(help.locator("#help-detail")).toContainText("/doctor");
  await expect(help).toContainText("Atajos de teclado");
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
});

test("keyboard: Ayuda opens on its title, and a cancelled Apagar returns focus to its button (S8-R2-06)", async ({ page }) => {
  await boot(page, "#/");
  await page.keyboard.press("?");
  await expect(page.locator("#help-title")).toBeFocused();
  await page.keyboard.press("Escape");
  await page.goto(page.url().replace(/#.*$/u, "#/ajustes/sistema"));
  const shutdown = page.locator("#shutdown");
  await shutdown.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#shutdown-card [role=alertdialog]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#shutdown-card [role=alertdialog]")).toHaveCount(0);
  await expect(shutdown).toBeFocused();
});

/* ───────── D28: a language switch re-renders what the server's facts built ───────── */

const switchLang = (page: Page, lang: "es" | "en"): Promise<void> => page.locator(`.side-foot [data-lang="${lang}"]`).click();

test("switching language on Bienvenida re-renders its choices and the ready line (D28)", { tag: ["@P37", "@P80"] }, async ({ page }) => {
  await boot(page, "#/bienvenida", { keys: [] });
  const choices = page.locator("#welcome-choices");
  await expect(choices).toContainText(`Empezar ya con ${KEYLESS_NAME}, sin clave`);
  await switchLang(page, "en");
  await expect(page.locator("#welcome-h1")).toHaveText("Welcome to Freevibe");
  await expect(choices).toContainText(`Start now with ${KEYLESS_NAME}, no key`);
  await expect(choices).not.toContainText("sin clave");
  await expect(page.locator("#welcome-ready")).toHaveText(/provider/u);
});

test("switching language on Sistema re-renders the status, usage and diagnostics rows (D28)", { tag: ["@P76", "@P80"] }, async ({ page }) => {
  const target = await boot(page, "#/ajustes/sistema");
  await oneRequest(target);
  await page.locator("#usage-refresh").click();
  await expect(page.locator("#usage-rows")).toContainText("1 petición hoy");
  await page.locator("#doctor-run").click();
  await expect(page.locator("#doctor-out h4").first()).toHaveText("freevibe");
  await expect(page.locator("#doctor-out")).toContainText("git aún no tiene user.name");
  await switchLang(page, "en");
  await expect(page.locator("#sys-status")).toContainText("Providers ready");
  await expect(page.locator("#usage-rows")).toContainText("1 request today");
  await expect(page.locator("#doctor-out")).toContainText("git has no user.name yet");
  await switchLang(page, "es");
  await expect(page.locator("#sys-status")).toContainText("Proveedores listos");
  await expect(page.locator("#usage-rows")).toContainText("1 petición hoy");
});

test("the sidebar, Proveedores, Bienvenida and Sistema give the same ready count (S8-R1-12)", { tag: ["@P37", "@P105"] }, async ({ page }) => {
  const target = await boot(page, "#/bienvenida", { keys: ["ALPHA_API_KEY"] });
  await page.locator("#nav-more summary").click();
  const sidebar = page.locator("#nav-prov-count [aria-hidden=true]");
  await expect(sidebar).toHaveText(/^\d+\/\d+$/u);
  const [ready, total] = (await sidebar.innerText()).split("/");
  await expect(page.locator("#welcome-ready")).toHaveText(ready === "1" ? "1 proveedor listo." : `${ready} proveedores listos.`);
  await page.goto(`${target.origin}/#/proveedores`);
  await expect(page.locator("#prov-count")).toHaveText(`${ready} de ${total} listos`);
  // The list agrees: a local provider with no local model chosen is not "listo".
  await expect(page.locator("#providers li.prov[data-state=ready]")).toHaveCount(Number(ready));
  await page.goto(`${target.origin}/#/ajustes/sistema`);
  await expect(page.locator("#sys-status")).toContainText(`Proveedores listos${ready} / ${total}`);
});

/* ───────── Sistema ───────── */

async function oneRequest(target: AdminE2eRig, model = "alpha/alpha-coder"): Promise<void> {
  const response = await fetch(`${target.origin}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: "Bearer fv-local-test-token-0123456789", "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "hola" }] }),
  });
  await response.text();
  expect(response.status).toBe(200);
}

test("Sistema › Uso y cuotas counts today's requests and Actualizar reads them again", { tag: "@P76" }, async ({ page }) => {
  const target = await boot(page, "#/ajustes/sistema");
  // S8-R2-01: every catalog provider is listed, as /uso lists them, idle ones with a dash.
  await expect(page.locator("#usage-rows li[data-provider='beta']")).toContainText("sin clave");
  await expect(page.locator("#usage-rows li[data-provider='beta'] .usage-today")).toHaveText("—");
  await expect(page.locator("#usage-header")).toContainText("(hora de tu ordenador)");
  await oneRequest(target);
  await page.locator("#usage-refresh").click();
  await expect(page.locator("#usage-rows li[data-provider='alpha'] .usage-today")).toHaveText("1 petición hoy*");
  // P76 "=": a quota meter in the TUI's words (the keyless provider's 200 an hour, shared with the network).
  await oneRequest(target, "kilo/alpha-coder");
  await page.locator("#usage-refresh").click();
  const keyless = page.locator("#usage-rows li[data-provider='kilo']");
  await expect(keyless.locator(".usage-line")).toHaveText("1*/200 peticiones/hora · no publicado · compartido con tu red");
  await expect(page.locator("#usage-trainers")).toContainText(`Pueden entrenar con lo que envías: ${KEYLESS_NAME}`);
  await keyless.locator("summary").click();
  await expect(keyless.locator(".usage-detail")).toContainText("Hoy*: 1* bien · 0* con límite (429) · 0* fallidas");
  await expect(keyless.locator(".usage-detail a")).toHaveAttribute("href", "https://example.com/quota");
});

test("Uso y cuotas shows a pause, a used-up quota and a key to check, with their times and reasons (S8-R2-01)", { tag: "@P76" }, async ({ page }) => {
  const at = (hours: number, minutes: number): number => new Date(2026, 11, 8, hours, minutes).getTime();
  const today = { requests: 2, ok: 1, rateLimited: 1, failed: 0, tokensUnknown: 1 };
  const rows = [
    { provider: "groq", name: "Groq", state: "resting", until: at(14, 5), reason: "rate_limited", today, meters: [{ unit: "requests", window: "day", used: 412, limit: 1000, remaining: 588, basis: "live", limitBasis: "live", observedAt: at(13, 40), resetsAt: at(14, 0), resetBasis: "header", shared: false, scope: "key" }] },
    { provider: "cerebras", name: "Cerebras", state: "exhausted", until: at(18, 0), today, meters: [] , published: true },
    { provider: "mistral", name: "Mistral", state: "attention", reason: "auth", today, meters: [] },
  ];
  await page.route("**/app/api/usage", (route) => route.fulfill({ json: { ok: true, data: rows } }));
  await boot(page, "#/ajustes/sistema");
  const groq = page.locator("#usage-rows li[data-provider='groq']");
  await expect(groq.locator(".usage-state")).toHaveText("en pausa hasta 14:05 (límite, 429)");
  await expect(groq.locator(".usage-state")).toHaveAttribute("data-tone", "warning");
  await expect(groq.locator(".usage-line")).toHaveText("412/1.000 peticiones/día (en vivo 13:40) · quedan 588 · 14:00 (cabecera)");
  await expect(groq).toContainText("(en vivo: incluye otras apps)");
  await expect(page.locator("#usage-rows li[data-provider='cerebras'] .usage-state")).toHaveText("agotado, vuelve a las 18:00");
  await expect(page.locator("#usage-rows li[data-provider='cerebras'] .usage-state")).toHaveAttribute("data-tone", "danger");
  await expect(page.locator("#usage-rows li[data-provider='cerebras'] .usage-line")).toHaveText("sin cifra que podamos mostrar · no publicado");
  await expect(page.locator("#usage-rows li[data-provider='mistral'] .usage-state")).toHaveText("revisa la clave en Proveedores");
  await switchLang(page, "en");
  await expect(groq.locator(".usage-state")).toHaveText("paused until 14:05 (limit, 429)");
  await expect(page.locator("#usage-header")).toContainText("(your computer's time)");
});

// The status line's first usage meter (P76) is covered on a project page in status-meter.spec.ts.

test("Sistema › Diagnóstico lists each check with its state and fix", { tag: ["@P43", "@P98"] }, async ({ page }) => {
  await boot(page, "#/ajustes/sistema");
  await page.locator("#doctor-run").click();
  await expect(page.locator('#doctor-out li[data-check="ok"]')).toContainText("Node 22");
  await expect(page.locator('#doctor-out li[data-check="warn"]')).toContainText("freevibe ide");
});

test("Herramientas › Conecta tus herramientas shows the base URL and a masked key that Mostrar reveals", { tag: "@P99" }, async ({ page }) => {
  const target = await boot(page, "#/ajustes/herramientas");
  await expect(page.locator("#baseurl")).toHaveText(new RegExp(`^http://(127\\.0\\.0\\.1|localhost):\\d+/v1$`));
  await expect(page.locator("#apikey")).not.toContainText("fv-local-test-token-0123456789");
  await page.locator("#reveal").click();
  await expect(page.locator("#apikey")).toHaveText("fv-local-test-token-0123456789");
  await expect.poll(() => target.auditLines().filter((line) => line.includes('"token.show"')).length).toBe(1);
});

test("`start --open` signs in; Sistema shows the address row and Estado; Apagar freevibe ends on the closed page", { tag: "@P91" }, async ({ page }) => {
  // The whole P91 row on one daemon (S4-R2-08 joined with S8): the CLI's own panel flow, then Sistema.
  const target = await startAdminApp();
  rig = target;
  const launch = await launchWithCli({ home: target.home, port: target.plane.port, plane: target.plane.plane, origin: target.origin }, "open");
  expect(launch.exit).toBe(0);
  expect(launch.spawned).toEqual([{ command: "osascript", args: ["-"] }]);
  await page.goto(launch.url ?? "");
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  await page.goto(`${target.origin}/#/ajustes/sistema`);
  await expect(page.locator("#about-origin")).toHaveText(target.origin);
  const status = page.locator("#sys-status");
  await expect(status.locator("li")).toHaveCount(3);
  await expect(status).toContainText(/Proveedores listos\d+ \/ \d+/u);
  await expect(status).toContainText(`${target.origin}/v1`);
  await page.locator("#shutdown").click();
  await answerCard(page, "#shutdown-card");
  await expect(page.getByRole("heading", { level: 1, name: "freevibe está apagado" })).toBeVisible();
  await expect(page.locator("#app")).toBeHidden();
  await expect.poll(() => target.shutdowns).toBe(1);
});

test("Apagar freevibe asks first, then the page shows how to start it again", { tag: "@P42" }, async ({ page }) => {
  const target = await boot(page, "#/ajustes/sistema");
  await page.locator("#shutdown").click();
  await answerCard(page, "#shutdown-card", "cancel");
  await expect(page.locator("#closed")).toBeHidden();
  await page.locator("#shutdown").click();
  await answerCard(page, "#shutdown-card");
  await expect(page.getByRole("heading", { level: 1, name: "freevibe está apagado" })).toBeVisible();
  await expect(page.locator("#closed")).toContainText("freevibe web");
  await expect(page.locator("#app")).toBeHidden();
  await expect.poll(() => target.shutdowns).toBe(1);
  // The closed page stops asking the stopped server for its status (one poll period and a bit).
  const polls: string[] = [];
  page.on("request", (request) => {
    if (/\/(api\/status|health)$/u.test(new URL(request.url()).pathname)) polls.push(request.url());
  });
  await page.waitForTimeout(6_500);
  expect(polls).toEqual([]);
});

test("UI-02: a language chosen on the welcome page stays answered while its save is still on the way", { tag: "@P12" }, async ({ page }) => {
  const target = await boot(page, "#/bienvenida", { keys: [] });
  // The save lands late, so the onboarding state read right after the click still says needsLanguage.
  await page.route("**/app/api/settings", async (route) => {
    if (route.request().method() === "PUT") await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.locator("#welcome-lang").getByRole("button", { name: "English" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Welcome to Freevibe" })).toBeVisible();
  await expect.poll(() => target.config().lang, { timeout: 5000 }).toBe("en");
  await expect(page.locator("#welcome-lang")).toBeHidden();
});
