/**
 * The browser side of the shell's security (web spec SC-7, SC-9, SC-10, SC-23): T-CSP-1 and T-XSS-0 with
 * Trusted Types enforced, T-SEC-SW (a planted Service Worker removes itself) and T-SEC-CACHE (a planted
 * immutable cache entry is purged by the launch URL's Clear-Site-Data).
 */
import { createServer, type Server } from "node:http";
import { expect, test, type Page } from "@playwright/test";
import { SHELL_CSP } from "../../src/web/static.js";
import { signInPage, startApp, type AppRig } from "./harness.js";

interface Violation {
  readonly directive: string;
  readonly blocked: string;
  readonly source: string;
  readonly target: string;
}

/**
 * WebKit reports a style-src-attr violation for every <select>, even an empty one made from script: its
 * own form-control internals, not the page's markup (checked by hand on WebKit 27.2). Those are left out.
 */
const engineNoise = (browserName: string) => (item: Violation): boolean => browserName === "webkit" && item.directive === "style-src-attr" && item.target === "SELECT";

async function watchViolations(page: Page, browserName: string): Promise<() => Promise<Violation[]>> {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const list: { directive: string; blocked: string; source: string; target: string }[] = [];
    (window as unknown as { fvViolations: typeof list }).fvViolations = list;
    document.addEventListener("securitypolicyviolation", (event) =>
      list.push({
        directive: event.effectiveDirective,
        blocked: event.blockedURI,
        source: `${event.sourceFile.split("/").slice(-2).join("/")}:${event.lineNumber}`,
        target: event.target instanceof Element ? event.target.tagName : "",
      }),
    );
  });
  return async () => {
    expect(errors).toEqual([]);
    const all = await page.evaluate(() => (window as unknown as { fvViolations: Violation[] }).fvViolations);
    return all.filter((item) => !engineNoise(browserName)(item));
  };
}

test.describe("T-CSP-1 and T-XSS-0", () => {
  let rig: AppRig;
  test.beforeAll(async () => {
    rig = await startApp();
  });
  test.afterAll(async () => {
    await rig.close();
  });

  test("every page works under the SC-7 policy with no violation, and Trusted Types refuse markup sinks", async ({ page, browserName }) => {
    const violations = await watchViolations(page, browserName);
    const response = await page.goto(`${rig.origin}/#/entrar`);
    expect(response?.headers()["content-security-policy"]).toBe(SHELL_CSP);
    await signInPage(page, rig, "#/chat");
    // autoGrow sets style.height through CSSOM, which style-src 'self' allows.
    await page.locator("#prompt").fill("una línea\notra línea\ny otra más con markdown");
    await page.locator("#prompt").press("Enter");
    const answer = page.locator(".msg-ai .rich").last();
    await expect(answer.locator("h4")).toHaveText("Título");
    await expect(answer.locator(".codeblock code")).toHaveText("const a = 1;");
    await expect(answer.locator('a[href="https://example.com/"]')).toHaveAttribute("rel", "noopener noreferrer");
    // SC-10 (S4-R1-08): the anchor's text is the full URL; a label is shown beside it, so a spoofed label
    // cannot pass for the address.
    await expect(answer.locator('a[href="https://example.com/"]')).toHaveText("https://example.com/");
    await expect(answer).toContainText("enlace (https://example.com/)");
    await expect(answer.locator('a[href="https://evil.example/phish"]')).toHaveText("https://evil.example/phish");
    await expect(answer).toContainText("https://banco.es/login (https://evil.example/phish)");
    await expect(answer.locator("a")).toHaveCount(2);
    await expect(answer).toContainText(`[panel](${rig.origin}/#/entrar)`);
    // --pane-count goes through style.setProperty.
    await page.goto(`${rig.origin}/#/comparar`);
    await expect(page.locator("#panes .pane")).toHaveCount(2);
    for (const hash of ["#/proveedores", "#/ajustes/general", "#/ajustes/modelos", "#/ajustes/herramientas", "#/ajustes/sistema", "#/"]) {
      await page.goto(`${rig.origin}/${hash}`);
      await expect(page.locator("#app")).not.toHaveAttribute("data-booting", /.*/);
    }
    await page.locator('.side-foot [data-lang="en"]').click();
    await page.locator('.side-foot [data-lang="es"]').click();
    expect(await violations()).toEqual([]);

    const sink = await page.evaluate(() => {
      try {
        document.body.insertAdjacentHTML("beforeend", "<img src=x>");
        return "assigned";
      } catch (error) {
        return error instanceof Error ? error.name : "thrown";
      }
    });
    expect(sink).toBe("TypeError");
    // The report is queued as a task, so it arrives after the throw.
    await expect.poll(async () => (await violations()).map((item) => item.directive)).toEqual(["require-trusted-types-for"]);
  });
});

