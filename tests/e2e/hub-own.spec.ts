/**
 * Which tab a folder card belongs to (web spec §5.4, §6.1; S5-R3-02, S5-R3-04): the cards of a
 * `freevibe web <folder>` launch carry the chain id the exchange gave the launching tab, so that tab's card
 * opens armed and answers at once, also in a second tab of a browser already signed in; another session's
 * launch moments later is never this tab's, whatever the clock. A card of this tab's that opened while the
 * user typed is armed by ↓ from the field they typed in. Real hub, temp HOME; no paid call.
 */
import { expect, test, type Page, type Request } from "@playwright/test";
import { readAppState } from "../../src/app/app-state.js";
import { mint } from "../helpers/app-plane.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";

/** Past every card guard (the 1 s long guard of a foreign or typing card included). */
const PAST_LONG_GUARD_MS = 1_200;

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function plainRig(): Promise<ApiRig> {
  const made = await apiRig({ gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  return made;
}

function answersOf(page: Page): Request[] {
  const answers: Request[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/answer")) answers.push(request);
  });
  return answers;
}

const valuesOf = (answers: readonly Request[]): string[] => answers.map((request) => (request.postDataJSON() as { value: string }).value);

/** `freevibe web <folder>`: a launch URL whose code is bound to the folder. */
async function launchUrl(made: ApiRig, folder: string): Promise<string> {
  return `${made.plane.origin}/#k=${await mint(made.plane, { folder })}`;
}

test("a launch's own trust card is armed and answers 1; another session's launch moments later is not this tab's (S5-R3-04)", { tag: "@P11" }, async ({ page, browser }) => {
  const made = await plainRig();
  const first = await made.folder("proyectos/q1");
  const answers = answersOf(page);
  await page.goto(await launchUrl(made, first));
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toBeFocused();
  await expect(gate).toHaveAttribute("data-armed", "true");
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);

  // Another browser (another session) launches a second folder well inside the old 15 s and 30 s windows.
  const second = await made.folder("proyectos/q2");
  const other = await browser.newContext({ locale: "es-ES" });
  closers.push(() => other.close());
  const otherPage = await other.newPage();
  await otherPage.goto(await launchUrl(made, second));
  await expect(otherPage.locator("#hub-cards .pcard")).toHaveAttribute("data-armed", "true");

  await expect(page.locator("#hub-cards .pcard")).toHaveCount(1);
  await expect(page.locator("#hub-cards .pcard")).toHaveAttribute("data-armed", "false");
  await expect(page.locator("#hub-cards .pcard")).not.toBeFocused();
  await page.waitForTimeout(PAST_LONG_GUARD_MS);
  await page.keyboard.press("Enter");
  await page.keyboard.press("1");
  await page.waitForTimeout(PAST_LONG_GUARD_MS);
  expect(valuesOf(answers)).toEqual(["trust"]);
  expect((await readAppState()).trustedFolders[second]).toBeUndefined();
  expect(otherPage.url()).toMatch(/#\/$/u);
});

test("a folder code pasted in a second tab of a signed-in browser opens its own card armed, and 1 answers it (S5-R3-02)", { tag: "@P11" }, async ({ page, context }) => {
  const made = await plainRig();
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  const folder = await made.folder("proyectos/r3");
  const code = await mint(made.plane, { folder });

  const second = await context.newPage();
  const answers = answersOf(second);
  await second.goto(`${made.plane.origin}/#/entrar`);
  await second.locator("#code-input").waitFor({ state: "visible" });
  await second.locator("#code-input").fill(code);
  await second.locator("#code-input").press("Enter");
  const gate = second.locator("#hub-cards .pcard");
  await expect(gate).toBeFocused();
  await expect(gate).toHaveAttribute("data-armed", "true");
  await second.keyboard.press("1");
  await expect(second).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);
  expect((await readAppState()).trustedFolders[folder]).toBe(true);
});

test("a card of this tab's that opened while the user typed is armed by ↓ from that field, and Enter answers (S5-R3-02, S5-R3-03)", { tag: "@P11" }, async ({ page }) => {
  const made = await plainRig();
  const answers = answersOf(page);
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.locator("#pick-new").click();
  const name = page.locator("#new-name");
  await name.pressSequentially("tienda");
  await name.press("Enter");
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toHaveAttribute("data-armed", "false");
  await expect(gate.locator(".pcard-hint")).toHaveText("Elige un botón o usa ↑↓ y Enter. Esc para rechazar.");
  await expect(name).toBeFocused();
  await page.waitForTimeout(PAST_LONG_GUARD_MS);
  await name.press("ArrowDown");
  await expect(gate).toHaveAttribute("data-armed", "true");
  await expect(gate).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);
});

test("another session's folder card is a bar; «Ver» unfolds it into focus, where ↓ arms it and Esc answers No, as its hint says (S5-R3-03)", { tag: "@P11" }, async ({ page }) => {
  const made = await plainRig();
  const answers = answersOf(page);
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  const folder = await made.folder("proyectos/ajena");
  // The rig's own API client is another app session: its open is not this tab's.
  expect((await made.send("POST", "/app/api/projects/open", { path: folder })).status).toBe(200);
  const bar = page.locator("#hub-cards .hub-bar");
  const gate = page.locator("#hub-cards .pcard");
  await expect(bar).toContainText("Otra pestaña o sesión quiere abrir ~/proyectos/ajena");
  await expect(gate).toBeHidden();
  // Page keys never reach it.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  const toggle = bar.locator(".hub-bar-toggle");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(gate).toBeVisible();
  await expect(gate).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(gate.locator(".pcard-hint")).toHaveText("Esta pregunta viene de otra pestaña o sesión: pulsa ↓ aquí o haz clic en una opción para elegir · Esc = No");
  await expect(gate).toHaveAttribute("data-armed", "false");
  await page.waitForTimeout(PAST_LONG_GUARD_MS);
  await page.keyboard.press("ArrowDown");
  await expect(gate).toHaveAttribute("data-armed", "true");
  expect(answers).toHaveLength(0);
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  expect(valuesOf(answers)).toEqual(["exit"]);
});
