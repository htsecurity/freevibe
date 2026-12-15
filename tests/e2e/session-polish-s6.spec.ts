/**
 * Polish round on S6's session screens. S6-R3-02: the empty project's welcome card follows a Modo change
 * from the menu and from Shift+Tab (owner rule §12: the mode is always shown right). S6-R3-05: the
 * Conversaciones panel spells a first prompt's invisible characters out, as the sidebar does. S6-R3-06: a
 * conversation that no longer exists leaves the sidebar list once a click finds it gone. Real hub, scripted
 * model, temp HOME; no paid call.
 */
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { jsonOf } from "../helpers/raw-http.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

test("the welcome card's Modo row follows the Modo menu and Shift+Tab (S6-R3-02)", { tag: ["@P44", "@P14"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  const welcome = page.locator("#proj-welcome");
  await expect(welcome).toContainText("Preguntar");
  await page.locator("#ctl-mode").click();
  await page.locator('#ctl-mode-menu [data-mode="auto"]').click();
  await expect(page.locator("#ctl-mode-value")).toHaveText("Auto");
  await expect(welcome).toBeVisible();
  await expect(welcome).not.toContainText("Preguntar");
  await expect(welcome.locator(".welcome-row").filter({ hasText: "Modo" })).toContainText("Auto");

  await page.locator("#proj-prompt").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("#ctl-mode-value")).not.toHaveText("Auto");
  const shown = (await page.locator("#ctl-mode-value").textContent()) ?? "";
  await expect(welcome.locator(".welcome-row").filter({ hasText: "Modo" })).toContainText(shown);
});

async function say(page: Page, text: string): Promise<void> {
  await page.locator("#proj-prompt").fill(text);
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." }).last()).toBeVisible();
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
}

test("the Conversaciones panel spells invisible characters of a first prompt out, as the sidebar does (S6-R3-05)", { tag: ["@P17"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await say(page, "revisa\u200B el\u2060 archivo");
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="sessions"]').click();
  const row = page.locator(".tp-row-main").first();
  await expect(row).toContainText("revisa⟨U+200B⟩ el⟨U+2060⟩ archivo");
});

/** Every file under `dir` whose name is `name`. */
async function findFiles(dir: string, name: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile() && entry.name === name).map((entry) => join(entry.parentPath, entry.name));
}

test("a conversation whose file is gone leaves the sidebar after a click finds it gone (S6-R3-06)", { tag: ["@P17"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  const pid = rig.pid;
  await say(page, "la primera conversación");
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="new"]').click();
  await say(page, "la segunda conversación");
  const rows = page.locator(`#projects .proj-item[data-pid="${pid}"] .side-session`);
  await expect(rows).toHaveCount(2);
  const sessions = jsonOf(await rig.api.get(`/app/api/projects/${pid}/sessions`)).data as { id: string; firstPrompt: string }[];
  const first = sessions.find((item) => item.firstPrompt.includes("primera"));
  expect(first).toBeDefined();
  const files = await findFiles(rig.api.home, `${first?.id ?? ""}.jsonl`);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) await rm(file);
  // The list is redrawn on every hub frame; a dispatched click needs no stable box (a loaded machine redraws it mid-click).
  await rows.filter({ hasText: "la primera conversación" }).dispatchEvent("click");
  await expect(page.locator(`#projects .proj-item[data-pid="${pid}"] .side-note`)).toHaveText("Esa conversación ya no existe. Elige otra.");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("la segunda conversación");
});
