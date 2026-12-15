/**
 * S7 composer controls (web spec §8.2, §8.5, §8.8, owner rule §12): Esfuerzo opens a menu whose choice is
 * saved and relabels the control; Modelo opens the picker with "Automático (recomendado)" on top, "Ver todos"
 * searches through POST /models/search, Esc closes it and gives focus back; the cost chip sets a cap that
 * the chip then shows. Real hub, scripted model, no paid call. With FV_SCREENSHOTS=<folder> it also takes
 * review shots (es light and en dark, 1440 and 390 px).
 */
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import { jsonOf } from "../helpers/raw-http.js";
import { MODEL } from "../helpers/web-hub.js";
import { updateAppState } from "../../src/app/app-state.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

/** The routes (Automático, Privado, …) are listed with the model team on. */
const teamOn = (): Promise<unknown> => updateAppState((state) => ({ ...state, modelTeam: true }));

const OUT = process.env.FV_SCREENSHOTS;

/** A live catalog row (the shape web-api-models.test.ts uses): paid unless `over` says otherwise. */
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
const LIVE: readonly LiveModelInfo[] = [
  live(MODEL, { isFree: true, inputPer1M: 0, outputPer1M: 0 }),
  live(PAID),
  live("beta/beta-coder", { isFree: true, inputPer1M: 0, outputPer1M: 0, isChinese: true, isNew: true }),
];
const withLive = { discover: async (): Promise<readonly LiveModelInfo[]> => LIVE };

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

async function shot(page: Page, what: string): Promise<void> {
  if (OUT !== undefined) await page.screenshot({ path: join(OUT, `web-S7-${what}.png`) });
}

test("Esfuerzo opens a menu; a choice is saved and relabels the control (owner rule §12)", { tag: "@P28" }, async ({ page }) => {
  rig = await projectRig(page, []);
  const control = page.locator("#ctl-effort");
  await control.click();
  const menu = page.locator("#effort-menu");
  await expect(menu).toBeVisible();
  await expect(control).toHaveAttribute("aria-expanded", "true");
  await expect(menu.locator(".menu-item")).toHaveCount(4);
  await menu.locator('[data-effort="low"]').click();
  await expect(menu).toBeHidden();
  await expect(control).toBeFocused();
  await expect(page.locator("#ctl-effort-value")).toHaveText(/bajo/i);
  await control.click();
  await expect(menu.locator('[data-effort="low"]')).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("Modelo opens the picker with Automático on top; Ver todos searches and Esc gives focus back", { tag: ["@P24", "@P96"] }, async ({ page }) => {
  rig = await projectRig(page, [], { beforeOpen: teamOn });
  await page.locator("#ctl-model").click();
  const picker = page.locator("#model-picker");
  await expect(picker).toBeVisible();
  await expect(picker.locator('.mp-opt[data-ref="freevibe/agent"]')).toContainText("Automático (recomendado)");
  await page.locator("#mp-see-all").click();
  await expect(page.locator("#mp-search")).toBeFocused();
  const search = page.waitForRequest((request) => request.url().endsWith("/app/api/models/search") && request.method() === "POST");
  await page.locator("#mp-chips [data-word='gratis']").click();
  const body = (await search).postDataJSON() as { q: string };
  expect(body.q).toBe("gratis");
  await expect(page.locator("#mp-search")).toHaveValue("gratis");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(page.locator("#ctl-model")).toBeFocused();
});

test("the picker is modal: Tab stays inside, the page behind is inert, and Esc closes it from anywhere (S7-R1-06)", { tag: "@P24" }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive });
  await page.locator("#ctl-model").click();
  const picker = page.locator("#model-picker");
  await expect(picker.locator(".mp-opt").first()).toBeVisible();
  for (let step = 0; step < 30; step += 1) {
    await page.keyboard.press(step % 7 === 6 ? "Shift+Tab" : "Tab");
    const inside = await page.evaluate(() => document.getElementById("model-picker")?.contains(document.activeElement) === true);
    expect(inside, `focus left the picker after ${step + 1} presses`).toBe(true);
  }
  const promptInert = (): Promise<boolean> => page.evaluate(() => document.getElementById("proj-prompt")?.closest("[inert]") !== null);
  expect(await promptInert()).toBe(true);
  // Focus somewhere outside the dialog (body): Esc still closes it, and never stops anything.
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(page.locator("#ctl-model")).toBeFocused();
  expect(await promptInert()).toBe(false);
});

test("choosing Automático unpins the model and the control reads Automático (owner rule §12)", { tag: ["@P24", "@P85"] }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive, beforeOpen: teamOn });
  await page.locator("#ctl-model").click();
  await expect(page.locator("#mp-body .mp-opt").filter({ hasText: "beta-coder" })).toBeVisible();
  const put = page.waitForRequest((request) => request.url().endsWith(`/projects/${rig?.pid ?? ""}/model`) && request.method() === "PUT");
  await page.locator('#mp-body .mp-opt[data-ref="freevibe/agent"]').click();
  expect((await put).postDataJSON()).toEqual({ ref: "freevibe/agent", pin: false });
  await expect(page.locator("#model-picker")).toBeHidden();
  await expect(page.locator("#ctl-model-value")).toHaveText("Automático");
});

