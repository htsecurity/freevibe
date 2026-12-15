/**
 * The S5 ui-qa findings on a 390 px phone (web spec §11): the Recientes row with «Continuar la última»
 * stays inside the picker and the viewport, and the new touch controls (that button, the @ file options,
 * a file chip's ×) are at least 44 px tall. Real hub, scripted model, temp HOME; no paid call.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { chatJson } from "../helpers/fixtures.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const PHONE = { width: 390, height: 844 } as const;
const MIN_TAP_PX = 44;

let made: ApiRig | undefined;
let rigged: ProjectRig | undefined;
test.afterEach(async () => {
  await made?.close();
  made = undefined;
  await rigged?.close();
  rigged = undefined;
});

async function heightOf(target: Locator): Promise<number> {
  const box = await target.boundingBox();
  return box?.height ?? 0;
}

/** Elements inside `selector` whose right edge passes the viewport. */
async function pastViewport(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (root === null) return ["missing " + sel];
    return [root, ...root.querySelectorAll("*")]
      .filter((node) => node.getBoundingClientRect().right > window.innerWidth + 1)
      .map((node) => `${node.tagName}.${String(node.className)}`);
  }, selector);
}

test("on a phone the recent row fits and the S5 touch controls are 44 px tall", async ({ page }) => {
  test.setTimeout(60_000);
  made = await apiRig({ reply: () => chatJson("Primera respuesta."), gateway: { dashboardHtml: undefined } });
  const pid = await made.openTrusted("proyectos/tienda-online-con-nombre-largo", { "notas.md": "n\n", "presupuesto 2026.xlsx": "x" });
  await page.setViewportSize(PHONE);
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  await page.locator("#proj-prompt").fill("primera pregunta");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: "Primera respuesta." })).toBeVisible();
  // On a phone the title bar gives priority to the project and its changes.
  // Choose the actual Close command from the command palette with touch-sized controls.
  const composer = page.locator("#proj-prompt");
  await composer.fill("/");
  const close = page.locator("#proj-slash .slash-item").filter({has:page.getByText("/salir",{exact:true})});
  await expect(close).toBeVisible();
  expect(await heightOf(close)).toBeGreaterThanOrEqual(MIN_TAP_PX);
  await close.click();
  await expect(composer).toHaveValue("/salir ");
  await page.locator("#proj-send").click();
  await expect(page).toHaveURL(/#\/$/);

  const continueButton = page.locator(".pick-row .recent-continue");
  await expect(continueButton).toBeVisible();
  expect(await pastViewport(page, "#picker")).toEqual([]);
  expect(await heightOf(continueButton)).toBeGreaterThanOrEqual(MIN_TAP_PX);

  await page.locator(".pick-row .recent-open").click();
  await expect(page.locator("#proj-welcome")).toBeVisible();
  await page.locator("#proj-prompt").pressSequentially("mira @");
  await expect(page.locator("#proj-files .file-opt").first()).toBeVisible();
  for (const option of await page.locator("#proj-files .file-opt").all()) expect(await heightOf(option)).toBeGreaterThanOrEqual(MIN_TAP_PX);
  await page.locator("#proj-files .file-opt", { hasText: "notas.md" }).click();
  const remove = page.locator("#proj-chips .file-chip-del");
  await expect(remove).toBeVisible();
  expect(await heightOf(remove)).toBeGreaterThanOrEqual(MIN_TAP_PX);
});

const DESKTOP = { width: 1440, height: 900 } as const;
/** The viewport every other spec runs at (Desktop Chrome). */
const LAPTOP = { width: 1280, height: 720 } as const;
/** A write_file card whose diff is cut on the wire (F17): the tallest card S5 shows. */
const CUT_DIFF = { name: "write_file", args: { path: "largo.txt", content: Array.from({ length: 2_500 }, (_, index) => `línea ${index}`).join("\n") } };
const MIN_LOG_PX = 40;

/**
 * Controls of the pending card and the composer that are not really on screen: outside the viewport, or
 * covered or clipped (the element at their centre is not them), plus the transcript's height.
 */
async function hiddenControls(page: Page): Promise<{ readonly hidden: string[]; readonly logHeight: number }> {
  return page.evaluate(() => {
    const targets = [...document.querySelectorAll<HTMLElement>("#proj-cards .pcard-opt, #proj-cards .pcard-partial p, #proj-cards [data-full-diff], #proj-cards .pcard-body, #proj-cards .pcard-hint, #proj-cards .pcard-note, #proj-prompt, #proj-send")];
    // Elements that are not rendered (display: none, like the hint while a note is open) are not controls on screen.
    const hidden = targets.filter((node) => node.getClientRects().length > 0).filter((node) => {
      const box = node.getBoundingClientRect();
      if (box.top < 0 || box.left < 0 || box.bottom > window.innerHeight || box.right > window.innerWidth) return true;
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return hit === null || !node.contains(hit);
    }).map((node) => node.dataset.value ?? (node.id || node.className || node.tagName));
    return { hidden, logHeight: document.getElementById("proj-log")?.getBoundingClientRect().height ?? 0 };
  });
}

