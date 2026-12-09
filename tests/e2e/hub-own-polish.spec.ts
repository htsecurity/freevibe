/**
 * Polish round on the hub's own folder cards (S5-R4-01, S5-R4-02, S5-R4-07): this tab's own card is shown
 * before another session's, the next pending card appears once one is answered, a relaunch of a folder whose
 * card is already pending (or a reload) keeps the card this tab's own, and answering by keyboard leaves focus
 * on the page. Real hub, temp HOME; no paid call.
 */
import { expect, test, type Page, type Request } from "@playwright/test";
import { readAppState } from "../../src/app/app-state.js";
import { mint } from "../helpers/app-plane.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";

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

async function launchUrl(made: ApiRig, folder: string): Promise<string> {
  return `${made.plane.origin}/#k=${await mint(made.plane, { folder })}`;
}

test("this tab's own launch card is armed though another session's card arrived first; answering it shows the other one (S5-R4-01)", { tag: "@P11" }, async ({ page }) => {
  const made = await plainRig();
  // Another app session (the rig's own client) asks for the home folder first: its card (another kind, so
  // the broker keeps both) is pending when this tab launches.
  expect((await made.send("POST", "/app/api/projects/open", { path: made.home })).status).toBe(200);
  const own = await made.folder("proyectos/propia1");
  const answers = answersOf(page);
  await page.goto(await launchUrl(made, own));
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toHaveAttribute("data-armed", "true");
  await expect(gate).toBeFocused();
  await expect(gate).toContainText("~/proyectos/propia1");
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);
  expect((await readAppState()).trustedFolders[own]).toBe(true);
  // The next pending card (the other session's) now shows, folded into its bar.
  await expect(page.locator("#hub-cards .hub-bar")).toContainText("Otra pestaña o sesión quiere abrir ~");
});

test("relaunching a folder whose card is still pending opens it armed in the new tab, and 1 answers it (S5-R4-02)", { tag: "@P11" }, async ({ page, browser }) => {
  const made = await plainRig();
  const folder = await made.folder("proyectos/u3");
  await page.goto(await launchUrl(made, folder));
  await expect(page.locator("#hub-cards .pcard")).toHaveAttribute("data-armed", "true");
  await page.close();

  const again = await browser.newContext({ locale: "es-ES" });
  closers.push(() => again.close());
  const next = await again.newPage();
  const answers = answersOf(next);
  await next.goto(await launchUrl(made, folder));
  const gate = next.locator("#hub-cards .pcard");
  await expect(gate).toHaveAttribute("data-armed", "true");
  await expect(next.locator("#hub-cards .hub-bar")).toHaveCount(0);
  await next.keyboard.press("1");
  await expect(next).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);
});

test("a reload keeps this tab's own card armed, not folded as another tab's (S5-R4-02)", { tag: "@P11" }, async ({ page }) => {
  const made = await plainRig();
  const folder = await made.folder("proyectos/u4");
  const answers = answersOf(page);
  await page.goto(await launchUrl(made, folder));
  await expect(page.locator("#hub-cards .pcard")).toHaveAttribute("data-armed", "true");
  await page.reload();
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toBeVisible();
  await expect(gate).toHaveAttribute("data-armed", "true");
  await expect(page.locator("#hub-cards .hub-bar")).toHaveCount(0);
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);
});

test("answering another session's card by keyboard leaves focus on the page, not on <body> (S5-R4-07)", { tag: "@P11" }, async ({ page }) => {
  const made = await plainRig();
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  const folder = await made.folder("proyectos/ajena2");
  expect((await made.send("POST", "/app/api/projects/open", { path: folder })).status).toBe(200);
  const bar = page.locator("#hub-cards .hub-bar");
  await expect(bar).toBeVisible();
  await bar.locator(".hub-bar-toggle").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#hub-cards .pcard")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
});
