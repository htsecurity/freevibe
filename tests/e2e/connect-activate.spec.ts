/**
 * "Conectar OpenRouter y activar" end to end (web spec §8.4 step 5, §9.2; J2 of the join): a paid OpenRouter
 * model offered while OpenRouter has no key opens the paid card with the connect option; this tab then gets
 * Conectar with the consentId S7's store minted for {pid, ref}; S8's key route checks the key with a fake
 * verifier, saves it, consumes the consent once and switches exactly that project to exactly that model, and
 * the next turn is served by it. A replayed consentId switches nothing. $0: the market list, the verifier
 * and the provider are fakes; a fetch to any other address fails the test.
 */
import { expect, test, type Page } from "@playwright/test";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import type { FetchLike } from "../../src/gateway/upstream.js";
import type { Runtime } from "../../src/lib/runtime.js";
import { clearMarketCache, MARKET_MODELS_URL } from "../../src/models/market-source.js";
import { clearLiveCatalogCache, discoverAllReadyModels } from "../../src/providers/live-catalog.js";
import type { KeyStore } from "../../src/web/admin.js";
import { adminCatalog, OPENROUTER_BASE } from "../helpers/admin-plane.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testConfig, type MockUpstream } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
import { MODEL } from "../helpers/web-hub.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const GOOD = "fvtest-e2e-GOOD-key-0123456789abcdef";
const MARKET_ID = "anthropic/claude-sonnet-4.6";
const REF = `openrouter/${MARKET_ID}`;
const ANSWER = "Respuesta servida por OpenRouter.";
const ALPHA_BASE = "https://alpha.example.com/v1";

/** OpenRouter's public list with one paid coding model (what the picker offers while OpenRouter has no key). */
const MARKET = {
  data: [{ id: MARKET_ID, name: "Anthropic: Claude Sonnet 4.6", context_length: 1_000_000, supported_parameters: ["tools"], pricing: { prompt: "0.000003", completion: "0.000015" } }],
};

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Any address the test did not script is a failure, never a real request. */
const unscripted = (url: string): never => {
  throw new Error(`unscripted fetch: ${url}`);
};

let rig: ProjectRig | undefined;
let upstream: MockUpstream | undefined;
let storedKey: string | undefined;
let saved: string[] = [];
let verifierCalls = 0;

const runtime = (): Promise<Runtime> => Promise.resolve({
  catalog: adminCatalog(),
  config: testConfig(),
  keys: { ...keysFor("ALPHA_API_KEY"), ...(storedKey !== undefined ? { OPENROUTER_API_KEY: { value: storedKey, source: "file" as const } } : {}) },
});

const keyStore: KeyStore = {
  async save(provider, values) {
    saved = [...saved, provider.id];
    storedKey = values["OPENROUTER_API_KEY"];
  },
  remove: async () => ({ removed: [], fromEnv: [] }),
  saveCustom: async () => undefined,
  removeCustom: async () => undefined,
  storedNames: () => Promise.resolve(new Set(storedKey !== undefined ? ["ALPHA_API_KEY", "OPENROUTER_API_KEY"] : ["ALPHA_API_KEY"])),
};

/** The fake verifier: OpenRouter's /key answers for GOOD only. */
const verifier: FetchLike = async (url, init) => {
  if (url !== `${OPENROUTER_BASE}/key`) return unscripted(url);
  verifierCalls += 1;
  const auth = new Headers(init.headers).get("authorization") ?? "";
  return auth.endsWith(GOOD) ? json({ data: { limit: null, usage: 0, is_free_tier: false } }) : json({ error: { message: "invalid key" } }, 401);
};

/** The project's gateway: OpenRouter and ALPHA both reach the local fake provider. */
const providerFetch = (target: MockUpstream): FetchLike => async (url, init) => {
  for (const base of [OPENROUTER_BASE, ALPHA_BASE]) {
    if (url.startsWith(base)) return fetch(`${target.url}${url.slice(base.length)}`, init);
  }
  return unscripted(url);
};

/** Fills the market index the way a discovery does, from the scripted list. */
async function seedMarket(): Promise<void> {
  const market: FetchLike = async (url) => (url === MARKET_MODELS_URL ? json(MARKET) : url.startsWith(MARKET_MODELS_URL) ? json({ data: [] }) : unscripted(url));
  await discoverAllReadyModels({ catalog: adminCatalog(), config: testConfig(), keys: {} }, { fetchImpl: market, forceRefresh: true });
}

