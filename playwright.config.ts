/**
 * Browser tests for the web client (web spec §11 S4 onwards: `pnpm e2e`). Each spec file boots its own
 * gateway with the app plane and a scripted upstream (tests/e2e/harness.ts, port 0 and a temp home);
 * files run one at a time. Browsers come from the local Playwright cache; nothing is downloaded.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { defineConfig, devices, type Project } from "@playwright/test";

/** WebKit and Firefox cover core flows plus live reviews and patch comparisons. Chromium runs the whole suite. */
const CROSS_BROWSER = /(auth|launch|security|chat|guardian(?:-team)?|proposals|creator|direct|star-invite)\.spec\.ts$/;

function cacheDir(): string {
  return process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), "Library", "Caches", "ms-playwright");
}

/** Playwright's own default browser cache for this platform, read from the real home (before the run's home replaces it). */
function defaultBrowserCache(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "ms-playwright");
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ms-playwright");
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "ms-playwright");
}

/**
 * The run's own home, as vitest.config.ts has: each rig sets a temp HOME/FREEVIBE_HOME and restores these
 * on close, so whatever the app still writes after that lands here (and fails tests/e2e/home-guard.ts),
 * never in the developer's ~/.freevibe. Set once in the runner; its workers inherit it. The browser cache
 * stays where Playwright would look for it with the real home.
 */
if (process.env.FV_E2E_HOME === undefined) {
  const browsers = defaultBrowserCache();
  if (process.env.PLAYWRIGHT_BROWSERS_PATH === undefined && existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
  const home = mkdtempSync(join(tmpdir(), "freevibe-e2e-home-"));
  process.env.FV_E2E_HOME = home;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  // Empty counts as unset (paths.ts): an outer FREEVIBE_HOME must not become the folder a rig falls back to.
  process.env.FREEVIBE_HOME = "";
}

/**
 * WebKit from the local Playwright cache when one is there (the newest build), since this Playwright's own
 * WebKit revision may not be cached and nothing may be downloaded. No cached WebKit: no WebKit project.
 */
function cachedWebkit(): Project[] {
  const cache = cacheDir();
  if (!existsSync(cache)) return [];
  const builds = readdirSync(cache)
    .filter((name) => /^webkit-\d+$/.test(name) && existsSync(join(cache, name, "pw_run.sh")))
    .sort((a, b) => Number(b.slice(7)) - Number(a.slice(7)));
  const newest = builds[0];
  if (newest === undefined) return [];
  return [{ name: "webkit", testMatch: CROSS_BROWSER, use: { ...devices["Desktop Safari"], locale: "es-ES", launchOptions: { executablePath: join(cache, newest, "pw_run.sh") } } }];
}

/**
 * Firefox only when this Playwright's own Firefox build is cached: Juggler is tied to the Playwright
 * version, and an older cached build (firefox-1555 here) does not start at all ("Could not find profile
 * folder", even outside Playwright). Nothing is downloaded.
 */
function expectedFirefoxRevision(): string | undefined {
  const require = createRequire(import.meta.url);
  const testDir = dirname(require.resolve("@playwright/test/package.json"));
  const core = dirname(require.resolve("playwright-core/package.json", { paths: [testDir] }));
  const listed = JSON.parse(readFileSync(join(core, "browsers.json"), "utf8")) as { browsers?: { name?: string; revision?: string }[] };
  return listed.browsers?.find((browser) => browser.name === "firefox")?.revision;
}

function cachedFirefox(): Project[] {
  const revision = expectedFirefoxRevision();
  if (revision === undefined) return [];
  const app = join(cacheDir(), `firefox-${revision}`, "firefox", "Nightly.app", "Contents", "MacOS", "firefox");
  const linux = join(cacheDir(), `firefox-${revision}`, "firefox", "firefox");
  if (!existsSync(app) && !existsSync(linux)) return [];
  return [{ name: "firefox", testMatch: CROSS_BROWSER, use: { ...devices["Desktop Firefox"], locale: "es-ES" } }];
}

export default defineConfig({
  globalTeardown: "./tests/e2e/home-guard.ts",
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [["list"]],
  outputDir: process.env.FV_E2E_OUT ?? join(tmpdir(), "freevibe-e2e"),
  use: { trace: "off", screenshot: "off", video: "off" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], locale: "es-ES" } }, ...cachedWebkit(), ...cachedFirefox()],
});
