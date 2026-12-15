/**
 * S7 review round 2 in the browser: the consent banner leaves with its card (R2-07); the welcome card
 * follows the live model and effort (R2-05); a refused "Pensar más" save puts the tick back (R2-08); a
 * sub-cent spend reads `<$0,01` as the TUI prints it (R2-10); Privado offers IA local and "Preguntar al
 * asesor" answers in Ajustes › Modelos (R2-03). Real hub, scripted model, temp HOME; no network, no paid call.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import { readAppState, updateAppState } from "../../src/app/app-state.js";
import { MODEL } from "../helpers/web-hub.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

function live(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId.toUpperCase(), modelId, displayName: modelId, inputPer1M: 1.5, outputPer1M: 6, isFree: false, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: Date.now(), general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

const PAID = "alpha/alpha-pro";
const LIVE: readonly LiveModelInfo[] = [live(MODEL, { isFree: true, inputPer1M: 0, outputPer1M: 0 }), live(PAID, { inputPer1M: 0.5, outputPer1M: 2 })];
const withLive = { discover: async (): Promise<readonly LiveModelInfo[]> => LIVE };

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** Picks the paid model in the picker: its consent card opens and the banner points at it. */
async function pickPaid(page: Page): Promise<Locator> {
  await page.locator("#ctl-model").click();
  await page.locator("#mp-see-all").click();
  await page.locator(`#mp-body .mp-opt[data-ref="${PAID}"]`).click();
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  await expect(page.locator("#proj-banner")).toHaveText("Responde a la pregunta de abajo para activar el modelo.");
  // Past the card's key guard; the mouse answers.
  await page.waitForTimeout(700);
  await page.mouse.move(10, 10);
  return card;
}

async function activatePaid(page: Page): Promise<void> {
  const card = await pickPaid(page);
  await card.locator('.pcard-opt[data-value="activate"]').click();
  await expect(card).toHaveCount(0);
  await expect(page.locator("#ctl-model-value")).toContainText("alpha-pro");
}

const welcomeRow = (page: Page, label: string): Locator => page.locator("#proj-welcome .welcome-row").filter({ has: page.locator("dt", { hasText: label }) }).locator("dd");

test("the consent banner leaves when its card is answered: Cancelar and Activar (S7-R2-07)", { tag: "@P24" }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive });
  const banner = page.locator("#proj-banner");
  const card = await pickPaid(page);
  await card.locator('.pcard-opt[data-value="cancel"]').click();
  await expect(card).toHaveCount(0);
  await expect(banner).toBeHidden();
  await activatePaid(page);
  await expect(banner).toBeHidden();
});

test("the welcome card follows the live model and effort, never an old free model (S7-R2-05)", { tag: ["@P24", "@P28"] }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive });
  await expect(welcomeRow(page, "Modelo")).toHaveText("alpha-coder · gratis");
  await expect(welcomeRow(page, "Esfuerzo")).toHaveText("Medio");
  await page.locator("#ctl-effort").click();
  await page.locator('#effort-menu [data-effort="max"]').click();
  await expect(welcomeRow(page, "Esfuerzo")).toHaveText("Máximo");
  await activatePaid(page);
  await expect(welcomeRow(page, "Modelo")).toHaveText("alpha-pro");
});

/** No Ollama on this computer, and nothing reaches the real 11434. */
const noOllama = { localModels: { fetchImpl: async (): Promise<Response> => { throw new Error("ECONNREFUSED"); }, owner: async () => "none" as const } };

test("a refused Pensar más save puts the tick back (S7-R2-08)", { tag: "@P27" }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive, plane: noOllama });
  await page.route("**/app/api/settings", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "unavailable" } }) }));
  await page.goto(`${rig.origin}/#/ajustes/ia-local`);
  const think = page.locator("#local-think");
  // The page's own load first, so its render cannot be what unticks the box.
  await expect(page.locator("#local-state")).toHaveText("Ollama no está en marcha en este ordenador.");
  await expect(think).not.toBeChecked();
  await think.check();
  await expect(page.locator("#local-settings-note")).toHaveText("No se pudo guardar.");
  await expect(think).not.toBeChecked();
  await expect(think).toBeEnabled();
  expect((await readAppState()).thinking).toBe(false);
});

test("a sub-cent spend reads <$0,01 in the chip and the status line, as the TUI (S7-R2-10)", { tag: ["@P74", "@P77"] }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive });
  await activatePaid(page);
  await page.locator("#proj-prompt").fill("hola");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator("#ctl-cost-value")).toHaveText("~<$0,01");
  await expect(page.locator("#ctl-cost-value")).not.toContainText("0,0000");
  await expect(page.locator("#proj-status")).toContainText("<$0,01 en esta sesión");
});

