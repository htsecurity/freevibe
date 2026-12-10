/**
 * `freevibe web --lang es|en` (v0.4 pending, web --lang): the launch URL carries the language, the panel
 * shows it for that tab (a reload too) even when freevibe or this browser chose the other one, and nothing
 * is saved: no PUT /app/api/settings, `freevibe.lang` in localStorage as it was, a new tab back to normal.
 * The rig speaks Spanish (`/meta` lang es) and the browser's locale is es-ES.
 * The launch language also leads the first-run language card, holds back the one-time Spanish offer, and
 * works for that page load when the browser blocks site storage.
 */
import { expect, test, type Page } from "@playwright/test";
import { startAdminApp, type AdminE2eRig } from "./admin-rig.js";
import type { LaunchTarget } from "./cli-launch.js";
import { launchWithCli, startApp, type AppRig } from "./harness.js";

let rig: AppRig;

test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

const HOME_ES = "¿Qué hacemos hoy?";
const HOME_EN = "What shall we do today?";

function watchSettingsWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/app/api/settings")) writes.push(`${request.method()} ${request.url()}`);
  });
  return writes;
}

async function metaAnswered(page: Page): Promise<void> {
  await page.waitForResponse((response) => response.url().endsWith("/app/api/meta"));
}

test("`web --lang en` opens the Spanish panel in English, keeps it on reload and saves nothing", async ({ page, context }) => {
  const writes = watchSettingsWrites(page);
  const launch = await launchWithCli(rig, "open", undefined, "en");
  expect(launch.exit).toBe(0);
  expect(launch.printed[0]).toBe(`Panel de freevibe: ${rig.origin}/?lang=en`);
  expect(launch.url).toMatch(/\?l=[A-Za-z0-9_-]{22}&lang=en#k=[A-Za-z0-9_-]{43}$/u);

  const meta = metaAnswered(page);
  await page.goto(launch.url ?? "");
  await meta;
  await expect(page.getByRole("heading", { level: 1, name: HOME_EN })).toBeVisible();
  expect(page.url()).toBe(`${rig.origin}/#/`);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");

  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: HOME_EN })).toBeVisible();

  expect(await page.evaluate(() => window.localStorage.getItem("freevibe.lang"))).toBeNull();
  expect(writes).toEqual([]);
  expect(rig.auditLines().filter((line) => line.includes("settings.change"))).toEqual([]);

  // Another tab has no launch language: freevibe's own (Spanish).
  const other = await context.newPage();
  await other.goto(`${rig.origin}/#/`);
  await expect(other.getByRole("heading", { level: 1, name: HOME_ES })).toBeVisible();
});

test("`web --lang en` beats the language this browser saved, and leaves it saved", async ({ page }) => {
  await page.addInitScript(() => {
    if (window.localStorage.getItem("freevibe.lang") === null) window.localStorage.setItem("freevibe.lang", "es");
  });
  const launch = await launchWithCli(rig, "open", undefined, "en");
  await page.goto(launch.url ?? "");
  await expect(page.getByRole("heading", { level: 1, name: HOME_EN })).toBeVisible();
  expect(await page.evaluate(() => window.localStorage.getItem("freevibe.lang"))).toBe("es");

  // A later plain `freevibe web` in the same tab is back to the saved language.
  const plain = await launchWithCli(rig, "open");
  expect(plain.url).not.toContain("lang=");
  await page.goto(plain.url ?? "");
  await expect(page.getByRole("heading", { level: 1, name: HOME_ES })).toBeVisible();
});

