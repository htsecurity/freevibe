/**
 * The sessions sidebar (web spec §5.2, §11 S6 "sessions sidebar", P16, P17; S6-R1-01): each project lists
 * its conversations under it, newest first, the shown one marked; a click resumes one in one click; the
 * "Nueva conversación" buttons in the sidebar and the project header start a new one; keyboard and the
 * phone drawer work the same. Real hub, scripted model, no paid call.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { jsonOf } from "../helpers/raw-http.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

let rig: ProjectRig | undefined;
/** A process holding a session lock (S6-R2-03); killed after each test, whatever happened. */
let locker: ChildProcess | undefined;
test.afterEach(async () => {
  locker?.kill();
  locker = undefined;
  await rig?.close();
  rig = undefined;
});

const prompt = (page: Page): Locator => page.locator("#proj-prompt");
const item = (page: Page, pid: string): Locator => page.locator(`#projects .proj-item[data-pid="${pid}"]`);
const rows = (page: Page, pid: string): Locator => item(page, pid).locator(".side-session");
const userMsgs = (page: Page): Locator => page.locator("#proj-log-col .msg-user");

async function say(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." }).last()).toBeVisible();
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
}

/** Two stored conversations: "la primera" (older) and "la segunda" (shown now). */
async function twoConversations(page: Page, pid: string): Promise<void> {
  await say(page, "la primera conversación");
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="new"]').click();
  await expect(userMsgs(page)).toHaveCount(0);
  await say(page, "la segunda conversación");
  await expect(rows(page, pid)).toHaveCount(2);
}