test("a paid model asks first: a consent card opens, the model stays, and Cancelar leaves it unchanged", { tag: "@P24" }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive });
  const before = await page.locator("#ctl-model-value").textContent();
  await page.locator("#ctl-model").click();
  await page.locator("#mp-see-all").click();
  const paid = page.locator(`#mp-body .mp-opt[data-ref="${PAID}"]`);
  await expect(paid).toContainText("$1,50 / $6,00");
  await paid.click();
  await expect(page.locator("#model-picker")).toBeHidden();
  await expect(page.locator("#proj-cards .pcard")).toBeVisible();
  await expect(page.locator("#proj-cards .pcard")).toContainText("alpha-pro");
  await page.waitForTimeout(300);
  await expect(page.locator("#ctl-model-value")).toHaveText(before ?? "");
  // Past the card's key guard, then the mouse answers Cancelar.
  await page.waitForTimeout(400);
  await page.mouse.move(10, 10);
  await page.locator('#proj-cards .pcard-opt[data-value="cancel"]').click();
  await expect(page.locator("#proj-cards .pcard")).toHaveCount(0);
  const state = await rig.api.get(`/app/api/projects/${rig.pid}/state`);
  expect(state.status).toBe(200);
  const data = jsonOf(state).data as { snapshot?: { model?: string } };
  expect(data.snapshot?.model).toBe(MODEL);
  await expect(page.locator("#ctl-model-value")).toHaveText(before ?? "");
});

test("the paid card preselects Cancelar: Enter on it leaves the model unchanged (§8.4, S7-R1-05)", { tag: "@P24" }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive });
  await page.locator("#ctl-model").click();
  await page.locator("#mp-see-all").click();
  await page.locator(`#mp-body .mp-opt[data-ref="${PAID}"]`).click();
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  await expect(card.locator('.pcard-opt[data-value="cancel"]')).toHaveAttribute("aria-current", "true");
  await expect(card.locator('.pcard-opt[data-value="activate"]')).not.toHaveAttribute("aria-current", "true");
  // Past the card's key guard, then a stray Enter.
  await page.waitForTimeout(700);
  await page.keyboard.press("Enter");
  await expect(card).toHaveCount(0);
  const data = jsonOf(await rig.api.get(`/app/api/projects/${rig.pid}/state`)).data as { snapshot?: { model?: string } };
  expect(data.snapshot?.model).toBe(MODEL);
});

test("the cost chip sets a cap that the chip then shows; an invalid cap is refused in place", { tag: "@P74" }, async ({ page }) => {
  rig = await projectRig(page, []);
  await page.locator("#ctl-cost").click();
  const pop = page.locator("#cost-pop");
  await expect(pop).toBeVisible();
  await expect(page.locator("#cost-summary")).toContainText("Sin tope");
  await page.locator("#cost-cap").fill("-3");
  await page.locator("#cost-cap-form button[type='submit']").click();
  await expect(page.locator("#cost-note")).not.toHaveText("");
  await page.locator("#cost-cap").fill("2,5");
  await page.locator("#cost-cap-form button[type='submit']").click();
  await expect(page.locator("#cost-summary")).toContainText("Tope: $2,50");
  await expect(page.locator("#ctl-cost-value")).toContainText("/ $2,50");
});

test("a $0 cap reads Solo modelos gratis in the chip and the popover, as /maxcost 0 (S7-R1-10)", { tag: ["@P73", "@P74"] }, async ({ page }) => {
  rig = await projectRig(page, []);
  await page.locator("#ctl-cost").click();
  // The popover's first refresh fills the field: type after it.
  await expect(page.locator("#cost-summary")).toContainText("Sin tope");
  await page.locator("#cost-cap").fill("0");
  await page.locator("#cost-cap-form button[type='submit']").click();
  await expect(page.locator("#cost-summary")).toContainText("Solo modelos gratis");
  await expect(page.locator("#cost-summary")).not.toContainText("Tope: $0,00");
  await expect(page.locator("#ctl-cost-value")).toContainText("Solo modelos gratis");
  await expect(page.locator("#ctl-cost-value")).not.toContainText("/ $0,00");
});

for (const look of [{ lang: "es", scheme: "light" }, { lang: "en", scheme: "dark" }] as const) {
  for (const width of [1440, 390] as const) {
    test(`S7 review shots ${look.lang} ${look.scheme} ${width}`, async ({ page }) => {
      test.skip(OUT === undefined, "set FV_SCREENSHOTS to a folder to take review shots");
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: look.scheme });
      rig = await projectRig(page, [], { hub: withLive, beforeOpen: teamOn });
      await page.evaluate((value) => window.localStorage.setItem("freevibe.lang", value), look.lang);
      await page.reload();
      await page.locator("#proj-prompt").waitFor({ state: "visible" });
      const tag = `${look.lang}-${look.scheme}-${width}`;
      await shot(page, `composer-${tag}`);
      await page.locator("#ctl-effort").click();
      await shot(page, `effort-${tag}`);
      await page.keyboard.press("Escape");
      await page.locator("#ctl-cost").click();
      await expect(page.locator("#cost-summary")).not.toHaveText("");
      await shot(page, `cost-${tag}`);
      await page.keyboard.press("Escape");
      await page.locator("#ctl-model").click();
      await expect(page.locator('#model-picker .mp-opt[data-ref="freevibe/agent"]')).toBeVisible();
      await shot(page, `picker-${tag}`);
      await page.locator("#mp-see-all").click();
      await page.locator("#mp-search").fill("gratis");
      await page.waitForTimeout(400);
      await shot(page, `picker-all-${tag}`);
    });
  }
}
