/**
 * S7 review round 2 over HTTP: the plan apply's "yes" runs as the service's `plan` activity, so an input
 * that lands between the answer and the save waits in the queue and never has its turn cut by the reopen
 * or moved to another model (§1.5, D21, R1-08). Real embedded gateways on one scripted mock upstream;
 * HOME and FREEVIBE_HOME are a fresh temp folder.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import { freevibePaths } from "../src/lib/paths.js";
import { withFileLock } from "../src/lib/process-lock.js";
import {
  answerWhenReady, dataOf, FREE, filePermission, nextRequestRoles, PAID, s7Rig, sleep, stateOf, switchToPaid, turnEnded, WHOLE_HISTORY, WRITE_TURN, type Awaiting,
} from "./helpers/s7-api.js";
import { chatJson } from "./helpers/fixtures.js";
import { MODEL, until } from "./helpers/web-hub.js";
import type { ApiRig } from "./helpers/web-api.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** Past the plan-apply card's key guard, so "yes" is accepted at once. */
const KEY_GUARD_PAST_MS = 1_200;
/** How long another app.json writer holds the lock while "yes" is answered. */
const LOCK_HELD_MS = 800;

async function planAwaiting(made: ApiRig, pid: string): Promise<{ readonly promptId: string; readonly coder: string | undefined }> {
  const card = dataOf<{ planId: string; roles: { role: string; ref?: string }[] }>(await made.send("POST", `/app/api/projects/${pid}/plan`, { kind: "quick" }));
  const awaiting = dataOf<Awaiting>(await made.send("POST", `/app/api/projects/${pid}/plan/${card.planId}/apply`, {}));
  expect(awaiting.prompt.kind).toBe("confirm/plan-apply");
  await sleep(KEY_GUARD_PAST_MS);
  return { promptId: awaiting.promptId, coder: card.roles.find((row) => row.role === "coder")?.ref };
}

/** "yes" then at once an input (another tab), optionally while another writer holds app.json's lock. */
async function yesThenInput(made: ApiRig, pid: string, promptId: string, holdLock: boolean): Promise<void> {
  const holder = holdLock ? withFileLock(freevibePaths().appState, () => sleep(LOCK_HELD_MS)) : Promise.resolve();
  if (holdLock) await sleep(50);
  expect((await made.send("POST", `/app/api/prompts/${promptId}/answer`, { value: "yes" })).status).toBe(200);
  expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
  const permission = await filePermission(made, pid);
  await holder;
  expect(await answerWhenReady(made, permission.id, "allow")).toBe(200);
  await turnEnded(made, pid);
}

describe("S7-R2-01: an input between the plan-apply yes and its save waits for the apply", () => {
  it("another writer holds app.json while yes is answered: the turn's history stays whole", async () => {
    const made = await s7Rig(cleanup, WRITE_TURN());
    const pid = await made.openTrusted("proyectos/app");
    await switchToPaid(made, pid);
    const { promptId } = await planAwaiting(made, pid);
    await yesThenInput(made, pid, promptId, true);
    expect(await nextRequestRoles(made, pid)).toEqual(WHOLE_HISTORY);
  });

  it("no lock, the input right after the yes: the turn's history stays whole", async () => {
    const made = await s7Rig(cleanup, WRITE_TURN());
    const pid = await made.openTrusted("proyectos/app");
    await switchToPaid(made, pid);
    const { promptId } = await planAwaiting(made, pid);
    await yesThenInput(made, pid, promptId, false);
    expect(await nextRequestRoles(made, pid)).toEqual(WHOLE_HISTORY);
  });

  it("the plan's coder differs: every request of the turn uses one model", async () => {
    const made = await s7Rig(cleanup, WRITE_TURN());
    const pid = await made.openTrusted("proyectos/app");
    const { promptId, coder } = await planAwaiting(made, pid);
    expect(coder).toBe(PAID.ref);
    const before = made.agent.requests.length;
    await yesThenInput(made, pid, promptId, true);
    const models = made.agent.requests.slice(before).map((request) => request.body.model);
    expect(models.length).toBeGreaterThanOrEqual(2);
    expect(new Set(models).size).toBe(1);
    expect(await nextRequestRoles(made, pid)).toEqual(WHOLE_HISTORY);
  });
});

