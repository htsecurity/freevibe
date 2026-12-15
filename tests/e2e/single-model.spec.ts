/**
 * The web's one-model default (spec 2026-12-11 simple models, Task 10): with «Equipo de modelos» off the
 * picker offers no Automático route, keeps Privado in «Ver todos», and lists «En tu ordenador» from
 * GET /models/local with an unusable model dimmed and its reason; Ajustes › Modelos turns the team on, and
 * the picker then offers Automático again. With no free model at all (R2) the welcome and the Modelo control
 * say so, a typed message opens the picker instead of being sent, and picking a model ends that state in
 * place. Real hub, scripted model, a fake Ollama
 * on loopback; no paid call.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Page } from "@playwright/test";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { readAppState, updateAppState } from "../../src/app/app-state.js";
import type { LiveModelInfo } from "../../src/providers/live-catalog.js";
import { mint } from "../helpers/app-plane.js";
import { keysFor, testCatalog, testConfig } from "../helpers/fixtures.js";
import { jsonOf } from "../helpers/raw-http.js";
import { apiRig } from "../helpers/web-api.js";
import { projectRig, type ProjectRig } from "./project-rig.js";

const GB = 1024 ** 3;
const closers: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** Ollama stand-in: one tools model, one without tools. */
async function fakeOllama(): Promise<number> {
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/tags") {
        res.end(JSON.stringify({ models: [{ name: "qwen3:8b", size: GB }, { name: "tiny:1b", size: GB }] }));
        return;
      }
      const name = (JSON.parse(body || "{}") as { model?: string }).model;
      res.end(JSON.stringify({ capabilities: name === "tiny:1b" ? ["completion"] : ["completion", "tools"], model_info: {} }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as AddressInfo).port;
}

/** A discovered free tools model on a ready provider. */
function free(ref: string): LiveModelInfo {
  const [providerId = "", modelId = ""] = ref.split("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: providerId, general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
  };
}

async function rigWithOllama(page: Page): Promise<ProjectRig> {
  const port = await fakeOllama();
  // The test catalog's Ollama provider (`local`) listens on port 9; the shipped one on 11434.
  const fetchImpl = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    fetch(String(input).replace(/127\.0\.0\.1:(?:11434|9)(?=\/)/u, `127.0.0.1:${port}`), init);
  const rig = await projectRig(page, [], { plane: { localModels: { fetchImpl, owner: async () => "me" } } });
  closers.push(rig.close);
  return rig;
}

test("team off: the picker has no Automático, keeps Privado in Ver todos, and lists the computer's models", async ({ page }) => {
  await rigWithOllama(page);
  await page.locator("#ctl-model").click();
  const picker = page.locator("#model-picker");
  await expect(picker).toBeVisible();
  await expect(picker.locator('.mp-group[aria-label="En tu ordenador"]')).toBeVisible();
  await expect(picker.locator('.mp-opt[data-ref="freevibe/agent"]')).toHaveCount(0);
  const usable = picker.locator('.mp-opt[data-local="1"]').filter({ hasText: "qwen3:8b" });
  await expect(usable).not.toHaveAttribute("aria-disabled", "true");
  const unusable = picker.locator('.mp-opt[data-local="1"]').filter({ hasText: "tiny:1b" });
  await expect(unusable).toHaveAttribute("aria-disabled", "true");
  await expect(unusable).toContainText("no sabe usar herramientas");
  await page.locator("#mp-see-all").click();
  await expect(picker.locator('.mp-opt[data-ref="freevibe/agent-private"]')).toBeVisible();
  await expect(picker.locator('.mp-opt[data-ref="freevibe/agent"]')).toHaveCount(0);
});

