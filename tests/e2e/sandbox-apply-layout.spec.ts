/**
 * The sandbox apply review on a laptop screen (web spec §7.5, owner rule §12; S9a-R2-03), with the fake
 * persistent sandbox (no engine, no VM, no paid call): at 1280x720 with a long list every option stays inside
 * the cards' visible box (one scroller, the option row pinned), the highlighted option is scrolled into view,
 * a box reached by Tab is not under the pinned row, and the transcript keeps some height. On a phone in
 * Spanish the "Dónde trabaja" pill stays on one line and the failure card's actions sit inside it with room
 * below (S9a-R2-08).
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakePersistentSandbox, type FakePersistentSandbox } from "../helpers/fake-persistent-sandbox.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const SANDBOX_TIMEOUT_MS = 60_000;
const PAST_GUARD_MS = 400;
/** Enough changed files for the list to be far taller than the cards' area. */
const LONG_LIST = 26;
/** Evidence screenshots (never the repo). */
const SHOTS = process.env.FV_SHOTS ?? join(tmpdir(), "freevibe-e2e-shots");
test.setTimeout(SANDBOX_TIMEOUT_MS);

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function sandboxRig(page: Page): Promise<{ readonly rig: ProjectRig; readonly sandbox: FakePersistentSandbox }> {
  const sandbox = fakePersistentSandbox();
  closers.push(sandbox.cleanup);
  const rig = await projectRig(page, [], { hub: { openSandbox: sandbox.open } });
  closers.push(rig.close);
  return { rig, sandbox };
}

const card = (page: Page) => page.locator("#proj-cards .pcard");

/** Enters the sandbox offline and writes `files` into its copy; returns the copy's folder. */
async function copyWith(page: Page, sandbox: FakePersistentSandbox, files: Readonly<Record<string, string>>): Promise<string> {
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-place="offline"]').click();
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · sin internet");
  const copy = sandbox.copy();
  if (copy === undefined) throw new Error("no copy");
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(copy, name, ".."), { recursive: true });
    await writeFile(join(copy, name), text);
  }
  return copy;
}

async function openReview(page: Page): Promise<void> {
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-action="apply"]').click();
  await expect(card(page)).toBeVisible();
  await page.waitForTimeout(PAST_GUARD_MS);
}

/** The part of `inner` outside `outer`'s visible box, in px (0 when fully inside). */
async function clipped(inner: Locator, outer: Locator): Promise<number> {
  const a = await inner.boundingBox();
  const b = await outer.boundingBox();
  if (a === null || b === null) return Number.POSITIVE_INFINITY;
  return Math.max(0, b.y - a.y) + Math.max(0, a.y + a.height - (b.y + b.height));
}

for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) test(`at ${size.width}x${size.height} a long review keeps every option inside the cards' box and the transcript and controls on screen`, async ({ page }) => {
  await page.setViewportSize(size);
  const { sandbox } = await sandboxRig(page);
  const files = Object.fromEntries(Array.from({ length: LONG_LIST }, (_, index) => [`src/archivo-${String(index).padStart(2, "0")}.ts`, `export const n${index} = ${index};\n`]));
  await copyWith(page, sandbox, { ...files, "package.json": JSON.stringify({ name: "web", scripts: { postinstall: "node x.js" } }) });
  await openReview(page);
  const cards = page.locator("#proj-cards");
  const options = card(page).locator(".pcard-opt");
  await expect(options).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) expect({ index, clipped: await clipped(options.nth(index), cards) }).toEqual({ index, clipped: 0 });
  // The list is the cards' own scroller's content: no second scroller inside it.
  expect(await card(page).locator(".apply-review").evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  const transcript = await page.locator("#proj-log").boundingBox();
  expect(transcript?.height ?? 0).toBeGreaterThanOrEqual(60);
  // Between the title and the pinned answer area at least two file rows of the list can be read.
  const foot = await card(page).locator(".pcard-foot").boundingBox();
  const list = await card(page).locator(".apply-review").boundingBox();
  const frame = await cards.boundingBox();
  if (foot === null || list === null || frame === null) throw new Error("no review box");
  const rowHeight = (await card(page).locator('.apply-group[data-group="code"] .apply-row').first().boundingBox())?.height ?? 0;
  expect(Math.min(foot.y, list.y + list.height) - Math.max(frame.y, list.y)).toBeGreaterThanOrEqual(2 * rowHeight);
  // The key hint is pinned with the options, and the composer's four controls stay on screen (owner rule §12).
  expect(await clipped(card(page).locator(".pcard-hint"), cards)).toBe(0);
  const viewport = page.viewportSize();
  for (const id of ["ctl-model", "ctl-mode", "ctl-effort", "ctl-where"]) {
    const box = await page.locator(`#${id}`).boundingBox();
    expect({ id, onScreen: box !== null && box.y >= 0 && box.y + box.height <= (viewport?.height ?? 0) }).toEqual({ id, onScreen: true });
  }

  // Arrows keep the highlighted option in view, also after the list was scrolled to its top.
  await cards.evaluate((node) => { node.scrollTop = 0; });
  await card(page).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const current = card(page).locator('.pcard-opt[aria-current="true"]');
  await expect(current).toHaveCount(1);
  expect(await clipped(current, cards)).toBe(0);

  // A box reached by Tab is not hidden under the pinned option row.
  const lastBox = card(page).locator('.apply-group[data-group="code"] .apply-box').last();
  await lastBox.focus();
  const row = await card(page).locator(".pcard-foot").boundingBox();
  const box = await lastBox.boundingBox();
  if (row === null || box === null) throw new Error("no box");
  expect(box.y + box.height).toBeLessThanOrEqual(row.y + 1);
});

