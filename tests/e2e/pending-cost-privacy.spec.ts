/**
 * T-PEND-4 and T-PEND-5 drawn in the browser (web spec §3.4, §4 gate "one Playwright test per row",
 * S9a-R2-05). Real hub, embedded gateways on local mocks, temp HOME, no paid call:
 *  - P52: an OpenRouter-shaped provider on a local mock whose answers report `usage.cost` crosses $5 on the
 *    first answer, so the next message opens the spend card in the page before anything is sent; "Parar"
 *    sends nothing more, "Seguir" sends (the HTTP half is tests/web-api-spend-checkpoint.test.ts);
 *  - P53: a session on a local model that fails ends its turn in the page with the error line and never
 *    reaches the cloud mock, although cloud models are offered (the HTTP half is
 *    tests/web-api-local-privacy.test.ts).
 */
import { expect, test, type Page } from "@playwright/test";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { updateAppState } from "../../src/app/app-state.js";
import type { Catalog } from "../../src/catalog/schema.js";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import { PROJECT_ES } from "../../web/i18n-project.js";
import { mint } from "../helpers/app-plane.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
import { apiRig, type ApiRig } from "../helpers/web-api.js";

/** What each fake answer reports it cost: one answer crosses the $5 step. */
const COST_PER_ANSWER_USD = 6;
const PRICED_MODEL = "openrouter/alpha-coder";
const LOCAL_MODEL = "local/qwen-test";
/** Past the guard of a question card. */
const PAST_GUARD_MS = 400;

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const card = (page: Page) => page.locator("#proj-cards .pcard");

/** The test catalog with alpha renamed openrouter, the provider whose `usage.cost` is trusted. */
function withOpenRouter(base: Catalog): Catalog {
  return { ...base, providers: base.providers.map((provider) => (provider.id === "alpha" ? { ...provider, id: "openrouter", keyEnv: "OPENROUTER_API_KEY" } : provider)) };
}

const live = (providerId: string, modelId: string, isFree: boolean): LiveModelInfo => ({
  ref: `${providerId}/${modelId}`, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: isFree ? 0 : 3, outputPer1M: isFree ? 0 : 15,
  isFree, contextLength: 128_000, supportsTools: true, isChinese: false, quality: 0.9, speed: 0.5, keyState: "key", vendor: "acme", createdMs: 0, general: 60,
  coding: 60, confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
});

async function mockUpstream(handler: Parameters<typeof startMockUpstream>[0]): Promise<MockUpstream> {
  const upstream = await startMockUpstream(handler);
  closers.push(() => upstream.close());
  return upstream;
}

/** Opens a trusted project on `model` in the page, signed in like projectRig. */
async function openOn(page: Page, made: ApiRig, model: string): Promise<void> {
  closers.push(made.close);
  const root = await made.folder("proyectos/web");
  await made.trust(root);
  await updateAppState((state) => ({ ...state, projectModels: { ...state.projectModels, [root]: model } }));
  const { pid } = jsonOf(await made.send("POST", "/app/api/projects/open", { path: root })).data as { pid: string };
  await page.goto(`${made.plane.origin}/#k=${await mint(made.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${made.plane.origin}/#/p/${pid}`);
  await page.locator("#proj-prompt").waitFor({ state: "visible" });
}

async function send(page: Page, text: string): Promise<void> {
  await page.locator("#proj-prompt").fill(text);
  await page.locator("#proj-prompt").press("Enter");
}

/** A project on the priced mock, after its first answer crossed $5: the second message opens the card. */
async function pricedAtCheckpoint(page: Page): Promise<MockUpstream> {
  const upstream = await mockUpstream((_req, res) => replyJson(res, 200, { ...chatJson("hecho"), usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, cost: COST_PER_ANSWER_USD } }));
  const catalog = withOpenRouter(testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }));
  const made = await apiRig({ gateway: { dashboardHtml: undefined }, hub: { gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("OPENROUTER_API_KEY") }), usagePath: false }) } });
  await openOn(page, made, PRICED_MODEL);
  await send(page, "uno");
  await expect(page.locator(".turn-summary")).toHaveCount(1);
  expect(upstream.requests).toHaveLength(1);
  await send(page, "dos");
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toHaveAttribute("data-kind", "question/spend-checkpoint");
  await expect(card(page).locator(".pcard-title")).toContainText("$6.00");
  expect(upstream.requests).toHaveLength(1);
  await page.waitForTimeout(PAST_GUARD_MS);
  return upstream;
}

test("the $5 spend card asks before the next request; Parar sends nothing more", { tag: "@P52" }, async ({ page }) => {
  const upstream = await pricedAtCheckpoint(page);
  await card(page).locator('.pcard-opt[data-value="stop"]').click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator(".turn-summary")).toHaveCount(2);
  expect(upstream.requests).toHaveLength(1);
});

test("the $5 spend card: Seguir sends the request", { tag: "@P52" }, async ({ page }) => {
  const upstream = await pricedAtCheckpoint(page);
  await card(page).locator('.pcard-opt[data-value="continue"]').click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.locator(".turn-summary")).toHaveCount(2);
  expect(upstream.requests).toHaveLength(2);
});

test("a local model that fails ends the turn in the page without one cloud request", { tag: "@P53" }, async ({ page }) => {
  const cloud = await mockUpstream((_req, res) => replyJson(res, 200, chatJson("nube")));
  const local = await mockUpstream((req, res) => (req.path.includes("/api/show")
    ? replyJson(res, 200, { capabilities: ["completion", "tools"], model_info: { "qwen.context_length": 32_768 } })
    : replyJson(res, 503, { error: { message: "down" } })));
  const catalog = withOpenRouter(testCatalog({ alpha: cloud.url, beta: cloud.url, local: local.url }));
  const made = await apiRig({
    gateway: { dashboardHtml: undefined },
    hub: {
      gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("OPENROUTER_API_KEY", "BETA_API_KEY") }), usagePath: false }),
      discover: async () => [live("openrouter", "alpha-coder", false), live("beta", "beta-coder", true)],
    },
  });
  // The team's fallback chain is what could leave for the cloud (with the team off nothing falls back at all).
  await updateAppState((state) => ({ ...state, modelTeam: true }));
  await openOn(page, made, LOCAL_MODEL);
  await send(page, "hola");
  await expect(page.locator(".turn-summary")).toHaveCount(1, { timeout: 20_000 });
  // The turn ends on the local model's failure line; no cloud answer reaches the page.
  await expect(page.locator("#proj-log")).toContainText(PROJECT_ES.errorAllFailed);
  await expect(page.locator(".turn-summary")).toContainText("con error");
  await expect(page.locator("#proj-log")).not.toContainText("nube");
  expect(cloud.requests).toHaveLength(0);
  expect(local.requests.length).toBeGreaterThan(0);
});
