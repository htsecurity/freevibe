/**
 * Herramientas from the browser (web spec §2.6 tools, §5.6; rows P39, P40, P41, P93, P97): the catalog by
 * group with "Configurar" or "Abrir web", the configure preview of every file (path, before and after,
 * mode) behind a confirm card, and the VS Code extension through the same preview/confirm pattern. Every
 * write lands in the rig's temp user home; the editor CLI is a spy.
 */
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { answerCard, signInAdmin, startAdminApp, type AdminE2eRig } from "./admin-rig.js";

const GATEWAY_TOKEN = "fv-local-test-token-0123456789";
let rig: AdminE2eRig | undefined;

test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function boot(page: Page): Promise<AdminE2eRig> {
  rig = await startAdminApp();
  await signInAdmin(page, rig, "#/ajustes/herramientas");
  return rig;
}

test("Herramientas lists the catalog by group, with Configurar for tools freevibe can set up and Abrir web for the rest", { tag: ["@P39", "@P97"] }, async ({ page }) => {
  await boot(page);
  const catalog = page.locator("#tools-catalog");
  const agents = catalog.locator("section", { has: page.getByRole("heading", { name: "Agentes de código (terminal)" }) });
  const aider = agents.locator("li", { hasText: "Aider" });
  await expect(aider).toContainText("Aider gratis");
  await expect(aider.getByRole("button", { name: "Configurar" })).toBeVisible();
  const zed = catalog.locator("section", { has: page.getByRole("heading", { name: "Editores / IDEs" }) }).locator("li", { hasText: "Zed" });
  const web = zed.getByRole("link", { name: /Abrir web/ });
  await expect(web).toHaveAttribute("href", "https://example.com/zed");
  await expect(web).toHaveAttribute("target", "_blank");
  await expect(zed.getByRole("button", { name: "Configurar" })).toHaveCount(0);
});

test("Configurar previews every file (path, mode, before and after), asks, then writes it", { tag: ["@P40", "@P93"] }, async ({ page }) => {
  const target = await boot(page);
  await page.locator("#tools-catalog li", { hasText: "Aider" }).getByRole("button", { name: "Configurar" }).click();
  const file = page.locator("#tools-out li.diff").first();
  await expect(file).toContainText(target.machineHome);
  await expect(file).toContainText("Archivo nuevo");
  await expect(file).toContainText("0600");
  await expect(page.locator("#tools-out")).not.toContainText(GATEWAY_TOKEN);
  const path = (await file.locator("code.row-label").textContent()) ?? "";
  expect(existsSync(path)).toBe(false);

  await page.locator("#tools-apply").click();
  await answerCard(page, "#tools-card", "cancel");
  expect(existsSync(path)).toBe(false);
  await page.locator("#tools-apply").click();
  await answerCard(page, "#tools-card");
  await expect(page.locator("#tools-note")).toHaveText("✓ Configuración escrita.");
  expect(readFileSync(path, "utf8")).toContain(GATEWAY_TOKEN);

  // A file that is there already shows what it had before the change.
  writeFileSync(path, "# mío\n");
  await page.locator("#tools-preview").click();
  await expect(page.locator("#tools-out li.diff").first().locator(".diff-before")).toContainText("# mío");
  await expect(page.locator("#tools-out li.diff").first().locator(".diff-after")).toContainText("openai-api-key: [redacted]");
});

test("IA gratis en tu editor prepares the VS Code install, asks, then runs the editor's CLI once", { tag: "@P41" }, async ({ page }) => {
  const target = await boot(page);
  const cli = join(target.machineHome, "bin", "code");
  writeFileSync(cli, "#!/bin/sh\nexit 0\n");
  chmodSync(cli, 0o755);
  await page.locator("#ide-editor").selectOption("code");
  await page.locator("#ide-prepare").click();
  await expect(page.locator("#ide-out code")).toContainText("--install-extension");
  await page.locator("#ide-install").click();
  await answerCard(page, "#ide-card");
  await expect(page.locator("#ide-note")).toContainText("Extensión instalada");
  expect(target.ideRuns).toHaveLength(1);
  await expect(page.locator("#ide-out")).not.toContainText(GATEWAY_TOKEN);
});
