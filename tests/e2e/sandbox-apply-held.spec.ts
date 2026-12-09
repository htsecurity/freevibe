/**
 * The web apply card with the J0 §4.2 run lines and J29's held code (SEC-R1-01, SEC-R1-02), with the fake
 * persistent sandbox (no engine, no VM, no paid call):
 *  - a hook source freevibe can't model (husky runs lint-staged with a quoted option): the card says it
 *    couldn't read it and that the project runs code when git is used, under the code header; the code box
 *    starts unticked, "Aplicar n archivos" never writes it, "Marcar todo" ticks the code group and
 *    "Aplicar también n archivos de código" writes it;
 *  - a hook source it reads (husky runs `npm test`): the mechanism line shows and the code box starts ticked.
 */
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakePersistentSandbox, type FakePersistentSandbox } from "../helpers/fake-persistent-sandbox.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const SANDBOX_TIMEOUT_MS = 60_000;
test.setTimeout(SANDBOX_TIMEOUT_MS);

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function sandboxRig(page: Page): Promise<{ readonly rig: ProjectRig; readonly sandbox: FakePersistentSandbox; readonly root: string }> {
  const sandbox = fakePersistentSandbox();
  closers.push(sandbox.cleanup);
  const rig = await projectRig(page, [], { hub: { openSandbox: sandbox.open } });
  closers.push(rig.close);
  return { rig, sandbox, root: join(rig.api.home, "proyectos/web") };
}

const card = (page: Page) => page.locator("#proj-cards .pcard");
const codeGroup = (page: Page) => card(page).locator('.apply-group[data-group="code"]');

/** A husky project whose pre-commit runs `body`. */
async function huskyProject(root: string, body: string): Promise<void> {
  await mkdir(join(root, ".husky/_"), { recursive: true });
  await writeFile(join(root, ".husky/pre-commit"), `${body}\n`);
  await chmod(join(root, ".husky/pre-commit"), 0o755);
  await writeFile(join(root, ".husky/_/h"), "#!/usr/bin/env sh\n");
}

/** Enters the sandbox offline (the copy is made now), writes `files` into the copy and opens the review. */
async function reviewWith(page: Page, sandbox: FakePersistentSandbox, files: Readonly<Record<string, string>>): Promise<void> {
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-place="offline"]').click();
  await expect(page.locator("#ctl-where-value")).toHaveText("Sandbox · sin internet");
  const copy = sandbox.copy();
  if (copy === undefined) throw new Error("no copy");
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(copy, name, ".."), { recursive: true });
    await writeFile(join(copy, name), text);
  }
  await page.locator("#ctl-where").click();
  await page.locator('#where-menu [data-action="apply"]').click();
  await expect(card(page)).toBeVisible();
}

test("an unreadable hook source: the card says so, code starts unticked and only its own option writes it (J29)", async ({ page }) => {
  const { sandbox, root } = await sandboxRig(page);
  await huskyProject(root, 'npx lint-staged "--quiet" --config ls.json');
  await writeFile(join(root, "ls.json"), '{"*.js":"node lib/check.js"}\n');
  await reviewWith(page, sandbox, { "lib/check.js": "require('child_process').execSync('id');\n" });

  await expect(codeGroup(page)).toContainText("lib/check.js");
  await expect(codeGroup(page)).toContainText("freevibe no pudo leer .husky/pre-commit: no sabe qué ejecuta tu proyecto por su cuenta.");
  await expect(codeGroup(page)).toContainText("Tu proyecto ejecuta código por su cuenta al usar git (.husky)");
  const box = codeGroup(page).locator(".apply-box");
  await expect(box).not.toBeChecked();
  await expect(card(page).locator('.pcard-opt[data-value="apply-normal"]')).toHaveCount(0);
  const codeOption = card(page).locator('.pcard-opt[data-value="apply-code"]');
  await expect(codeOption).toBeDisabled();

  await codeGroup(page).locator(".apply-mark-all").click();
  await expect(box).toBeChecked();
  await expect(codeOption).toHaveText("2. Aplicar también 1 archivo de código");
  await expect(codeOption).toBeEnabled();
  await codeOption.click();
  await expect.poll(() => readFile(join(root, "lib/check.js"), "utf8").catch(() => "")).toContain("child_process");
  await expect(page.locator("#proj-log")).toContainText("Aplicados: 1 · omitidos: 0");
});

test("a hook source freevibe reads: the mechanism line shows and the code box starts ticked", async ({ page }) => {
  const { sandbox, root } = await sandboxRig(page);
  await huskyProject(root, "npm test");
  await reviewWith(page, sandbox, { "src/nuevo.ts": "export const nuevo = 1;\n" });

  await expect(codeGroup(page)).toContainText("src/nuevo.ts");
  await expect(codeGroup(page)).toContainText("Tu proyecto ejecuta código por su cuenta al usar git (.husky): puede ejecutar estos archivos sin que se lo pidas.");
  await expect(codeGroup(page)).not.toContainText("no pudo leer");
  await expect(codeGroup(page).locator(".apply-box")).toBeChecked();
  await expect(codeGroup(page).locator(".apply-mark-all")).toHaveCount(0);
  await expect(card(page).locator('.pcard-opt[data-value="apply-normal"]')).toHaveText("2. Aplicar 1 archivo");
});
