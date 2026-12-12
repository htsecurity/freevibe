/**
 * S7 review round 1 over HTTP (web spec §1.5, §8.4, §8.6, §3.4 T-PEND-5): plan apply is idle-only and its
 * pending confirm ends when a turn starts, so a reopen never cuts a running turn's history; a paid coder is
 * never saved without its consent (no project, a private project); a free uncapped session never sends the
 * planner prompt or an advisor question to a paid model; the model, effort and goal routes are idle-only.
 * Real embedded gateways on one scripted mock upstream; HOME and FREEVIBE_HOME are a fresh temp folder.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { PromptWire } from "../src/web/protocol.js";
import { chatJson } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { MODEL, scripted, until, type Reply } from "./helpers/web-hub.js";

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

const FREE = model(MODEL, { isFree: true, inputPer1M: 0, outputPer1M: 0, general: 20, coding: 20 });
const PAID = model("alpha/alpha-pro", { general: 80, coding: 80, inputPer1M: 0.5, outputPer1M: 2 });
const CHINESE = model("beta/beta-coder", { isFree: true, inputPer1M: 0, outputPer1M: 0, isChinese: true });
const LIVE = [FREE, PAID, CHINESE];

async function rig(reply: Reply = scripted([])): Promise<ApiRig> {
  const made = await apiRig({ reply, hub: { discover: async () => LIVE } });
  cleanup.push(made.close);
  return made;
}

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
const errorOf = (response: { text: string }): { code?: string } => (jsonOf(response as never) as { error?: { code?: string } }).error ?? {};
interface Awaiting { readonly status: "awaiting-consent"; readonly promptId: string; readonly prompt: PromptWire }
interface StateWire { readonly pending: PromptWire[]; readonly turn?: { readonly active: boolean }; readonly snapshot?: { readonly model: string } }

const stateOf = async (made: ApiRig, pid: string): Promise<StateWire> => dataOf<StateWire>(await made.get(`/app/api/projects/${pid}/state`));

async function filePermission(made: ApiRig, pid: string): Promise<PromptWire> {
  return until(async () => (await stateOf(made, pid)).pending.find((item) => item.kind === "permission/file"));
}

/** Answers once the card's keyGuardMs has passed (425 too-early before it). */
async function answerWhenReady(made: ApiRig, promptId: string, value: string): Promise<number> {
  return until(async () => {
    const status = (await made.send("POST", `/app/api/prompts/${promptId}/answer`, { value })).status;
    return status === 425 ? undefined : status;
  });
}

async function turnEnded(made: ApiRig, pid: string): Promise<void> {
  await until(async () => ((await stateOf(made, pid)).turn?.active === true ? undefined : true), 15_000);
}

/** The roles of the next upstream request after one more input: what the session's history holds. */
async function nextRequestRoles(made: ApiRig, pid: string): Promise<string[]> {
  const before = made.agent.requests.length;
  made.setReply(() => chatJson("segunda"));
  expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "y ahora?", clientMsgId: "m2" })).status).toBe(202);
  await until(async () => (made.agent.requests.length > before ? true : undefined));
  const body = made.agent.requests.at(-1)?.body as { messages: { role: string }[] };
  return body.messages.map((message) => message.role);
}

