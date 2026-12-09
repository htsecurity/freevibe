/** Chat rápido and Comparar (P102, P103, P107) against the scripted upstream, through the real gateway. */
import { expect, test } from "@playwright/test";
import { replyJson } from "../helpers/fixtures.js";
import { ADJACENT_EMPHASIS, NESTED_LIST_DEPTH, NESTED_QUOTE_DEPTH, signInPage, startApp, type AppRig } from "./harness.js";

let rig: AppRig;

test.beforeAll(async () => {
  rig = await startApp();
});
test.afterAll(async () => {
  await rig.close();
});

test("Chat rápido streams an answer, saves the chat in this browser and reopens it after a reload", { tag: ["@P102", "@P107"] }, async ({ page }) => {
  await signInPage(page, rig, "#/chat");
  await expect(page.getByRole("heading", { level: 1, name: "¿Qué programamos hoy?" })).toBeVisible();
  await expect(page.locator("#model-btn-text")).toHaveText("freevibe/coder");
  await page.locator("#prompt").fill("hola mundo");
  await page.locator("#prompt").press("Enter");
  const answer = page.locator(".msg-ai .rich").last();
  await expect(answer).toHaveText("Respuesta de alpha-coder a: hola mundo");
  await expect(page.locator(".msg-ai .by").last()).toHaveText(/ALPHA/);
  await expect(page.locator("#recents .recent-open")).toHaveText(["hola mundo"]);
  await expect(page.locator("#prompt")).toHaveValue("");
  await expect(page.locator("#send")).toHaveAttribute("data-state", "send");

  await page.reload();
  await page.locator("#recents .recent-open").first().click();
  await expect(page.locator(".msg-user .bubble")).toContainText("hola mundo");
  await expect(page.locator(".msg-ai .rich")).toHaveText("Respuesta de alpha-coder a: hola mundo");
  // The follow-up carries the earlier turn as history.
  await page.locator("#prompt").fill("y otra");
  await page.locator("#send").click();
  await expect(page.locator(".msg-ai .rich").last()).toHaveText("Respuesta de alpha-coder a: y otra");
  const sent = rig.upstream.requests.at(-1)?.body.messages as { role: string; content: string }[];
  expect(sent.map((message) => message.content)).toEqual(["hola mundo", "Respuesta de alpha-coder a: hola mundo", "y otra"]);
});

test("deeply nested quotes render capped, and the saved chat opens again (S4-R2-01)", async ({ page }) => {
  // Before the cap, 25 levels hung WebKit's layout, also each time the saved chat was opened.
  test.setTimeout(20_000);
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill("cita anidada");
  await page.locator("#prompt").press("Enter");
  const answer = page.locator(".msg-ai .rich").last();
  await expect(answer).toContainText("segunda línea", { timeout: 8_000 });
  await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
  const depth = (): Promise<number> => answer.evaluate((node) => {
    let deepest = 0;
    for (const quote of node.querySelectorAll("blockquote")) {
      let level = 0;
      for (let at: Element | null = quote; at && at !== node; at = at.parentElement) if (at.tagName === "BLOCKQUOTE") level += 1;
      deepest = Math.max(deepest, level);
    }
    return deepest;
  });
  expect(NESTED_QUOTE_DEPTH).toBeGreaterThan(8);
  expect(await depth()).toBe(8);
  await expect(answer.locator("p").last()).toContainText(">".repeat(NESTED_QUOTE_DEPTH - 8));

  await page.reload();
  await page.locator("#recents .recent-open", { hasText: "cita anidada" }).first().click();
  await expect(answer).toContainText("fondo de la cita", { timeout: 8_000 });
  expect(await depth()).toBe(8);
});

test("a deeply nested list renders capped without crashing the tab, and the saved chat opens again (S4-R3-02)", async ({ page }) => {
  test.setTimeout(30_000);
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill("lista profunda");
  await page.locator("#prompt").press("Enter");
  const answer = page.locator(".msg-ai .rich").last();
  await expect(page.locator("#send")).toHaveAttribute("data-state", "send", { timeout: 15_000 });
  await expect(answer.locator("li")).toHaveCount(NESTED_LIST_DEPTH, { timeout: 15_000 });
  const depth = (): Promise<number> => answer.evaluate((node) => {
    let deepest = 0;
    for (const item of node.querySelectorAll("li")) {
      let level = 0;
      for (let at: Element | null = item; at && at !== node; at = at.parentElement) if (at.tagName === "UL") level += 1;
      deepest = Math.max(deepest, level);
    }
    return deepest;
  });
  expect(await depth()).toBe(8);

  // The saved chat keeps a reply's first 100 KiB (chat-store MAX_CONTENT_CHARS), about 440 levels here,
  // still past the depth that crashed the tab before the cap (the RED run: "Target crashed").
  await page.reload();
  await page.locator("#recents .recent-open", { hasText: "lista profunda" }).first().click();
  await expect(answer).toContainText("nivel 400", { timeout: 15_000 });
  expect(await answer.locator("li").count()).toBeGreaterThan(400);
  expect(await depth()).toBe(8);
});

