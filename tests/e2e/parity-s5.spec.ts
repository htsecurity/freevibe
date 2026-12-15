/**
 * The S5 parity rows in the browser (web spec §4, §11 S5), one test per row the core-loop, refused-folder,
 * typeahead and projects specs do not already cover: Shift+Enter (P01), `@` files (P02), the server queue
 * and the held draft (P06), Stop (P08), the welcome card (P14), the repeating question (P48), the quota card
 * and its add-key action (P49), the answer's origin line (P69), notices (P72), error rows (P78) and
 * "Continuar la última" from Recientes (P83). Real hub, scripted model, temp HOME; no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { mint } from "../helpers/app-plane.js";
import { chatJson, replyJson } from "../helpers/fixtures.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { toolCall, type ChatBody } from "../helpers/web-hub.js";
import { gatedModel, projectRig, type ProjectRig } from "./project-rig.js";

/** Past the 1.5 s typing pause and the 1 s guard of a card that opened while the user was typing. */
const PAST_TYPING_PAUSE_MS = 1_700;
/** One hour: past the 120 s countdown, so the quota card opens instead. */
const RETRY_AFTER_S = 3_600;

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function rigWith(page: Page, calls: Parameters<typeof projectRig>[1] = []): Promise<ProjectRig> {
  const rig = await projectRig(page, calls);
  closers.push(rig.close);
  return rig;
}

const prompt = (page: Page) => page.locator("#proj-prompt");
const card = (page: Page) => page.locator("#proj-cards .pcard");

/** Every user message the model was sent, in order. */
function userTexts(made: ApiRig): string[] {
  return made.agent.requests.flatMap((request) => {
    const messages = (request.body as ChatBody).messages;
    return messages.filter((message) => message.role === "user").map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content)));
  });
}

async function send(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
  await expect(page.locator(".msg-user .bubble").filter({ hasText: text.split("\n")[0] ?? text })).toBeVisible();
}

test("Enter sends and Shift+Enter adds a line", { tag: "@P01" }, async ({ page }) => {
  const rig = await rigWith(page);
  await prompt(page).fill("línea uno");
  await prompt(page).press("Shift+Enter");
  await prompt(page).pressSequentially("línea dos");
  await expect(prompt(page)).toHaveValue("línea uno\nlínea dos");
  await prompt(page).press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  expect(await page.locator(".msg-user .bubble").textContent()).toBe("línea uno\nlínea dos");
  expect(userTexts(rig.api).some((text) => text.includes("línea uno\nlínea dos"))).toBe(true);
});

/** A slow `POST /input` (a loaded machine): the request waits this long before it leaves. */
const SLOW_INPUT_MS = 600;

test("Enter empties the box at once: a double Enter sends once, and text typed after Enter stays alone (S5-R3-05)", { tag: "@P01" }, async ({ page }) => {
  await rigWith(page);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/input")) posts.push((request.postDataJSON() as { text: string }).text);
  });
  await page.route("**/input", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, SLOW_INPUT_MS));
    await route.continue();
  });
  await prompt(page).fill("doble envío");
  await prompt(page).press("Enter");
  // Read at once, not retried: the box is empty before the slow request is answered.
  expect(await prompt(page).inputValue()).toBe("");
  await prompt(page).fill("doble envío");
  await prompt(page).press("Enter");
  await prompt(page).fill("");
  await prompt(page).pressSequentially("segundo");
  await expect(page.locator(".msg-user .bubble").filter({ hasText: "doble envío" })).toHaveCount(1);
  await page.waitForTimeout(SLOW_INPUT_MS);
  expect(posts).toEqual(["doble envío"]);
  await expect(prompt(page)).toHaveValue("segundo");
});

test("a send that fails puts its text back in front of what was typed since (S5-R3-05)", { tag: "@P01" }, async ({ page }) => {
  await rigWith(page);
  await page.route("**/input", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, SLOW_INPUT_MS));
    await route.abort();
  });
  await prompt(page).fill("primero");
  await prompt(page).press("Enter");
  expect(await prompt(page).inputValue()).toBe("");
  await prompt(page).pressSequentially("luego");
  await expect(page.locator("#proj-banner")).toBeVisible();
  await expect(prompt(page)).toHaveValue("primero\nluego");
});