test("Ajustes › Modelos turns the model team on; the picker then offers Automático", async ({ page }) => {
  const rig = await rigWithOllama(page);
  await page.goto(`${rig.origin}/#/ajustes/modelos`);
  const team = page.locator("#ms-team");
  await expect(team).not.toBeChecked();
  await team.check();
  await expect(page.locator("#ms-team-note")).toHaveText("Equipo de modelos activado: cada rol puede usar otro modelo y, si uno falla, responde otro.");
  await expect.poll(async () => (await readAppState()).modelTeam).toBe(true);
  await page.goto(`${rig.origin}/#/p/${rig.pid}`);
  await page.locator("#ctl-model").click();
  await expect(page.locator('#model-picker .mp-opt[data-ref="freevibe/agent"]')).toContainText("Automático (recomendado)");
});

test("team off with no free model (R2): the welcome and the Modelo control say so, and a typed message opens the picker and stays in the box, and picking a model ends it", async ({ page }) => {
  // Discovery finds nothing, the test catalog has no free tools model and the project has no saved model: no model to run.
  let found: readonly LiveModelInfo[] = [];
  const api = await apiRig({ gateway: { dashboardHtml: undefined }, hub: { discover: async () => found } });
  closers.push(api.close);
  const root = await api.folder("proyectos/vacio");
  await updateAppState((state) => ({ ...state, privacyAck: true, trustedFolders: { ...state.trustedFolders, [root]: true } }));
  const pid = (jsonOf(await api.send("POST", "/app/api/projects/open", { path: root })).data as { pid: string }).pid;
  await page.goto(`${api.plane.origin}/#k=${await mint(api.plane)}`);
  await page.locator('[data-page="home"]').waitFor({ state: "visible" });
  await page.goto(`${api.plane.origin}/#/p/${pid}`);
  await expect(page.locator("#welcome-no-model")).toHaveText("Escribe lo que necesitas con tus palabras. Puedes partir de uno de estos ejemplos.");
  await expect(page.locator("#agent-trigger")).toContainText("Elegir mi IA");
  await expect(page.locator("#ctl-model")).toBeHidden();
  await expect(page.locator("#ctl-cost")).toBeHidden();
  const before = api.agent.requests.length;
  await page.locator("#proj-prompt").fill("hola");
  await page.locator("#proj-prompt").press("Enter");
  await expect(page.locator("#agent-choices")).toBeVisible();
  await expect(page.locator("#proj-prompt")).toHaveValue("hola");
  expect(api.agent.requests).toHaveLength(before);
  await page.locator("#proj-agent-freevibe").click();
  await expect(page.locator("#model-picker")).toBeVisible();
  await expect(page.locator("#proj-prompt")).toHaveValue("hola");
  expect(api.agent.requests.length).toBe(before);
  // A free model turns up (Actualizar re-runs discovery); picking it ends R2 in place: the welcome card, read
  // once from GET /state, follows the status frame.
  found = [free("alpha/alpha-coder")];
  await page.locator("#mp-refresh").click();
  await page.locator('#mp-body .mp-opt[data-ref="alpha/alpha-coder"]').click();
  await expect(page.locator("#model-picker")).toBeHidden();
  await expect(page.locator("#ctl-model")).toBeVisible();
  await expect(page.locator("#ctl-model")).not.toContainText("Sin modelo");
  await expect(page.locator("#proj-prompt")).toHaveValue("hola");
  expect(api.agent.requests).toHaveLength(before);
  await expect(page.locator("#welcome-no-model")).toHaveCount(0);
  await expect(page.locator(".welcome-card")).toBeVisible();
  await expect(page.locator(".welcome-card")).not.toContainText("Sin modelo");
});

test("team off: a role saved in Ajustes › Modelos shows as saved and says it applies with the model team", async ({ page }) => {
  const rig = await projectRig(page, [], { hub: { discover: async () => [free("alpha/alpha-coder"), free("beta/beta-coder")] } });
  closers.push(rig.close);
  await page.goto(`${rig.origin}/#/ajustes/modelos`);
  await page.locator("#model-advanced > summary").click();
  const select = page.locator('select[data-role="architect"]');
  await select.selectOption("beta/beta-coder");
  await expect(page.locator("#roles-note")).toHaveText("Guardado.");
  await expect(page.locator('.role-row[data-role="architect"] .role-model')).toContainText("beta-coder · gratis · manual · se aplica con Equipo de modelos");
  await expect(select).toHaveValue("beta/beta-coder");
  await expect(page.locator('.role-row[data-role="coder"] .role-model')).not.toContainText("Equipo de modelos");
});

