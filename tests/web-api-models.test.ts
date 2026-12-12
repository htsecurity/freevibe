/**
 * S7's routes over HTTP (web spec §2.4, §8, S7 unit and security): a paid model, a paid coder role and a
 * plan never apply without their confirming answer (app.json and the session model unchanged); cancel
 * leaves the model; the cap survives a reopen; the search finds what the TUI filter finds; a goal that
 * reads as a command is refused; a busy project answers 409. Real embedded gateways on one scripted mock
 * upstream; HOME and FREEVIBE_HOME are a fresh temp folder; no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import { filterModels } from "../src/agent/service/model-search.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { ModelListWire } from "../src/web/model-list.js";
import type { PromptWire } from "../src/web/protocol.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { jsonOf } from "./helpers/raw-http.js";
import { MODEL, scripted, until } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function model(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "alpha", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId.toUpperCase(), modelId, displayName: modelId, inputPer1M: 1.5, outputPer1M: 6, isFree: false, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: Date.now(), general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

const FREE = model(MODEL, { isFree: true, inputPer1M: 0, outputPer1M: 0 });
const PAID = model("alpha/alpha-pro");
const CHINESE = model("beta/beta-coder", { isFree: true, inputPer1M: 0, outputPer1M: 0, isChinese: true });
const LIVE = [FREE, PAID, CHINESE];

async function rig(reply = scripted([])): Promise<ApiRig> {
  const made = await apiRig({ reply, hub: { discover: async () => LIVE } });
  cleanup.push(made.close);
  return made;
}

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
interface Awaiting { readonly status: "awaiting-consent"; readonly promptId: string; readonly prompt: PromptWire }

async function sessionModel(made: ApiRig, pid: string): Promise<string | undefined> {
  const state = dataOf<{ snapshot?: { model: string } }>(await made.get(`/app/api/projects/${pid}/state`));
  return state.snapshot?.model;
}

async function answer(made: ApiRig, promptId: string, value: string): Promise<number> {
  return (await made.send("POST", `/app/api/prompts/${promptId}/answer`, { value })).status;
}

describe("PUT /model", () => {
  it("a free model applies at once and is pinned", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const response = await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "beta/beta-coder", pin: true });
    expect(response.status).toBe(200);
    expect(dataOf(response)).toEqual({ status: "applied" });
    expect(await sessionModel(made, pid)).toBe("beta/beta-coder");
  });

  it("a paid model never applies without the answer: the session and app.json keep the old model", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const before = await readAppState();
    const response = await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: PAID.ref, pin: true });
    const data = dataOf<Awaiting>(response);
    expect(data.status).toBe("awaiting-consent");
    expect(data.prompt.kind).toBe("consent/paid-model");
    expect(await sessionModel(made, pid)).toBe(MODEL);
    expect((await readAppState()).projectModels).toEqual(before.projectModels);
    // Cancel leaves it unchanged too.
    expect(await answer(made, data.promptId, "cancel")).toBe(200);
    expect(await sessionModel(made, pid)).toBe(MODEL);
    expect((await readAppState()).projectModels).toEqual(before.projectModels);
  });

  it("activate switches to the paid model", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const data = dataOf<Awaiting>(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: PAID.ref, pin: true }));
    expect(await answer(made, data.promptId, "activate")).toBe(200);
    await until(async () => ((await sessionModel(made, pid)) === PAID.ref ? true : undefined));
    // S7-R2-09: the session switches before the pin is saved; the test ends only once app.json has it, so the
    // rig's teardown never removes HOME under a write still in flight (ENOTEMPTY).
    const root = await made.folder("proyectos/app");
    await until(async () => ((await readAppState()).projectModels[root] === PAID.ref ? true : undefined));
  });

  it("an invalid ref is 400 and names only the field", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const response = await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "no spaces/allowed", pin: true });
    expect(response.status).toBe(400);
    expect(response.text).not.toContain("no spaces");
  });
});

describe("effort, budget and goal", () => {
  it("effort is saved; an unknown level is 400", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/effort`, { effort: "max" }))).toEqual({ effort: "max" });
    expect((await readAppState()).effort).toBe("max");
    expect((await made.send("PUT", `/app/api/projects/${pid}/effort`, { effort: "ultra" })).status).toBe(400);
  });

  it("the cap is set, survives closing and reopening the project, and null removes it", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/budget`, { usd: 3.5 }))).toEqual({ spentUsd: 0, budgetUsd: 3.5 });
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    const again = await made.openTrusted("proyectos/app");
    expect(dataOf<{ budgetUsd?: number }>(await made.get(`/app/api/projects/${again}/spending`)).budgetUsd).toBe(3.5);
    expect(dataOf(await made.send("PUT", `/app/api/projects/${again}/budget`, { usd: null }))).toEqual({ spentUsd: 0, budgetUsd: null });
    expect((await readAppState()).budgetUsd).toBeUndefined();
    expect((await made.send("PUT", `/app/api/projects/${again}/budget`, { usd: 10_001 })).status).toBe(400);
  });

  it("a goal that reads as a command cannot start: 409, nothing saved", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const response = await made.send("PUT", `/app/api/projects/${pid}/goal`, { goal: "!rm -rf build", start: true });
    expect(response.status).toBe(409);
    expect((await readAppState()).goal).toBeUndefined();
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/goal`, { goal: "arregla los tests", start: false }))).toEqual({ goal: "arregla los tests", started: false });
    expect((await readAppState()).goal).toBe("arregla los tests");
  });
});

/** A provider-side router: a different model answers each time (isRouterId). */
const ROUTER = model("alpha/kilo-auto/free", { isFree: true, inputPer1M: 0, outputPer1M: 0, coding: 95, general: 95 });