for (const size of [DESKTOP, LAPTOP, PHONE]) {
  test(`a pending card with a cut diff keeps its options, the composer and the transcript on screen at ${size.width}×${size.height} (S5-R1-03)`, async ({ page }) => {
    await page.setViewportSize(size);
    rigged = await projectRig(page, [CUT_DIFF]);
    await page.locator("#proj-prompt").fill("crea largo.txt");
    await page.locator("#proj-prompt").press("Enter");
    rigged.release();
    const card = page.locator("#proj-cards .pcard");
    await expect(card.locator(".pcard-partial")).toBeVisible();
    const first = await hiddenControls(page);
    expect(first.hidden).toEqual([]);
    expect(first.logHeight).toBeGreaterThanOrEqual(MIN_LOG_PX);
    const before = await card.locator(".pcard-opt").count();
    await card.locator("[data-full-diff]").click();
    await expect(card.locator(".pcard-opt")).toHaveCount(before + 1);
    const whole = await hiddenControls(page);
    expect(whole.hidden).toEqual([]);
    expect(whole.logHeight).toBeGreaterThanOrEqual(MIN_LOG_PX);
  });
}

/** Whether the element is inside the viewport and is what the user sees at its centre. */
async function onScreen(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const node = document.querySelector(sel);
    if (node === null) return false;
    const box = node.getBoundingClientRect();
    if (box.top < 0 || box.bottom > window.innerHeight) return false;
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && node.contains(hit);
  }, selector);
}

for (const size of [PHONE, DESKTOP]) {
  test(`an empty project shows its greeting at the top at ${size.width}×${size.height} (S5-R2-07)`, async ({ page }) => {
    await page.setViewportSize(size);
    rigged = await projectRig(page, []);
    await expect(page.locator("#proj-welcome")).toBeVisible();
    expect(await onScreen(page, "#proj-empty-title")).toBe(true);
    expect(await page.locator("#proj-log").evaluate((node) => node.scrollTop)).toBe(0);
  });
}

for (const size of [DESKTOP, LAPTOP, PHONE]) {
  test(`an unarmed cut-diff card keeps its question and its hint on screen, also with the note open, at ${size.width}×${size.height} (S5-R2-03)`, async ({ page }) => {
    await page.setViewportSize(size);
    rigged = await projectRig(page, [CUT_DIFF]);
    await page.locator("#proj-prompt").fill("crea largo.txt");
    await page.locator("#proj-prompt").press("Enter");
    // The card opens while the user is typing the next message: it opens unarmed.
    await page.locator("#proj-prompt").pressSequentially("y luego");
    rigged.release();
    const card = page.locator("#proj-cards .pcard");
    await expect(card.locator(".pcard-partial")).toBeVisible();
    await expect(card).toHaveAttribute("data-armed", "false");
    expect((await hiddenControls(page)).hidden).toEqual([]);
    await page.waitForTimeout(1_200);
    await card.locator(".pcard-opt").last().focus();
    await page.keyboard.press("ArrowDown");
    await card.locator(".pcard-opt[data-value='deny-tell']").click();
    await expect(card.locator(".pcard-note")).toBeVisible();
    // With the note open the foot is the user's task: the note, its send button, the question and the
    // options stay on screen; the cut-diff warning may scroll under the pinned foot (decisions.md).
    const withNote = await hiddenControls(page);
    expect(withNote.hidden.filter((name) => name !== "P" && name !== "btn")).toEqual([]);
    await expect(card.locator(".pcard-extra .btn-primary")).toBeInViewport();
  });
}

test("the cut-diff card's Tab order follows what the eye reads, top to bottom (S5-R2-04)", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  rigged = await projectRig(page, [CUT_DIFF]);
  await page.locator("#proj-prompt").fill("crea largo.txt");
  await page.locator("#proj-prompt").press("Enter");
  rigged.release();
  const card = page.locator("#proj-cards .pcard");
  await expect(card.locator(".pcard-partial")).toBeVisible();
  await card.focus();
  const tops: { readonly name: string; readonly top: number }[] = [];
  for (let presses = 0; presses < 5; presses += 1) {
    await page.keyboard.press("Tab");
    tops.push(await page.evaluate(() => {
      const active = document.activeElement as HTMLElement;
      return { name: `${active.tagName}.${active.className}`, top: Math.round(active.getBoundingClientRect().top) };
    }));
  }
  const inCard = tops.filter((entry) => !entry.name.includes("proj-prompt"));
  for (let index = 1; index < inCard.length; index += 1) expect(inCard[index]?.top, JSON.stringify(tops)).toBeGreaterThanOrEqual(inCard[index - 1]?.top ?? 0);
});

