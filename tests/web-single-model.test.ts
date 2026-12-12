/**
 * One model for everything on the web too (spec 2026-12-11 Goal 6, Task 10): with "Equipo de modelos" off
 * a web session never falls back to another provider, its /plan-uso planner is the session model, the
 * start model is a free concrete model, and only the tab that answered «Elegir otro modelo» follows the
 * `open-models` action. Real embedded gateways on two mock upstreams (alpha answers or fails, beta counts
 * what reaches it); HOME and FREEVIBE_HOME are a fresh temp folder; no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { PromptWire } from "../src/web/protocol.js";
import { followsAction, ACTION_FOLLOW_MS } from "../web/project/action-follow.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { MODEL, until } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function live(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: 0, outputPer1M: 0, isFree: true,
    contextLength: 200_000, supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor: providerId, general: 50, coding: 50,
    confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true, ...over,
  };
}

/** Beta is the better free model: the team's fallback, advisor and planner would go there. */
const LIVE = [live(MODEL, { coding: 40 }), live("beta/beta-coder", { coding: 90, general: 90 })];
const PLAN_JSON = JSON.stringify({ title: "t", summary: "s", assignments: {}, roleNotes: {}, recommendations: [] });

interface Rig {
  readonly made: ApiRig;
  readonly alpha: MockUpstream;
  readonly beta: MockUpstream;
}

const chatPaths = (upstream: MockUpstream): MockUpstream["requests"] => upstream.requests.filter((request) => request.path.includes("chat/completions"));

async function rig(alphaFails: boolean, reply: () => Record<string, unknown> = () => chatJson("hola")): Promise<Rig> {
  const alpha = await startMockUpstream((_request, res) => {
    if (alphaFails) replyJson(res, 502, { error: { message: "upstream down" } });
    else replyJson(res, 200, reply());
  });
  cleanup.push(alpha.close);
  const beta = await startMockUpstream((_request, res) => { replyJson(res, 200, reply()); });
  cleanup.push(beta.close);
  const made = await apiRig({
    hub: {
      discover: async () => LIVE,
      gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: alpha.url, beta: beta.url }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false }),
    },
  });
  cleanup.push(made.close);
  return { made, alpha, beta };
}

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;

/** Sends `text`, answers the first card with `stop` (the model-failed card) and waits for the turn to end. */
async function failingTurn(made: ApiRig, pid: string): Promise<readonly string[]> {
  expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
  const kinds: string[] = [];
  await until(async () => {
    const state = dataOf<{ pending: readonly PromptWire[]; snapshot?: { running?: boolean } }>(await made.get(`/app/api/projects/${pid}/state`));
    const card = state.pending[0];
    if (card !== undefined) {
      kinds.push(card.kind);
      await made.send("POST", `/app/api/prompts/${card.id}/answer`, { value: "stop" });
      return undefined;
    }
    return kinds.length > 0 && state.snapshot?.running !== true ? true : undefined;
  }, 30_000);
  return kinds;
}

describe("a web session with the team off (one model for everything)", () => {
  it("a web session with the team off never reaches another provider", async () => {
    const { made, alpha, beta } = await rig(true);
    const pid = await made.openTrusted("proyectos/app");
    const kinds = await failingTurn(made, pid);
    expect(kinds).toContain("question/model-failed");
    expect(chatPaths(alpha).length).toBeGreaterThan(0);
    expect(chatPaths(beta)).toHaveLength(0);
  }, 40_000);

  it("with the team on the same failure falls back to beta (the rig can reach it)", async () => {
    const { made, alpha, beta } = await rig(true);
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
    await until(() => (chatPaths(beta).length > 0 ? true : undefined), 30_000);
    expect(chatPaths(alpha).length).toBeGreaterThan(0);
  }, 40_000);

  it("a web /plan-uso with the team off plans on the session model, not the plan's candidate", async () => {
    const { made, alpha, beta } = await rig(false, () => chatJson(PLAN_JSON));
    const pid = await made.openTrusted("proyectos/app");
    const before = { alpha: chatPaths(alpha).length, beta: chatPaths(beta).length };
    expect((await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "custom", text: "máxima calidad, lo mejor" })).status).toBe(200);
    const plannerRequests = [
      ...chatPaths(alpha).slice(before.alpha).map((request) => ({ model: `alpha/${String(request.body.model)}` })),
      ...chatPaths(beta).slice(before.beta).map((request) => ({ model: `beta/${String(request.body.model)}` })),
    ];
    expect(plannerRequests.map((r) => r.model)).toEqual(["alpha/alpha-coder"]);
  });

  it("the session is offered neither ask_advisor nor run_subtask, and no role names another model", async () => {
    const { made, alpha } = await rig(false);
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
    await until(() => (chatPaths(alpha).length > 0 ? true : undefined));
    const tools = ((chatPaths(alpha)[0]?.body.tools ?? []) as Array<{ function?: { name?: string } }>).map((tool) => tool.function?.name);
    expect(tools).toContain("read_file");
    expect(tools).not.toContain("ask_advisor");
    expect(tools).not.toContain("run_subtask");
    const roles = dataOf<{ roles: { role: string; model?: string }[] }>(await made.get(`/app/api/roles?pid=${pid}`)).roles;
    expect(new Set(roles.map((row) => row.model))).toEqual(new Set([MODEL]));
  });

  it("a first open with no model of the project's starts on the best free concrete model and saves it", async () => {
    const { made } = await rig(false);
    const root = await made.folder("proyectos/nuevo");
    await updateAppState((state) => ({ ...state, privacyAck: true, trustedFolders: { ...state.trustedFolders, [root]: true } }));
    const opened = dataOf<{ pid: string }>(await made.send("POST", "/app/api/projects/open", { path: root }));
    const model = dataOf<{ snapshot?: { model: string } }>(await made.get(`/app/api/projects/${opened.pid}/state`)).snapshot?.model;
    expect(model).toBe("beta/beta-coder");
    expect((await readAppState()).projectModels[root]).toBe("beta/beta-coder");
  });

  it("a saved route reopens on a concrete model with the team off", async () => {
    const { made } = await rig(false);
    const root = await made.folder("proyectos/ruta");
    await updateAppState((state) => ({ ...state, modelTeam: false, privacyAck: true, trustedFolders: { ...state.trustedFolders, [root]: true }, projectModels: { ...state.projectModels, [root]: "freevibe/agent" } }));
    const opened = dataOf<{ pid: string }>(await made.send("POST", "/app/api/projects/open", { path: root }));
    const model = dataOf<{ snapshot?: { model: string } }>(await made.get(`/app/api/projects/${opened.pid}/state`)).snapshot?.model;
    expect(model).toBe("beta/beta-coder");
  });
});

