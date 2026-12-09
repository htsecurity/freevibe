/**
 * The sandbox apply review by keyboard (web spec §7.5, §5.4; S9a-R2-02), with the fake persistent sandbox
 * (no engine, no VM, no paid call): Space on a focused per-file box ticks it, Enter on a box never answers
 * the card, and a number key still answers from the box, so a keyboard user can tick a flagged file and
 * apply it.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fakePersistentSandbox, type FakePersistentSandbox } from "../helpers/fake-persistent-sandbox.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const SANDBOX_TIMEOUT_MS = 60_000;
const PAST_GUARD_MS = 400;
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

/** Tabs from the card until `target` has focus (at most `limit` presses). */
async function tabTo(page: Page, target: Locator, limit = 12): Promise<void> {
  await card(page).focus();
  for (let press = 0; press < limit; press += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((node) => node === document.activeElement)) return;
  }
  throw new Error("the target never took focus by Tab");
}

test("by keyboard alone: Space ticks a flagged file, Enter on a box answers nothing, its number key applies it", async ({ page }) => {
  const { rig, sandbox } = await sandboxRig(page);
  await copyWith(page, sandbox, {
    "package.json": JSON.stringify({ name: "web", scripts: { postinstall: "node x.js" } }),
    "src/nuevo.ts": "export const n = 1;\n",
  });
  await openReview(page);
  const flaggedBox = card(page).locator('.apply-group[data-group="flagged"] .apply-box');
  const normalBox = card(page).locator('.apply-group[data-group="code"] .apply-box');
  const flaggedOption = card(page).locator('.pcard-opt[data-value="apply-flagged"]');
  await expect(flaggedOption).toBeDisabled();

  // Enter on a focused box is not an answer, whatever option is highlighted.
  await card(page).focus();
  await page.keyboard.press("ArrowDown");
  await tabTo(page, normalBox);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await expect(card(page)).toBeVisible();
  expect(rig.answers).toHaveLength(0);
  await expect(normalBox).toBeChecked();

  // Space toggles the box it is on, both ways.
  await page.keyboard.press("Space");
  await expect(normalBox).not.toBeChecked();
  await page.keyboard.press("Space");
  await expect(normalBox).toBeChecked();
  await tabTo(page, flaggedBox);
  await page.keyboard.press("Space");
  await expect(flaggedBox).toBeChecked();
  await expect(flaggedOption).toHaveText("3. Aplicar también 1 señalado");
  await expect(flaggedOption).toBeEnabled();
  expect(rig.answers).toHaveLength(0);

  // The option's number key, pressed with the focus still on the box, answers the card.
  await page.keyboard.press("3");
  const root = join(rig.api.home, "proyectos/web");
  await expect.poll(() => readFile(join(root, "package.json"), "utf8").catch(() => "")).toContain("postinstall");
  expect(await readFile(join(root, "src/nuevo.ts"), "utf8")).toBe("export const n = 1;\n");
  await expect(page.locator("#proj-log")).toContainText("Aplicados: 2 · omitidos: 0");
});