describe("S7-R1-01: plan apply is idle-only", () => {
  it("apply during a turn is 409 busy, the plan stays usable, and the turn's history is intact", async () => {
    const made = await rig(scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }], "Listo."));
    const pid = await made.openTrusted("proyectos/app");
    const card = dataOf<{ planId: string }>(await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "quick" }));
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    const permission = await filePermission(made, pid);
    const busy = await made.send("POST", `/app/api/projects/${pid}/plan/${card.planId}/apply`, {});
    expect(busy.status).toBe(409);
    expect(errorOf(busy).code).toBe("busy");
    expect(await answerWhenReady(made, permission.id, "allow")).toBe(200);
    await turnEnded(made, pid);
    // The refused apply did not use up the single-use plan.
    // The input holds its slot a moment after the turn's end: retry while that answers 409.
    const later = await until(async () => {
      const response = await made.send("POST", `/app/api/projects/${pid}/plan/${card.planId}/apply`, {});
      return response.status === 409 ? undefined : dataOf<Awaiting>(response);
    });
    expect(later.prompt.kind).toBe("confirm/plan-apply");
    const roles = await nextRequestRoles(made, pid);
    expect(roles).toEqual(["system", "user", "assistant", "tool", "assistant", "user"]);
  });

  it("a pending confirm/plan-apply is cancelled when a turn starts: yes applies nothing and history stays whole", async () => {
    const made = await rig(scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }], "Listo."));
    const pid = await made.openTrusted("proyectos/app");
    const card = dataOf<{ planId: string }>(await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "quick" }));
    const awaiting = dataOf<Awaiting>(await made.send("POST", `/app/api/projects/${pid}/plan/${card.planId}/apply`, {}));
    const before = await readAppState();
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    const permission = await filePermission(made, pid);
    expect((await stateOf(made, pid)).pending.some((item) => item.id === awaiting.promptId)).toBe(false);
    expect(await answerWhenReady(made, awaiting.promptId, "yes")).not.toBe(200);
    expect(await answerWhenReady(made, permission.id, "allow")).toBe(200);
    await turnEnded(made, pid);
    expect((await readAppState()).roleModels).toEqual(before.roleModels);
    expect(await nextRequestRoles(made, pid)).toEqual(["system", "user", "assistant", "tool", "assistant", "user"]);
  });
});

describe("S7-R1-02: a paid coder is never saved without its consent", () => {
  it("with no project open, a direct PUT /roles/coder of a paid model is 409 and app.json keeps no coder", async () => {
    const made = await rig();
    const response = await made.send("PUT", "/app/api/roles/coder", { model: PAID.ref });
    expect(response.status).toBe(409);
    expect((await readAppState()).roleModels.coder).toBeUndefined();
    // A free coder or automatic still need no project.
    expect(dataOf(await made.send("PUT", "/app/api/roles/coder", { model: "auto" }))).toEqual({ status: "applied" });
  });

  it("on a private session the paid coder asks its card; without the answer nothing is saved and the session keeps its route", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "freevibe/agent-private", pin: true }))).toEqual({ status: "applied" });
    const data = dataOf<Awaiting>(await made.send("PUT", "/app/api/roles/coder", { model: PAID.ref, pid }));
    expect(data.status).toBe("awaiting-consent");
    expect(data.prompt.kind).toBe("consent/paid-model");
    expect((await readAppState()).roleModels.coder).toBeUndefined();
    expect(await answerWhenReady(made, data.promptId, "activate")).toBe(200);
    expect((await readAppState()).roleModels.coder).toBe(PAID.ref);
    expect((await stateOf(made, pid)).snapshot?.model).toBe("freevibe/agent-private");
  });

  it("a private session's plan whose coder is paid carries the paid line on its confirm", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    await updateAppState((state) => ({ ...state, tierPreference: "best-quality" }));
    await made.send("PUT", "/app/api/roles/strategy", { preference: "best-quality" });
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "freevibe/agent-private", pin: true }))).toEqual({ status: "applied" });
    const card = dataOf<{ planId: string; roles: { role: string; ref?: string }[] }>(await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "quick" }));
    expect(card.roles.find((row) => row.role === "coder")?.ref).toBe(PAID.ref);
    const applied = dataOf<Awaiting>(await made.send("POST", `/app/api/projects/${pid}/plan/${card.planId}/apply`, {}));
    expect(JSON.stringify(applied.prompt.card)).toContain(PAID.ref);
  });
});

const PLAN_JSON = JSON.stringify({ title: "t", summary: "s", assignments: {}, roleNotes: {}, recommendations: [] });
interface SpendingWire { readonly spentUsd: number; readonly stats: { readonly totalRequests: number } }

async function customPlanModels(made: ApiRig, pid: string): Promise<{ readonly models: readonly unknown[]; readonly spending: SpendingWire }> {
  const before = made.agent.requests.length;
  made.setReply(() => chatJson(PLAN_JSON));
  expect((await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "custom", text: "máxima calidad, lo mejor" })).status).toBe(200);
  const models = made.agent.requests.slice(before).map((request) => request.body.model);
  return { models, spending: dataOf<SpendingWire>(await made.get(`/app/api/projects/${pid}/spending`)) };
}