describe("an agent route with the team off", () => {
  it("PUT /model refuses Automático with the team off and the session keeps its model; Privado still applies", async () => {
    const { made } = await rig(false);
    const pid = await made.openTrusted("proyectos/app");
    const refused = await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "freevibe/agent", pin: true });
    expect(refused.status).toBe(409);
    expect(refused.text).toContain("Automático y las otras rutas solo existen con Equipo de modelos");
    const model = async (): Promise<string | undefined> => dataOf<{ snapshot?: { model: string } }>(await made.get(`/app/api/projects/${pid}/state`)).snapshot?.model;
    expect(await model()).toBe(MODEL);
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "freevibe/agent-private", pin: true }))).toEqual({ status: "applied" });
    expect(await model()).toBe("freevibe/agent-private");
  });

  it("PUT /model applies Automático with the team on", async () => {
    const { made } = await rig(false);
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "freevibe/agent", pin: true }))).toEqual({ status: "applied" });
  });
});

describe("no free model at all with the team off (R2)", () => {
  /** Discovery finds nothing and the test catalog has no free tools model: there is no start model. */
  async function emptyRig(): Promise<{ made: ApiRig; pid: string }> {
    const made = await apiRig({ hub: { discover: async () => [] } });
    cleanup.push(made.close);
    const root = await made.folder("proyectos/vacio");
    await updateAppState((state) => ({ ...state, privacyAck: true, trustedFolders: { ...state.trustedFolders, [root]: true } }));
    const pid = dataOf<{ pid: string }>(await made.send("POST", "/app/api/projects/open", { path: root })).pid;
    return { made, pid };
  }

  it("a typed message is refused, not sent: the reply says how to pick or connect a model and asks the tab to open the picker", async () => {
    const { made, pid } = await emptyRig();
    const before = made.agent.requests.length;
    const refused = await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" });
    expect(refused.status).toBe(409);
    const error = (jsonOf(refused as never) as { error: { message: { es: string }; detail?: Record<string, unknown> } }).error;
    expect(error.message.es).toContain("No hay ningún modelo gratis listo");
    expect(error.detail).toEqual({ openModels: true });
    expect(made.agent.requests.length).toBe(before);
    // A /command still goes through (it is how the user picks or connects one).
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "/ayuda", clientMsgId: "m2" })).status).toBe(202);
  });

  it("the welcome and the status say there is no model, never «Automático»", async () => {
    const { made, pid } = await emptyRig();
    const state = dataOf<{ welcome?: { noModel?: boolean }; snapshot?: { noModel?: boolean } }>(await made.get(`/app/api/projects/${pid}/state`));
    expect(state.welcome?.noModel).toBe(true);
    expect(state.snapshot?.noModel).toBe(true);
  });

  it("/plan-uso and /advisor/ask send nothing to the route the session holds", async () => {
    const { made, pid } = await emptyRig();
    const before = made.agent.requests.length;
    expect((await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "custom", text: "máxima calidad" })).status).toBe(200);
    const asked = await made.send("POST", `/app/api/projects/${pid}/advisor/ask`, { question: "¿qué hago?" });
    expect(asked.status).toBe(409);
    expect(made.agent.requests.length).toBe(before);
  });
});

describe("the open-models action", () => {
  it("only the tab that answered pick-model follows open-models", () => {
    const now = 100_000;
    const otherTab = { answeredAt: undefined, now };
    const answeringTab = { answeredAt: now - 1_000, now };
    const follows = (tab: { readonly answeredAt: number | undefined; readonly now: number }): boolean => followsAction(tab.answeredAt, tab.now);
    expect(follows(otherTab)).toBe(false);
    expect(follows(answeringTab)).toBe(true);
    // An answer long ago no longer moves the tab.
    expect(follows({ answeredAt: now - ACTION_FOLLOW_MS - 1, now })).toBe(false);
  });
});
