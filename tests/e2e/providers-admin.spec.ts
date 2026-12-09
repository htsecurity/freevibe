/**
 * Proveedores from the browser (web spec §9, §11 S8 E2E, rows P35, P36, P38, P90, P94, P95): Conectar
 * against a scripted verifier (accepted, rejected three times, unreachable), the saved key reaching
 * `/v1/models` without a restart, Quitar clave behind its card, Cambiar clave and Crear cuenta, Probar
 * with the optional chat, and the custom API. No key value ever lands in the page, the logs or the audit.
 */
import { expect, test, type Page } from "@playwright/test";
import { answerCard, BAD_KEY, GOOD_KEY, NOWHERE_KEY, signInAdmin, startAdminApp, type AdminE2eRig } from "./admin-rig.js";

let rig: AdminE2eRig | undefined;

test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function boot(page: Page, keys?: readonly string[], envAlso?: readonly string[]): Promise<AdminE2eRig> {
  rig = await startAdminApp({ ...(keys !== undefined ? { keys } : {}), ...(envAlso !== undefined ? { envAlso } : {}) });
  await signInAdmin(page, rig, "#/proveedores");
  return rig;
}

const rowOf = (page: Page, name: string): ReturnType<Page["locator"]> => page.locator("#providers li.prov", { has: page.getByRole("heading", { name, exact: true }) });

async function submitKey(page: Page, key: string): Promise<void> {
  await page.locator("#kd-key").fill(key);
  await page.locator("#kd-save").click();
}

function expectNoKey(target: AdminE2eRig, html: string, keys: readonly string[]): void {
  for (const text of [html, target.logs.join("\n"), target.auditLines().join("\n")]) {
    for (const key of keys) expect(text).not.toContain(key);
  }
}

test("Conectar saves a key the provider accepts, and /v1/models lists the provider without a restart", { tag: ["@P35", "@P90", "@P94"] }, async ({ page }) => {
  const target = await boot(page);
  expect(await target.models()).not.toContain("beta/beta-coder");
  await rowOf(page, "BETA").getByRole("button", { name: "Conectar" }).click();
  await submitKey(page, GOOD_KEY);
  await expect(page.locator("#key-dialog")).toBeHidden();
  // §9.2 step 4: verified, with the check's latency.
  await expect(page.locator("#prov-note")).toHaveText(/^✓ BETA conectada y verificada \(\d+ ms\)\.$/);
  expect(target.saved).toEqual(["beta"]);
  await expect.poll(() => target.models()).toContain("beta/beta-coder");
  // The row follows at once: the key is saved, so Conectar gives way to Quitar clave.
  await expect(rowOf(page, "BETA").getByRole("button", { name: "Quitar clave" })).toBeVisible();
  expectNoKey(target, await page.content(), [GOOD_KEY]);
});

test("an OpenRouter key shows its latency and credit lines once saved (§9.2 step 4)", { tag: "@P35" }, async ({ page }) => {
  await boot(page);
  await rowOf(page, "OpenRouter").getByRole("button", { name: "Conectar" }).click();
  await submitKey(page, GOOD_KEY);
  await expect(page.locator("#key-dialog")).toBeHidden();
  const note = page.locator("#prov-note");
  await expect(note).toContainText(/✓ OpenRouter conectada y verificada \(\d+ ms\)\./);
  await expect(note).toContainText("Saldo de la clave: sin límite en esta clave · gastado $0.00.");
  await expect(note).toContainText("Cuenta gratis: solo modelos gratis");
});

test("Proveedores follows the picker's order (recommended first) and marks OpenRouter as recommended (§9.1)", { tag: "@P35" }, async ({ page }) => {
  rig = await startAdminApp({ openrouterRank: 50 });
  await signInAdmin(page, rig, "#/proveedores");
  // connectOrder: OpenRouter first even with the last catalog rank, then the clouds, local last.
  const names = page.locator("#providers li.prov .prov-name");
  await expect(names.first()).toHaveText("OpenRouter");
  await expect(names.last()).toHaveText("LOCAL");
  await expect(rowOf(page, "OpenRouter").locator('[data-tag="recommended"]')).toHaveText("Recomendado");
  await expect(page.locator('#providers [data-tag="recommended"]')).toHaveCount(1);
});

test("three rejected keys close the dialog and save nothing (D19)", { tag: "@P35" }, async ({ page }) => {
  const target = await boot(page);
  await rowOf(page, "BETA").getByRole("button", { name: "Conectar" }).click();
  await submitKey(page, BAD_KEY);
  await expect(page.locator("#kd-status")).toHaveText("Te quedan 2 intentos.");
  await submitKey(page, `${BAD_KEY}2`);
  await expect(page.locator("#kd-status")).toHaveText("Te queda 1 intento.");
  await submitKey(page, `${BAD_KEY}3`);
  await expect(page.locator("#key-dialog")).toBeHidden();
  await expect(page.locator("#prov-note")).toContainText("BETA ha rechazado esa clave");
  await expect(page.locator("#prov-note")).toContainText("Has probado 3 claves");
  expect(target.saved).toEqual([]);
  expectNoKey(target, await page.content(), [BAD_KEY]);
});