/** Opens a trusted project with no model of its own (the rig's openTrusted pins MODEL): its start model and first upstream model. */
async function unpinnedProject(made: ApiRig, rel: string): Promise<{ readonly pid: string; readonly model: string | undefined; readonly upstream: unknown }> {
  const root = await made.folder(rel);
  await updateAppState((state) => ({ ...state, privacyAck: true, trustedFolders: { ...state.trustedFolders, [root]: true } }));
  const { pid } = dataOf<{ pid: string }>(await made.send("POST", "/app/api/projects/open", { path: root }));
  const before = made.agent.requests.length;
  made.setReply(() => chatJson("hola"));
  await until(async () => ((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: `m-${Date.now()}` })).status === 202 ? true : undefined));
  await until(async () => (made.agent.requests.length > before ? true : undefined));
  return { pid, model: (await stateOf(made, pid)).snapshot?.model, upstream: made.agent.requests[before]?.body.model };
}

/** The served models only: the free Chinese coder's provider is a closed port in the rig. */
const REACHABLE = [FREE, PAID];

const coderRow = async (made: ApiRig, pid: string): Promise<string | undefined> =>
  dataOf<{ roles: { role: string; model?: string }[] }>(await made.get(`/app/api/roles?pid=${pid}`)).roles.find((row) => row.role === "coder")?.model;

describe("S7-R2-04: an automatic coder never starts a session on a paid model without a cap", () => {
  it("the default strategy on a free uncapped setup: a new project starts free, and the coder row says so", async () => {
    const made = await s7Rig(cleanup, undefined, REACHABLE);
    await made.openTrusted("proyectos/app");
    const opened = await unpinnedProject(made, "proyectos/nuevo");
    expect(opened.model).toBe(MODEL);
    expect(opened.upstream).toBe("alpha-coder");
    expect(await coderRow(made, opened.pid)).toBe(MODEL);
  });

  it("after Máxima calidad, the same: no paid start without a cap", async () => {
    const made = await s7Rig(cleanup, undefined, REACHABLE);
    await made.openTrusted("proyectos/app");
    expect((await made.send("PUT", "/app/api/roles/strategy", { preference: "best-quality" })).status).toBe(200);
    const opened = await unpinnedProject(made, "proyectos/nuevo");
    expect(opened.model).toBe(MODEL);
    expect(opened.upstream).toBe("alpha-coder");
  });

  it("with a cap above $0 saved, the automatic paid coder starts (the cap is the opt-in)", async () => {
    const made = await s7Rig(cleanup, undefined, REACHABLE);
    // The team's automatic coder; with the team off a new project always starts on a free model.
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const first = await made.openTrusted("proyectos/app");
    expect((await made.send("PUT", `/app/api/projects/${first}/budget`, { usd: 5 })).status).toBe(200);
    const opened = await unpinnedProject(made, "proyectos/nuevo");
    expect(opened.model).toBe(PAID.ref);
  });

  it("a manual paid coder answered with Activar is the next project's start model", async () => {
    const made = await s7Rig(cleanup, undefined, REACHABLE);
    // The team's automatic coder; with the team off a new project always starts on a free model.
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const first = await made.openTrusted("proyectos/app");
    const asked = dataOf<Awaiting>(await made.send("PUT", "/app/api/roles/coder", { model: PAID.ref, pid: first }));
    expect(await answerWhenReady(made, asked.promptId, "activate")).toBe(200);
    const opened = await unpinnedProject(made, "proyectos/nuevo");
    expect(opened.model).toBe(PAID.ref);
  });

  it("coder back to automático and Volver todo a automático keep the open free project free", async () => {
    const made = await s7Rig(cleanup, undefined, REACHABLE);
    const opened = await unpinnedProject(made, "proyectos/nuevo");
    expect(dataOf(await made.send("PUT", "/app/api/roles/coder", { model: MODEL, pid: opened.pid }))).toEqual({ status: "applied" });
    expect((await made.send("PUT", "/app/api/roles/strategy", { preference: "best-quality" })).status).toBe(200);
    expect(dataOf(await made.send("PUT", "/app/api/roles/coder", { model: "auto", pid: opened.pid }))).toEqual({ status: "applied" });
    expect((await made.send("POST", "/app/api/roles/reset", {})).status).toBe(200);
    await sleep(200);
    expect((await stateOf(made, opened.pid)).snapshot?.model).toBe(MODEL);
    expect((await readAppState()).projectModels[(await made.folder("proyectos/nuevo"))]).not.toBe(PAID.ref);
  });
});
