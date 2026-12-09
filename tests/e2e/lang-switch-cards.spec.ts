/**
 * UI-02: switching ES/EN re-renders every text without a reload (web/i18n.ts), cards included: a project's
 * permission card, another tab's folded folder card (its bar) and the first-run language card, which
 * stays answered. Real hub, temp HOME; no paid call. UI-02-REG: the switch keeps what the user did on the
 * card (the apply review's ticks, a note being typed); the fake persistent sandbox stands in for the VM.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { fakePersistentSandbox } from "../helpers/fake-persistent-sandbox.js";
import { apiRig } from "../helpers/web-api.js";
import { gatedModel, projectRig } from "./project-rig.js";

/** Past the card's key and click guard (as pending-security.spec.ts waits). */
const PAST_GUARD_MS = 400;

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

test("an open permission card follows a switch to English", async ({ page }) => {
  const model = gatedModel([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]);
  const made = await apiRig({ reply: model.reply, gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  const pid = await made.openTrusted("proyectos/tienda");
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola.txt", clientMsgId: "m1" })).status).toBe(202);
  model.release();
  const card = page.locator("#proj-cards .pcard");
  await expect(card.locator(".pcard-hint")).toContainText("Pulsa 1");
  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(card.locator(".pcard-hint")).toContainText("Press 1");
  await expect(card).not.toContainText("Pulsa");
});

test("another tab's folded folder card: its bar follows a switch to English", async ({ page }) => {
  const made = await apiRig({ gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  const folder = await made.folder("proyectos/ajena");
  expect((await made.send("POST", "/app/api/projects/open", { path: folder })).status).toBe(200);
  const bar = page.locator("#hub-cards .hub-bar");
  await expect(bar).toContainText("Otra pestaña o sesión quiere abrir ~/proyectos/ajena");
  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(bar).toContainText("Another tab or session wants to open ~/proyectos/ajena");
  await expect(bar.locator(".hub-bar-toggle")).toHaveText("Show");
  await expect(page.locator("#hub-cards .pcard")).toBeHidden();
});

test("a switch keeps the apply review's ticks: an unticked code file stays out (UI-02-REG)", async ({ page }) => {
  test.setTimeout(60_000);
  const sandbox = fakePersistentSandbox();
  closers.push(sandbox.cleanup);
  const rig = await projectRig(page, [], { hub: { openSandbox: sandbox.open } });
  closers.push(rig.close);
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-place="offline"]').click();
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · sin internet");
  const copy = sandbox.copy();
  if (copy === undefined) throw new Error("no copy");
  for (const [name, text] of Object.entries({ "src/precio.ts": "export const iva = 1.21;\n", "src/otro.ts": "export const x = 1;\n" })) {
    await mkdir(join(copy, name, ".."), { recursive: true });
    await writeFile(join(copy, name), text);
  }
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-action="apply"]').click();
  const card = page.locator("#proj-cards .pcard");
  const boxes = card.locator('.apply-group[data-group="code"] .apply-box');
  const main = card.locator('.pcard-opt[data-value="apply-normal"]');
  await expect(boxes).toHaveCount(2);
  await boxes.nth(0).uncheck();
  await expect(main).toHaveText("2. Aplicar 1 archivo");
  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(main).toHaveText("2. Apply 1 file");
  await expect(boxes.nth(0)).not.toBeChecked();
  await expect(boxes.nth(1)).toBeChecked();
});

test("a switch keeps a note being typed on a permission card (UI-02-REG)", async ({ page }) => {
  const model = gatedModel([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]);
  const made = await apiRig({ reply: model.reply, gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  const pid = await made.openTrusted("proyectos/tienda");
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola.txt", clientMsgId: "m1" })).status).toBe(202);
  model.release();
  const card = page.locator("#proj-cards .pcard");
  await expect(card.locator(".pcard-hint")).toContainText("Pulsa 1");
  await page.waitForTimeout(PAST_GUARD_MS);
  await card.locator('.pcard-opt[data-value="deny-tell"]').click();
  await card.locator(".pcard-note").fill("mejor en otra carpeta");
  await page.locator('.side-foot [data-lang="en"]').click();
  await expect(card.locator(".pcard-hint")).toContainText("Press 1");
  await expect(card.locator(".pcard-note")).toHaveValue("mejor en otra carpeta");
});