test("at 390x844 in Spanish the where pill is one line and the failure card's actions have room below them", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { sandbox } = await sandboxRig(page);
  const where = page.locator("#ctl-where");
  await expect(page.locator("#ctl-where-value")).toHaveText("Tu ordenador · sin aislamiento");
  // Compare to the visible one-word value, since control labels are now screen-reader-only.
  const line = (await page.locator("#ctl-mode .ctl-value").boundingBox())?.height ?? 0;
  expect(line).toBeGreaterThan(1);
  expect(await where.locator(".ctl-value").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const part of [".ctl-label", ".ctl-value"]) {
    const height = (await where.locator(part).boundingBox())?.height ?? Number.POSITIVE_INFINITY;
    expect({ part, wraps: height > line * 1.5 }).toEqual({ part, wraps: false });
  }

  sandbox.setBehaviour({ kind: "fail", failure: { kind: "no-engine" } });
  await where.click();
  await page.locator('#where-menu [data-place="offline"]').click();
  const failure = page.locator("#sbx-card");
  await expect(failure).toBeVisible();
  const frame = await failure.boundingBox();
  if (frame === null) throw new Error("no failure card");
  // At rest nothing above the pinned action row sits under it (the install line and its Copiar button).
  const install = await failure.locator(".sbx-install").boundingBox();
  const row = await failure.locator(".sbx-card-actions").boundingBox();
  if (install === null || row === null) throw new Error("no install line");
  expect(install.y + install.height).toBeLessThanOrEqual(row.y + 1);
  // Every button fully inside the card, with at least 8 px between it and the card's bottom border.
  const buttons = failure.locator(".sbx-card-actions > *");
  expect(await buttons.count()).toBeGreaterThan(0);
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    if (box === null) throw new Error("no button box");
    expect(box.y).toBeGreaterThanOrEqual(frame.y);
    expect(frame.y + frame.height - (box.y + box.height)).toBeGreaterThanOrEqual(8);
  }
});

/** A whole element between the cards' top and the pinned foot's top (S9a-R3-03: rows actually readable). */
async function wholeAbove(inner: Locator, cards: Locator, foot: Locator): Promise<boolean> {
  const a = await inner.boundingBox();
  const frame = await cards.boundingBox();
  const pinned = await foot.boundingBox();
  if (a === null || frame === null || pinned === null) return false;
  return a.y >= frame.y - 1 && a.y + a.height <= pinned.y + 1;
}

/** Enters offline, then fills the copy with 30 new files and deletes 6 of the project's, and opens "Empezar de cero". */
async function openLongReset(page: Page, rig: ProjectRig, sandbox: FakePersistentSandbox): Promise<void> {
  const root = await rig.api.folder("proyectos/web");
  await mkdir(join(root, "old"), { recursive: true });
  for (let index = 0; index < 6; index += 1) await writeFile(join(root, `old/viejo-${index}.md`), "v\n");
  const copy = await copyWith(page, sandbox, Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`f${index}.ts`, "x\n"])));
  for (let index = 0; index < 6; index += 1) await rm(join(copy, `old/viejo-${index}.md`), { force: true });
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-action="reset"]').click();
  await expect(card(page)).toBeVisible();
  await page.waitForTimeout(PAST_GUARD_MS);
}

