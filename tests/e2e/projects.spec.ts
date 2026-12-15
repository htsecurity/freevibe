/**
 * Projects in the browser (web spec §5.1, §5.4, §5.5): Explorar opens a new folder through the folder
 * gate's hub card and only the tab that asked follows it; a closed recent opens from a cold load; a card's
 * note is sent with its answer and Esc in the note still cancels; the sidebar shows a project waiting for
 * the user. Real hub on embedded gateways, scripted model, temp HOME; no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { readAppState } from "../../src/app/app-state.js";
import { mint } from "../helpers/app-plane.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const WRITE = { name: "write_file", args: { path: "hola.txt", content: "hola\n" } };
const WRITE_TWO = { name: "write_file", args: { path: "dos.txt", content: "dos\n" } };
/** Past the 1.5 s typing pause, so a card opens for a user who stopped typing. */
const PAST_TYPING_PAUSE_MS = 1_700;
/** Past the 250 ms key guard of a permission card. */
const PAST_GUARD_MS = 400;
/** Past the 1 s guard of a hub card this tab did not ask for. */
const PAST_FOREIGN_GUARD_MS = 1_200;

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function plainRig(): Promise<ApiRig> {
  const made = await apiRig({ gateway: { dashboardHtml: undefined } });
  closers.push(made.close);
  return made;
}

async function signIn(page: Page, made: ApiRig): Promise<void> {
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
}

const card = (page: Page) => page.locator("#proj-cards .pcard");

async function cardWhenNotTyping(page: Page, rig: ProjectRig, task: string): Promise<void> {
  await page.locator("#proj-prompt").fill(task);
  await page.locator("#proj-prompt").press("Enter");
  await page.waitForTimeout(PAST_TYPING_PAUSE_MS);
  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
}

test("Explorar opens a new folder through the trust card, and only the tab that asked follows it", { tag: "@P11" }, async ({ page, context }) => {
  const made = await plainRig();
  await made.folder("proyectos/nuevo", { "README.md": "# nuevo\n" });
  await signIn(page, made);
  const other = await context.newPage();
  await other.goto(`${made.plane.origin}/#/`);
  await other.locator("#picker").waitFor({ state: "visible" });

  await page.locator("#pick-browse").click();
  await page.locator(".browse-entry", { hasText: "proyectos" }).click();
  await expect(page.locator("#browse-where")).toContainText("proyectos");
  await page.locator(".browse-entry", { hasText: "nuevo" }).click();
  await expect(page.locator("#browse-where")).toContainText("nuevo");
  await page.locator("#browse-open").click();

  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toBeVisible();
  await expect(page.locator("#pick-note")).toContainText("Responde a la pregunta de arriba");
  // The other tab did not ask: it shows the card folded into a bar that names the folder (S5-R3-01).
  await expect(other.locator("#hub-cards .hub-bar")).toContainText("proyectos/nuevo");
  await expect(other.locator("#hub-cards .pcard")).toBeHidden();
  await expect(gate).toBeFocused();
  await page.keyboard.press("1");

  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  await expect(page.locator("#proj-h1")).toHaveText("nuevo");
  await expect(page.locator("#proj-prompt")).toBeVisible();
  await expect(other.locator("#hub-cards .pcard")).toHaveCount(0);
  await expect(other.locator("#hub-cards .hub-bar")).toHaveCount(0);
  await expect(other.locator(".proj-link", { hasText: "nuevo" })).toBeVisible();
  expect(new URL(other.url()).hash).toBe("#/");
});