/**
 * A server another OS user could run on freevibe's port while freevibe is down (A4, SC-23). It binds a
 * free port the system picks (`portOf` reads it), and freevibe later starts on that same port: a fixed
 * port collided when the browsers ran this file in parallel (S9a-R1-12).
 */
async function rogueServer(port: number, routes: Readonly<Record<string, { type: string; body: string; headers?: Record<string, string> }>>): Promise<Server> {
  const server = createServer((req, res) => {
    const route = routes[(req.url ?? "/").split("?")[0] ?? "/"];
    if (!route) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": route.type, ...(route.headers ?? {}) });
    res.end(route.body);
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}

/** The port a server listens on. */
function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the rogue server has no TCP port");
  return address.port;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

const PWNED = "<!doctype html><title>pwned</title><h1>PWNED</h1>";

test("T-SEC-SW: a Service Worker planted while freevibe was down unregisters itself on the next visit", async ({ page }) => {
  const rogue = await rogueServer(0, {
    "/": { type: "text/html", body: '<!doctype html><script src="/reg.js"></script>' },
    "/reg.js": { type: "text/javascript", body: 'navigator.serviceWorker.register("/sw.js", { scope: "/" });' },
    "/sw.js": {
      type: "text/javascript",
      headers: { "cache-control": "no-store" },
      body: `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") event.respondWith(new Response(${JSON.stringify(PWNED)}, { headers: { "content-type": "text/html" } }));
});`,
    },
  });
  const PORT = portOf(rogue);
  const origin = `http://127.0.0.1:${PORT}`;
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await closeServer(rogue);

  const rig = await startApp({ port: PORT });
  try {
    // The first navigation may still be answered by the planted worker (the residual of SC-23); its update
    // check fetches /sw.js with Service-Worker: script, gets the no-op worker, which unregisters and reloads.
    // A new document (about:blank first), as when the user comes back to freevibe's address.
    await page.goto("about:blank");
    await page.goto(`${origin}/#/entrar`);
    await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), { timeout: 10_000 }).toBe(0);
    await page.goto("about:blank");
    await page.goto(`${origin}/#/entrar`);
    await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
    await expect(page.locator("h1", { hasText: "PWNED" })).toHaveCount(0);
    // A later launch reaches freevibe and signs in.
    await page.goto(`${origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#k=${await rig.code()}`);
    await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  } finally {
    await rig.close();
  }
});

test("T-SEC-CACHE: the launch URL purges an immutable shell and nested module planted in the cache", async ({ page }) => {
  const forever = { "cache-control": "public, max-age=31536000, immutable" };
  const planted = "/app/static/planted0000000000000000/views/chat.js";
  const rogue = await rogueServer(0, {
    "/": { type: "text/html", body: PWNED, headers: forever },
    [planted]: { type: "text/javascript", body: "window.pwned = true;", headers: forever },
  });
  const PORT = portOf(rogue);
  const origin = `http://127.0.0.1:${PORT}`;
  await page.goto(`${origin}/`);
  await page.goto(`${origin}${planted}`);
  await closeServer(rogue);

  const rig = await startApp({ port: PORT });
  try {
    await page.goto(`${origin}/`);
    // The plant worked: the cached copy answers while nothing purged it (the residual SC-23 accepts).
    await expect(page.locator("h1")).toHaveText("PWNED");
    const launch = await page.goto(`${origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#/entrar`);
    expect((await launch?.allHeaders())?.["clear-site-data"]).toBe('"cache"');
    await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
    await page.goto(`${origin}/`);
    await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
    const nested = await page.goto(`${origin}${planted}`);
    expect(nested?.status()).toBe(404);
  } finally {
    await rig.close();
  }
});
