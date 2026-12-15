/** Opt-in visual QA. Captures are always from test projects, never from a developer's settings. */
import { expect, test, type Page } from "@playwright/test";
import { mkdir, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { projectRig } from "./project-rig.js";
import { startAdminApp, signInAdmin } from "./admin-rig.js";

const folder = process.env.FV_REVIEW_DIR;
const capture = process.env.FV_DROP_DIR;

async function review(page: Page, name: string, dir: string) {
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width > 800 ? 900 : 844 });
    await page.waitForTimeout(330);
    await page.screenshot({ path: join(dir, name + "-" + width + ".png") });
    const info = await page.evaluate(() => {
      const view = document.querySelector<HTMLElement>("[data-page]:not([hidden])");
      if (!view) throw new Error("No visible view");
      const controls = [...view.querySelectorAll("button,a,input,textarea,select,summary")]
        .filter((it) => it.getClientRects().length && it.getBoundingClientRect().top < innerHeight)
        .map((it) => it.id || it.textContent?.trim().slice(0, 40));
      return { overflow: view.scrollWidth - view.clientWidth, controls };
    });
    await writeFile(join(dir, name + "-" + width + ".json"), JSON.stringify(info));
    expect(info.overflow).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

if (folder) {
  test("capture the main screens against local fixtures", async ({ page }) => {
    test.setTimeout(120000);
    await mkdir(folder, { recursive: true });
    const rig = await projectRig(page, []);
    try {
      await review(page, "project", folder);
      await page.locator("#ctl-model").click();
      await review(page, "model", folder);
      await page.keyboard.press("Escape");
      const routes = { home: "", guardian: "guardian", chat: "chat", compare: "comparar", general: "ajustes/general", models: "ajustes/modelos", providers: "proveedores" };
      for (const [name, route] of Object.entries(routes)) {
        await page.goto(rig.origin + "/#/" + route);
        await review(page, name, folder);
      }
    } finally { await rig.close(); }
    const admin = await startAdminApp({ keys: [] });
    try {
      await signInAdmin(page, admin, "#/bienvenida");
      await review(page, "welcome", folder);
    } finally { await admin.close(); }
  });
}

if (capture) {
  test.describe("promo source frames", () => {
    test.use({ deviceScaleFactor: 2, viewport: { width: 1440, height: 1310 }, colorScheme: "dark", reducedMotion: "reduce" });
    for (const locale of ["es", "en"]) {
      test("capture fixtures in " + locale, async ({ page }) => {
        test.setTimeout(90000);
        const dir = join(capture, locale);
        const shot = async (target: string, name: string) => {
          await page.mouse.move(1, 1);
          await page.evaluate(async () => { await document.fonts.ready; });
          await page.locator(target).screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
        };
        await mkdir(dir, { recursive: true });
        const rig = await projectRig(page, [], { plane: { features: async () => ({ nativePicker: false, sandboxEngine: undefined, webShell: true }) } });
        const en = locale === "en";
        const calls: string[] = [];
        page.on("request", (req) => { if (req.url().endsWith("/guardian")) calls.push((req.postDataJSON() as { action: string }).action); });
        try {
          if (en) {
            const saved = page.waitForResponse((response) => response.url().endsWith("/app/api/settings") && response.request().method() === "PUT");
            await page.locator('button[data-lang="en"]:visible').first().click();
            expect((await saved).ok()).toBe(true);
          }
          const stub = "#!/bin/sh\nexit 1\n";
          const bin = await rig.api.folder(".local/bin", { codex: stub, claude: stub });
          for (const who of ["codex", "claude"]) await chmod(join(bin, who), 0o700);
          const title = en ? "sum" : "suma";
          const edit = async (skip: boolean) => rig.api.folder("proyectos/web", {
            [title + ".test.js"]: (skip ? "it.skip" : "it") + "('" + title + "', () => {\n  expect(" + title + "(2, 3)).toBe(5);\n});\n",
          });
          await edit(false);
          const modal = page.locator("#guard-dialog");
          await page.locator("#guard-open").click();
          await modal.getByRole("button", { name: en ? "Watch this folder" : "Vigilar esta carpeta" }).click();
          await expect(modal.locator(".guard-tools")).toContainText("Claude Code");
          await edit(true);
          await modal.getByRole("button", { name: en ? "Check now" : "Revisar ahora" }).click();
          await expect(modal).toContainText(title + ".test.js:1");
          await shot("#guard-dialog", "alert");
          await shot(".guard-issue", "finding");
          await shot("#guard-open", "badge");
          await modal.getByRole("button", { name: "Claude Code", exact: true }).click();
          await expect(modal.locator("pre")).toContainText("it.skip");
          await shot("#guard-dialog", "preview");
          expect(calls).not.toContain("send");
          await page.keyboard.press("Escape");
        } finally { await rig.close(); }
      });
    }
  });
}