test("Cerrar proyecto closes it, and the closed recent opens again from a cold load of its route", { tag: "@P82" }, async ({ page }) => {
  const made = await plainRig();
  const pid = await made.openTrusted("proyectos/viejo");
  await signIn(page, made);
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  await expect(page.locator("#proj-prompt")).toBeVisible();
  await page.locator("#proj-close").click();
  await expect(page).toHaveURL(/#\/$/);
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  await page.reload();
  await expect(page.locator("#proj-state")).toContainText("Este proyecto está cerrado.");
  await expect(page.locator("#proj-h1")).toHaveText("viejo");
  await page.locator("#proj-state button", { hasText: "Abrir proyecto" }).click();
  await expect(page.locator("#proj-prompt")).toBeVisible();
  await expect(page.locator("#proj-state")).toBeHidden();
});

test("a note goes with its answer, Esc in a note still cancels, and the sidebar shows the wait", async ({ page }) => {
  const rig = await projectRig(page, [WRITE, WRITE_TWO]);
  closers.push(rig.close);
  await cardWhenNotTyping(page, rig, "crea dos archivos");
  await expect(page.locator(`.proj-link[data-pid="${rig.pid}"]`)).toHaveAttribute("data-state", "waiting");

  const noteOption = card(page).locator(".pcard-opt").nth(2);
  const noteValue = await noteOption.getAttribute("data-value");
  await page.keyboard.press("3");
  await expect(card(page).locator(".pcard-note")).toBeFocused();
  await page.keyboard.type("usa otro nombre");
  await page.keyboard.press("Enter");
  await expect(page.locator(".tool-decision").first()).toHaveText("Rechazado");
  expect(rig.answers[0]?.postDataJSON()).toEqual({ value: noteValue, note: "usa otro nombre" });

  rig.release();
  await expect(card(page)).toBeFocused();
  await page.waitForTimeout(PAST_GUARD_MS);
  await page.keyboard.press("3");
  await expect(card(page).locator(".pcard-note")).toBeFocused();
  await page.keyboard.type("no lo envíes");
  await page.keyboard.press("Escape");
  await expect(card(page)).toHaveCount(0);
  expect(rig.answers[1]?.postDataJSON()).toEqual({ value: "deny" });
  await expect(page.locator(`.proj-link[data-pid="${rig.pid}"]`)).not.toHaveAttribute("data-state", "waiting");
});

/** `freevibe web <folder> --code`: the code is minted with the folder and pasted into Entrar. */
async function pasteLaunchCode(page: Page, made: ApiRig, folder: string): Promise<void> {
  const code = await mint(made.plane, { folder });
  await page.goto(`${made.plane.origin}/#/entrar`);
  await page.locator("#code-input").fill(code);
  await page.locator("#code-submit").click();
}

test("`freevibe web <folder> --code` on a folder that needs no card lands on the project (S5-R1-02)", { tag: "@P113" }, async ({ page, browser }) => {
  const made = await plainRig();
  const livePid = await made.openTrusted("proyectos/demo");
  await pasteLaunchCode(page, made, await made.folder("proyectos/demo"));
  await expect(page).toHaveURL(new RegExp(`#/p/${livePid}$`));
  await expect(page.locator("#proj-prompt")).toBeVisible();
  // Focus lands on the project (its heading, the router's rule for a route change), not on home.
  await expect(page.locator("#proj-h1")).toBeFocused();

  // A trusted folder that is not open yet: the open runs after the exchange, still with no card.
  const trusted = await made.folder("proyectos/confiada");
  await made.trust(trusted);
  const other = await browser.newContext({ locale: "es-ES" });
  closers.push(() => other.close());
  const fresh = await other.newPage();
  await pasteLaunchCode(fresh, made, trusted);
  await expect(fresh).toHaveURL(new RegExp(`#/p/(?!${livePid})[A-Za-z0-9_-]+$`));
  await expect(fresh.locator("#proj-h1")).toHaveText("confiada");
  await expect(fresh.locator("#proj-h1")).toBeFocused();
});

/** The page's markup and attributes hold no raw bidi or zero-width character (SC-9). */
async function rawInvisible(page: Page): Promise<boolean> {
  return page.evaluate(() => /[\u202a-\u202e\u2066-\u2069\u200b-\u200f]/u.test(document.body.outerHTML));
}

/** Opens `name` (a folder under ~/proyectos) from Explorar and answers the folder gate with 1. */
async function openFromExplorar(page: Page, name: string): Promise<string> {
  if (await page.locator("#browse").isHidden()) await page.locator("#pick-browse").click();
  // Explorar keeps its last place: go up to ~/proyectos, then into `name`.
  await expect(page.locator("#browse-list")).toBeVisible();
  while (!(await page.locator("#browse-where").innerText()).endsWith("proyectos")) {
    if (await page.locator(".browse-entry", { hasText: "proyectos" }).count() > 0) await page.locator(".browse-entry", { hasText: "proyectos" }).click();
    else await page.locator("#browse-up").click();
    await page.waitForTimeout(100);
  }
  await page.locator(".browse-entry", { hasText: name }).click();
  await expect(page.locator("#browse-where")).toContainText(name);
  await page.locator("#browse-open").click();
  const gate = page.locator("#hub-cards .pcard");
  await expect(gate).toBeFocused();
  const gateText = await gate.innerText();
  await page.keyboard.press("1");
  await expect(page).toHaveURL(/#\/p\/[0-9a-f]{16}$/);
  return gateText;
}

test("folder names and paths show bidi and zero-width characters as ⟨U+…⟩ in Explorar, Recientes, the sidebar, the welcome card and the header (SC-9, S5-R1-04, S5-R2-06)", async ({ page }) => {
  const made = await plainRig();
  await made.folder("proyectos/factura\u202etxt.exe");
  await made.folder("proyectos/cero\u200bancho");
  await signIn(page, made);
  await page.locator("#pick-browse").click();
  await page.locator(".browse-entry", { hasText: "proyectos" }).click();
  await expect(page.locator(".browse-name", { hasText: "factura⟨U+202E⟩txt.exe" })).toBeVisible();
  await expect(page.locator(".browse-name", { hasText: "cero⟨U+200B⟩ancho" })).toBeVisible();
  expect(await rawInvisible(page)).toBe(false);
  await page.locator(".browse-entry", { hasText: "factura" }).click();
  await expect(page.locator("#browse-where")).toContainText("factura⟨U+202E⟩txt.exe");
  expect(await rawInvisible(page)).toBe(false);
  await page.locator("#browse-close").click();

  // A zero-width space survives the hub stream (stripTerminal drops only bidi controls), so every
  // surface spells it: the sidebar (text and title), the header, the greeting and Recientes.
  await openFromExplorar(page, "cero");
  await expect(page.locator("#proj-h1")).toHaveText("cero⟨U+200B⟩ancho");
  await expect(page.locator("#proj-path")).toContainText("cero⟨U+200B⟩ancho");
  await expect(page.locator(".proj-link-name", { hasText: "cero⟨U+200B⟩ancho" })).toBeVisible();
  await expect(page.locator(".proj-link", { hasText: "cero" })).toHaveAttribute("title", /cero⟨U\+200B⟩ancho/u);
  await expect(page.locator("#proj-empty-title")).toHaveText("¿Qué quieres crear?");
  await expect(page.locator("#proj-welcome")).toContainText("cero⟨U+200B⟩ancho");
  await expect(page.locator("body")).not.toContainText("ceroancho");
  expect(await rawInvisible(page)).toBe(false);
  await page.locator("#proj-close").click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator(".pick-recent-name", { hasText: "cero⟨U+200B⟩ancho" })).toBeVisible();
  await expect(page.locator(".pick-recent-path", { hasText: "cero⟨U+200B⟩ancho" })).toBeVisible();
  expect(await rawInvisible(page)).toBe(false);

  // A bidi control is spelled by the server before the hub stream's redaction would strip it (S5-R2-06):
  // the gate, the header, the sidebar (text and title), the welcome card and Recientes all show ⟨U+202E⟩.
  const gateText = await openFromExplorar(page, "factura");
  expect(gateText).toContain("factura⟨U+202E⟩txt.exe");
  expect(gateText).not.toMatch(/[\u202a-\u202e]/u);
  await expect(page.locator("#proj-h1")).toHaveText("factura⟨U+202E⟩txt.exe");
  await expect(page.locator("#proj-path")).toContainText("factura⟨U+202E⟩txt.exe");
  await expect(page.locator(".proj-link-name", { hasText: "factura⟨U+202E⟩txt.exe" })).toBeVisible();
  await expect(page.locator(".proj-link", { hasText: "factura" })).toHaveAttribute("title", /factura⟨U\+202E⟩txt\.exe/u);
  await expect(page.locator("#proj-welcome")).toContainText("factura⟨U+202E⟩txt.exe");
  await expect(page.locator("body")).not.toContainText("facturatxt.exe");
  expect(await rawInvisible(page)).toBe(false);
  await page.locator("#proj-close").click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator(".pick-recent-name", { hasText: "factura⟨U+202E⟩txt.exe" })).toBeVisible();
  await expect(page.locator(".pick-recent-path", { hasText: "factura⟨U+202E⟩txt.exe" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("facturatxt.exe");
  expect(await rawInvisible(page)).toBe(false);
});

test("a folder card raised by another session names its folder and takes no keys from a tab that is typing (S5-R2-01)", { tag: "@P11" }, async ({ page }) => {
  const rig = await projectRig(page, []);
  closers.push(rig.close);
  const box = page.locator("#proj-prompt");
  await box.click();
  await box.pressSequentially("revisa el fichero de la línea");
  const folder = await rig.api.folder("proyectos/largo");
  // Another app session (the rig's own API client) opens a folder: its trust card reaches every tab.
  expect((await rig.api.send("POST", "/app/api/projects/open", { path: folder })).status).toBe(200);
  const gate = page.locator("#hub-cards .pcard");
  const bar = page.locator("#hub-cards .hub-bar");
  await expect(bar).toContainText("proyectos/largo");
  await expect(gate).toBeHidden();
  await expect(gate.locator(".pcard-folder")).toContainText("proyectos/largo");
  await expect(gate).toHaveAttribute("data-armed", "false");
  await expect(box).toBeFocused();
  await box.pressSequentially(" 12");
  await expect(box).toHaveValue("revisa el fichero de la línea 12");
  await box.press("Enter");
  await expect(page.locator(".msg-user .bubble").filter({ hasText: "revisa el fichero de la línea 12" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(PAST_GUARD_MS);
  await expect(bar).toBeVisible();
  await expect(gate).toHaveAttribute("data-armed", "false");
  expect(rig.answers).toHaveLength(0);
  expect((await readAppState()).trustedFolders[folder]).toBeUndefined();
});

test("a foreign folder card answers a mouse only after a press on the card arms it (S5-R2-01)", async ({ page }) => {
  const rig = await projectRig(page, []);
  closers.push(rig.close);
  const folder = await rig.api.folder("proyectos/otra");
  expect((await rig.api.send("POST", "/app/api/projects/open", { path: folder })).status).toBe(200);
  const gate = page.locator("#hub-cards .pcard");
  await expect(page.locator("#hub-cards .hub-bar")).toContainText("proyectos/otra");
  await expect(gate).toBeHidden();
  await page.locator("#hub-cards .hub-bar-toggle").click();
  await expect(gate).toBeVisible();
  await expect(gate.locator(".pcard-hint")).toContainText("otra pestaña");
  await page.waitForTimeout(PAST_FOREIGN_GUARD_MS);
  const exit = gate.locator(".pcard-opt[data-value='exit']");
  await exit.hover();
  await exit.click();
  await expect(gate).toHaveAttribute("data-armed", "true");
  expect(rig.answers).toHaveLength(0);
  await gate.hover({ position: { x: 5, y: 5 } });
  await exit.hover();
  await exit.click();
  await expect(gate).toHaveCount(0);
  expect(rig.answers.map((request) => (request.postDataJSON() as { value: string }).value)).toEqual(["exit"]);
});