test("a key the provider cannot be reached for is saved unverified", { tag: "@P35" }, async ({ page }) => {
  const target = await boot(page);
  await rowOf(page, "BETA").getByRole("button", { name: "Conectar" }).click();
  await submitKey(page, NOWHERE_KEY);
  await expect(page.locator("#key-dialog")).toBeHidden();
  await expect(page.locator("#prov-note")).toContainText("BETA no ha respondido, así que no he podido comprobarla");
  expect(target.saved).toEqual(["beta"]);
  expectNoKey(target, await page.content(), [NOWHERE_KEY]);
});

test("Quitar clave asks first; Cancelar keeps the key, Sí removes it and /v1/models drops the provider", { tag: ["@P36", "@P94"] }, async ({ page }) => {
  const target = await boot(page, ["ALPHA_API_KEY", "BETA_API_KEY"]);
  await expect.poll(() => target.models()).toContain("beta/beta-coder");
  const remove = rowOf(page, "BETA").getByRole("button", { name: "Quitar clave" });
  await remove.click();
  await expect(page.locator("#prov-card [role=alertdialog]")).toContainText("BETA");
  await answerCard(page, "#prov-card", "cancel");
  await expect(page.locator("#prov-card [role=alertdialog]")).toHaveCount(0);
  expect(target.removed).toEqual([]);
  await remove.click();
  await answerCard(page, "#prov-card");
  await expect(page.locator("#prov-note")).toHaveText("Clave quitada.");
  expect(target.removed).toEqual(["beta"]);
  await expect.poll(() => target.models()).not.toContain("beta/beta-coder");
  await expect(rowOf(page, "BETA").getByRole("button", { name: "Conectar" })).toBeVisible();
});

test("Quitar API asks first and names the stored key; a cancelled remove leaves no earlier note behind (S8-R2-04)", { tag: ["@P35", "@P90"] }, async ({ page }) => {
  const target = await boot(page, ["ALPHA_API_KEY", "BETA_API_KEY"]);
  await page.locator("#prov-custom").click();
  await page.locator("#cu-name").fill("Mi API");
  await page.locator("#cu-url").fill("https://api.example.org/v1");
  await page.locator("#cu-key").fill(GOOD_KEY);
  await page.locator("#cu-models").fill("mi-modelo");
  await page.locator("#cu-save").click();
  await expect(page.locator("#prov-note")).toHaveText("API personalizada guardada.");
  const removeApi = rowOf(page, "Mi API").getByRole("button", { name: "Quitar API" });
  await removeApi.click();
  const card = page.locator("#prov-card [role=alertdialog]");
  await expect(card).toContainText("¿Quitar la API personalizada Mi API?");
  await expect(card).toContainText("También se borra su clave guardada.");
  await expect(page.locator("#prov-note")).toBeHidden();
  await answerCard(page, "#prov-card", "cancel");
  await expect(card).toHaveCount(0);
  await expect(page.locator("#prov-note")).toBeHidden();
  expect(target.config().customProviders.map((custom) => custom.name)).toEqual(["Mi API"]);
  expect(target.removed).toEqual([]);
  await removeApi.click();
  await answerCard(page, "#prov-card");
  await expect(page.locator("#prov-note")).toHaveText("API personalizada quitada.");
  expect(target.config().customProviders).toEqual([]);
  expect(target.removed).toEqual(["MI_API_API_KEY"]);
  // Quitar clave cancelled after that success: the old note does not stay to claim a removal.
  await rowOf(page, "BETA").getByRole("button", { name: "Quitar clave" }).click();
  await answerCard(page, "#prov-card", "cancel");
  await expect(page.locator("#prov-note")).toBeHidden();
});

