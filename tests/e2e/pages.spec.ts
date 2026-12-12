/** Routes (§5.1), the read-only pages (P104–P106) and the language switch without a reload (P80, P86). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { signInPage, startApp, type AppRig } from "./harness.js";

let rig: AppRig;

test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

test("the old dashboard hashes land on their new pages", async ({ page }) => {
  await signInPage(page, rig);
  const cases: [string, string, string][] = [
    ["#chat", "#/chat", "¿Qué programamos hoy?"],
    ["#comparar", "#/comparar", "Comparar modelos"],
    ["#conectar", "#/ajustes/herramientas", "Conecta tus herramientas"],
    ["#proveedores", "#/proveedores", "Proveedores gratis"],
    ["#rutas", "#/ajustes/modelos", "Rutas"],
  ];
  for (const [old, now, heading] of cases) {
    await page.goto(`${rig.origin}/${old}`);
    await expect(page, old).toHaveURL(`${rig.origin}/${now}`);
    await expect(page.getByRole("heading", { name: heading, exact: true }), old).toBeAttached();
  }
  await page.goto(`${rig.origin}/#/ajustes/sandbox`);
  await expect(page).toHaveURL(`${rig.origin}/#/ajustes/general`);
  await page.goto(`${rig.origin}/#/nada`);
  await expect(page).toHaveURL(`${rig.origin}/#/`);
});

test("Proveedores and Ajustes › Modelos read the gateway status", { tag: ["@P105", "@P106"] }, async ({ page }) => {
  await signInPage(page, rig, "#/proveedores");
  await expect(page.locator("#providers .prov-name")).toContainText(["ALPHA", "BETA", "GAMMA"]);
  await expect(page.locator("#prov-count")).toHaveText(/\d+ de \d+ listos/);
  await page.goto(`${rig.origin}/#/ajustes/modelos`);
  await expect(page.locator("#routes .route h3").first()).toHaveText("freevibe/coder");
  await expect(page.locator("#routes .step").first()).toContainText("responde ahora");
});

test("a provider row keeps its command and copy button together, and the request count in its header (S4-R1-10)", { tag: "@P105" }, async ({ page }) => {
  await signInPage(page, rig, "#/proveedores");
  const row = page.locator("#providers .prov", { has: page.locator(".prov-key") }).first();
  await expect(row).toBeVisible();
  const pill = row.locator(".prov-key .snippet .cmd-pill");
  await expect(pill.locator("code")).toHaveText(/^freevibe keys add \S+$/);
  await expect(pill.locator("button")).toHaveText("Copiar");
  await expect(pill.locator("> *")).toHaveCount(2);
  const code = await pill.locator("code").boundingBox();
  const button = await pill.locator("button").boundingBox();
  if (code === null || button === null) throw new Error("the pill is not laid out");
  // One line: the button sits right of the command, level with it.
  expect(button.x).toBeGreaterThan(code.x);
  expect(Math.abs(button.y + button.height / 2 - (code.y + code.height / 2))).toBeLessThan(code.height);
  const head = row.locator(".prov-head");
  await expect(head.locator("> *").last()).toHaveClass("prov-req");
  await expect(head.locator(".prov-req")).toHaveText(/^(?:1 petición hoy|\d+ peticiones hoy)$/);
});

test("Ajustes › Herramientas masks the key and shows it only on request (audited purpose show)", { tag: "@P104" }, async ({ page }) => {
  await signInPage(page, rig, "#/ajustes/herramientas");
  await expect(page.locator("#baseurl")).toHaveText(`${rig.origin}/v1`);
  await expect(page.locator("#apikey")).toHaveText("fv-local-••••••••••••");
  await page.getByRole("button", { name: "Mostrar" }).click();
  await expect(page.locator("#apikey")).toHaveText("fv-local-test-token-0123456789");
  await page.getByRole("button", { name: "Ocultar" }).click();
  await expect(page.locator("#apikey")).toHaveText("fv-local-••••••••••••");
  await expect(page.locator("#aliases .alias").first()).toHaveText("freevibe/coder");
});

/** `config.lang` in the rig's home, as the TUI and `-p` read it (P80). */
function savedLang(): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(rig.home, "config.json"), "utf8")) as { lang?: string }).lang;
  } catch {
    return undefined;
  }
}

