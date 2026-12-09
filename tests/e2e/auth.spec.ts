/** T-AUTH-1 and the re-entry screen (SC-1, §5.5, F6): launch URL sign-in, reload, logout, the code field. */
import { expect, test } from "@playwright/test";
import { signInPage, startApp, type AppRig } from "./harness.js";

let rig: AppRig;

test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

test("without a session the canonical origin shows the re-entry screen with the code field", async ({ page }) => {
  await page.goto(`${rig.origin}/#/chat`);
  await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
  await expect(page.locator("#code-input")).toBeVisible();
  await expect(page.locator("#entry-other")).toBeHidden();
  // The hash stays, so signing in lands where the user was going.
  expect(new URL(page.url()).hash).toBe("#/chat");
});

test("T-AUTH-1: the launch URL signs in, the code leaves the address bar, reload keeps the session, logout ends it", { tag: "@P113" }, async ({ page }) => {
  const code = await rig.code();
  await page.goto(`${rig.origin}/#k=${code}`);
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  expect(page.url()).toBe(`${rig.origin}/#/`);
  const stored = await page.evaluate(() => window.localStorage.getItem("freevibe.app"));
  expect(stored).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(stored).not.toBe(code);

  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  await page.goto(`${rig.origin}/#/ajustes/sistema`);
  await expect(page.getByRole("heading", { level: 2, name: "Sistema" })).toBeVisible();
  // From the keyboard: focus must land on the screen that is shown, not fall to <body> (S4-R2-07).
  await page.getByRole("button", { name: "Cerrar sesión del panel" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
  await expect(page.locator("#entry-why")).toHaveText("Has cerrado la sesión del panel.");
  await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeFocused();
  expect(await page.evaluate(() => window.localStorage.getItem("freevibe.app"))).toBeNull();
});

test("a launch code that arrives in an open page signs in too, and leaves the address bar first", async ({ page }) => {
  await page.goto(`${rig.origin}/#/entrar`);
  await expect(page.locator("#code-input")).toBeVisible();
  const code = await rig.code();
  await page.evaluate((value) => {
    window.location.hash = `#k=${value}`;
  }, code);
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  expect(page.url()).toBe(`${rig.origin}/#/`);
});

test("a used launch code does not sign in again", async ({ page }) => {
  const code = await rig.code();
  await page.goto(`${rig.origin}/#k=${code}`);
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  await page.evaluate(() => window.localStorage.removeItem("freevibe.app"));
  await page.goto(`${rig.origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#k=${code}`);
  await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
  expect(page.url()).toBe(`${rig.origin}/#/entrar`);
});

test("the --code field signs in; a wrong code says so", async ({ page }) => {
  await page.goto(`${rig.origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#/entrar`);
  expect(page.url()).toBe(`${rig.origin}/#/entrar`);
  await page.locator("#code-input").fill("not-a-code");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.locator("#code-error")).toContainText("Ese código no vale");
  await page.locator("#code-input").fill(await rig.code());
  await page.locator("#code-input").press("Enter");
  const home = page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" });
  await expect(home).toBeVisible();
  await expect(home).toBeFocused();
  // Only #/entrar itself becomes #/.
  expect(page.url()).toBe(`${rig.origin}/#/`);
});

test("S4-R3-01: the --code field from #/ after a restart shows home and moves focus to its heading", async ({ page }) => {
  await page.goto(`${rig.origin}/#/entrar`);
  await page.evaluate(() => window.localStorage.setItem("freevibe.app", "x".repeat(43)));
  // The URL every launch-URL sign-in leaves, so the one a user bookmarks and comes back to.
  await page.goto(`${rig.origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#/`);
  await expect(page.locator("#entry-why")).toHaveText("freevibe se ha reiniciado. Vuelve a abrir el panel con freevibe web.");
  await page.locator("#code-input").fill(await rig.code());
  await page.locator("#code-input").press("Enter");
  const home = page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" });
  await expect(home).toBeVisible();
  await expect(home).toBeFocused();
  expect(page.url()).toBe(`${rig.origin}/#/`);
});

test("S4-R3-01: the --code field lands on the page the user was going to, with focus on its heading", async ({ page }) => {
  await page.goto(`${rig.origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#/proveedores`);
  await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
  await page.locator("#code-input").fill(await rig.code());
  await page.getByRole("button", { name: "Entrar" }).click();
  const providers = page.getByRole("heading", { level: 1, name: "Proveedores gratis" });
  await expect(providers).toBeVisible();
  await expect(providers).toBeFocused();
  expect(page.url()).toBe(`${rig.origin}/#/proveedores`);
});

test("a stored token the server no longer knows shows the restarted message", async ({ page }) => {
  await page.goto(`${rig.origin}/#/entrar`);
  await page.evaluate(() => window.localStorage.setItem("freevibe.app", "x".repeat(43)));
  // A new document, as after freevibe restarted and the user reopened a bookmark.
  await page.goto(`${rig.origin}/?l=AAAAAAAAAAAAAAAAAAAAAA#/proveedores`);
  await expect(page.locator("#entry-why")).toHaveText("freevibe se ha reiniciado. Vuelve a abrir el panel con freevibe web.");
  expect(await page.evaluate(() => window.localStorage.getItem("freevibe.app"))).toBeNull();
});

test("T-SEC-ORIGIN: another loopback origin never shows the code field and moves to the canonical one", async ({ page }) => {
  await page.goto(`http://localhost:${rig.port}/#/proveedores`);
  await page.waitForURL(`${rig.origin}/#/proveedores`);
  await expect(page.getByRole("heading", { level: 1, name: "Abre el panel desde la terminal" })).toBeVisible();
});

test("D29: another loopback origin with saved chats stays on Chat rápido, read-only, with a link to the canonical one", async ({ page }) => {
  await page.goto(`http://localhost:${rig.port}/#/entrar`);
  await page.waitForURL(`${rig.origin}/**`);
  const other = `http://localhost:${rig.port}`;
  // Plant history on the other origin, as the old dashboard left it there.
  await page.goto(`${other}/sw-free-path-404`);
  await page.evaluate(() => window.localStorage.setItem("freevibe.chats", JSON.stringify([{ id: "c1", title: "Hola", model: "freevibe/coder", updatedAt: 1, messages: [{ role: "user", content: "Hola" }, { role: "assistant", content: "Buenas" }] }])));
  await page.goto(`${other}/#/proveedores`);
  await expect(page).toHaveURL(`${other}/#/chat`);
  await expect(page.locator("#origin-banner")).toContainText(`Para seguir chateando, abre ${rig.origin}`);
  await expect(page.locator("#origin-banner a")).toHaveAttribute("href", `${rig.origin}/#/entrar`);
  await expect(page.locator("#prompt")).toBeDisabled();
  await page.locator("#recents .recent-open").first().click();
  await expect(page.locator(".msg-ai")).toContainText("Buenas");
  await expect(page.locator("#code-input")).toBeHidden();
});

test("T-SEC-WEBKIT (D4): the browser keeps the fv_app cookie on http://127.0.0.1 and sends it; without it the header alone gets 401", async ({ page, browserName }) => {
  await page.goto(`${rig.origin}/#k=${await rig.code()}`);
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  const cookies = (await page.context().cookies(`${rig.origin}/app/`)).filter((cookie) => cookie.name === "fv_app");
  expect(cookies, browserName).toHaveLength(1);
  expect(cookies[0]).toMatchObject({ httpOnly: true, sameSite: "Strict", path: "/app/", secure: false });
  const meta = (): Promise<number> =>
    page.evaluate(async () => (await fetch("/app/api/meta", { headers: { "x-fv-app": window.localStorage.getItem("freevibe.app") ?? "" } })).status);
  expect(await meta()).toBe(200);
  await page.context().clearCookies();
  expect(await meta()).toBe(401);
});

test("S4-R1-01: a second launch in the same browser keeps the older tab signed in, and the new tab survives a reload", async ({ context }) => {
  const tabA = await context.newPage();
  await tabA.goto(`${rig.origin}/#k=${await rig.code()}`);
  await expect(tabA.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  const tokenA = await tabA.evaluate(() => window.localStorage.getItem("freevibe.app"));
  // `freevibe web` again (or `start --open`): a second launch URL in the same browser.
  const tabB = await context.newPage();
  await tabB.goto(`${rig.origin}/#k=${await rig.code()}`);
  await expect(tabB.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  const tokenB = await tabB.evaluate(() => window.localStorage.getItem("freevibe.app"));
  expect(tokenB).not.toBe(tokenA);
  // The old tab makes a plane call: it adopts the newer session instead of showing the re-entry screen.
  await tabA.goto(`${rig.origin}/#/ajustes/herramientas`);
  await expect(tabA.getByRole("heading", { name: "Conecta tus herramientas" })).toBeVisible();
  await expect(tabA.locator("#entry-why")).toBeHidden();
  expect(await tabA.evaluate(() => window.localStorage.getItem("freevibe.app"))).toBe(tokenB);
  await tabB.reload();
  await expect(tabB.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
});

test("S4-R1-01: a session that ended without a restart says so instead of blaming a restart", async ({ page }) => {
  await page.goto(`${rig.origin}/#k=${await rig.code()}`);
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  // Another client logs this session out (the same cookie and token), then the page makes a plane call.
  const status = await page.evaluate(async () => (await fetch("/app/auth/logout", { method: "POST", headers: { "content-type": "application/json", "x-fv-app": window.localStorage.getItem("freevibe.app") ?? "" }, body: "{}" })).status);
  expect(status).toBe(200);
  await page.goto(`${rig.origin}/#/ajustes/herramientas`);
  await expect(page.locator("#entry-why")).toHaveText("La sesión del panel ha terminado. Vuelve a abrirlo con freevibe web.");
  expect(await page.evaluate(() => window.localStorage.getItem("freevibe.app"))).toBeNull();
});

test("S4-R2-07: a session lost in the background does not pull focus to the composer when the page stays", async ({ page }) => {
  // With the token in the page (D13 opt-in) Chat rápido stays shown without a session, so nothing was hidden.
  const pageRig = await startApp({ config: { dashboardTokenInPage: true } });
  try {
    await signInPage(page, pageRig, "#/chat");
    await expect(page.locator("#prompt")).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const status = await page.evaluate(async () => (await fetch("/app/auth/logout", { method: "POST", headers: { "content-type": "application/json", "x-fv-app": window.localStorage.getItem("freevibe.app") ?? "" }, body: "{}" })).status);
    expect(status).toBe(200);
    // A plane call that does not move focus itself: the language switch saves config.lang and gets a 401.
    await page.evaluate(() => document.querySelector<HTMLElement>('.side-foot [data-lang="en"]')?.click());
    await expect.poll(() => page.evaluate(() => window.localStorage.getItem("freevibe.app"))).toBeNull();
    await expect(page.locator("#prompt")).toBeVisible();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  } finally {
    await pageRig.close();
  }
});

test("PAR-113: a browser restart (the session cookie gone, the token kept) says the session ended, not that freevibe restarted", { tag: "@P113" }, async ({ page }) => {
  await page.goto(`${rig.origin}/#k=${await rig.code()}`);
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué hacemos hoy?" })).toBeVisible();
  // A browser restart drops the session cookie (no Max-Age, SC-3) and keeps localStorage.
  await page.context().clearCookies();
  await page.goto(`${rig.origin}/?l=BBBBBBBBBBBBBBBBBBBBBB#/`);
  await expect(page.locator("#entry-why")).toHaveText("La sesión del panel ha terminado. Vuelve a abrirlo con freevibe web.");
  expect(await page.evaluate(() => window.localStorage.getItem("freevibe.app"))).toBeNull();
});