/** A small write_file card: the usual project card. */
const SMALL_WRITE = { name: "write_file", args: { path: "hola.txt", content: "hola\n" } };
const PROJECT_CONTROLS = "#proj-cards .pcard-title, #proj-cards .pcard-opt, #proj-cards .pcard-partial p, #proj-cards [data-full-diff], #proj-cards .pcard-body, #proj-cards .pcard-hint, #proj-prompt, #proj-send";
const HUB_CONTROLS = "#hub-cards .hub-bar-text, #hub-cards .hub-bar-toggle, #hub-cards .pcard-opt, #hub-cards .pcard-hint";

/**
 * Rendered elements of `selector` the user cannot see whole: outside the viewport or covered at their
 * centre; with `scroll`, each is first scrolled into view (reachable, if not all at once).
 */
async function unseen(page: Page, selector: string, scroll: boolean): Promise<string[]> {
  return page.evaluate(({ sel, scrollFirst }) => {
    const targets = [...document.querySelectorAll<HTMLElement>(sel)].filter((node) => node.getClientRects().length > 0);
    return targets.filter((node) => {
      if (scrollFirst) node.scrollIntoView({ block: "center" });
      const box = node.getBoundingClientRect();
      if (box.top < 0 || box.left < 0 || box.bottom > window.innerHeight || box.right > window.innerWidth) return true;
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return hit === null || !node.contains(hit);
    }).map((node) => node.dataset.value ?? (node.id || node.className || node.tagName));
  }, { sel: selector, scrollFirst: scroll });
}

for (const size of [PHONE, DESKTOP, LAPTOP]) {
  const phone = size.width === PHONE.width;
  for (const [label, call] of [["file", SMALL_WRITE], ["cut-diff", CUT_DIFF]] as const) {
    test(`another tab's folder card folds when the project's ${label} card arrives, and both stay whole at ${size.width}×${size.height} (S5-R3-01)`, async ({ page }) => {
      await page.setViewportSize(size);
      rigged = await projectRig(page, [call]);
      const folder = await rigged.api.folder("proyectos/p5");
      expect((await rigged.api.send("POST", "/app/api/projects/open", { path: folder })).status).toBe(200);
      const bar = page.locator("#hub-cards .hub-bar");
      const toggle = bar.locator(".hub-bar-toggle");
      await expect(bar).toContainText("proyectos/p5");
      // The user reads the other tab's question, then this project's own card arrives.
      await toggle.click();
      await expect(page.locator("#hub-cards .pcard")).toBeVisible();
      await page.locator("#proj-prompt").fill("crea el archivo");
      await page.locator("#proj-prompt").press("Enter");
      rigged.release();
      const card = page.locator("#proj-cards .pcard");
      await expect(card.locator(".pcard-hint")).toBeAttached();
      if (label === "cut-diff") await expect(card.locator(".pcard-partial")).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(page.locator("#hub-cards .pcard")).toBeHidden();
      // A phone shows one question at a time: the folded bar steps aside while this card waits.
      if (phone) await expect(bar).toBeHidden();
      else expect(await unseen(page, HUB_CONTROLS, false)).toEqual([]);
      expect(await unseen(page, PROJECT_CONTROLS, false)).toEqual([]);
      expect(await page.locator("#proj-log").evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(MIN_LOG_PX);
    });
  }
}

for (const [label, call] of [["file", SMALL_WRITE], ["cut-diff", CUT_DIFF]] as const) {
  test(`unfolding another tab's card over the project's ${label} card keeps both whole: the page scrolls, nothing is squeezed (S5-R3-01)`, async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    rigged = await projectRig(page, [call]);
    await page.locator("#proj-prompt").fill("crea el archivo");
    await page.locator("#proj-prompt").press("Enter");
    rigged.release();
    const card = page.locator("#proj-cards .pcard");
    await expect(card.locator(".pcard-hint")).toBeAttached();
    const folder = await rigged.api.folder("proyectos/p5");
    expect((await rigged.api.send("POST", "/app/api/projects/open", { path: folder })).status).toBe(200);
    await page.locator("#hub-cards .hub-bar-toggle").click();
    await expect(page.locator("#hub-cards .pcard")).toBeVisible();
    expect(await unseen(page, HUB_CONTROLS, false)).toEqual([]);
    // Not squeezed: the card region is as tall as its card, up to its own cap (past which it scrolls with
    // its foot pinned, as without a hub card).
    const region = await page.locator("#proj-cards").evaluate((node) => ({ height: node.clientHeight, content: node.scrollHeight, cap: Number.parseFloat(getComputedStyle(node).maxHeight) }));
    expect(region.height).toBeGreaterThanOrEqual(Math.min(region.content, region.cap) - 1);
    expect(await unseen(page, PROJECT_CONTROLS, true)).toEqual([]);
  });
}