test("the language switch re-renders every text without a reload, is kept in this browser and saved to config.lang", { tag: ["@P80", "@P86"] }, async ({ page }) => {
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill("hola");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .by")).toHaveText(/^Respondido por|^Respondió/);
  await page.evaluate(() => {
    (window as unknown as { fvMarker: number }).fvMarker = 1;
  });
  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "What are we coding today?" })).toBeAttached();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator('[data-route="comparar"]')).toContainText("Compare models");
  await expect(page.locator(".msg-ai .by")).toHaveText(/^Answered by/);
  await expect.poll(savedLang).toBe("en");
  await expect(page.locator("#prompt")).toHaveAttribute("placeholder", /.+/);
  expect(await page.evaluate(() => (window as unknown as { fvMarker?: number }).fvMarker)).toBe(1);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.goto(`${rig.origin}/#/ajustes/general`);
  await page.getByRole("button", { name: "Español" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "es-ES");
  await expect(page.getByRole("heading", { level: 2, name: "General" })).toBeVisible();
  await expect.poll(savedLang).toBe("es");
});

test("the language note names the terminal too, and a failed save says the terminal did not follow (S4-R2-05)", { tag: "@P80" }, async ({ page }) => {
  await signInPage(page, rig, "#/ajustes/general");
  await expect(page.locator('[data-settings="general"] .group-note').first()).toHaveText("El idioma de freevibe: este panel y la terminal.");
  const note = page.locator("#lang-save-note");
  await expect(note).toBeHidden();
  await page.route("**/app/api/settings", (route) => route.fulfill({ status: 500, json: { ok: false, error: { code: "internal", message: { es: "x", en: "x" } } } }));
  await page.getByRole("button", { name: "English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(note).toBeVisible();
  await expect(note).toHaveText("Couldn't save it for the terminal; only this panel changed.");
  await expect(page.locator('[data-settings="general"] .group-note').first()).toHaveText("freevibe's language: this panel and the terminal.");
  await page.unroute("**/app/api/settings");
  await page.getByRole("button", { name: "Español" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "es-ES");
  await expect(note).toBeHidden();
  await expect.poll(savedLang).toBe("es");
});

test("a failed save from the sidebar switch is said by the switch, not only in Ajustes (S4-R3-06)", { tag: "@P80" }, async ({ page }) => {
  await signInPage(page, rig, "#/chat");
  const footNote = page.locator("#lang-foot-note");
  await expect(footNote).toBeHidden();
  await page.route("**/app/api/settings", (route) => route.fulfill({ status: 500, json: { ok: false, error: { code: "internal", message: { es: "x", en: "x" } } } }));
  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(footNote).toBeVisible();
  await expect(footNote).toHaveText("Couldn't save it for the terminal; only this panel changed.");
  await page.unroute("**/app/api/settings");
  await page.locator('.side-foot [data-lang="es"]').click();
  await expect(page.locator("html")).toHaveAttribute("lang", "es-ES");
  await expect(footNote).toBeHidden();
  await expect.poll(savedLang).toBe("es");
});

test("without an app session the language note says the switch is for this browser only (S4-R3-06)", { tag: "@P80" }, async ({ page }) => {
  const pageRig = await startApp({ config: { dashboardTokenInPage: true } });
  try {
    await page.goto(`${pageRig.origin}/#/ajustes/general`);
    const langNote = page.locator("#lang-note");
    await expect(langNote).toHaveText("El idioma de este panel, solo en este navegador.");
    await page.getByRole("button", { name: "English" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(langNote).toHaveText("This panel's language, in this browser only.");
    await expect(page.locator("#lang-save-note")).toBeHidden();
    await expect(page.locator("#lang-foot-note")).toBeHidden();
  } finally {
    await pageRig.close();
  }
});

test("small screens open the sidebar as a drawer and Esc closes it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInPage(page, rig, "#/chat");
  await page.locator("#menu").click();
  await expect(page.locator("#app")).toHaveAttribute("data-drawer", "open");
  await page.keyboard.press("Escape");
  await expect(page.locator("#app")).not.toHaveAttribute("data-drawer", "open");
  await page.locator("#menu").click();
  await page.locator("#nav-more summary").click();
  await page.locator('.nav a[data-route="proveedores"]').click();
  await expect(page).toHaveURL(`${rig.origin}/#/proveedores`);
  await expect(page.locator("#app")).not.toHaveAttribute("data-drawer", "open");
});

test("on narrow screens Ajustes is named once on screen (the top bar), and the page keeps its h1 for screen readers", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInPage(page, rig, "#/ajustes/sistema");
  await expect(page.locator("#top-title")).toHaveText("Ajustes");
  await expect(page.getByRole("heading", { level: 1, name: "Ajustes" })).toBeAttached();
  const visible = await page.getByText("Ajustes", { exact: true }).evaluateAll((nodes) => nodes.filter((node) => {
    const box = node.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && !node.closest(".side");
  }).length);
  expect(visible).toBe(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("#settings-h1")).toBeVisible();
});
