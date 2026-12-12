/**
 * The S7 parity rows in the browser that models-s7 and settings-s7 do not already cover (web spec §4.2,
 * §4.6, §11 S7 E2E): the picker's search finds exactly what the TUI's /modelo search finds on the same
 * catalog fixture ("gratis", "chino"; P24, P96); a cap stops the scripted upstream at the cap and the status
 * line shows spend and cap (P74, P77); the goal starts a turn (P73); the statistics count the turn (P75);
 * the private route (P26); a model choice stays per project (P85); the advisor answers one question (P32,
 * API; the browser field is tested in review2-s7.spec.ts). Real hub, scripted model, temp HOME; no network, no paid call.
 */
import { expect, test, type Page } from "@playwright/test";
import { chooseModel, type ModelSelectApp } from "../../src/app/commands/model-select.js";
import { clearLiveModelPrices, registerLiveModelPrice } from "../../src/agent/orchestrator/pricing.js";
import { readAppState } from "../../src/app/app-state.js";
import type { Runtime } from "../../src/lib/runtime.js";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import { filterSearchItems, type SearchChoicePrompt } from "../../src/tui/search-select.js";
import { catalog, viewContext } from "../app-views-fixtures.js";
import { chatJson, testConfig } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
import { MODEL, scripted, type ChatBody } from "../helpers/web-hub.js";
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

const FREE = { isFree: true, inputPer1M: 0, outputPer1M: 0 } as const;
const CATALOG: readonly LiveModelInfo[] = [
  live(MODEL, FREE),
  live("alpha/alpha-pro"),
  live("beta/beta-coder", { ...FREE, isChinese: true, isNew: true }),
  live("beta/beta-max", { isChinese: true, inputPer1M: 0.3, outputPer1M: 1.2 }),
  live("gamma/gamma-think", { ...FREE, reasoning: true, vendor: "zeta" }),
];

const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function rigWith(page: Page, list: readonly LiveModelInfo[]): Promise<ProjectRig> {
  const rig = await projectRig(page, [], { hub: { discover: async () => list } });
  closers.push(rig.close);
  return rig;
}

/** The refs the TUI's /modelo search page keeps for `query` (its own items and filter, a fake screen). */
async function tuiSearch(list: readonly LiveModelInfo[], query: string): Promise<string[]> {
  const searches: SearchChoicePrompt<string | undefined>[] = [];
  const runtime: Runtime = { catalog, config: testConfig(), keys: {} };
  const app: ModelSelectApp = {
    view: () => viewContext(120, "es"),
    commit: () => undefined,
    restartGateway: async () => undefined,
    roleAssignments: () => ({}),
    state: { modelTeam: true },
    chooseModel: async () => undefined,
    discoverModels: async () => list,
    localModels: async () => ({ running: false, models: [] }),
    setModelTeam: async () => undefined,
    gateway: { runtime: () => runtime, localInfo: () => undefined },
    session: { model: () => MODEL },
    screen: {
      readLine: async () => undefined,
      choose: async (prompt) => prompt.cancelValue,
      searchChoose: async <T>(prompt: SearchChoicePrompt<T>): Promise<T> => {
        searches.push(prompt as SearchChoicePrompt<string | undefined>);
        return prompt.cancelValue;
      },
    },
  };
  await chooseModel(app, query, { now: Date.now(), market: () => undefined, openUrl: () => false });
  const prompt = searches[0];
  if (prompt === undefined) throw new Error("the TUI did not open its search page");
  return filterSearchItems(prompt.items, query).flatMap((item) => (item.value !== undefined ? [item.value] : []));
}

/** Opens the cost popover once the page knows its project (the summary has loaded). */
async function openCost(page: Page): Promise<void> {
  await page.locator("#ctl-cost").click();
  await expect(page.locator("#cost-summary")).toContainText("Gastado");
}

async function webSearch(page: Page, word: string): Promise<string[]> {
  await page.locator("#ctl-model").click();
  await page.locator("#mp-see-all").click();
  const answered = page.waitForResponse((response) => response.url().endsWith("/app/api/models/search"));
  await page.locator(`#mp-chips [data-word='${word}']`).click();
  await answered;
  await expect(page.locator("#mp-search")).toHaveValue(word);
  const refs = await page.locator("#mp-body .mp-opt").evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.ref ?? ""));
  await page.keyboard.press("Escape");
  return refs;
}

for (const word of ["gratis", "chino"] as const) {
  test(`picker search «${word}» finds what the TUI's /modelo search finds on the same catalog`, { tag: ["@P24", "@P96"] }, async ({ page }) => {
    const rig = await rigWith(page, CATALOG);
    const web = await webSearch(page, word);
    const tui = await tuiSearch(CATALOG, word);
    expect(tui.length).toBeGreaterThan(0);
    expect([...web].sort()).toEqual([...tui].sort());
    expect(rig.pid).toMatch(/^[0-9a-f]{16}$/u);
  });
}

test("«gratis» and «chino» are different subsets (the fixture tells them apart)", { tag: ["@P96"] }, async () => {
  const free = await tuiSearch(CATALOG, "gratis");
  const chinese = await tuiSearch(CATALOG, "chino");
  expect(free).toContain(MODEL);
  expect(chinese).not.toContain(MODEL);
  expect(chinese).toContain("beta/beta-max");
  expect(free).not.toContain("beta/beta-max");
});

