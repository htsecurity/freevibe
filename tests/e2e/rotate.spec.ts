/**
 * S4-R1-05, F11, T-SEC-TOKEN (rotation leg): Ajustes › Sistema "Cambiar la clave del gateway" shows the
 * confirm/token-rotate card (Cancel focused, Esc cancels); "Sí" saves a new config.token, the old bearer
 * gets 401 on /v1, the new one works, and the page's Chat rápido and Mostrar use the new key.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { signInPage, startApp, type AppRig } from "./harness.js";

let rig: AppRig;

test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

async function v1Status(token: string): Promise<number> {
  return (await fetch(`${rig.origin}/v1/models`, { headers: { authorization: `Bearer ${token}` } })).status;
}

test("T-SEC-TOKEN: the card asks first; Esc and Cancel keep the key", async ({ page }) => {
  await signInPage(page, rig, "#/ajustes/sistema");
  const before = rig.currentGatewayToken();
  await page.getByRole("button", { name: "Cambiar la clave del gateway" }).click();
  const card = page.getByRole("alertdialog", { name: "¿Cambiar la clave del gateway?" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Las herramientas que ya configuraste dejarán de funcionar hasta que pulses «Configurar» otra vez.");
  await expect(card.getByRole("button", { name: "Cancelar" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await page.getByRole("button", { name: "Cambiar la clave del gateway" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("alertdialog")).toBeHidden();
  expect(rig.currentGatewayToken()).toBe(before);
  expect(await v1Status(before)).toBe(200);
});

test("T-SEC-TOKEN: Sí rotates: the old key gets 401 on /v1, the new one works, the page uses it", { tag: "@P104" }, async ({ page }) => {
  await signInPage(page, rig, "#/chat");
  // The page fetched the old key for Chat rápido before the rotation.
  await page.locator("#prompt").fill("antes");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .rich").last()).toContainText("antes");
  await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
  const old = rig.currentGatewayToken();
  await page.goto(`${rig.origin}/#/ajustes/sistema`);
  await page.getByRole("button", { name: "Cambiar la clave del gateway" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sí" }).click();
  await expect(page.locator("#rotate-note")).toContainText("Clave cambiada");
  const fresh = rig.currentGatewayToken();
  expect(fresh).not.toBe(old);
  expect((JSON.parse(readFileSync(join(rig.home, "config.json"), "utf8")) as { token: string }).token).toBe(fresh);
  expect(await v1Status(old)).toBe(401);
  expect(await v1Status(fresh)).toBe(200);
  // Mostrar shows the new key; Chat rápido keeps working with it.
  await page.goto(`${rig.origin}/#/ajustes/herramientas`);
  await page.getByRole("button", { name: "Mostrar" }).click();
  await expect(page.locator("#apikey")).toHaveText(fresh);
  await page.goto(`${rig.origin}/#/chat`);
  await page.locator("#prompt").fill("después");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .rich").last()).toContainText("después");
});

test("another tab's rotation: an open page re-asks for the key once on a 401 and keeps chatting", async ({ page }) => {
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill("uno");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .rich").last()).toContainText("uno");
  await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
  // Rotate from outside this page (another tab), through the plane's own routes.
  const status = await page.evaluate(async () => {
    const headers = { "content-type": "application/json", "x-fv-app": window.localStorage.getItem("freevibe.app") ?? "" };
    const opened = (await (await fetch("/app/api/tools/connection/rotate", { method: "POST", headers, body: "{}" })).json()) as { data: { promptId: string } };
    return (await fetch(`/app/api/prompts/${opened.data.promptId}/answer`, { method: "POST", headers, body: '{"value":"yes"}' })).status;
  });
  expect(status).toBe(200);
  await page.locator("#prompt").fill("dos");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .rich").last()).toContainText("dos");
});

/** Rotates the key from outside this page (another tab), through the plane's own routes. */
async function rotateElsewhere(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const headers = { "content-type": "application/json", "x-fv-app": window.localStorage.getItem("freevibe.app") ?? "" };
    const opened = (await (await fetch("/app/api/tools/connection/rotate", { method: "POST", headers, body: "{}" })).json()) as { data: { promptId: string } };
    return (await fetch(`/app/api/prompts/${opened.data.promptId}/answer`, { method: "POST", headers, body: '{"value":"yes"}' })).status;
  });
}

test("a key shown before another tab's rotation: Copiar copies the new key and shows it (S4-R3-04)", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "clipboard permissions are Chromium's");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signInPage(page, rig, "#/ajustes/herramientas");
  await page.getByRole("button", { name: "Mostrar" }).click();
  const old = rig.currentGatewayToken();
  await expect(page.locator("#apikey")).toHaveText(old);
  expect(await rotateElsewhere(page)).toBe(200);
  const fresh = rig.currentGatewayToken();
  expect(fresh).not.toBe(old);
  // Right away, before the status poll could notice: Copiar asks for the key again.
  await page.locator("#copy-apikey").click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(fresh);
  await expect(page.locator("#apikey")).toHaveText(fresh);
});

test("a key shown before another tab's rotation is hidden once the page learns the key changed (S4-R3-04)", async ({ page }) => {
  await signInPage(page, rig, "#/ajustes/herramientas");
  await page.getByRole("button", { name: "Mostrar" }).click();
  const old = rig.currentGatewayToken();
  await expect(page.locator("#apikey")).toHaveText(old);
  expect(await rotateElsewhere(page)).toBe(200);
  // The status poll (every 5 s) gets a 401 with the old key, forgets it, and the shown key goes with it.
  await expect(page.locator("#apikey")).not.toHaveText(old, { timeout: 12_000 });
  await expect(page.getByRole("button", { name: "Mostrar" })).toHaveAttribute("aria-pressed", "false");
});