test("keyboard: after Quitar clave focus moves to the row's Conectar, and after Quitar API to the page title (S8-R2-06)", { tag: "@P36" }, async ({ page }) => {
  await boot(page, ["ALPHA_API_KEY", "BETA_API_KEY"]);
  await rowOf(page, "BETA").getByRole("button", { name: "Quitar clave" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#prov-card [role=alertdialog]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(rowOf(page, "BETA").getByRole("button", { name: "Quitar clave" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.locator("#prov-card [data-value=yes]").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#prov-note")).toHaveText("Clave quitada.");
  await expect(rowOf(page, "BETA").getByRole("button", { name: "Conectar" })).toBeFocused();
  await page.locator("#prov-custom").click();
  await page.locator("#cu-name").fill("Mi API");
  await page.locator("#cu-url").fill("https://api.example.org/v1");
  await page.locator("#cu-key").fill(GOOD_KEY);
  await page.locator("#cu-models").fill("mi-modelo");
  await page.locator("#cu-save").click();
  await expect(page.locator("#prov-note")).toHaveText("API personalizada guardada.");
  await rowOf(page, "Mi API").getByRole("button", { name: "Quitar API" }).focus();
  await page.keyboard.press("Enter");
  await page.locator("#prov-card [data-value=yes]").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#prov-note")).toHaveText("API personalizada quitada.");
  await expect(page.locator("#prov-h1")).toBeFocused();
});

test("a key in keys.env and the environment: Quitar clave removes the stored copy and says the environment still sets it (§9.3)", { tag: "@P36" }, async ({ page }) => {
  const target = await boot(page, ["ALPHA_API_KEY"], ["BETA_API_KEY"]);
  const beta = rowOf(page, "BETA");
  await expect(beta).toContainText("Clave de una variable de entorno");
  await beta.getByRole("button", { name: "Quitar clave" }).click();
  await answerCard(page, "#prov-card");
  await expect(page.locator("#prov-note")).toHaveText("Clave quitada. La clave sigue definida en tu entorno (BETA_API_KEY); quítala de tu terminal.");
  expect(target.removed).toEqual(["beta"]);
  await expect(beta.getByRole("button", { name: "Quitar clave" })).toHaveCount(0);
});

test("a saved key can be changed in the same dialog, and a provider without one links to its sign-up page", { tag: ["@P36", "@P94"] }, async ({ page }) => {
  const target = await boot(page);
  const alpha = rowOf(page, "ALPHA");
  await alpha.getByRole("button", { name: "Cambiar clave" }).click();
  await expect(page.locator("#kd-title")).toHaveText("Conectar ALPHA");
  await submitKey(page, GOOD_KEY);
  await expect(page.locator("#key-dialog")).toBeHidden();
  expect(target.saved).toEqual(["alpha"]);
  const signup = rowOf(page, "BETA").getByRole("link", { name: /Crear cuenta/ });
  await expect(signup).toHaveAttribute("href", "https://example.com/signup");
  await expect(signup).toHaveAttribute("target", "_blank");
});

test("Probar todos says it spends a request per provider, then shows each result, with the optional chat", { tag: ["@P38", "@P95"] }, async ({ page }) => {
  const target = await boot(page);
  await page.getByLabel("Probar también un chat").check();
  await page.locator("#prov-test").click();
  await expect(page.locator("#prov-card [role=alertdialog]")).toContainText("una petición por proveedor");
  const before = target.verifierCalls;
  await answerCard(page, "#prov-card");
  await expect(page.locator("#prov-note")).toHaveText("Prueba terminada.");
  const alpha = page.locator("#prov-test-rows li", { hasText: "ALPHA" });
  await expect(alpha).toHaveAttribute("data-verdict", "ok");
  await expect(alpha).toContainText("chat");
  expect(target.verifierCalls).toBeGreaterThan(before);
});

test("Probar on one row asks first and tests only that provider", { tag: ["@P38", "@P95"] }, async ({ page }) => {
  await boot(page);
  await rowOf(page, "ALPHA").getByRole("button", { name: "Probar", exact: true }).click();
  await answerCard(page, "#prov-card");
  await expect(page.locator("#prov-note")).toHaveText("Prueba terminada.");
  await expect(page.locator("#prov-test-rows li")).toHaveCount(1);
  await expect(page.locator("#prov-test-rows li")).toHaveAttribute("data-verdict", "ok");
  await expect(page.locator("#prov-test-rows li")).toContainText("ALPHA");
});

test("Probar's detail follows the page's language, not the daemon's (S8-R2-07)", { tag: ["@P38", "@P95"] }, async ({ page }) => {
  // The daemon wrote its own detail in Spanish; the page is switched to English after the run.
  const row = { provider: "alpha", name: "ALPHA", verdict: "ok", ms: 2, detail: "1 modelo", detailText: { es: "1 modelo", en: "1 model" } };
  await page.route("**/app/api/providers/test", (route) => (route.request().method() === "GET" ? route.fulfill({ json: { ok: true, data: { state: "done", chat: false, rows: [row] } } }) : route.fallback()));
  await boot(page);
  await rowOf(page, "ALPHA").getByRole("button", { name: "Probar", exact: true }).click();
  await answerCard(page, "#prov-card");
  await expect(page.locator("#prov-test-rows li .row-desc")).toHaveText("1 modelo");
  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(page.locator("#prov-test-rows li .row-value")).toHaveText("Answers · 2 ms");
  await expect(page.locator("#prov-test-rows li .row-desc")).toHaveText("1 model");
});

test("Añadir API personalizada saves a custom provider that shows up as a row and on /v1/models", { tag: ["@P35", "@P90"] }, async ({ page }) => {
  const target = await boot(page);
  await page.locator("#prov-custom").click();
  await page.locator("#cu-name").fill("Mi API");
  await page.locator("#cu-url").fill("https://api.example.org/v1");
  await page.locator("#cu-key").fill(GOOD_KEY);
  await page.locator("#cu-models").fill("mi-modelo");
  await page.locator("#cu-save").click();
  await expect(page.locator("#cu-error")).toBeHidden();
  await expect(page.locator("#custom-dialog")).toBeHidden();
  await expect(page.locator("#prov-note")).toHaveText("API personalizada guardada.");
  expect(target.config().customProviders.map((custom) => custom.name)).toEqual(["Mi API"]);
  await expect(rowOf(page, "Mi API")).toBeVisible();
  await expect.poll(() => target.models()).toContain("mi-api/mi-modelo");
  expectNoKey(target, await page.content(), [GOOD_KEY]);
});
