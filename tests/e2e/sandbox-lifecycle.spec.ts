/**
 * The sandbox from start to end in the browser (web spec §11 S9 E2E, §7.1–§7.5) with the fake persistent
 * sandbox through the hub's `openSandbox` seam (no engine, no VM, no paid call):
 *  - Auto, on (offline) → the model writes a file and runs `npm test` inside: the command runs in the
 *    sandbox's executor, never on the computer, and no card asks (T-PEND-2: in the sandbox the dirty card
 *    never asks; on the computer the same write and run would ask)
 *    → diff lists the copy's change → the §7.5 review applies it → "Empezar de cero" drops the rest and
 *    leaves → on again → off;
 *  - Cancelar during the start leaves the project folder byte for byte as it was, and the sandbox that
 *    opened after the abort is closed again.
 * The model's replies are scripted per phase, since every switch reopens the session.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fakePersistentSandbox, type FakePersistentSandbox } from "../helpers/fake-persistent-sandbox.js";
import { E2E_CLIENT, liveService } from "./live-service.js";
import { gatedModel, projectRig, type ProjectRig } from "./project-rig.js";

const LIFECYCLE_TIMEOUT_MS = 90_000;
test.setTimeout(LIFECYCLE_TIMEOUT_MS);

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const whereValue = (page: Page) => page.locator("#ctl-where-value");
const card = (page: Page) => page.locator("#proj-cards .pcard");
/** Past the 1.5 s typing pause, so a card opens armed for a user who stopped typing. */
const PAST_TYPING_PAUSE_MS = 1_700;
/** Past the 250 ms key guard of a permission card. */
const PAST_GUARD_MS = 400;
/** The dirty card's title (§3.4 row 1). */
const DIRTY_TITLE = "¿Ejecutar el código que acaba de escribir la IA?";
const HOST_LABEL = "Tu ordenador · sin aislamiento";
const OFFLINE_LABEL = "Sandbox · sin internet";

async function sandboxRig(page: Page): Promise<{ readonly rig: ProjectRig; readonly sandbox: FakePersistentSandbox; readonly root: string }> {
  const sandbox = fakePersistentSandbox();
  closers.push(sandbox.cleanup);
  const rig = await projectRig(page, [], { hub: { openSandbox: sandbox.open } });
  closers.push(rig.close);
  return { rig, sandbox, root: join(rig.api.home, "proyectos/web") };
}

async function choose(page: Page, place: string): Promise<void> {
  await page.locator("#ctl-where").click();
  await page.locator(`#where-menu [data-place="${place}"]`).click();
}

async function menuAction(page: Page, action: string): Promise<void> {
  await page.locator("#ctl-where").click();
  await page.locator(`#where-menu [data-action="${action}"]`).click();
}

/** Every file below `root` with the sha256 of its bytes, sorted: the folder as the user would find it. */
async function treeOf(root: string): Promise<readonly string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  const hashed = await Promise.all(files.map(async (file) => `${relative(root, file)} ${createHash("sha256").update(await readFile(file)).digest("hex")}`));
  return hashed.sort();
}

