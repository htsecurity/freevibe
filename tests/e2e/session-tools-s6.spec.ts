/**
 * T-WEB-S6 (web spec §5.2, §11 S6): the composer's Modo menu and Shift+Tab (aria-live, undo toast, Esc
 * then Shift+Tab moves focus, F18), `!` on the host with its card, the slash palette and `/command`
 * panels, the Sesión menu (changes and diff, conversations), the input history and the FV symbol. Real
 * hub, scripted model, no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { projectRig, type ProjectRig } from "./project-rig.js";

const WRITE = { name: "write_file", args: { path: "hola.txt", content: "hola\n" } };

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const prompt = (page: Page) => page.locator("#proj-prompt");
const modeValue = (page: Page) => page.locator("#ctl-mode-value");

async function send(page: Page, text: string): Promise<void> {
  await prompt(page).fill(text);
  await prompt(page).press("Enter");
}

test("the Modo menu sets a saved mode; Full stays apart and asks", { tag: ["@P44"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await expect(modeValue(page)).toHaveText("Preguntar");
  await page.locator("#ctl-mode").click();
  const menu = page.locator("#ctl-mode-menu");
  await expect(menu).toBeVisible();
  await expect(menu.locator("[role=menuitemradio]")).toHaveCount(6);
  await expect(menu.locator('[data-mode="ask"]')).toHaveAttribute("aria-checked", "true");
  await expect(menu.locator('[data-mode="ask"]')).toBeFocused();
  await menu.locator('[data-mode="plan"]').click();
  await expect(modeValue(page)).toHaveText("Solo planear");
  await expect(menu).toBeHidden();
  await page.locator("#ctl-mode").click();
  await menu.locator('[data-mode="full"]').click();
  // Full on the host: the server's consent card, Cancel preselected; the mode has not changed yet.
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  await expect(card.locator('.pcard-opt[aria-current="true"]')).toContainText(/Cancelar/u);
  await expect(modeValue(page)).toHaveText("Solo planear");
});

test("Accept all sits last in the Modo menu, asks with a danger card, and accepted shows in red", { tag: ["@P44"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await page.locator("#ctl-mode").click();
  const menu = page.locator("#ctl-mode-menu");
  await expect(menu.locator("[role=menuitemradio]").last()).toHaveAttribute("data-mode", "accept-all");
  await expect(menu.locator('[data-mode="accept-all"] .mode-item-name')).toHaveText("Aceptar todo");
  await expect(menu.locator('[data-mode="accept-all"] .mode-item-detail')).toContainText("Solo esta sesión y solo en tu ordenador.");
  await menu.locator('[data-mode="accept-all"]').click();
  // On the host: the server's consent/accept-all card, danger tone, Cancel preselected; nothing changed yet.
  const card = page.locator('#proj-cards .pcard[data-kind="consent/accept-all"]');
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-tone", "danger");
  await expect(card.locator(".pcard-title")).toHaveText(/¿Aceptar todo sin preguntar durante esta sesión\?/u);
  await expect(card.locator('.pcard-opt[aria-current="true"]')).toContainText(/Cancelar/u);
  await expect(modeValue(page)).toHaveText("Preguntar");
  const accept = card.locator(".pcard-opt").filter({ hasNotText: /Cancelar/u }).first();
  await page.waitForTimeout(400);
  await accept.hover();
  await page.mouse.move(5, 5);
  await accept.hover();
  await accept.click();
  await expect(modeValue(page)).toHaveText("Aceptar todo");
  await expect(page.locator("#ctl-mode")).toHaveAttribute("data-mode", "accept-all");
  // Shift+Tab leaves it for Preguntar and never comes back to it.
  await prompt(page).focus();
  await prompt(page).press("Shift+Tab");
  await expect(modeValue(page)).toHaveText("Preguntar");
});

test("Shift+Tab cycles the mode with an announcement and Deshacer; after Esc it moves focus", { tag: ["@P44", "@F18"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await expect(modeValue(page)).toHaveText("Preguntar");
  await prompt(page).focus();
  await prompt(page).press("Shift+Tab");
  await expect(modeValue(page)).toHaveText("Editar sin preguntar");
  await expect(page.locator("#proj-mode-live")).toHaveText("Modo: Editar sin preguntar");
  await expect(page.locator("#proj-mode-toast")).toBeVisible();
  await expect(prompt(page)).toBeFocused();
  await page.locator("#proj-mode-undo").click();
  await expect(modeValue(page)).toHaveText("Preguntar");
  await prompt(page).focus();
  await prompt(page).press("Escape");
  await prompt(page).press("Shift+Tab");
  await expect(prompt(page)).not.toBeFocused();
  await expect(modeValue(page)).toHaveText("Preguntar");
});

test("! runs on the host and its card says where and whether the AI got it", { tag: ["@P03"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await prompt(page).fill("!echo hola-s6");
  await expect(page.locator("#proj-shell-hint")).toBeVisible();
  await prompt(page).press("Enter");
  const shell = page.locator(".shell-card");
  await expect(shell).toBeVisible();
  await expect(shell.locator(".tool-output")).toContainText("hola-s6");
  await expect(shell.locator(".tool-state")).toHaveText("se ejecuta en tu ordenador");
  await expect(shell.locator(".shell-sent")).not.toBeEmpty();
  await expect(page.locator("#proj-shell-hint")).toBeHidden();
});

test("the slash palette completes like the terminal; /modo plan equals the menu; a panel command opens its panel", { tag: ["@D8", "@P17"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await prompt(page).pressSequentially("/mo");
  const list = page.locator("#proj-slash");
  await expect(list).toBeVisible();
  // The terminal's curated order: /modelo before /modo; Tab takes the highlighted row, a click any row.
  await expect(list.locator(".slash-item").first().locator(".slash-name")).toHaveText("/modelo");
  await prompt(page).press("Tab");
  await expect(prompt(page)).toHaveValue("/modelo ");
  await prompt(page).fill("");
  await prompt(page).pressSequentially("/mo");
  await list.locator(".slash-item").filter({ has: page.locator(".slash-name", { hasText: /^\/modo$/u }) }).click();
  await expect(prompt(page)).toHaveValue("/modo ");
  await prompt(page).pressSequentially("plan");
  await prompt(page).press("Enter");
  await expect(modeValue(page)).toHaveText("Solo planear");
  await send(page, "/reanudar");
  const panel = page.locator("#proj-panel");
  await expect(panel).toBeVisible();
  await expect(page.locator("#proj-panel-title")).toHaveText("Conversaciones");
  await expect(page.locator("#proj-panel-title")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await send(page, "/seguridad");
  await expect(page.locator(".info-card")).toBeVisible();
});

test("Sesión › Cambios lists a changed file and shows its diff; ↑ recalls the last message", { tag: ["@P21", "@P10"] }, async ({ page }) => {
  rig = await projectRig(page, [WRITE]);
  await send(page, "crea hola.txt");
  // Past the typing pause, so the card opens armed for keys (F3); then past its key guard, "1" approves.
  await page.waitForTimeout(1_700);
  rig.release();
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeFocused();
  await page.waitForTimeout(400);
  await page.keyboard.press("1");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="changes"]').click();
  const row = page.locator("#proj-panel-body .tp-row").filter({ hasText: "hola.txt" });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.locator("#proj-panel-body .diff, #proj-panel-body [class*=diff]").first()).toBeVisible();
  await page.locator("#proj-panel-close").click();
  await prompt(page).focus();
  await prompt(page).press("ArrowUp");
  await expect(prompt(page)).toHaveValue("crea hola.txt");
});

test("the FV symbol is in the sidebar and on the empty project", { tag: ["@P112"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await expect(page.locator("#proj-empty .empty-head")).toBeVisible();
  // Both compact and wide lockups use the same monochrome symbol, with no duplicate icon.
  await expect(page.locator(".brand .fv-symbol")).toHaveCount(0);
  await expect(page.locator("#proj-empty img.empty-head")).toHaveAttribute("src",/^data:image\/svg\+xml;base64,/u);
  const logo = page.locator(".brand img.logo:visible");
  await expect(logo).toHaveAttribute("alt","freevibe");
  await expect(logo).toHaveAttribute("src",/^data:image\/svg\+xml;base64,/u);
  await expect(logo).toHaveCount(1);
  expect(await logo.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});

test("Auto from the menu shows the amber chip and the auto-host notice; Full accepted becomes the mode", { tag: ["@P55", "@P44"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await page.locator("#ctl-mode").click();
  await page.locator('#ctl-mode-menu [data-mode="auto"]').click();
  await expect(modeValue(page)).toHaveText("Auto");
  await expect(page.locator("#ctl-autohost")).toBeVisible();
  await expect(page.locator("#proj-log-col .msg.line").last()).not.toBeEmpty();
  const notices = await page.locator("#proj-log-col .msg.line").count();
  expect(notices).toBeGreaterThan(0);
  await page.locator("#ctl-mode").click();
  await page.locator('#ctl-mode-menu [data-mode="full"]').click();
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  const accept = card.locator(".pcard-opt").filter({ hasNotText: /Cancelar/u }).first();
  await page.waitForTimeout(400);
  await accept.hover();
  await page.mouse.move(5, 5);
  await accept.hover();
  await accept.click();
  await expect(modeValue(page)).toHaveText("Permisos completos");
  await expect(page.locator("#ctl-autohost")).toBeHidden();
});

test("a plain read-only ! goes to the AI with the next message", { tag: ["@P03"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await send(page, "!ls");
  const shell = page.locator(".shell-card");
  await expect(shell.locator(".shell-sent")).toHaveText("Enviado a la IA");
  await send(page, "y ahora qué");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  const asked = rig.api.agent.requests.map((request) => JSON.stringify(request.body));
  expect(asked.some((body) => body.includes("User ran this command: ls"))).toBe(true);
});

test("the history leaves a pending card's keys alone and gives the draft back past the newest", { tag: ["@P10", "@P108"] }, async ({ page }) => {
  rig = await projectRig(page, [WRITE]);
  await send(page, "crea hola.txt");
  await page.waitForTimeout(1_700);
  rig.release();
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  // A card waits: ↑ in the empty composer is the card's key, not the history's.
  await prompt(page).focus();
  await page.waitForTimeout(400);
  await prompt(page).press("ArrowUp");
  await expect(prompt(page)).toHaveValue("");
  await card.focus();
  await page.keyboard.press("1");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  await prompt(page).fill("borrador");
  await prompt(page).press("Control+p");
  await expect(prompt(page)).toHaveValue("crea hola.txt");
  await prompt(page).press("Control+n");
  await expect(prompt(page)).toHaveValue("borrador");
});

test("a stored conversation opens read-only and «Continuar esta conversación» resumes it with the handoff", { tag: ["@P16", "@P17"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await send(page, "la primera conversación");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="new"]').click();
  await expect(page.locator(".msg-user")).toHaveCount(0);
  await page.locator("#proj-tools").click();
  await page.locator('#proj-tools-menu [data-tool="sessions"]').click();
  const older = page.locator("#proj-panel-body .tp-row").filter({ hasText: "la primera conversación" });
  await expect(older).toBeVisible();
  const sessionId = await page.evaluate(async (pid) => {
    const res = await fetch(`/app/api/projects/${pid}/sessions`, { headers: { "x-fv-app": window.localStorage.getItem("freevibe.app") ?? "" } });
    const body = (await res.json()) as { data: { id: string; title?: string }[] };
    return body.data.find((item) => JSON.stringify(item).includes("la primera"))?.id ?? "";
  }, rig.pid);
  expect(sessionId).not.toBe("");
  await page.locator("#proj-panel-close").click();
  await page.goto(`${rig.origin}/#/p/${rig.pid}/s/${sessionId}`);
  await expect(page.locator(".msg-user").filter({ hasText: "la primera conversación" })).toBeVisible();
  await expect(page.locator("#proj-tools")).toBeHidden();
  await page.getByRole("button", { name: "Continuar esta conversación" }).click();
  await expect(page).toHaveURL(new RegExp(`#/p/${rig.pid}$`, "u"));
  await expect(page.locator(".msg-user").filter({ hasText: "la primera conversación" })).toBeVisible();
  await expect(page.locator(".handoff-card, .msg.line").filter({ hasText: /Conversación retomada|Dónde lo dejaste/u }).first()).toBeVisible();
  await expect(page.locator("#proj-tools")).toBeVisible();
});