/** No local server may be reached: every listing request is refused (Ollama "off"), so nothing leaves for 11434. */
const refused = async (): Promise<Response> => {
  throw new TypeError("fetch failed: connection refused");
};

test("team off, Ollama off: «En tu ordenador» says so in one row that cannot be picked", async ({ page }) => {
  const rig = await projectRig(page, [], { plane: { localModels: { fetchImpl: refused, owner: async () => "me" } } });
  closers.push(rig.close);
  await page.locator("#ctl-model").click();
  const group = page.locator('#model-picker .mp-group[aria-label="En tu ordenador"]');
  await expect(group).toBeVisible();
  const reason = group.locator("#mp-local-reason");
  await expect(reason).toHaveText("Ollama no está en marcha · ábrelo y vuelve a /modelo");
  await expect(reason).toHaveAttribute("aria-disabled", "true");
  await reason.click({ force: true });
  await expect(page.locator("#model-picker")).toBeVisible();
});

test("team off, another user's Ollama: «En tu ordenador» says whose it is", async ({ page }) => {
  const rig = await projectRig(page, [], { plane: { localModels: { fetchImpl: refused, owner: async () => "other" } } });
  closers.push(rig.close);
  await page.locator("#ctl-model").click();
  const reason = page.locator('#model-picker .mp-group[aria-label="En tu ordenador"] #mp-local-reason');
  await expect(reason).toHaveText("Ollama lo usa otro usuario de este ordenador");
  await expect(reason).toHaveAttribute("aria-disabled", "true");
});

test("no local server on: «En tu ordenador» is left out, with no reason row", async ({ page }) => {
  const rig = await projectRig(page, [], {
    plane: { localModels: { fetchImpl: refused, owner: async () => "me" } },
    hub: {
      discover: async () => [free("alpha/alpha-coder")],
      gatewayFactory: () => startEmbeddedGateway({
        load: async () => ({ config: testConfig({ disabledProviders: ["local"] }), catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }),
        usagePath: false,
      }),
    },
  });
  closers.push(rig.close);
  await page.locator("#ctl-model").click();
  await expect(page.locator('#model-picker .mp-opt[data-ref="alpha/alpha-coder"]').first()).toBeVisible();
  await expect(page.locator('#model-picker .mp-group[aria-label="En tu ordenador"]')).toHaveCount(0);
  await expect(page.locator("#mp-local-reason")).toHaveCount(0);
});

test("an upgraded customised team: the welcome says once that it stays on, and app.json loses the flag", async ({ page }) => {
  const rig = await projectRig(page, [], { beforeOpen: () => updateAppState((state) => ({ ...state, modelTeam: true, modelTeamNotice: true })).then(() => undefined) });
  closers.push(rig.close);
  await expect(page.locator("#welcome-team-kept")).toHaveText("Tu equipo de modelos sigue activado; desactívalo en /ajustes → Avanzado");
  await expect.poll(async () => (await readAppState()).modelTeamNotice).toBeUndefined();
  expect((await readAppState()).modelTeam).toBe(true);
  // Cleared on the server, the line the page already drew stays until the page is opened again.
  await expect(page.locator("#welcome-team-kept")).toBeVisible();
  await page.reload();
  await expect(page.locator(".welcome-card")).toBeVisible();
  await expect(page.locator("#welcome-team-kept")).toHaveCount(0);
});

test("a free model whose provider writes «(free)» reads «Alpha Coder · gratis» on the welcome card, once", async ({ page }) => {
  const named: LiveModelInfo = { ...free("alpha/alpha-coder"), displayName: "Alpha Coder (free)" };
  const rig = await projectRig(page, [], { hub: { discover: async () => [named] } });
  closers.push(rig.close);
  const card = page.locator(".welcome-card");
  await expect(card).toContainText("Alpha Coder · gratis");
  await expect(card).not.toContainText("(free)");
});