for (const size of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`at ${size.width}x${size.height} a long reset card keeps both answers and the hint in the cards' box and the transcript on screen (S9a-R3-02)`, async ({ page }) => {
  await page.setViewportSize(size);
  const { rig, sandbox } = await sandboxRig(page);
  await openLongReset(page, rig, sandbox);
  const cards = page.locator("#proj-cards");
  const options = card(page).locator(".pcard-opt");
  await expect(options).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) expect({ index, clipped: await clipped(options.nth(index), cards) }).toEqual({ index, clipped: 0 });
  // A phone has no key hint and keeps S5-R1-03's 48 px strip; a laptop shows the hint and a 60 px transcript.
  const phone = size.width < 640;
  if (!phone) expect(await clipped(card(page).locator(".pcard-hint"), cards)).toBe(0);
  expect((await page.locator("#proj-log").boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(phone ? 40 : 60);
  await expect(card(page)).toContainText("más");
  await page.screenshot({ path: `${SHOTS}/web-S9b-reset-long-${size.width}x${size.height}.png` });
});

test("at 390x844 a review with a flagged file shows a file's box and path at rest above its answers (S9a-R3-03)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { sandbox } = await sandboxRig(page);
  await copyWith(page, sandbox, { "src/a.ts": "export const a = 1;\n", "package.json": JSON.stringify({ name: "web", scripts: { postinstall: "node x.js" } }) });
  await openReview(page);
  const cards = page.locator("#proj-cards");
  await cards.evaluate((node) => { node.scrollTop = 0; });
  // The flagged row's box, path and "Ver cambios" line; its risky lines may need a scroll on a phone.
  expect(await wholeAbove(card(page).locator(".apply-row-head").first(), cards, card(page).locator(".pcard-foot"))).toBe(true);
});

test("at 1280x720 the review's first file row is whole at rest (S9a-R3-03)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { sandbox } = await sandboxRig(page);
  await copyWith(page, sandbox, { "src/a.ts": "export const a = 1;\n", "package.json": JSON.stringify({ name: "web", scripts: { postinstall: "node x.js" } }) });
  await openReview(page);
  const cards = page.locator("#proj-cards");
  expect(await wholeAbove(card(page).locator(".apply-row").first(), cards, card(page).locator(".pcard-foot"))).toBe(true);
});

test("at 375x667 the four controls stay inside the viewport with the review open (S9a-R3-03)", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const { sandbox } = await sandboxRig(page);
  await copyWith(page, sandbox, { "src/a.ts": "export const a = 1;\n", "package.json": JSON.stringify({ name: "web", scripts: { postinstall: "node x.js" } }) });
  await openReview(page);
  for (const id of ["ctl-mode", "ctl-effort", "ctl-model", "ctl-where"]) {
    const box = await page.locator(`#${id}`).boundingBox();
    expect({ id, onScreen: box !== null && box.y >= 0 && box.y + box.height <= 667 }).toEqual({ id, onScreen: true });
  }
});

test("a card opened after a scrolled review starts at its title (S9a-R3-04)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { rig, sandbox } = await sandboxRig(page);
  const files = Object.fromEntries(Array.from({ length: LONG_LIST }, (_, index) => [`src/archivo-${String(index).padStart(2, "0")}.ts`, `export const n${index} = ${index};\n`]));
  await copyWith(page, sandbox, files);
  await openReview(page);
  const cards = page.locator("#proj-cards");
  await cards.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await card(page).locator('.pcard-opt[data-value="cancel"]').click();
  await expect(card(page)).toBeHidden();
  await openLongReset(page, rig, sandbox);
  expect(await clipped(card(page).locator(".pcard-title"), cards)).toBe(0);
});

test("the review list is no unnamed Tab stop (S9a-R3-06)", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  await copyWith(page, sandbox, { "src/a.ts": "export const a = 1;\n" });
  await openReview(page);
  const list = card(page).locator(".apply-review");
  const tabbable = await list.getAttribute("tabindex");
  const named = (await list.getAttribute("aria-label")) !== null && (await list.getAttribute("role")) !== null;
  expect(tabbable === null || named).toBe(true);
});