test("`web --code --lang en` and `web --no-open --lang en` print addresses that open in English", async ({ page }) => {
  const code = await launchWithCli(rig, "code", undefined, "en");
  const line = code.printed.find((text) => text.startsWith("Abre ")) ?? "";
  const url = /^Abre (\S+) y pega/u.exec(line)?.[1] ?? "";
  expect(url).toMatch(/\?l=[A-Za-z0-9_-]{22}&lang=en#\/entrar$/u);
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1, name: "Open the panel from the terminal" })).toBeVisible();

  const printed = await launchWithCli(rig, "print", undefined, "en");
  expect(printed.printed[0]).toBe(`Panel de freevibe: ${rig.origin}/?lang=en`);
  // The sign-in command it suggests keeps the language, so following it does not switch the tab back.
  expect(printed.printed[1]).toBe("Abre esa dirección en tu navegador. Para entrar ejecuta: freevibe web --code --lang en");
  const fresh = await page.context().newPage();
  await fresh.goto(`${rig.origin}/?lang=en`);
  await expect(fresh.getByRole("heading", { level: 1, name: "Open the panel from the terminal" })).toBeVisible();
});

test("picking a language in the panel ends the launch language and is saved as before", async ({ page }) => {
  const launch = await launchWithCli(rig, "open", undefined, "en");
  await page.goto(launch.url ?? "");
  await expect(page.getByRole("heading", { level: 1, name: HOME_EN })).toBeVisible();
  expect(await page.evaluate(() => window.sessionStorage.getItem("freevibe.launchLang"))).toBe("en");
  await page.goto(`${rig.origin}/#/ajustes/general`);
  await page.locator("[data-lang='es']").first().click();
  await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem("freevibe.launchLang"))).toBeNull();
  expect(await page.evaluate(() => window.localStorage.getItem("freevibe.lang"))).toBe("es");
});

test("on a first run `web --lang en` preselects and focuses English on the language card, and Esc saves nothing", async ({ page }) => {
  const admin = await startAdminApp({ keys: [] });
  try {
    const launch = await launchWithCli(adminTarget(admin), "open", undefined, "en");
    await page.goto(launch.url ?? "");
    await expect(page).toHaveURL(/#\/bienvenida$/u);
    await expect(page.getByRole("heading", { level: 1, name: "Welcome to freevibe" })).toBeVisible();
    const card = page.locator("#welcome-lang");
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: "English" })).toHaveAttribute("aria-pressed", "true");
    await expect(card.getByRole("button", { name: "Español" })).toHaveAttribute("aria-pressed", "false");
    await expect(card.getByRole("button", { name: "English" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    expect(admin.config().lang).toBeUndefined();
  } finally {
    await admin.close();
  }
});

/** What `freevibe web` needs from an admin rig (its plane sits one level down). */
function adminTarget(admin: AdminE2eRig): LaunchTarget {
  return { home: admin.home, port: admin.plane.port, plane: admin.plane.plane, origin: admin.origin };
}

/** Long enough for the offer's own settings read and redraw after /app/api/onboarding (a few ms locally). */
const OFFER_SETTLE_MS = 1_500;

test("`web --lang en` in a Spanish browser does not show or use up the one-time Spanish offer", async ({ page }) => {
  const admin = await startAdminApp();
  try {
    const writes = watchSettingsWrites(page);
    const launch = await launchWithCli(adminTarget(admin), "open", undefined, "en");
    const onboarding = page.waitForResponse((response) => response.url().endsWith("/app/api/onboarding"));
    await page.goto(launch.url ?? "");
    await onboarding;
    await expect(page.getByRole("heading", { level: 1, name: HOME_EN })).toBeVisible();
    await page.waitForTimeout(OFFER_SETTLE_MS);
    await expect(page.locator("#spanish-offer")).toBeHidden();
    expect(admin.app().spanishOffered).toBe(false);
    expect(writes).toEqual([]);
  } finally {
    await admin.close();
  }
});

test("`?lang=en` still shows English when the browser blocks site storage (this page load only)", async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, name, {
        configurable: true,
        get() {
          throw new DOMException("blocked", "SecurityError");
        },
      });
    }
  });
  await page.goto(`${rig.origin}/?lang=en`);
  await expect(page.getByRole("heading", { level: 1, name: "Open the panel from the terminal" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");
});
