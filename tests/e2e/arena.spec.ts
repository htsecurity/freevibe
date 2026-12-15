/**
 * The Arena page in a real browser (design "Web"), on the real engine with three offline mock providers
 * (alpha free, beta and gamma paid; nothing reaches a real provider): the model picker with prices and the
 * free badge, the paid-run confirmation, the live board (lane cards, share bar, tweened cost), the results
 * (podium, the sandboxed previews served from the preview port, files and diff, the check, the vote) and
 * the history with its leaderboard. FV_ARENA_SHOTS=<folder> also saves review shots of the running and
 * results states in light, dark and at phone width.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { expect, test, type Page } from "@playwright/test";
import { startEmbeddedGateway, type EmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { clearLiveModelPrices, registerLiveModelPrice } from "../../src/agent/orchestrator/pricing.js";
import { clearLiveCatalogCache } from "../../src/providers/live-catalog.js";
import { bootPlane, mint, type PlaneRig } from "../helpers/app-plane.js";
import { liveModel, scripted, type Step } from "../helpers/arena-fixtures.js";
import { keysFor, startMockUpstream, testCatalog, testConfig, type MockRequest, type MockUpstream } from "../helpers/fixtures.js";
import { createTempProject, type TempProject } from "../helpers/temp-project.js";

const OUT = process.env.FV_ARENA_SHOTS;
const ALPHA = "alpha/alpha-coder";
const BETA = "beta/beta-coder";
/** A long id that cannot wrap, like the free models the picker prefers: every view must still fit a phone. */
const GAMMA = "gamma/gamma-coder-480b-a35b-instruct-preview-with-a-long-name:free";
/** Slow enough for the live board to be seen (and shot) before the results. */
const STEP_MS = { alpha: 1_600, beta: 2_400, gamma: 2_000 } as const;
const TASK = "Haz una landing de una sola página para una panadería de barrio, con index.html";

function page(title: string, colour: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;font-family:system-ui;background:${colour};color:#fff;display:grid;place-items:center;min-height:100vh}h1{font-size:44px}</style></head><body><main><h1>${title}</h1><p>Pan de masa madre cada mañana.</p></main></body></html>\n`;
}

function laneSteps(title: string, colour: string): readonly Step[] {
  return [
    { tool: "write_file", args: { path: "index.html", content: page(title, colour) } },
    { tool: "write_file", args: { path: "notes.md", content: `# ${title}\n\n- portada\n- horario\n` } },
    { text: "Listo: index.html con la portada." },
  ];
}

interface Rig {
  readonly plane: PlaneRig;
  readonly project: TempProject;
  readonly gateway: EmbeddedGateway;
  readonly upstreams: readonly MockUpstream[];
  close(): Promise<void>;
}

async function startRig(): Promise<Rig> {
  const project = await createTempProject({ "readme.md": "# panadería\n" });
  const copiesRoot = join(project.base, "arena-copies");
  await mkdir(copiesRoot);
  const previousArena = process.env.FREEVIBE_ARENA_DIR;
  process.env.FREEVIBE_ARENA_DIR = copiesRoot;
  registerLiveModelPrice(ALPHA, { inputPer1M: 0, outputPer1M: 0, isFree: true, quality: 3, speed: 3, supportsEffort: false });
  registerLiveModelPrice(BETA, { inputPer1M: 1000, outputPer1M: 1000, isFree: false, quality: 3, speed: 3, supportsEffort: false });
  registerLiveModelPrice(GAMMA, { inputPer1M: 400, outputPer1M: 600, isFree: false, quality: 3, speed: 3, supportsEffort: false });
  const handler = (steps: readonly Step[], delay: number): ((req: MockRequest, res: ServerResponse) => Promise<void>) => scripted(steps, delay);
  const alpha = await startMockUpstream(handler(laneSteps("Horno Alfa", "#7a3e12"), STEP_MS.alpha));
  const beta = await startMockUpstream(handler(laneSteps("Panadería Beta", "#1f4e5f"), STEP_MS.beta));
  const gamma = await startMockUpstream(handler(laneSteps("Gamma Pan", "#4b2a6b"), STEP_MS.gamma));
  const gateway = await startEmbeddedGateway({
    load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: alpha.url, beta: beta.url, gamma: gamma.url }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY", "GAMMA_API_KEY") }),
    usagePath: false,
  });
  const live = [
    liveModel(ALPHA),
    liveModel(BETA, { isFree: false, inputPer1M: 1000, outputPer1M: 1000 }),
    liveModel(GAMMA, { isFree: false, inputPer1M: 400, outputPer1M: 600, coding: 55 }),
  ];
  const plane = await bootPlane(
    join(project.base, "app-audit.jsonl"),
    { arena: { gateway: async () => gateway, discover: async () => live, throttleMs: 120 } },
    { dashboardHtml: undefined },
  );
  return {
    plane, project, gateway, upstreams: [alpha, beta, gamma],
    close: async () => {
      await plane.close();
      await gateway.close();
      for (const upstream of [alpha, beta, gamma]) await upstream.close();
      clearLiveModelPrices();
      clearLiveCatalogCache();
      if (previousArena === undefined) delete process.env.FREEVIBE_ARENA_DIR;
      else process.env.FREEVIBE_ARENA_DIR = previousArena;
      await project.cleanup();
    },
  };
}