test.beforeEach(async () => {
  storedKey = undefined;
  saved = [];
  verifierCalls = 0;
  upstream = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson(ANSWER)));
  await seedMarket();
});

test.afterEach(async () => {
  await rig?.close();
  rig = undefined;
  await upstream?.close();
  upstream = undefined;
  clearLiveCatalogCache();
  clearMarketCache();
});

async function openRig(page: Page, target: MockUpstream): Promise<ProjectRig> {
  return projectRig(page, [], {
    hub: {
      gatewayFactory: () => startEmbeddedGateway({ load: runtime, fetchImpl: providerFetch(target), usagePath: false }),
    },
    plane: { admin: { runtime, keyStore, fetchImpl: verifier, shells: () => Promise.resolve([]) } },
  });
}

async function chooseOffer(page: Page): Promise<void> {
  await page.locator("#ctl-model").click();
  await page.locator("#mp-see-all").click();
  await page.locator(`#mp-body .mp-opt[data-ref="${REF}"]`).click();
}

test("Conectar OpenRouter y activar saves the key, switches the bound model once, and the next turn uses it", { tag: ["@P24", "@P35"] }, async ({ page }) => {
  const target = upstream as MockUpstream;
  rig = await openRig(page, target);
  const consentIds: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/app/api/providers/openrouter/key")) consentIds.push(String((request.postDataJSON() as { consentId?: string }).consentId));
  });

  await chooseOffer(page);
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  const connect = card.locator('.pcard-opt[data-value="activate"]');
  await expect(connect).toHaveText(/Conectar OpenRouter y activar/u);
  // Nothing switches before the key: the project still runs its model.
  await expect(page.locator("#ctl-model-value")).not.toContainText("sonnet", { ignoreCase: true });
  await page.waitForTimeout(400);
  await page.mouse.move(10, 10);
  await connect.click();

  const dialog = page.locator("#key-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#kd-title")).toContainText("OpenRouter");
  await page.locator("#kd-key").fill(GOOD);
  await page.locator("#kd-save").click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#proj-banner")).toContainText("El proyecto ya usa el modelo que elegiste.");
  expect(saved).toEqual(["openrouter"]);
  expect(verifierCalls).toBe(1);
  expect(consentIds).toHaveLength(1);

  // The banner can show before the restarted session's snapshot does: poll /state rather than read it once.
  const api = rig.api;
  const pid = rig.pid;
  await expect.poll(async () => (jsonOf(await api.get(`/app/api/projects/${pid}/state`)).data as { snapshot?: { model?: string } }).snapshot?.model).toBe(REF);
  expect(rig.api.recorded.join("\n")).not.toContain(GOOD);

  // The next turn goes to OpenRouter with the saved key and the bound model.
  await page.locator("#proj-prompt").fill("hola");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: ANSWER })).toBeVisible();
  const sent = target.requests.filter((request) => request.path.endsWith("/chat/completions")).at(-1);
  expect(sent?.body["model"]).toBe(MARKET_ID);
  expect(String(sent?.headers["authorization"])).toBe(`Bearer ${GOOD}`);

  // The consentId was single use: a replay saves the key again but switches nothing.
  const replay = await rig.api.send("POST", "/app/api/providers/openrouter/key", { values: { OPENROUTER_API_KEY: GOOD }, consentId: consentIds[0] });
  expect(replay.status).toBe(200);
  expect((jsonOf(replay).data as { consent?: string }).consent).toBe("expired");
});

test("Cancelar on the connect card opens nothing and leaves the project's model", { tag: "@P24" }, async ({ page }) => {
  rig = await openRig(page, upstream as MockUpstream);
  await chooseOffer(page);
  const card = page.locator("#proj-cards .pcard");
  await expect(card).toBeVisible();
  await page.waitForTimeout(400);
  await page.mouse.move(10, 10);
  await card.locator('.pcard-opt[data-value="cancel"]').click();
  await expect(card).toHaveCount(0);
  await expect(page.locator("#key-dialog")).toBeHidden();
  const state = jsonOf(await rig.api.get(`/app/api/projects/${rig.pid}/state`)).data as { snapshot?: { model?: string } };
  expect(state.snapshot?.model).toBe(MODEL);
  expect(saved).toEqual([]);
});
