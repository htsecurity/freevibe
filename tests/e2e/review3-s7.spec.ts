/**
 * S7 review round 3 in the browser: a long file card keeps its answers inside the cards region on a phone and
 * on a desktop, and the arrow keys never highlight an answer out of sight (R3-02); with a card open, no Tab
 * stop sits under it (R3-07); the composer's placeholders fit a 390 px phone (R3-06); a plan whose "Sí"
 * lands while a turn runs is not reported as applied and applies once the turn ends (R3-03). Real hub,
 * scripted model, temp HOME; no network, no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { readAppState } from "../../src/app/app-state.js";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import { chatJson } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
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
const LIVE: readonly LiveModelInfo[] = [
  live(MODEL, { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 45 }),
  live(PAID, { coding: 60, inputPer1M: 0.5, outputPer1M: 2 }),
  live("beta/beta-coder", { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 50 }),
];
const withLive = { discover: async (): Promise<readonly LiveModelInfo[]> => LIVE };
const CONTROLS = ["#proj-prompt", "#ctl-model", "#ctl-mode", "#ctl-effort", "#ctl-where", "#ctl-cost"] as const;
/** Past a file card's key guard, so the arrows move its highlight. */
const KEY_GUARD_PAST_MS = 1_500;
const LONG_FILE = `${Array.from({ length: 30 }, (_, index) => `línea ${index + 1}`).join("\n")}\n`;

let rig: ProjectRig | undefined;
test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** Each answer of the open card against the cards region's visible rect, and whether it is highlighted. */
async function answersInRegion(page: Page): Promise<readonly { readonly inside: boolean; readonly current: boolean }[]> {
  return page.evaluate(() => {
    const region = document.getElementById("proj-cards");
    if (region === null) return [];
    const box = region.getBoundingClientRect();
    return [...region.querySelectorAll(".pcard-opt")].map((option) => {
      const rect = option.getBoundingClientRect();
      return { inside: rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1 && rect.bottom <= innerHeight, current: option.getAttribute("aria-current") === "true" };
    });
  });
}

async function longCard(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  rig = await projectRig(page, [{ name: "write_file", args: { path: "largo.txt", content: LONG_FILE } }], { hub: withLive });
  await page.locator("#proj-prompt").fill("crea largo");
  await page.locator("#proj-prompt").press("Enter");
  rig.release();
  await expect(page.locator("#proj-cards .pcard")).toBeVisible();
}

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`${width}×${height}: a 30-line file card shows its answers in the cards region, and arrows keep the highlight in sight (S7-R3-02)`, { tag: "@P24" }, async ({ page }) => {
    await longCard(page, width, height);
    const first = await answersInRegion(page);
    expect(first.length).toBeGreaterThanOrEqual(3);
    expect(first.every((answer) => answer.inside)).toBe(true);
    // Past the card's key guard, then the arrows from the prompt.
    await page.waitForTimeout(KEY_GUARD_PAST_MS);
    await page.locator("#proj-prompt").focus();
    for (let step = 0; step < first.length; step += 1) {
      await page.keyboard.press("ArrowDown");
      const answers = await answersInRegion(page);
      expect(answers.filter((answer) => answer.current)).toHaveLength(1);
      expect(answers.find((answer) => answer.current)?.inside).toBe(true);
    }
    for (const selector of CONTROLS) {
      const bottom = await page.locator(selector).evaluate((node) => node.getBoundingClientRect().bottom);
      expect(bottom, selector).toBeLessThanOrEqual(height);
    }
  });
}

for (const [width, height] of [[390, 844], [1440, 900]] as const) {
  test(`${width}×${height}: with a card open on an empty project, no Tab stop is covered by another element (S7-R3-07)`, { tag: "@P24" }, async ({ page }) => {
    await page.setViewportSize({ width, height });
    rig = await projectRig(page, [], { hub: withLive });
    // An empty project shows its suggestion chips; the paid-model card opens with no message sent.
    await expect(page.locator("#proj-sugs .chip").first()).toBeVisible();
    await page.locator("#ctl-model").click();
    await page.locator("#mp-see-all").click();
    await page.locator(`#mp-body .mp-opt[data-ref="${PAID}"]`).click();
    await expect(page.locator("#proj-cards .pcard")).toBeVisible();
    await page.locator("#proj-prompt").focus();
    const covered: string[] = [];
    for (let step = 0; step < 30; step += 1) {
      await page.keyboard.press("Shift+Tab");
      const hit = await page.evaluate(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || active === document.body) return undefined;
        const rect = active.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return undefined;
        const x = Math.min(Math.max(rect.left + rect.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1);
        if (rect.bottom < 0 || rect.top > innerHeight) return undefined;
        const top = document.elementFromPoint(x, y);
        return top === null || active.contains(top) || top.contains(active) ? undefined : `${active.tagName}#${active.id}.${active.className} under ${top.tagName}.${String(top.className)}`;
      });
      if (hit !== undefined) covered.push(hit);
    }
    expect(covered).toEqual([]);
  });
}

