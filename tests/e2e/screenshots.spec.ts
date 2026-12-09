/**
 * Visual review shots (not assertions): every S4 page in es and en, light and dark, 1440, 768 and 390 px.
 * Runs only with FV_SCREENSHOTS=<folder>, e.g. FV_SCREENSHOTS=../.playwright-mcp pnpm e2e --project=chromium screenshots.
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { signInPage, startApp, type AppRig } from "./harness.js";

const OUT = process.env.FV_SCREENSHOTS;
const PAGES = ["#/", "#/chat", "#/comparar", "#/proveedores", "#/ajustes/general", "#/ajustes/modelos", "#/ajustes/herramientas", "#/ajustes/sistema"] as const;

test.skip(OUT === undefined, "set FV_SCREENSHOTS to a folder to take review shots");

let rig: AppRig;
test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

for (const lang of ["es", "en"] as const) {
  for (const scheme of ["light", "dark"] as const) {
    for (const width of [1440, 768, 390] as const) {
      test(`shots ${lang} ${scheme} ${width}`, async ({ page }) => {
        test.setTimeout(90_000);
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.emulateMedia({ colorScheme: scheme });
        const name = (what: string): string => join(OUT ?? ".", `web-S4-${what}-${lang}-${scheme}-${width}.png`);
        await page.goto(`${rig.origin}/#/entrar`);
        await page.evaluate((value) => window.localStorage.setItem("freevibe.lang", value), lang);
        await page.reload();
        await expect(page.locator("#code-input")).toBeVisible();
        await page.screenshot({ path: name("entrar") });
        await signInPage(page, rig, "#/chat");
        await page.locator("#prompt").fill(lang === "es" ? "Explícame esto con markdown" : "Explain this with markdown");
        await page.locator("#prompt").press("Enter");
        await expect(page.locator(".msg-ai .codeblock")).toBeVisible();
        await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
        await page.goto(`${rig.origin}/#/comparar`);
        const direct = await page.locator("#cmp-1 option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value).filter((value) => !value.startsWith("freevibe/")));
        await page.locator("#cmp-1").selectOption(direct[0] ?? "");
        await page.locator("#prompt").fill(lang === "es" ? "¿Qué es una API REST?" : "What is a REST API?");
        await page.locator("#prompt").press("Enter");
        await expect(page.locator("#panes .pane .rich").nth(1)).not.toBeEmpty();
        await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
        for (const hash of PAGES) {
          await page.goto(`${rig.origin}/${hash}`);
          await page.waitForTimeout(150);
          const what = hash === "#/" ? "home" : hash.slice(2).replace("/", "-");
          await page.screenshot({ path: name(what) });
        }
        if (width === 390) {
          await page.goto(`${rig.origin}/#/chat`);
          await page.locator("#menu").click();
          await page.waitForTimeout(300);
          await page.screenshot({ path: name("drawer") });
        }
      });
    }
  }
}

for (const scheme of ["light", "dark"] as const) {
  for (const width of [1440, 390] as const) {
    test(`state shots es ${scheme} ${width}`, async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: scheme });
      const name = (what: string): string => join(OUT ?? ".", `web-S4-state-${what}-es-${scheme}-${width}.png`);
      await page.goto(`${rig.origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#/entrar`);
      await page.locator("#code-input").fill("no-vale");
      await page.locator("#code-input").press("Enter");
      await expect(page.locator("#code-error")).toBeVisible();
      await page.screenshot({ path: name("entrar-error") });
      await signInPage(page, rig, "#/chat");
      // A fresh browser context has no saved chats: the empty state.
      await expect(page.locator("#page-chat")).toHaveAttribute("data-empty", "true");
      await page.screenshot({ path: name("chat-empty") });
      await page.locator("#model-btn").first().click();
      await page.waitForTimeout(200);
      await page.screenshot({ path: name("model-menu") });
      await page.keyboard.press("Escape");
      await page.locator("#prompt").fill("respuesta lento");
      await page.locator("#prompt").press("Enter");
      await expect(page.locator(".msg-ai .rich").last()).toContainText("1");
      await page.keyboard.press("Escape");
      await expect(page.locator(".msg-ai .stopped").last()).toBeVisible();
      await page.screenshot({ path: name("chat-stopped") });
      await page.goto(`${rig.origin}/#/comparar`);
      await page.locator("#cmp-0").selectOption("freevibe/coder");
      await page.locator("#cmp-1").selectOption("freevibe/coder");
      await page.locator("#prompt").fill("compara");
      await page.locator("#send").click();
      await expect(page.locator("#panes .err")).toBeVisible();
      await page.screenshot({ path: name("comparar-error") });
      await page.goto(`${rig.origin}/#/ajustes/general`);
      await page.locator("body").click({ position: { x: 1, y: 1 } });
      for (let step = 0; step < 4; step += 1) await page.keyboard.press("Tab");
      await page.screenshot({ path: name("focus") });
    });
  }
}
