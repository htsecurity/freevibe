/**
 * The S6 review fixes in the browser (S6-R1-01…12): the sidebar's conversations and the direct "Nueva
 * conversación" buttons (P16/P17), chat-only /nuevo clears the screen, Modo stays visible in chat-only,
 * a saved Auto default shows its notice (P55), the session panel gives focus back, the mode menu says
 * what copy.ts says (P44), thought buttons (P09), "Salida completa" on output cards (P23) and no console
 * error from an empty reasoning viewer. Real hub, scripted model, no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { AUTO_MODE_DETAIL } from "../../src/agent/service/copy.js";
import { updateAppState } from "../../src/app/app-state.js";
import { FULL_MODE_DETAIL } from "../../src/app/views/help.js";
import { FREE } from "../helpers/s7-api.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const prompt = (page: Page) => page.locator("#proj-prompt");

async function send(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
}

function consoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  return errors;
}

test("Alt+T with no reasoning yet shows the empty state and logs no console error", { tag: ["@P09", "@S6-R1-12"] }, async ({ page }) => {
  const errors = consoleErrors(page);
  rig = await projectRig(page, []);
  await prompt(page).focus();
  await page.keyboard.press("Alt+t");
  await expect(page.locator("#proj-panel")).toBeVisible();
  await expect(page.locator("#proj-panel-body .tp-note")).toHaveText(/Aún no hay pensamientos/u);
  expect(errors).toEqual([]);
});

test("a saved Auto default shows the auto-host notice and the amber chip at open, once after a reload", { tag: ["@P55", "@S6-R1-06"] }, async ({ page }) => {
  rig = await projectRig(page, [], { beforeOpen: () => updateAppState((saved) => ({ ...saved, mode: "auto" })) });
  await expect(page.locator("#ctl-mode-value")).toHaveText("Auto");
  await expect(page.locator("#ctl-autohost")).toBeVisible();
  const notice = page.locator("#proj-log-col .msg.line").filter({ hasText: /Auto fuera del sandbox/u });
  await expect(notice).toHaveCount(1);
  await expect(page.locator("#proj-empty")).toBeVisible();
  await page.reload();
  await expect(page.locator("#ctl-mode-value")).toHaveText("Auto");
  await expect(notice).toHaveCount(1);
});

test("in a chat-only project /nuevo clears the old conversation from the screen", { tag: ["@P16", "@S6-R1-04"] }, async ({ page }) => {
  // A live free model: the chat-only project starts on it (the one-model default).
  rig = await projectRig(page, [], { chatOnly: true, hub: { discover: async () => [FREE] } });
  await send(page, "una pregunta");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  await expect(page.locator(".msg-user")).toHaveCount(1);
  await send(page, "/nuevo");
  await expect(page.locator(".msg-user")).toHaveCount(0);
  await expect(page.locator(".msg-ai")).toHaveCount(0);
});

test("Modo, Esfuerzo and Modelo all stay visible in chat-only, and Modo shows the live mode", { tag: ["@P44", "@S6-R1-05"] }, async ({ page }) => {
  rig = await projectRig(page, [], { chatOnly: true });
  await expect(page.locator("#ctl-mode")).toBeVisible();
  await expect(page.locator("#ctl-effort")).toBeVisible();
  await expect(page.locator("#ctl-model")).toBeVisible();
  await expect(page.locator("#ctl-mode-value")).toHaveText("Preguntar");
  await page.locator("#ctl-mode").click();
  await page.locator('#ctl-mode-menu [data-mode="auto"]').click();
  await expect(page.locator("#ctl-mode-value")).toHaveText("Auto");
  // No command runs in chat-only, so there is no "Auto en tu ordenador" chip.
  await expect(page.locator("#ctl-autohost")).toBeHidden();
});

test("a panel opened from the Sesión menu gives focus back to Sesión when it closes", { tag: ["@S6-R1-07"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  const tools = page.locator("#proj-tools");
  for (const close of ["Escape", "button"] as const) {
    await tools.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('#proj-tools-menu [data-tool="new"]')).toBeFocused();
    await page.locator('#proj-tools-menu [data-tool="context"]').focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#proj-panel")).toBeVisible();
    if (close === "Escape") await page.keyboard.press("Escape");
    else await page.locator("#proj-panel-close").click();
    await expect(page.locator("#proj-panel")).toBeHidden();
    await expect(tools).toBeFocused();
  }
});

test("the Modo menu says what the terminal's /modo says for Auto and Full", { tag: ["@P44", "@S6-R1-08"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await page.locator("#ctl-mode").click();
  const menu = page.locator("#ctl-mode-menu");
  await expect(menu.locator('[data-mode="auto"] .mode-item-detail')).toHaveText(AUTO_MODE_DETAIL.es);
  await expect(menu.locator('[data-mode="full"] .mode-item-detail')).toHaveText(FULL_MODE_DETAIL.es);
  await expect(menu.locator('[data-mode="full"] .mode-item-detail')).toContainText("git y todo lo demás siguen preguntando");
  // The menu stays inside the window (it scrolls when the lines are long).
  const box = await menu.boundingBox();
  const viewport = page.viewportSize();
  expect(box !== null && viewport !== null && box.y >= 0 && box.y + box.height <= viewport.height).toBe(true);
  await page.keyboard.press("Escape");
  // The language is saved (PUT /settings): wait for it, so the rig's teardown never races the write.
  const saved = page.waitForResponse((response) => response.url().endsWith("/app/api/settings") && response.request().method() === "PUT");
  await page.locator("[data-lang=en]").first().click();
  await saved;
  await page.locator("#ctl-mode").click();
  await expect(menu.locator('[data-mode="auto"] .mode-item-detail')).toHaveText(AUTO_MODE_DETAIL.en);
});

test("on a phone the Modo menu with the long lines stays inside the window and scrolls to Full", { tag: ["@P44", "@S6-R1-08"] }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  rig = await projectRig(page, []);
  await page.locator("#ctl-mode").click();
  const menu = page.locator("#ctl-mode-menu");
  await expect(menu.locator('[data-mode="full"] .mode-item-detail')).toHaveText(FULL_MODE_DETAIL.es);
  const box = await menu.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) return;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  const full = menu.locator('[data-mode="full"]');
  await full.scrollIntoViewIfNeeded();
  await expect(full).toBeInViewport();
  const sideways = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(sideways).toBe(false);
});

test("a /diff queued behind a turn longer than 15 s still opens its panel when it runs", { tag: ["@P19", "@P21", "@S6-R1-09"] }, async ({ page }) => {
  test.setTimeout(60_000);
  rig = await projectRig(page, [{ name: "read_file", args: { path: "README.md" } }]);
  await send(page, "una tarea larga");
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "stop");
  await send(page, "/diff");
  await expect(page.locator("#proj-queue")).toBeVisible();
  // Past the old 15 s follow window: the ui-open names this tab's /diff, so the wait does not matter.
  await page.waitForTimeout(16_000);
  rig.release();
  await expect(page.locator("#proj-panel")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("#proj-panel-title")).toHaveText("Cambios de esta conversación");
});
