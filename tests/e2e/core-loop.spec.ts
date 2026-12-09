/**
 * The core loop in the browser (web spec §11 S5 E2E): open a new folder through Explorar and its trust
 * card, send a task, approve a file card, approve a command card, reload while that card is open and
 * answer it after the reload, then read the turn summary. A file diff with a hidden character offers no
 * session option. Real hub on embedded gateways, scripted model, temp HOME; no paid call.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { updateAppState } from "../../src/app/app-state.js";
import { mint } from "../helpers/app-plane.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { MODEL } from "../helpers/web-hub.js";
import { gatedModel, projectRig, type GatedModel } from "./project-rig.js";

/** Past the 1.5 s typing pause, so a card opens for a user who stopped typing. */
const PAST_TYPING_PAUSE_MS = 1_700;
/** Past the 250 ms key guard of a permission card. */
const PAST_GUARD_MS = 400;
/** Past the 1 s guard of a card restored from /state after a reload. */
const PAST_RESTORED_GUARD_MS = 1_200;
/** Slices build in parallel on this machine; the loop has two cards, a reload and a command run. */
const CORE_LOOP_TIMEOUT_MS = 90_000;
const COMMAND = "node -e \"console.log('salida de prueba')\"";

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const card = (page: Page) => page.locator("#proj-cards .pcard");

/** The number key of the option whose value is `value` (cards number their visible options from 1). */
async function keyFor(page: Page, value: string): Promise<string> {
  const values = await card(page).locator(".pcard-opt").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-value")));
  const index = values.indexOf(value);
  if (index < 0) throw new Error(`no option ${value} in ${values.join(", ")}`);
  return String(index + 1);
}

async function openThroughExplorar(page: Page, made: ApiRig): Promise<string> {
  const root = await made.folder("proyectos/bucle", { "README.md": "# bucle\n" });
  // The folder is not trusted (the card must ask), but its model is set, as `/modelo` would leave it.
  await updateAppState((state) => ({ ...state, projectModels: { ...state.projectModels, [root]: MODEL } }));
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.locator("#pick-browse").click();
  await page.locator(".browse-entry", { hasText: "proyectos" }).click();
  await page.locator(".browse-entry", { hasText: "bucle" }).click();
  await expect(page.locator("#browse-where")).toContainText("bucle");
  await page.locator("#browse-open").click();
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toBeFocused();
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  await expect(page.locator("#proj-prompt")).toBeVisible();
  return root;
}

async function sendAndWaitForCard(page: Page, model: GatedModel, task: string): Promise<void> {
  await page.locator("#proj-prompt").fill(task);
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  model.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
}

test("Explorar → trust → send → approve a file card → approve a command card after a reload → turn summary", { tag: ["@P01", "@P11", "@P45", "@P46", "@P78"] }, async ({ page }) => {
  test.setTimeout(CORE_LOOP_TIMEOUT_MS);
  const model = gatedModel([
    { name: "write_file", args: { path: "hola.txt", content: "hola\n" } },
    { name: "run_command", args: { command: COMMAND } },
  ], "Listo: archivo creado y comando ejecutado.");
  const made = await apiRig({ reply: model.reply, gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  const root = await openThroughExplorar(page, made);

  await sendAndWaitForCard(page, model, "crea hola.txt y ejecuta el comando");
  await expect(card(page)).toContainText("hola.txt");
  await expect(card(page).locator(".pcard-diff, .diff")).toContainText("hola");
  await page.keyboard.press(await keyFor(page, "allow"));
  await expect(page.locator(".msg.tool").first().locator(".tool-decision")).toHaveText("Aprobado por ti");
  await expect.poll(() => readFile(join(root, "hola.txt"), "utf8").catch(() => "")).toBe("hola\n");

  model.release();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("console.log");
  await page.reload();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("console.log");
  await page.waitForTimeout(PAST_RESTORED_GUARD_MS);
  await card(page).focus();
  await page.keyboard.press(await keyFor(page, "allow"));

  await expect(page.locator(".turn-summary")).toBeVisible();
  // S5-R1-06: Spanish seconds take a decimal comma.
  await expect(page.locator(".turn-summary")).toHaveText(/\d+,\d\u00a0s/u);
  await expect(page.locator(".msg-ai").last()).toContainText("Listo: archivo creado y comando ejecutado.");
  await expect(page.locator(".msg-user .bubble")).toHaveCount(1);
  const tools = page.locator(".msg.tool");
  await expect(tools).toHaveCount(2);
  await expect(tools.nth(0).locator(".tool-decision")).toHaveText("Aprobado por ti");
  await expect(tools.nth(1)).toContainText("salida de prueba");
  await expect(card(page)).toHaveCount(0);
});

test("a file diff with a hidden character is marked and offers no session option", { tag: "@P46" }, async ({ page }) => {
  const rig = await projectRig(page, [{ name: "write_file", args: { path: "oculto.txt", content: "hola​mundo\n" } }]);
  closers.push(rig.close);
  await page.locator("#proj-prompt").fill("crea oculto.txt");
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("CARACTERES INVISIBLES");
  await expect(card(page)).toContainText("U+200B");
  await expect(card(page).locator('.pcard-opt[data-value="allow"]')).toHaveCount(1);
  await expect(card(page).locator('.pcard-opt[data-value="allow-session"]')).toHaveCount(0);
});