/** The four controls the owner rule keeps on screen, and the cost chip S7 added. */
const CONTROLS = ["#ctl-model", "#ctl-mode", "#ctl-effort", "#ctl-where", "#ctl-cost"] as const;

async function boxOf(page: Page, selector: string): Promise<{ readonly top: number; readonly bottom: number; readonly left: number; readonly right: number }> {
  return page.locator(selector).evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right };
  });
}

test("phone 390×844 with a card pending: Modelo, Modo, Esfuerzo, Dónde and Gasto stay on screen, and so do the card's answers (S7-R2-06)", { tag: ["@P24", "@P28"] }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  rig = await projectRig(page, [{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }], { hub: withLive });
  await page.locator("#proj-prompt").fill("crea hola");
  await page.locator("#proj-prompt").press("Enter");
  rig.release();
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  await page.waitForTimeout(300);
  for (const selector of CONTROLS) {
    const box = await boxOf(page, selector);
    expect(box.top, selector).toBeGreaterThanOrEqual(0);
    expect(box.bottom, selector).toBeLessThanOrEqual(844);
    expect(box.left, selector).toBeGreaterThanOrEqual(0);
    expect(box.right, selector).toBeLessThanOrEqual(390);
    expect(box.bottom - box.top, selector).toBeGreaterThanOrEqual(44);
  }
  const prompt = await boxOf(page, "#proj-prompt");
  expect(prompt.bottom).toBeLessThanOrEqual(844);
  // The card's answers scroll inside the cards region, which stays on screen.
  const options = card.locator(".pcard-opt");
  await options.last().scrollIntoViewIfNeeded();
  const last = await options.last().evaluate((node) => node.getBoundingClientRect().bottom);
  expect(last).toBeLessThanOrEqual(844);
  for (const selector of CONTROLS) expect((await boxOf(page, selector)).bottom, `${selector} after scrolling the card`).toBeLessThanOrEqual(844);
});

test("Privado with no local tools model offers IA local, and Sí opens Ajustes › IA local (S7-R2-03, P26)", { tag: "@P26" }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive, plane: noOllama });
  const current = rig;
  await page.locator("#ctl-model").click();
  await page.locator("#mp-see-all").click();
  const post = page.waitForRequest((request) => request.url().endsWith(`/projects/${current.pid}/private`) && request.method() === "POST");
  await page.locator('#mp-body .mp-opt[data-ref="freevibe/agent-private"]').click();
  await post;
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toContainText("¿Configurar un modelo local?");
  // Privado is already on: the offer is not the paid-model banner.
  await expect(page.locator("#proj-banner")).toBeHidden();
  await expect(page.locator("#ctl-model-value")).toContainText(/privad/iu);
  await page.waitForTimeout(700);
  await page.mouse.move(10, 10);
  await card.locator('.pcard-opt[data-value="yes"]').click();
  await expect(page).toHaveURL(/#\/ajustes\/ia-local$/u);
  await expect(page.locator('[data-settings="ia-local"]')).toBeVisible();
  await expect(page.locator("#local-state")).toHaveText("Ollama no está en marcha en este ordenador.");
});

test("Preguntar al asesor shows the advice, and the server's reason when the advisor is paid (S7-R2-03, P32)", { tag: "@P32" }, async ({ page }) => {
  // An advisor other than the session model exists only with the model team on.
  rig = await projectRig(page, [], { hub: withLive, beforeOpen: () => updateAppState((state) => ({ ...state, modelTeam: true })) });
  await page.goto(`${rig.origin}/#/ajustes/modelos`);
  await page.locator("#model-advanced summary").click();
  const answer = page.locator("#ms-advisor-answer");
  await page.locator("#ms-advisor-ask").click();
  await expect(page.locator("#ms-advisor-text")).toHaveText("Escribe tu pregunta primero.");
  await page.locator("#ms-advisor-q").fill("¿Por dónde empiezo?");
  await page.locator("#ms-advisor-ask").click();
  // The rig's scripted model answers "Hecho." to every question.
  await expect(page.locator("#ms-advisor-text")).toHaveText("Hecho.");
  await expect(page.locator("#ms-advisor-model")).toContainText("Asesor (");
  await expect(answer).not.toHaveAttribute("data-tone", "error");
  // A paid advisor on a free session with no cap: 409 paid-advisor, its own words.
  const set = await rig.api.send("PUT", "/app/api/roles/advisor", { model: PAID, pid: rig.pid });
  expect(set.status).toBe(200);
  await page.locator("#ms-advisor-ask").click();
  await expect(page.locator("#ms-advisor-text")).toHaveText(/^Asesor no consultado: es de pago/u);
  await expect(answer).toHaveAttribute("data-tone", "error");
});
