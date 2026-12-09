/**
 * T-AUTH-1 through the CLI's own launch flow (SC-1, SC-2, D6): `freevibe web`, `web --code`, `web --no-open`,
 * `web <folder>`, `start --open` and `serve --open` hand the browser a URL the harness captures from the
 * opener (osascript's stdin, never an argument), and that exact URL signs in.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { launchFromDaemon, launchWithCli, startApp, type AppRig } from "./harness.js";

let rig: AppRig;

test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

const HOME_HEADING = "¿Qué hacemos hoy?";
const ENTRY_HEADING = "Abre el panel desde la terminal";

async function expectSignedIn(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { level: 1, name: HOME_HEADING })).toBeVisible();
  expect(page.url()).toBe(`${rig.origin}/#/`);
}

test("T-AUTH-1: `freevibe web` opens a launch URL that signs in; reload keeps the session; logout ends it", { tag: "@P113" }, async ({ page }) => {
  const launch = await launchWithCli(rig, "open");
  expect(launch.exit).toBe(0);
  expect(launch.printed).toContain(`Panel de freevibe: ${rig.origin}/`);
  // D6 / T-SEC-A4: osascript reads the URL from stdin; no argument carries the code.
  expect(launch.spawned).toEqual([{ command: "osascript", args: ["-"] }]);
  expect(launch.url).toMatch(new RegExp(`^${rig.origin.replace(/[.]/g, "\\.")}/\\?l=[A-Za-z0-9_-]{22}#k=[A-Za-z0-9_-]+$`));
  const code = new URL(launch.url ?? "").hash.slice(3);
  expect(launch.printed.join("\n")).not.toContain(code);

  await page.goto(launch.url ?? "");
  await expectSignedIn(page);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: HOME_HEADING })).toBeVisible();
  await page.goto(`${rig.origin}/#/ajustes/sistema`);
  await page.getByRole("button", { name: "Cerrar sesión del panel" }).click();
  await expect(page.getByRole("heading", { level: 1, name: ENTRY_HEADING })).toBeVisible();
  // The same launch URL does not sign in twice.
  await page.goto(launch.url ?? "");
  await expect(page.getByRole("heading", { level: 1, name: ENTRY_HEADING })).toBeVisible();
});

test("`freevibe web --code` prints the entry URL and a code that signs in when pasted", { tag: "@P113" }, async ({ page }) => {
  const launch = await launchWithCli(rig, "code");
  expect(launch.exit).toBe(0);
  expect(launch.spawned).toEqual([]);
  const line = launch.printed.find((text) => text.startsWith("Abre "));
  const match = /^Abre (\S+) y pega este código \(caduca en 2 minutos\): (\S+)$/.exec(line ?? "");
  expect(match, launch.printed.join("\n")).not.toBeNull();
  const [, url = "", code = ""] = match ?? [];
  expect(url).toMatch(new RegExp(`^${rig.origin.replace(/[.]/g, "\\.")}/\\?l=[A-Za-z0-9_-]{22}#/entrar$`));
  await page.goto(url);
  await page.locator("#code-input").fill(code);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expectSignedIn(page);
});

test("`freevibe web --no-open` only prints the canonical URL and mints nothing", { tag: "@P113" }, async () => {
  const mints = (): number => rig.auditLines().filter((line) => line.includes("auth.mint")).length;
  const before = mints();
  const launch = await launchWithCli(rig, "print");
  expect(launch.exit).toBe(0);
  expect(launch.spawned).toEqual([]);
  expect(launch.printed).toEqual([`Panel de freevibe: ${rig.origin}/`, "Si el navegador no se abre, ejecuta `freevibe web --code` y pega el código en la página."]);
  expect(mints()).toBe(before);
});

test("`freevibe web <folder>` signs in without the folder in any URL the browser sees", { tag: "@P113" }, async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "fv-e2e-proyecto-"));
  try {
    const urls: string[] = [];
    page.on("request", (request) => urls.push(request.url()));
    const launch = await launchWithCli(rig, "open", folder);
    expect(launch.exit).toBe(0);
    await page.goto(launch.url ?? "");
    await expectSignedIn(page);
    expect(urls.length).toBeGreaterThan(3);
    expect(urls.filter((url) => url.includes("fv-e2e-proyecto") || url.includes(encodeURIComponent(folder)))).toEqual([]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the panel flow `start --open` runs (openWebPanel on a running daemon) signs in; Sistema shows the address", { tag: "@P91" }, async ({ page }) => {
  // startCommand itself (fresh and already running) is tests/web-start-open.test.ts; Sistema › Estado and
  // "Apagar freevibe" on an admin daemon are the @P91 test in settings-admin.spec.ts.
  const launch = await launchWithCli(rig, "open");
  expect(launch.exit).toBe(0);
  await page.goto(launch.url ?? "");
  await expectSignedIn(page);
  await page.goto(`${rig.origin}/#/ajustes/sistema`);
  await expect(page.getByRole("heading", { level: 2, name: "Sistema" })).toBeVisible();
  await expect(page.locator("#about-origin")).toHaveText(rig.origin);
});

test("`freevibe serve --open` mints in-process and opens a launch URL that signs in", { tag: "@P92" }, async ({ page }) => {
  const launch = await launchFromDaemon(rig);
  expect(launch.exit).toBe(0);
  expect(launch.spawned).toEqual([{ command: "osascript", args: ["-"] }]);
  await page.goto(launch.url ?? "");
  await expectSignedIn(page);
});