test("390×844: the composer's placeholders fit the prompt, Spanish and English, idle and busy (S7-R3-06)", { tag: "@P24" }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  rig = await projectRig(page, [], { hub: withLive });
  const fits = (): Promise<{ readonly text: string; readonly fits: boolean }> => page.locator("#proj-prompt").evaluate((node) => {
    const area = node as HTMLTextAreaElement;
    const style = getComputedStyle(area);
    const canvas = document.createElement("canvas").getContext("2d");
    if (canvas === null) return { text: area.placeholder, fits: false };
    canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const width = area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const lines = Math.max(1, Math.floor((area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight)));
    return { text: area.placeholder, fits: canvas.measureText(area.placeholder).width <= width * lines };
  });
  const held = { release: (): void => undefined };
  for (const lang of ["es", "en"] as const) {
    await page.goto(`${rig.origin}/#/ajustes/general`);
    await page.locator(`[data-settings="general"] [data-lang="${lang}"]`).click();
    await page.goto(`${rig.origin}/#/p/${rig.pid}`);
    await page.locator("#proj-prompt").waitFor({ state: "visible" });
    expect(await fits(), `${lang} idle`).toMatchObject({ fits: true });
    const gate = new Promise<void>((resolve) => { held.release = resolve; });
    rig.api.setReply(async () => { await gate; return chatJson("Hecho."); });
    await page.locator("#proj-prompt").fill("hola");
    await page.locator("#proj-prompt").press("Enter");
    await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "stop");
    expect(await fits(), `${lang} busy`).toMatchObject({ fits: true });
    held.release();
    await expect(page.locator("#proj-send")).toHaveAttribute("data-state", "send");
  }
});

test("Plan de uso: Sí while a turn runs is not reported as applied; the plan stays and applies after the turn (S7-R3-03)", { tag: "@P31" }, async ({ page }) => {
  rig = await projectRig(page, [], { hub: withLive });
  const made = rig;
  // A role already manual, so "some role is manual" proves nothing.
  await page.goto(`${made.origin}/#/ajustes/modelos`);
  await page.locator("#model-advanced > summary").click();
  await page.locator('select[data-role="architect"]').selectOption("beta/beta-coder");
  await expect.poll(async () => (await readAppState()).roleModels.architect).toBe("beta/beta-coder");
  await page.locator("#plan-quick").click();
  await expect(page.locator("#plan-card .plan-card")).toBeVisible();
  await page.locator("#plan-apply").click();
  const confirm = page.locator("#plan-confirm .card-confirm");
  await expect(confirm).toContainText("¿Aplicar este plan");
  // Another tab starts a turn that holds the project.
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  made.api.setReply(async () => { await held; return chatJson("Hecho."); });
  expect((await made.api.send("POST", `/app/api/projects/${made.pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
  await page.waitForTimeout(1_200);
  await confirm.locator('button[data-value="yes"]').click();
  await expect(page.locator("#plan-note")).toHaveText("El plan no se aplicó: hay una tarea en marcha. Vuelve a pulsar Aplicar cuando termine.");
  await expect(page.locator("#plan-apply")).toBeEnabled();
  expect((await readAppState()).roleModels).toEqual({ architect: "beta/beta-coder" });
  release();
  await expect.poll(async () => (jsonOf(await made.api.get(`/app/api/projects/${made.pid}/state`)).data as { turn?: { active: boolean } }).turn?.active ?? false).toBe(false);
  await page.locator("#plan-apply").click();
  await expect(confirm).toContainText("¿Aplicar este plan");
  await page.waitForTimeout(1_200);
  await confirm.locator('button[data-value="yes"]').click();
  await expect(page.locator("#plan-note")).toHaveText("Plan aplicado: roles y esfuerzo actualizados.");
  expect((await readAppState()).roleModels.coder).toBeDefined();
});