test("a cap stops the scripted upstream at the cap; the status line shows spend and cap", { tag: ["@P74", "@P77"] }, async ({ page }) => {
  // $1 per answer (7 + 3 tokens at $100 000 per 1M): a $1.50 cap lets two answers through, never a third.
  const price = { inputPer1M: 100_000, outputPer1M: 100_000, isFree: false, quality: 3, speed: 3, supportsEffort: false };
  for (const ref of [MODEL, "alpha/mock"]) registerLiveModelPrice(ref, price);
  closers.push(async () => clearLiveModelPrices());
  const rig = await rigWith(page, [live(MODEL, { inputPer1M: 100_000, outputPer1M: 100_000 })]);
  const reads = Array.from({ length: 6 }, (_, index) => ({ name: "list_files", args: { path: ".", n: index } }));
  rig.api.setReply(scripted(reads));

  await openCost(page);
  await page.locator("#cost-cap").fill("1,5");
  await page.locator("#cost-cap-form button[type='submit']").click();
  await expect(page.locator("#ctl-cost-value")).toContainText("/ $1,50");
  await page.keyboard.press("Escape");

  await page.locator("#proj-prompt").fill("revisa el proyecto");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator("#proj-status")).toContainText("$2,00 de $1,50", { timeout: 15_000 });
  await expect.poll(async () => (jsonOf(await rig.api.get(`/app/api/projects/${rig.pid}/state`)).data as { turn?: unknown }).turn ?? null, { timeout: 15_000 }).toBeNull();
  expect(rig.api.agent.requests.length).toBe(2);
  await expect(page.locator("#ctl-cost-value")).toContainText("~$2,00 / $1,50");
});

test("the goal saves and «Empezar ahora» starts a turn with it", { tag: "@P73" }, async ({ page }) => {
  const rig = await rigWith(page, CATALOG);
  await openCost(page);
  await page.locator("#cost-goal").fill("Añadir un formulario de contacto");
  await page.locator("#cost-goal-start").check();
  await page.locator("#cost-goal-form button[type='submit']").click();
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  const sent = rig.api.agent.requests.flatMap((request) => (request.body as ChatBody).messages.filter((message) => message.role === "user").map((message) => JSON.stringify(message.content)));
  expect(sent.some((text) => text.includes("Añadir un formulario de contacto"))).toBe(true);
  await page.locator("#ctl-cost").click();
  await expect(page.locator("#cost-goal")).toHaveValue("Añadir un formulario de contacto");
});

test("the statistics count the session's requests", { tag: "@P75" }, async ({ page }) => {
  await rigWith(page, CATALOG);
  await page.locator("#proj-prompt").fill("hola");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator(".msg-ai").filter({ hasText: "Hecho." })).toBeVisible();
  await page.locator("#ctl-cost").click();
  await expect(page.locator("#cost-stats")).toContainText("1 peticiones");
});

test("the private route is in the picker and runs the session on agent-private", { tag: "@P26" }, async ({ page }) => {
  const rig = await rigWith(page, CATALOG);
  await page.locator("#ctl-model").click();
  await page.locator("#mp-see-all").click();
  const route = page.locator('#mp-body .mp-opt[data-ref="freevibe/agent-private"]');
  await expect(route).toContainText("proveedores que no entrenan");
  // = /privado: `POST /private` pins the route (S7-R2-03), and offers IA local when no local model is ready.
  const post = page.waitForRequest((request) => request.url().endsWith(`/projects/${rig.pid}/private`) && request.method() === "POST");
  await route.click();
  expect((await post).postDataJSON()).toEqual({});
  await expect.poll(async () => (jsonOf(await rig.api.get(`/app/api/projects/${rig.pid}/state`)).data as { snapshot?: { model?: string } }).snapshot?.model).toBe("freevibe/agent-private");
  // The pin is saved for this project too (and written before the rig's temp HOME goes away).
  await expect.poll(async () => Object.values((await readAppState()).projectModels)).toContain("freevibe/agent-private");
});

test("a model chosen in one project leaves another project's model alone", { tag: "@P85" }, async ({ page }) => {
  const rig = await rigWith(page, CATALOG);
  const other = await rig.api.openTrusted("proyectos/otro");
  await page.locator("#ctl-model").click();
  await page.locator('#mp-body .mp-opt[data-ref="beta/beta-coder"]').click();
  await expect(page.locator("#ctl-model-value")).toContainText("beta-coder");
  const modelOf = async (pid: string): Promise<string | undefined> => (jsonOf(await rig.api.get(`/app/api/projects/${pid}/state`)).data as { snapshot?: { model?: string } }).snapshot?.model;
  expect(await modelOf(rig.pid)).toBe("beta/beta-coder");
  expect(await modelOf(other)).toBe(MODEL);
});

test("the advisor answers one question on the project's gateway (API; the browser field is in review2-s7.spec.ts)", { tag: "@P32" }, async ({ page }) => {
  const rig = await rigWith(page, CATALOG);
  rig.api.setReply(() => chatJson("Empieza por los tests."));
  const response = await rig.api.send("POST", `/app/api/projects/${rig.pid}/advisor/ask`, { question: "¿Por dónde empiezo?" });
  expect(response.status).toBe(200);
  expect(JSON.stringify(jsonOf(response).data)).toContain("Empieza por los tests.");
});