describe("S7-R1-03: the custom plan's planner obeys the paid rule and is billed (T-PEND-5)", () => {
  it("a free session with no cap never sends the planner prompt to a paid model", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const { models } = await customPlanModels(made, pid);
    expect(models).not.toContain("alpha-pro");
  });

  it("with a cap the paid planner may run, and its request is on the meter", async () => {
    const made = await rig();
    // A planner or advisor other than the session model exists only with the model team on.
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("PUT", `/app/api/projects/${pid}/budget`, { usd: 1 })).status).toBe(200);
    const { models, spending } = await customPlanModels(made, pid);
    expect(models).toContain("alpha-pro");
    expect(spending.stats.totalRequests).toBeGreaterThanOrEqual(1);
    expect(spending.spentUsd).toBeGreaterThan(0);
  });
});

describe("S7-R1-04: /advisor/ask obeys the paid rule", () => {
  it("a free session with no cap is 409 and asks no paid advisor", async () => {
    const made = await rig();
    // A planner or advisor other than the session model exists only with the model team on.
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf(await made.send("PUT", "/app/api/roles/advisor", { model: PAID.ref, pid }))).toEqual({ status: "applied" });
    const before = made.agent.requests.length;
    const response = await made.send("POST", `/app/api/projects/${pid}/advisor/ask`, { question: "¿qué hago?" });
    expect(response.status).toBe(409);
    expect(made.agent.requests.slice(before).map((request) => request.body.model)).toEqual([]);
  });
});

describe("S7-R1-08: model, effort and goal are idle-only; the cap applies at once", () => {
  it("during a turn PUT /model, /effort and /goal are 409 busy and change nothing; /budget still sets the cap", async () => {
    const made = await rig(scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]));
    const pid = await made.openTrusted("proyectos/app");
    const effortBefore = (await readAppState()).effort;
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    await filePermission(made, pid);
    for (const [path, body] of [["model", { ref: CHINESE.ref, pin: true }], ["effort", { effort: effortBefore === "max" ? "low" : "max" }], ["goal", { goal: "termina la web", start: false }]] as const) {
      const response = await made.send("PUT", `/app/api/projects/${pid}/${path}`, body);
      expect(response.status, path).toBe(409);
      expect(errorOf(response).code, path).toBe("busy");
    }
    expect((await stateOf(made, pid)).snapshot?.model).toBe(MODEL);
    expect((await readAppState()).effort).toBe(effortBefore);
    expect((await readAppState()).goal).toBeUndefined();
    expect((await made.send("POST", `/app/api/projects/${pid}/private`, {})).status).toBe(409);
    expect((await stateOf(made, pid)).snapshot?.model).toBe(MODEL);
    // A cap is a safety limit: lowering it must work while the agent spends.
    expect((await made.send("PUT", `/app/api/projects/${pid}/budget`, { usd: 1 })).status).toBe(200);
  });
});

describe("S7-R1-08: a paid-model consent asked while idle ends when a turn starts", () => {
  it("activate after the turn started switches nothing", async () => {
    const made = await rig(scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]));
    const pid = await made.openTrusted("proyectos/app");
    const consent = dataOf<Awaiting>(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: PAID.ref, pin: true }));
    expect(consent.status).toBe("awaiting-consent");
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    await filePermission(made, pid);
    expect((await stateOf(made, pid)).pending.some((item) => item.id === consent.promptId)).toBe(false);
    expect(await answerWhenReady(made, consent.promptId, "activate")).not.toBe(200);
    expect((await stateOf(made, pid)).snapshot?.model).toBe(MODEL);
  });
});

describe("S7-R1-03: a private session's custom plan keeps the planner private", () => {
  it("no planner request reaches a cloud model", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect((await made.send("PUT", `/app/api/projects/${pid}/budget`, { usd: 5 })).status).toBe(200);
    expect(dataOf(await made.send("PUT", `/app/api/projects/${pid}/model`, { ref: "freevibe/agent-private", pin: true }))).toEqual({ status: "applied" });
    const { models } = await customPlanModels(made, pid);
    expect(models).not.toContain("alpha-pro");
    expect(models).not.toContain("alpha-coder");
  });
});