test("thousands of adjacent emphasis elements lay out in bounded time, also in WebKit (S4-R3-05)", async ({ page }) => {
  test.setTimeout(30_000);
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill("énfasis pegado");
  await page.locator("#prompt").press("Enter");
  const answer = page.locator(".msg-ai .rich").last();
  await expect(answer.locator("em")).toHaveCount(ADJACENT_EMPHASIS - 1, { timeout: 20_000 });
  // A fresh layout of the same answer: before the fix WebKit took about 2 s here (Chromium a few ms).
  const layoutMs = await answer.evaluate((node) => {
    const copy = node.cloneNode(true) as HTMLElement;
    node.parentElement?.append(copy);
    const started = performance.now();
    void copy.offsetHeight;
    const spent = performance.now() - started;
    copy.remove();
    return spent;
  });
  expect(layoutMs).toBeLessThan(400);
});

test("Stop ends a running answer, keeps what arrived and marks it as cut", async ({ page }) => {
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill("respuesta lento");
  await page.locator("#prompt").press("Enter");
  const send = page.locator("#send");
  await expect(send).toHaveAttribute("data-state", "stop");
  await expect(page.locator(".msg-ai .rich").last()).toContainText("1");
  await page.keyboard.press("Escape");
  await expect(send).toHaveAttribute("data-state", "send");
  await expect(page.locator(".msg-ai .stopped").last()).toBeVisible();
});

test("Nuevo chat empties the conversation; deleting a recent removes it", async ({ page }) => {
  await signInPage(page, rig, "#/chat");
  await page.locator("#prompt").fill("para borrar");
  await page.locator("#prompt").press("Enter");
  await expect(page.locator(".msg-ai .rich").last()).toHaveText("Respuesta de alpha-coder a: para borrar");
  await page.locator("#new-chat").click();
  await expect(page.locator("#page-chat")).toHaveAttribute("data-empty", "true");
  const row = page.locator("#recents .recent", { hasText: "para borrar" });
  await row.hover();
  await row.locator(".recent-del").click();
  await expect(page.locator("#recents .recent", { hasText: "para borrar" })).toHaveCount(0);
});

test("Comparar sends one prompt to two models side by side, and keeps the prompt when only one is picked", { tag: "@P103" }, async ({ page }) => {
  await signInPage(page, rig, "#/comparar");
  await expect(page.locator("#dock-compare #composer")).toBeVisible();
  await page.locator("#cmp-0").selectOption("freevibe/coder");
  await page.locator("#cmp-1").selectOption("freevibe/coder");
  await page.locator("#prompt").fill("compara esto");
  await page.locator("#send").click();
  await expect(page.locator("#panes .err")).toContainText("Elige al menos dos modelos distintos");
  await expect(page.locator("#prompt")).toHaveValue("compara esto");

  const direct = await page.locator("#cmp-1 option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value).filter((value) => value.includes("/") && !value.startsWith("freevibe/")));
  await page.locator("#cmp-1").selectOption(direct[0] ?? "");
  await expect(page.locator("#panes")).toHaveCSS("--pane-count", "2");
  await page.locator("#send").click();
  const panes = page.locator("#panes .pane");
  await expect(panes).toHaveCount(2);
  await expect(panes.nth(0).locator(".rich")).toHaveText("Respuesta de alpha-coder a: compara esto");
  await expect(panes.nth(1).locator(".rich")).toContainText("compara esto");
  await expect(panes.nth(0).locator(".meta")).toContainText("ALPHA");
  await expect(page.locator("#send")).toHaveAttribute("data-state", "send");
});

test("an error keeps the server's English detail behind a «Detalles» disclosure (S4-R1-10)", { tag: "@P102" }, async ({ page }) => {
  const failing = await startApp();
  try {
    failing.upstream.setHandler((_req, res) => replyJson(res, 500, { error: { message: "upstream exploded" } }));
    await signInPage(page, failing, "#/chat");
    await page.locator("#prompt").fill("falla");
    await page.locator("#prompt").press("Enter");
    const error = page.locator(".msg-ai .err").last();
    await expect(error).toHaveAttribute("role", "alert");
    await expect(error.locator("> p").first()).toContainText("Ningún proveedor gratis pudo responder");
    const details = error.locator("details.err-more");
    await expect(details.locator("summary")).toHaveText("Detalles");
    await expect(details).not.toHaveAttribute("open", /.*/);
    await expect(details.locator("p.detail")).toBeHidden();
    await details.locator("summary").click();
    await expect(details.locator("p.detail")).toBeVisible();
    await expect(details.locator("p.detail")).toContainText("No provider could answer freevibe/coder");
  } finally {
    await failing.close();
  }
});
