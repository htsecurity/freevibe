/**
 * Polish review 1, F2 (web spec §5.4, §5.7): a route change never takes focus away from this tab's own hub
 * card. A first-run `freevibe web <folder>` (never onboarded, no key) is sent to #/bienvenida after its trust
 * card mounted; the card keeps focus there and 1 answers it. A later route change leaves the card focused
 * too. Real hub, temp HOME, scripted upstream; no network, no paid call.
 */
import { expect, test, type Page, type Request } from "@playwright/test";
import type { Runtime } from "../../src/lib/runtime.js";
import type { KeyStore } from "../../src/web/admin.js";
import { mint } from "../helpers/app-plane.js";
import { testCatalog, testConfig } from "../helpers/fixtures.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const noKeys: KeyStore = {
  save: async () => undefined, remove: async () => ({ removed: [], fromEnv: [] }), saveCustom: async () => undefined, removeCustom: async () => undefined,
  storedNames: () => Promise.resolve(new Set<string>()),
};

function answersOf(page: Page): Request[] {
  const answers: Request[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/answer")) answers.push(request);
  });
  return answers;
}

/** How long the page may take to act on the onboarding answer after the project shows (a redirect is a few ms). */
const ONBOARDING_SETTLE_MS = 1_000;
/** How late the onboarding answer comes in the R2-02 test: after the launched project shows. */
const ONBOARDING_DELAY_MS = 1_500;

const valuesOf = (answers: readonly Request[]): string[] => answers.map((request) => (request.postDataJSON() as { value: string }).value);

test("first run with no key: a folder launch lands on Bienvenida with its own card focused, and 1 answers it (F2)", { tag: "@P11" }, async ({ page }) => {
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), config: testConfig(), keys: {} });
  const made: ApiRig = await apiRig({
    gateway: { dashboardHtml: undefined },
    plane: { admin: { runtime, keyStore: noKeys, shells: () => Promise.resolve([]), ollama: () => Promise.resolve({ running: false, error: "off" }) } },
  });
  closers.push(made.close);
  const folder = await made.folder("proyectos/primera");
  const answers = answersOf(page);
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane, { folder })}`);
  await expect(page).toHaveURL(/#\/bienvenida$/);
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toHaveAttribute("data-armed", "true");
  await expect(gate).toBeFocused();
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);
});

test("a route change after the own card mounted leaves it focused, and 1 still answers it (F2)", { tag: "@P11" }, async ({ page }) => {
  const made = await apiRig({ gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  const folder = await made.folder("proyectos/segunda");
  const answers = answersOf(page);
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane, { folder })}`);
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toBeFocused();
  await expect(gate).toHaveAttribute("data-armed", "true");
  await page.evaluate(() => { window.location.hash = "#/ajustes/general"; });
  await expect(page).toHaveURL(/#\/ajustes\/general$/);
  await expect(gate).toBeFocused();
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  expect(valuesOf(answers)).toEqual(["trust"]);
});

test("first run with no key: a launch of a trusted folder (no card) ends on its project, not sent to Bienvenida after it opened (R2-02)", { tag: "@P11" }, async ({ page }) => {
  const runtime = (): Promise<Runtime> => Promise.resolve({ catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), config: testConfig(), keys: {} });
  const made: ApiRig = await apiRig({
    gateway: { dashboardHtml: undefined },
    plane: { admin: { runtime, keyStore: noKeys, shells: () => Promise.resolve([]), ollama: () => Promise.resolve({ running: false, error: "off" }) } },
  });
  closers.push(made.close);
  const folder = await made.folder("proyectos/confiada", { "README.md": "# confiada\n" });
  await made.trust(folder);
  // Every route the tab passes through, from the first script on.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { routes: string[] }).routes = seen;
    window.addEventListener("hashchange", () => seen.push(window.location.hash));
  });
  // The onboarding check answers after the launch landed (the race R2-02 saw under load, made certain here).
  await page.route("**/app/api/onboarding", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ONBOARDING_DELAY_MS));
    await route.continue();
  });
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane, { folder })}`);
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  await expect(page.locator("#proj-h1")).toHaveText("confiada");
  // Give the late answer time to (wrongly) redirect; the project must be the last route.
  await page.waitForTimeout(ONBOARDING_DELAY_MS + ONBOARDING_SETTLE_MS);
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  await expect(page.locator("#proj-h1")).toHaveText("confiada");
  const routes = await page.evaluate(() => (window as unknown as { routes: string[] }).routes);
  expect(routes.at(-1)).toMatch(/^#\/p\/[0-9a-f]{16}$/u);
});
