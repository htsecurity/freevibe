/**
 * Polish round on Ajustes › Sistema (web spec §5.6). S8-R3-05: Registro de actividad shows the last 200
 * audit lines the server sends, not 30. S8-R3-06: a failed «Actualizar» of Uso y cuotas says so, and the
 * button waits while it runs. Fake providers and verifier; no network, no paid call.
 */
import { appendFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { signInAdmin, startAdminApp, type AdminE2eOptions, type AdminE2eRig } from "./admin-rig.js";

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

/** More audit lines than the old 30-line cut. */
const AUDIT_LINES = 60;

test("Registro de actividad lists more than 30 lines when the log has them (S8-R3-05)", { tag: ["@P99"] }, async ({ page }) => {
  rig = await startAdminApp();
  const at = Date.now();
  const lines = Array.from({ length: AUDIT_LINES }, (_, index) => `${JSON.stringify({ at: at - index * 1_000, event: "settings.change", fields: { n: index } })}\n`).join("");
  await appendFile(`${rig.home}/app-audit.jsonl`, lines);
  await signInAdmin(page, rig, "#/ajustes/sistema");
  await expect.poll(() => page.locator("#audit-rows .row").count()).toBeGreaterThan(AUDIT_LINES);
});

/** A full log: more lines than the 200 the server sends. */
const FULL_AUDIT_LINES = 220;
/** The list scrolls on its own past this height, so what follows it stays near (polish F4). */
const AUDIT_MAX_PX = 520;

test("a full Registro de actividad scrolls inside its own box, so «Apagar freevibe» stays near (polish F4)", { tag: ["@P99"] }, async ({ page }) => {
  rig = await startAdminApp();
  const at = Date.now();
  const lines = Array.from({ length: FULL_AUDIT_LINES }, (_, index) => `${JSON.stringify({ at: at - index * 1_000, event: "settings.change", fields: { n: index } })}\n`).join("");
  await appendFile(`${rig.home}/app-audit.jsonl`, lines);
  await signInAdmin(page, rig, "#/ajustes/sistema");
  const list = page.locator("#audit-rows");
  await expect.poll(() => list.locator(".row").count()).toBeGreaterThan(AUDIT_LINES);
  const box = await list.boundingBox();
  expect(box?.height ?? Infinity).toBeLessThanOrEqual(AUDIT_MAX_PX);
  // The box is reachable and named for keyboard and screen-reader users.
  await expect(list).toHaveAttribute("tabindex", "0");
  await expect(list).toHaveAttribute("aria-labelledby", "audit-title");
  const shutdown = page.locator("#shutdown");
  const [listBox, buttonBox] = [box, await shutdown.boundingBox()];
  expect((buttonBox?.y ?? Infinity) - ((listBox?.y ?? 0) + (listBox?.height ?? 0))).toBeLessThan(300);
});

test("a failed «Actualizar» of Uso y cuotas says so (S8-R3-06)", { tag: ["@P76"] }, async ({ page }) => {
  await boot(page, "#/ajustes/sistema");
  await expect(page.locator("#usage-rows .row, #usage-rows .empty-list").first()).toBeVisible();
  await page.route("**/app/api/usage/refresh", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "internal", message: { es: "x", en: "x" } } }) }));
  await page.locator("#usage-refresh").click();
  await expect(page.locator("#usage-note")).toHaveText("No se ha podido hacer. Inténtalo otra vez.");
  await expect(page.locator("#usage-refresh")).toBeEnabled();
});