let rig: Rig;
test.beforeAll(async () => {
  rig = await startRig();
});
test.afterAll(async () => {
  await rig.close();
});

async function signIn(target: Page): Promise<void> {
  await target.goto(`${rig.plane.origin}/#k=${await mint(rig.plane)}`);
  await target.locator('[data-page="home"]').waitFor({ state: "visible" });
}

/** The page scrolls inside `.arena`, not the document. */
const scrollArena = (target: Page, top: number): Promise<void> => target.locator(".arena").evaluate((node, y) => node.scrollTo({ top: y }), top);

/**
 * At phone width nothing in the page is wider than the screen; with FV_ARENA_SHOTS the same state is also
 * saved at desktop light and dark and at phone width (the top, and one screen further down).
 */
async function checkAndShoot(target: Page, what: string): Promise<void> {
  const sizes = OUT === undefined ? ([["light", 390]] as const) : ([["light", 1440], ["dark", 1440], ["light", 390], ["dark", 390]] as const);
  for (const [scheme, width] of sizes) {
    await target.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await target.emulateMedia({ colorScheme: scheme });
    await scrollArena(target, 0);
    await target.waitForTimeout(150);
    if (width === 390) expect(await target.locator(".arena").evaluate((node) => node.scrollWidth - node.clientWidth), `${what} fits at ${width}`).toBeLessThanOrEqual(0);
    if (OUT === undefined) continue;
    await target.screenshot({ path: join(OUT, `arena-${what}-${scheme}-${width}.png`) });
    if (what === "running") continue;
    await scrollArena(target, width === 390 ? 700 : 560);
    await target.waitForTimeout(150);
    await target.screenshot({ path: join(OUT, `arena-${what}-${scheme}-${width}-more.png`) });
  }
  await scrollArena(target, 0);
  await target.setViewportSize({ width: 1440, height: 960 });
  await target.emulateMedia({ colorScheme: "light" });
}