test("on, run inside, diff, apply, start over, on again and off @P57 @P65", async ({ page }) => {
  const { rig, sandbox, root } = await sandboxRig(page);
  // Auto, as the Modo menu (S6) sets it; entering keeps the session's mode.
  expect(await liveService(rig).setMode("auto", E2E_CLIENT)).toEqual({ status: "applied" });
  await choose(page, "offline");
  await expect(whereValue(page)).toHaveText(OFFLINE_LABEL);

  // Run: the model writes in the copy and runs npm test inside. The write needs no card in Auto, and the
  // command card is the plain one with the copy's shell, never the dirty card (T-PEND-2: in the sandbox the
  // dirty card never asks). It asks at all only because a test executor is not minted by the real registry,
  // so the sandbox's command auto-approval refuses it (fail closed).
  sandbox.setOutcome(() => ({ kind: "ran", result: { exitCode: 0, timedOut: false, interrupted: false, output: "tests ok\n", droppedBytes: 0, ms: 3 } }));
  const model = gatedModel([
    { name: "write_file", args: { path: "informe.md", content: "# informe\n" } },
    { name: "run_command", args: { command: "npm test" } },
  ], "Probado en el sandbox.");
  rig.api.setReply(model.reply);
  await page.locator("#proj-prompt").fill("escribe el informe y pasa los tests");
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  model.release();
  model.release();
  await expect(card(page)).toBeFocused();
  await expect(card(page)).toContainText("copia aislada");
  await expect(card(page)).not.toContainText(DIRTY_TITLE);
  await page.waitForTimeout(PAST_GUARD_MS);
  await card(page).locator('.pcard-opt[data-value="allow"]').click();
  await expect(page.locator(".turn-summary")).toBeVisible();
  await expect(page.locator(".msg-ai").last()).toContainText("Probado en el sandbox.");
  expect(sandbox.runs().map((run) => run.command)).toEqual(["npm test"]);
  await expect(page.locator(".msg.tool").last()).toContainText("salida 0");
  const copy = sandbox.copy();
  if (copy === undefined) throw new Error("no copy");
  expect(await readFile(join(copy, "informe.md"), "utf8")).toBe("# informe\n");
  expect(await readFile(join(root, "informe.md"), "utf8").catch(() => "absent")).toBe("absent");

  // Diff: the copy's one change.
  const diff = await rig.api.get(`/app/api/projects/${rig.pid}/sandbox/diff`);
  expect(diff.status).toBe(200);
  expect(JSON.parse(diff.text)).toMatchObject({ data: { total: 1, entries: [{ path: "informe.md" }] } });

  // Apply through the review card.
  await menuAction(page, "apply");
  await expect(card(page).locator('.apply-group[data-group="code"]')).toContainText("informe.md");
  await card(page).locator('.pcard-opt[data-value="apply-normal"]').click();
  await expect.poll(() => readFile(join(root, "informe.md"), "utf8").catch(() => "")).toBe("# informe\n");
  await expect(page.locator("#proj-log")).toContainText("Aplicados: 1");

  // Start over: the unapplied draft is named, the copy goes, and the switch is back on the computer.
  await writeFile(join(copy, "borrador.md"), "sin aplicar\n");
  await menuAction(page, "reset");
  await expect(card(page)).toContainText("borrador.md");
  await card(page).locator('.pcard-opt[data-value="yes"]').click();
  await expect(whereValue(page)).toHaveText(HOST_LABEL);
  expect(await readFile(join(root, "borrador.md"), "utf8").catch(() => "absent")).toBe("absent");

  // On again, then off.
  await choose(page, "offline");
  await expect(whereValue(page)).toHaveText(OFFLINE_LABEL);
  await choose(page, "host");
  await expect(whereValue(page)).toHaveText(HOST_LABEL);
  await expect(page.locator("#proj-log")).toContainText("Has vuelto a tu ordenador");
  expect(sandbox.calls()).toHaveLength(2);
});

test("Cancelar during the start leaves the project folder untouched and closes the late sandbox @P57", async ({ page }) => {
  const { sandbox, root } = await sandboxRig(page);
  await writeFile(join(root, "datos.txt"), "original\n");
  const before = await treeOf(root);
  sandbox.setBehaviour({ kind: "wait-abort" });
  await choose(page, "offline");
  await expect(page.locator("#ctl-where")).toHaveAttribute("data-state", "opening");
  await menuAction(page, "cancel");
  await expect(page.locator("#ctl-where")).toHaveAttribute("data-state", "host");
  await expect(whereValue(page)).toHaveText(HOST_LABEL);
  await expect.poll(() => sandbox.closes()).toBe(1);
  expect(await treeOf(root)).toEqual(before);
});

test("leaving a changed copy requires a decision and Escape keeps working inside", async ({ page }) => {
  const { sandbox, root } = await sandboxRig(page);
  await choose(page, "offline");
  await expect(whereValue(page)).toHaveText(OFFLINE_LABEL);
  const copy = sandbox.copy();
  if (copy === undefined) throw new Error("no copy");
  await writeFile(join(copy, "pendiente.md"), "pending");
  await choose(page, "host");
  await expect(page.locator("#copy-exit")).toBeVisible();
  await expect(page.locator("#copy-note")).toContainText("1 cambio");
  await page.keyboard.press("Escape");
  await expect(whereValue(page)).toHaveText(OFFLINE_LABEL);
  await expect(page.locator("#copy-note")).toContainText("1 cambio");
  await choose(page, "host");
  await page.locator("#copy-keep").click();
  await expect(whereValue(page)).toHaveText(HOST_LABEL);
  await expect(readFile(join(root, "pendiente.md"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(copy, "pendiente.md"), "utf8")).toBe("pending");
});

test("the project shows a PNG from the copy with its relative path", async ({ page }) => {
  const { sandbox } = await sandboxRig(page);
  await choose(page, "offline");
  await expect(whereValue(page)).toHaveText(OFFLINE_LABEL);
  const copy = sandbox.copy();
  if (copy === undefined) throw new Error("no copy");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  await writeFile(join(copy, "screen.png"), Buffer.from(png, "base64"));
  await page.reload();
  const thumb = page.locator('#copy-summary img[alt="screen.png"]');
  await expect(thumb).toBeVisible();
  await thumb.click();
  await expect(page.locator("dialog[open]")).toContainText("screen.png");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
});