test("@ lists the project's files with protected ones greyed; a picked file is a chip and goes with the message", { tag: "@P02" }, async ({ page }) => {
  const model = gatedModel([]);
  const made = await apiRig({ reply: model.reply, gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  const pid = await made.openTrusted("proyectos/archivos", { "notas.md": "contenido de las notas\n", ".env": "CLAVE=no-se-envia\n", "docs/guia.md": "guía\n" });
  const fileRequests: string[] = [];
  page.on("request", (request) => {
    // The local template builder also loads a static module named create/files.js.
    // Track every project API call to /files, including those with a query string.
    const {pathname} = new URL(request.url());
    if (pathname.startsWith("/app/api/") && pathname.includes("/files")) fileRequests.push(`${request.method()} ${request.url()}`);
  });
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${made.plane.origin}/#/p/${pid}`);

  await prompt(page).pressSequentially("resume @");
  const list = page.locator("#proj-files");
  await expect(list).toBeVisible();
  await expect(list.locator(".file-opt", { hasText: "notas.md" })).toBeVisible();
  await expect(list.locator(".file-opt", { hasText: ".env" })).toHaveAttribute("aria-disabled", "true");
  await prompt(page).pressSequentially("no");
  await expect(list.locator(".file-opt")).toHaveCount(1);
  await prompt(page).press("Enter");
  await expect(prompt(page)).toHaveValue("resume @notas.md ");
  await expect(list).toBeHidden();
  await expect(page.locator("#proj-chips .file-chip-name")).toHaveText(["notas.md"]);
  await prompt(page).press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  expect(userTexts(made).some((text) => text.includes("contenido de las notas"))).toBe(true);
  expect(fileRequests.length).toBeGreaterThan(0);
  for (const line of fileRequests) {
    expect(line.startsWith("POST ")).toBe(true);
    expect(line).not.toContain("notas");
  }
});

test("a queued message lives on the server: a second tab sees it, and Esc brings it back as a draft", { tag: "@P06" }, async ({ page, context }) => {
  const rig = await rigWith(page, [{ name: "list_files", args: {} }]);
  await send(page, "primero");
  await prompt(page).fill("segundo");
  await prompt(page).press("Enter");
  await expect(page.locator("#proj-queue-list .queue-item")).toHaveText(["segundo"]);
  const other = await context.newPage();
  await other.goto(`${rig.origin}/#/p/${rig.pid}`);
  await expect(other.locator("#proj-queue-list .queue-item")).toHaveText(["segundo"]);
  await page.locator("#proj-log").click();
  await page.keyboard.press("Escape");
  await expect(prompt(page)).toHaveValue("segundo");
  await expect(page.locator("#proj-queue")).toBeHidden();
  await expect(other.locator("#proj-queue")).toBeHidden();
  await expect(page.locator("#proj-banner")).toBeVisible();
});

test("while a turn runs and the box is empty, Send is Stop and stops the turn", { tag: "@P08" }, async ({ page }) => {
  await rigWith(page, [{ name: "list_files", args: {} }]);
  await send(page, "trabaja un rato");
  const button = page.locator("#proj-send");
  await expect(button).toHaveAttribute("data-state", "stop");
  await page.waitForTimeout(600);
  await button.click();
  await expect(button).toHaveAttribute("data-state", "send");
  await expect(page.locator("#proj-live")).toHaveText("");
});

test("an empty project shows the welcome card with the terminal's facts and the suggestions", { tag: "@P14" }, async ({ page }) => {
  const model = gatedModel([]);
  const made = await apiRig({ reply: model.reply, gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  const pid = await made.openTrusted("proyectos/bienvenida", { "AGENTS.md": "# Reglas\n" });
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  const welcome = page.locator("#proj-welcome");
  await expect(welcome).toBeVisible();
  await expect(welcome).toContainText("~/proyectos/bienvenida");
  await expect(welcome).toContainText("Preguntar");
  await expect(welcome).toContainText("AGENTS.md");
  await expect(welcome).toContainText("alpha");
  await expect(welcome).toContainText("Tu ordenador");
  const suggestions = page.locator("#proj-sugs [data-sug]");
  await expect(suggestions).toHaveCount(4);
  expect(await suggestions.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-sug")))).toEqual([
    "sugExplainDraft", "sugBugsDraft", "sugNewAppDraft", "sugAgentsDraft",
  ]);
  const input = page.locator("#proj-prompt");
  await input.fill("Mantén mi borrador");
  await page.locator('[data-sug="sugExplainDraft"]').click();
  await expect(input).toHaveValue(/^Mantén mi borrador\n.*sin modificar/u);
  await expect(input).toBeFocused();
  await expect(page.locator("#proj-welcome details")).not.toHaveAttribute("open");
  await page.locator("#proj-welcome summary").click();
  await expect(page.locator("#proj-welcome details")).toHaveAttribute("open");
});

test("the same call over and over opens the repeating question; an arrow arms it on Parar and Enter answers", { tag: ["@P48", "@P108"] }, async ({ page }) => {
  const rig = await rigWith(page);
  rig.api.setReply((body) => toolCall(`same${body.messages.length}`, { name: "list_files", args: {} }));
  await prompt(page).fill("lista los archivos");
  await prompt(page).press("Enter");
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("list_files");
  await expect(card(page).locator(".pcard-opt")).toHaveCount(3);
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  await prompt(page).press("ArrowDown");
  await expect(card(page)).toHaveAttribute("data-armed", "true");
  await expect(card(page).locator(".pcard-opt[aria-current='true']")).toHaveAttribute("data-value", "stop");
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator(".turn-summary")).toBeVisible();
});

test("a provider at its limit opens the quota card; waiting shows a notice and «Añadir otra clave» opens Proveedores", { tag: ["@P49", "@P72"] }, async ({ page }) => {
  const rig = await rigWith(page);
  rig.api.agent.setHandler((_request, res) => replyJson(res, 429, { error: { message: "rate limited" } }, { "retry-after": String(RETRY_AFTER_S) }));
  await send(page, "hola");
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("Se acabó la IA gratis");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  await card(page).focus();
  await page.keyboard.press("1");
  await expect(page.locator(".msg.line[data-tone]").filter({ hasText: /En pausa hasta las/ })).toBeVisible();
  await page.locator("#proj-send").click();
  await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");

  await send(page, "otra vez");
  await expect(card(page)).toBeVisible();
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  await card(page).focus();
  const values = await card(page).locator(".pcard-opt").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-value")));
  await page.keyboard.press(String(values.indexOf("add-key") + 1));
  await expect(page).toHaveURL(/#\/proveedores$/);
});

test("each answer carries its origin line: provider › model with the price and privacy facts", { tag: "@P69" }, async ({ page }) => {
  await rigWith(page);
  await send(page, "hola");
  const origin = page.locator(".msg-ai .origin").first();
  await expect(origin).toContainText("alpha ›");
  await expect(origin).toContainText("·");
  await expect(origin).toHaveAttribute("data-privacy", /.+/);
});

test("a provider error shows an error row with the next step", { tag: "@P78" }, async ({ page }) => {
  const rig = await rigWith(page);
  rig.api.agent.setHandler((_request, res) => replyJson(res, 400, { error: { message: "modelo no válido" } }));
  await send(page, "hola");
  const row = page.locator(".msg.line[data-tone='error']");
  await expect(row).toBeVisible();
  // Don't attribute an unconfirmed outcome to a provider. The next step is
  // a draft, never an implicit retry of a turn that might have written files.
  await expect(row).toHaveAttribute("data-error-kind", "http");
  await expect(row).toHaveText("No se confirmó el resultado. No hay un motivo verificable.");
  const requested = rig.api.agent.requests.length;
  const review = page.locator("#run-continue");
  await expect(review).toBeVisible();
  await review.click();
  await expect(prompt(page)).toHaveValue(/^Revisa primero el estado actual .*No repitas el trabajo/u);
  await expect(prompt(page)).toBeFocused();
  expect(rig.api.agent.requests).toHaveLength(requested);
});

test("«Continuar la última» in Recientes reopens a closed project with its last conversation", { tag: "@P83" }, async ({ page }) => {
  const rig = await rigWith(page);
  rig.api.setReply(() => chatJson("Primera respuesta."));
  await send(page, "primera pregunta");
  await expect(page.locator(".msg-ai").filter({ hasText: "Primera respuesta." })).toBeVisible();
  await page.locator("#proj-close").click();
  await expect(page).toHaveURL(/#\/$/);
  const row = page.locator(".pick-row", { hasText: "web" });
  await row.locator(".recent-continue").click();
  await expect(page).toHaveURL(new RegExp(`#/p/${rig.pid}$`));
  await expect(page.locator(".msg-user .bubble")).toHaveText(["primera pregunta"]);
  await expect(page.locator(".msg-ai").filter({ hasText: "Primera respuesta." })).toBeVisible();
});