test("the sidebar lists the project's conversations newest first, marks the shown one, and a click resumes another", { tag: ["@P17", "@S6-R1-01"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await twoConversations(page, rig.pid);
  const list = rows(page, rig.pid);
  await expect(list.nth(0)).toContainText("la segunda conversación");
  await expect(list.nth(1)).toContainText("la primera conversación");
  await expect(list.nth(0)).toHaveAttribute("aria-current", "true");
  await expect(list.nth(1)).not.toHaveAttribute("aria-current", "true");
  await expect(list.nth(0).locator(".side-session-when")).toHaveText("ahora");
  // P17's request count, in the row's tooltip and accessible name (S6-R2-06).
  await expect(list.nth(0)).toHaveAccessibleName("la segunda conversación — 1 petición · ahora");
  const latest = list.nth(0);
  await expect(latest).toHaveAttribute("data-state", "done");
  await expect(latest).toHaveAttribute("aria-description", /^.+ · .+ · Terminada$/u);
  const modelState = await latest.getAttribute("aria-description");
  await expect(latest).toHaveAttribute("title", "la segunda conversación — 1 petición · ahora\n" + modelState);
  await list.nth(1).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${rig.pid}$`, "u"));
  await expect(userMsgs(page).filter({ hasText: "la primera conversación" })).toBeVisible();
  await expect(userMsgs(page).filter({ hasText: "la segunda conversación" })).toHaveCount(0);
  await expect(page.locator(".handoff-card, .msg.line").filter({ hasText: /Conversación retomada|Dónde lo dejaste/u }).first()).toBeVisible();
  // The terminal's words for how the turn ended, never the raw code «done» (S6-R2-02).
  await expect(page.locator(".handoff-card")).toContainText("Final: completado");
  await expect(page.locator(".handoff-card")).not.toContainText("done");
  await expect(rows(page, rig.pid).filter({ hasText: "la primera conversación" })).toHaveAttribute("aria-current", "true");
  // The shown conversation is not resumed again (that would drop its grants): it only shows the project.
  const resumes: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/resume")) resumes.push(request.url());
  });
  await rows(page, rig.pid).filter({ hasText: "la primera conversación" }).click();
  await expect(userMsgs(page).filter({ hasText: "la primera conversación" })).toBeVisible();
  expect(resumes).toEqual([]);
});

test("«Nueva conversación» in the sidebar starts a new conversation; the old one stays listed", { tag: ["@P16", "@S6-R1-01"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await say(page, "una tarea anterior");
  const newButton = item(page, rig.pid).locator(".proj-new");
  await expect(newButton).toHaveAccessibleName("Nueva conversación en web");
  await newButton.click();
  await expect(userMsgs(page)).toHaveCount(0);
  await expect(prompt(page)).toBeFocused();
  await expect(rows(page, rig.pid).filter({ hasText: "una tarea anterior" })).toBeVisible();
  await expect(rows(page, rig.pid).filter({ hasText: "una tarea anterior" })).not.toHaveAttribute("aria-current", "true");
});

test("«Nueva conversación» in the project header starts a new conversation", { tag: ["@P16", "@S6-R1-01"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await page.setViewportSize({width:820,height:980});
  await say(page, "algo que ya no quiero ver");
  const header = page.locator("#proj-new");
  await expect(header).toBeVisible();
  await expect(header).toHaveAccessibleName("Nueva conversación");
  await header.click();
  await expect(userMsgs(page)).toHaveCount(0);
  await expect(prompt(page)).toBeFocused();
  // The language is saved (PUT /settings): wait for it, so the rig's teardown never races the write.
  const saved = page.waitForResponse((response) => response.url().endsWith("/app/api/settings") && response.request().method() === "PUT");
  await page.locator("#menu").click();
  await page.locator("[data-lang=en]").first().click();
  await saved;
  await expect(header).toHaveAccessibleName("New conversation");
  await expect(item(page, rig.pid).locator(".proj-new")).toHaveAccessibleName("New conversation in web");
});

test("the keyboard folds the list, reaches a conversation and resumes it with Enter", { tag: ["@P17", "@S6-R1-01"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await twoConversations(page, rig.pid);
  const toggle = item(page, rig.pid).locator(".proj-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(rows(page, rig.pid)).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(rows(page, rig.pid).nth(0)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(rows(page, rig.pid).nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(userMsgs(page).filter({ hasText: "la primera conversación" })).toBeVisible();
  await expect(rows(page, rig.pid).filter({ hasText: "la primera conversación" })).toHaveAttribute("aria-current", "true");
  await expect(prompt(page)).toBeFocused();
});

test("a resume while a task runs says to wait, in the sidebar, and changes nothing", { tag: ["@P17", "@S6-R1-01"] }, async ({ page }) => {
  rig = await projectRig(page, [{ name: "read_file", args: { path: "README.md" } }]);
  await prompt(page).fill("la primera conversación");
  await prompt(page).press("Enter");
  // Each turn's tool call waits for one release; the first turn ends once it is let out.
  rig.release();
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." }).last()).toBeVisible();
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="new"]').click();
  await expect(userMsgs(page)).toHaveCount(0);
  await prompt(page).fill("una tarea larga");
  await prompt(page).press("Enter");
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "stop");
  await rows(page, rig.pid).filter({ hasText: "la primera conversación" }).click();
  await expect(item(page, rig.pid).locator(".side-note")).toHaveText("Espera a que termine la tarea en marcha, o detenla antes.");
  await expect(userMsgs(page).filter({ hasText: "una tarea larga" })).toBeVisible();
  rig.release();
});

test("on a phone the drawer lists the conversations with big targets and closes on a pick", { tag: ["@P16", "@P17", "@S6-R1-01"] }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  rig = await projectRig(page, []);
  await twoConversations(page, rig.pid);
  await page.locator("#menu").click();
  const older = rows(page, rig.pid).filter({ hasText: "la primera conversación" });
  await expect(older).toBeVisible();
  for (const target of [older, item(page, rig.pid).locator(".proj-new"), item(page, rig.pid).locator(".proj-toggle")]) {
    const box = await target.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect((box?.x ?? -1) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
  }
  await older.click();
  await expect(page.locator("#app")).not.toHaveAttribute("data-drawer", "open");
  await expect(userMsgs(page).filter({ hasText: "la primera conversación" })).toBeVisible();
  // The phone keeps New conversation in the header's actions menu.
  await page.locator("#proj-tools").click();
  const newAction=page.locator('#proj-tools-menu [data-tool="new"]');
  await expect(newAction).toBeVisible();
  const header=await newAction.boundingBox();
  expect(header?.height??0).toBeGreaterThanOrEqual(44);
  expect((header?.x ?? -1) + (header?.width ?? 999)).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
});

test("a resumed conversation whose turn you stopped says «lo paraste tú», as the terminal does", { tag: ["@P17", "@S6-R2-02"] }, async ({ page }) => {
  rig = await projectRig(page, [{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]);
  await prompt(page).fill("una tarea que paro");
  await prompt(page).press("Enter");
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "stop");
  await prompt(page).press("Escape");
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="new"]').click();
  await expect(userMsgs(page)).toHaveCount(0);
  await rows(page, rig.pid).filter({ hasText: "una tarea que paro" }).click();
  await expect(page.locator(".handoff-card")).toContainText("Objetivo: una tarea que paro");
  await expect(page.locator(".handoff-card")).toContainText("Final: lo paraste tú");
  rig.release();
});

/** How long the locking process may take to say it holds the lock. */
const LOCK_WAIT_MS = 10_000;

/** Another freevibe process (a terminal on the same project) holds `id`'s session lock until afterEach kills it. */
async function holdLock(home: string, id: string): Promise<void> {
  const lockModule = pathToFileURL(resolve("dist/agent/session-lock.js")).href;
  const lockDir = join(home, ".freevibe", "locks", "sessions");
  const script = `import { acquireSessionLock } from ${JSON.stringify(lockModule)}; const r = await acquireSessionLock(${JSON.stringify(lockDir)}, ${JSON.stringify(id)}); console.log("LOCK " + r.ok); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe"] });
  locker = child;
  const said = await new Promise<string>((done) => {
    child.stdout?.on("data", (data: Buffer) => done(data.toString().trim()));
    child.stderr?.on("data", (data: Buffer) => done(`error: ${data.toString().slice(0, 200)}`));
    child.on("exit", (code) => done(`exited ${String(code)}`));
    setTimeout(() => done("timeout"), LOCK_WAIT_MS);
  });
  expect(said).toBe("LOCK true");
}

test("a conversation another freevibe window has open says so, in the sidebar and in Conversaciones", { tag: ["@P17", "@S6-R2-03"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await twoConversations(page, rig.pid);
  const listed = jsonOf(await rig.api.send("GET", `/app/api/projects/${rig.pid}/sessions`)).data as ReadonlyArray<{ id: string; firstPrompt: string }>;
  const older = listed.find((row) => row.firstPrompt === "la primera conversación")?.id ?? "";
  await holdLock(rig.api.home, older);
  const words = "Esa sesión está abierta en otra ventana de freevibe (la terminal o el panel web). Ciérrala allí o elige otra.";
  await rows(page, rig.pid).filter({ hasText: "la primera conversación" }).click();
  await expect(item(page, rig.pid).locator(".side-note")).toHaveText(words);
  await expect(userMsgs(page).filter({ hasText: "la segunda conversación" })).toBeVisible();
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="sessions"]').click();
  await page.locator("#proj-panel .tp-row").filter({ hasText: "la primera conversación" }).click();
  await expect(page.locator("#proj-banner")).toHaveText(words);
});