describe("the model list and search", () => {
  it("GET /models with the team off lists no route and no router", async () => {
    const made = await apiRig({ hub: { discover: async () => [...LIVE, ROUTER] } });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/app");
    const body = dataOf<ModelListWire>(await made.get(`/app/api/models?pid=${pid}`));
    expect(body.routes).toEqual([]);
    expect(body.recommended.length).toBeGreaterThan(0);
    expect(body.recommended.map((item) => item.model.ref)).not.toContain(ROUTER.ref);
    // R18: the router stays findable in the search (Más modelos…), still with no route.
    const found = dataOf<ModelListWire>(await made.send("POST", "/app/api/models/search", { q: "auto", pid }));
    expect(found.models.map((row) => row.ref)).toContain(ROUTER.ref);
    expect(found.routes).toEqual([]);
    // With the team on the same list recommends the router and offers the routes.
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const team = dataOf<ModelListWire>(await made.get(`/app/api/models?pid=${pid}`));
    expect(team.recommended.map((item) => item.model.ref)).toContain(ROUTER.ref);
    expect(team.routes.map((route) => route.ref)).toContain("freevibe/agent");
  });

  it("lists routes, rows and recommendations for the project", async () => {
    const made = await rig();
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const pid = await made.openTrusted("proyectos/app");
    const list = dataOf<ModelListWire>(await made.get(`/app/api/models?pid=${pid}`));
    expect(list.routes.map((route) => route.ref)).toContain("freevibe/agent");
    expect(list.routes.find((route) => route.ref === "freevibe/agent-local")?.enabled).toBe(false);
    expect(list.models.map((row) => row.ref)).toEqual(LIVE.map((item) => item.ref));
    expect(list.current).toBe(MODEL);
  });

  it.each(["gratis", "chino", "premium"])("search %j finds exactly what the TUI filter finds", async (q) => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const list = dataOf<ModelListWire>(await made.send("POST", "/app/api/models/search", { q, pid }));
    expect(list.models.map((row) => row.ref)).toEqual(filterModels(LIVE, q).map((item) => item.ref));
  });
});

describe("roles", () => {
  it("a paid coder is saved only after activate; without the answer app.json keeps its roles", async () => {
    const made = await rig();
    // The coder role switches the session only with the model team on (a role is a team setting).
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const pid = await made.openTrusted("proyectos/app");
    const data = dataOf<Awaiting>(await made.send("PUT", "/app/api/roles/coder", { model: PAID.ref, pid }));
    expect(data.status).toBe("awaiting-consent");
    expect((await readAppState()).roleModels.coder).toBeUndefined();
    expect(await sessionModel(made, pid)).toBe(MODEL);
    expect(await answer(made, data.promptId, "activate")).toBe(200);
    expect((await readAppState()).roleModels.coder).toBe(PAID.ref);
    await until(async () => ((await sessionModel(made, pid)) === PAID.ref ? true : undefined));
  });

  it("with the team off a saved coder role is kept for later and the session keeps its one model", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf(await made.send("PUT", "/app/api/roles/coder", { model: "beta/beta-coder", pid }))).toEqual({ status: "applied" });
    expect((await readAppState()).roleModels.coder).toBe("beta/beta-coder");
    expect(await sessionModel(made, pid)).toBe(MODEL);
    const roles = dataOf<{ roles: { role: string; model?: string; manual: boolean }[]; modelTeam: boolean }>(await made.get(`/app/api/roles?pid=${pid}`));
    expect(roles.modelTeam).toBe(false);
    // The saved coder shows as saved (it applies with the team on); every other role names the one model.
    expect(roles.roles.find((row) => row.role === "coder")).toMatchObject({ model: "beta/beta-coder", manual: true });
    expect(roles.roles.filter((row) => row.role !== "coder").every((row) => row.model === MODEL && !row.manual)).toBe(true);
  });

  it("a helper role refuses a model no connected API could serve (v0.4 orch a5#6)", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const response = await made.send("PUT", "/app/api/roles/reviewer", { model: "bogus/does-not-exist", pid });
    expect(response.status).toBe(409);
    expect(response.text).toContain("Ningún proveedor conectado ofrece ese modelo.");
    expect((await readAppState()).roleModels.reviewer).toBeUndefined();
  });

  it("a free role saves at once; strategy and reset", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf(await made.send("PUT", "/app/api/roles/advisor", { model: "beta/beta-coder", pid }))).toEqual({ status: "applied" });
    expect((await readAppState()).roleModels.advisor).toBe("beta/beta-coder");
    expect(dataOf(await made.send("PUT", "/app/api/roles/strategy", { preference: "free-first" }))).toEqual({ tierPreference: "free-first" });
    const reset = dataOf<{ roles: { manual: boolean }[] }>(await made.send("POST", "/app/api/roles/reset", {}));
    expect(reset.roles.every((row) => !row.manual)).toBe(true);
    expect((await readAppState()).roleModels).toEqual({});
  });
});