test("arena: pick models, confirm the paid run, watch it live, then results, vote and history", async ({ page: target }) => {
  test.setTimeout(120_000);
  await target.setViewportSize({ width: 1440, height: 960 });
  await signIn(target);
  await target.locator("#nav-more summary").click();
  await expect(target.locator('.nav a[data-route="arena"]')).toBeVisible();
  await target.locator('.nav a[data-route="arena"]').click();

  // Entering the page reloads nothing: the preview server starts only when results with a page open.
  let loads = 0;
  target.on("load", () => { loads += 1; });
  await expect(target.locator("#ar-task")).toBeVisible();
  await expect(target.locator('meta[name="fv-frame-origin"]')).toHaveCount(0);

  // The picker: three live models, alpha free (badge), the others with a price per million tokens.
  const choices = target.locator(".ar-choice");
  await expect(choices).toHaveCount(3);
  await expect(target.locator('.ar-choice[data-free="true"] .ar-free')).toHaveCount(1);
  await expect(target.locator('.ar-choice[data-free="false"] .ar-price').first()).toContainText("/");
  // Filtering never hides a ticked choice. Both paid lanes are premium, and a query may combine terms.
  const offered = target.locator(".ar-choices:not(.ar-retained) .ar-choice:visible");
  await target.locator(".ar-source[data-filter=paid]").click();
  await expect(offered).toHaveCount(2);
  await target.locator(".ar-source[data-filter=premium]").click();
  await expect(offered.locator(".ar-premium")).toHaveCount(2);
  await target.locator(".ar-filter input").fill("premium beta");
  await expect(offered).toHaveCount(1);
  await offered.locator(".ar-pick-input").check();
  await target.locator(".ar-source[data-filter=free]").click();
  await expect(offered).toHaveCount(1);
  await expect(target.locator(".ar-retained input:checked")).toHaveValue(BETA);
  await target.locator(".ar-source[data-filter=all]").click();
  await expect(offered).toHaveCount(3);
  for (const ref of [ALPHA, BETA, GAMMA]) {
    const box = target.locator(`.ar-pick-input[value="${ref}"]`);
    if (!(await box.isChecked())) await box.check();
  }
  await expect(target.locator(".ar-count")).toContainText("3");
  await expect(target.locator(".ar-start")).toBeDisabled();
  await target.locator("#ar-task").fill(TASK);
  await target.locator(".ar-advanced summary").click();
  await target.locator("#ar-check").fill("test -f index.html");
  await expect(target.locator('.ar-worst[data-paid="true"]')).toBeVisible();
  await checkAndShoot(target, "form");

  // Paid lanes: the server asks for the owner's yes first, and nothing runs until then.
  // Two paid lanes of three, a $1 cap: each may spend a third, so at most $0.67 (form and server agree).
  await expect(target.locator(".ar-worst")).toContainText("$0.67");
  await target.locator(".ar-start").click();
  await expect(target.locator(".ar-confirm")).toBeVisible();
  await expect(target.locator(".ar-confirm")).toContainText("$0.67");
  await checkAndShoot(target, "confirm");
  expect(rig.upstreams.every((upstream) => upstream.requests.length === 0)).toBe(true);
  await target.locator(".ar-confirm .btn-primary").click();

  // The live board: three lane cards, the share bar, costs climbing.
  await expect(target).toHaveURL(/#\/arena\/\d{8}-\d{6}-[0-9a-f]{6}$/);
  await expect(target.locator(".ar-lane")).toHaveCount(3);
  await expect(target.locator(".ar-board .ar-total-value")).toBeVisible();
  await expect(target.locator(`.ar-lane:has(.ar-model[title="${BETA}"]) .ar-lane-cost`)).not.toHaveText("$0.0000", { timeout: 15_000 });
  expect(loads).toBe(0);
  await expect(target.locator(".ar-seg")).toHaveCount(3);
  await checkAndShoot(target, "running");

  // The results: podium, a sandboxed preview per lane on the preview origin, files, the check, the vote.
  // Opening results with previews reloads the page once, so the shell's CSP frames the preview origin.
  await expect(target.locator(".ar-results")).toBeVisible({ timeout: 30_000 });
  await expect(target.locator('meta[name="fv-frame-origin"]')).toHaveAttribute("content", /^http:\/\/127\.0\.0\.1:\d+$/);
  const frameOrigin = await target.locator('meta[name="fv-frame-origin"]').getAttribute("content");
  await expect(target.locator(".ar-step")).toHaveCount(3);
  const frames = target.locator(".ar-frame");
  await expect(frames).toHaveCount(3);
  for (const frame of await frames.all()) {
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect((await frame.getAttribute("src"))?.startsWith(`${frameOrigin}/`)).toBe(true);
  }
  await expect(target.frameLocator(`.ar-result[aria-label="${BETA}"] .ar-frame`).locator("h1")).toHaveText("Panadería Beta");
  await expect(target.locator(`.ar-result[aria-label="${ALPHA}"] .ar-files li`)).toHaveCount(2);
  await expect(target.locator('.ar-check[data-status="passed"]')).toHaveCount(3);
  await target.locator(`.ar-result[aria-label="${ALPHA}"] .ar-diff-toggle`).click();
  await expect(target.locator(`.ar-result[aria-label="${ALPHA}"] .ar-dl[data-kind="add"]`).first()).toBeVisible();
  // A blind ballot mounts only isolated frames. The original task, judge and model chrome stay out.
  await target.locator(".blind-start").click();
  await expect(target.locator(".blind-card")).toHaveCount(3);
  await expect(target.locator(".blind")).not.toContainText("beta-coder");
  await expect(target.locator(".blind .ar-frame").first()).toHaveAttribute("title", "Opción A");
  await expect(target.locator(".blind .ar-frame").first()).toHaveAttribute("sandbox", "allow-scripts");
  await target.locator(".blind-vote").first().click();
  await expect(target.locator(".blind-choice")).toContainText("Has elegido A");
  await expect(target.locator(".blind-card h3").first()).toContainText("coder");
  await target.locator(".blind a.btn").click();
  await target.locator(`.ar-result[aria-label="${GAMMA}"] .ar-pick`).click();
  await expect(target.locator(`.ar-result[aria-label="${GAMMA}"]`)).toHaveAttribute("data-winner", "true");
  await expect(target.locator(`.ar-result[aria-label="${GAMMA}"] .ar-pick`)).toHaveAttribute("aria-pressed", "true");
  await checkAndShoot(target, "results");

  // English: the results re-render in place and keep the vote.
  await target.locator('button[data-lang="en"]:visible').first().click();
  await expect(target.locator("#arena-results-h")).toHaveText("Results");
  await expect(target.locator(`.ar-result[aria-label="${GAMMA}"]`)).toHaveAttribute("data-winner", "true");
  await expect(target.locator(`.ar-result[aria-label="${GAMMA}"] .ar-pick`)).toHaveAttribute("aria-pressed", "true");
  await checkAndShoot(target, "results-en");

  // The history: the leaderboard counts the vote, and the run links back to its results.
  await target.locator('[data-arena-tab="history"]').click();
  await expect(target.locator(".ar-table tbody tr")).toHaveCount(3);
  await expect(target.locator('.ar-table tr[data-first="true"]')).toContainText("gamma-coder");
  await expect(target.locator(".ar-run-link")).toHaveCount(1);
  await checkAndShoot(target, "history");
  await target.locator(".ar-run-link").click();
  await expect(target.locator(".ar-results")).toBeVisible();
  await expect(target.locator(`.ar-result[aria-label="${GAMMA}"]`)).toHaveAttribute("data-winner", "true");
});
test("daily briefs work without starting a race or sending a prompt", async ({ page }) => {
  const started: string[] = [];
  page.on("request", (req) => { if (req.method() === "POST" && req.url().includes("/arena/")) started.push(req.url()); });
  await signIn(page);
  await page.locator('button[data-lang="es"]:visible').first().click();
  await page.goto(new URL("#/arena/FV-001", page.url()).href);
  await expect(page.locator("#ar-task")).toHaveValue(/envío gratuito/);
  await expect(page.locator("#ar-blind")).toBeChecked();
  await expect(page.locator('.ar-choice[data-free="false"] input:checked')).toHaveCount(0);
  await page.locator(".deck-lookup summary").click();
  await page.locator("#ar-deck-id").fill("FV-121");
  await page.locator("#ar-deck-id").press("Enter");
  await expect(page.locator(".deck")).toContainText("FV-120");
  await page.locator("#ar-deck-id").fill("FV-048");
  await page.locator("#ar-deck-id").press("Enter");
  await expect(page).toHaveURL(/#\/arena\/FV-048$/u);
  await expect(page.locator("#ar-task")).toHaveValue(/horas/);
  await page.locator("#ar-task").fill("mi borrador");
  const saved = page.waitForResponse((response) => response.url().endsWith("/app/api/settings") && response.request().method() === "PUT");
  await page.locator('button[data-lang="en"]:visible').first().click();
  expect((await saved).ok()).toBe(true);
  await expect(page.locator("#ar-task")).toHaveValue("mi borrador");
  expect(started).toEqual([]);
});