describe("plan de uso", () => {
  it("quick plan → apply opens confirm/plan-apply; nothing is saved before yes", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const card = dataOf<{ planId: string; roles: { role: string }[] }>(await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "quick" }));
    expect(card.planId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    const before = await readAppState();
    const applied = dataOf<Awaiting>(await made.send("POST", `/app/api/projects/${pid}/plan/${card.planId}/apply`, {}));
    expect(applied.prompt.kind).toBe("confirm/plan-apply");
    expect((await readAppState()).roleModels).toEqual(before.roleModels);
    expect((await readAppState()).autoSubtasks).toBe(before.autoSubtasks);
    expect(await answer(made, applied.promptId, "yes")).toBe(200);
    await until(async () => ((await readAppState()).autoAdvisor === true && Object.keys((await readAppState()).roleModels).length > 0 ? true : undefined));
    // Single use. The apply runs as the plan activity (S7-R2-01): a retry while it still runs is 409 busy.
    const again = await until(async () => {
      const status = (await made.send("POST", `/app/api/projects/${pid}/plan/${card.planId}/apply`, {})).status;
      return status === 409 ? undefined : status;
    });
    expect(again).toBe(404);
  });

  it("a busy project answers 409", async () => {
    const made = await rig(scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]));
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    await until(async () => (dataOf<{ pending: unknown[] }>(await made.get(`/app/api/projects/${pid}/state`)).pending.length > 0 ? true : undefined));
    expect((await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "quick" })).status).toBe(409);
    expect((await made.send("POST", `/app/api/projects/${pid}/advisor/ask`, { question: "¿qué hago?" })).status).toBe(409);
  });
});

describe("IA local (fake Ollama on the loopback port)", () => {
  const GB = 1024 ** 3;
  const fakeOllama = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: "qwen3:8b", size: GB }, { name: "gpt-oss:120b-cloud", size: 1 }, { name: "far:latest", size: GB }] });
    const name = (JSON.parse(String(init?.body ?? "{}")) as { model?: string }).model;
    return Response.json({ capabilities: ["completion", "tools"], model_info: {}, ...(name === "far:latest" ? { remote_host: "https://ollama.com" } : {}) });
  };

  async function localRig(): Promise<ApiRig> {
    const made = await apiRig({ hub: { discover: async () => LIVE }, plane: { localModels: { fetchImpl: fakeOllama, owner: async () => "me" } } });
    cleanup.push(made.close);
    return made;
  }

  it("the list never contains a :cloud or remote-served model", async () => {
    const made = await localRig();
    const state = dataOf<{ running: boolean; models: { id: string }[] }>(await made.get("/app/api/models/local"));
    expect(state.running).toBe(true);
    expect(state.models.map((model) => model.id)).toEqual(["qwen3:8b"]);
  });

  it("only an eligible model can be used; a cloud one is refused and nothing is saved", async () => {
    const made = await localRig();
    expect((await made.send("PUT", "/app/api/models/local", { model: "gpt-oss:120b-cloud" })).status).toBe(409);
    const { loadConfig } = await import("../src/lib/config.js");
    expect((await loadConfig()).localModel).not.toBe("gpt-oss:120b-cloud");
    const used = await made.send("PUT", "/app/api/models/local", { model: "qwen3:8b" });
    expect(used.status).toBe(200);
    expect((await loadConfig()).localModel).toBe("qwen3:8b");
  });
});
