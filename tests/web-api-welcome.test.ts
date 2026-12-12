/**
 * The project home over HTTP (web spec §2.4 `welcome`, P14, P83): `/state` carries the welcome card's facts
 * (the folder as `~/…`, never an absolute path; git and branch; mode, model, effort; ready providers;
 * AGENTS.md files; where it runs; the last session under 24 h with its first prompt redacted), and
 * `POST /projects/open {pid, continueLast:true}` reopens a closed project with its last conversation.
 */
import { execFileSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import { freevibePaths } from "../src/lib/paths.js";
import type { ProjectState, WelcomeWire, WireFrame } from "../src/web/protocol.js";
import { jsonOf } from "./helpers/raw-http.js";
import { liveModel } from "./helpers/s7-api.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { MODEL, scripted } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(): Promise<ApiRig> {
  const made = await apiRig({ reply: scripted([], "Respuesta guardada.") });
  cleanup.push(made.close);
  return made;
}

const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";
const stateOf = async (made: ApiRig, pid: string): Promise<ProjectState> => jsonOf(await made.get(`/app/api/projects/${pid}/state`)).data as ProjectState;

async function oneTurn(made: ApiRig, pid: string, text: string): Promise<void> {
  const events = made.stream(`/app/api/projects/${pid}/events`);
  expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text, clientMsgId: "m1" })).status).toBe(202);
  await events.next(turnEnd);
  events.close();
}

describe("the welcome card on /state", () => {
  it("names the folder as ~/…, git and branch, mode, model, AGENTS.md and where it runs", async () => {
    const made = await rig();
    const root = await made.folder("proyectos/bienvenida", { "AGENTS.md": "# Reglas\n" });
    execFileSync("git", ["init", "-q", "-b", "principal"], { cwd: root });
    const pid = await made.openTrusted("proyectos/bienvenida");
    const welcome: WelcomeWire | undefined = (await stateOf(made, pid)).welcome;
    expect(welcome).toMatchObject({
      folder: ["~", "proyectos", "bienvenida"].join(sep), git: true, branch: "principal", mode: "ask", model: "alpha/alpha-coder",
      instructions: ["AGENTS.md"], isolated: false,
    });
    expect(welcome?.ready.length).toBeGreaterThan(0);
    expect(JSON.stringify(welcome)).not.toContain(made.home);
    expect(welcome?.lastSession).toBeUndefined();
  });

  it("offers the last session under 24 h with its first prompt, redacted", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/anterior", { ".env": "OPENAI_API_KEY=sk-proj-PLANTED0123456789abcdefABCDEF\n" });
    await oneTurn(made, pid, "revisa sk-proj-PLANTED0123456789abcdefABCDEF por favor");
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    expect(jsonOf(await made.send("POST", "/app/api/projects/open", { pid })).data).toMatchObject({ status: "open", pid });
    const welcome = (await stateOf(made, pid)).welcome;
    expect(welcome?.lastSession?.firstPrompt).toContain("revisa");
    expect(welcome?.lastSession?.firstPrompt).not.toContain("PLANTED0123456789");
  });
});

describe("a free model's name on the welcome card", () => {
  it("drops the provider's «(free)»: the card adds «gratis» itself, on /state and in the live status", async () => {
    const free = liveModel(MODEL, { displayName: "Alpha Coder (free)", isFree: true, inputPer1M: 0, outputPer1M: 0 });
    const made = await apiRig({ reply: scripted([], "Hola."), hub: { discover: async () => [free] } });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/gratis");
    const state = await stateOf(made, pid);
    expect(state.welcome).toMatchObject({ modelName: "Alpha Coder", free: true });
    expect(state.snapshot?.facts).toMatchObject({ name: "Alpha Coder", isFree: true });
    const events = made.stream(`/app/api/projects/${pid}/events`);
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
    const named = (frame: WireFrame): boolean => frame.e.type === "status" && (frame.e["status"] as { facts?: { name?: string } }).facts?.name !== undefined;
    const status = await events.next(named);
    events.close();
    expect((status.e["status"] as { facts?: { name?: string } }).facts?.name).toBe("Alpha Coder");
  });

  it("keeps a paid model's name as its provider wrote it", async () => {
    const paid = liveModel(MODEL, { displayName: "Alpha Coder (free)", isFree: false });
    const made = await apiRig({ reply: scripted([], "Hola."), hub: { discover: async () => [paid] } });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/pago");
    const state = await stateOf(made, pid);
    expect(state.welcome).toMatchObject({ modelName: "Alpha Coder (free)", free: false });
    expect(state.snapshot?.facts?.name).toBe("Alpha Coder (free)");
  });
});

describe("the once-only «your model team stays on» line (FR-i)", () => {
  it("the first welcome sent says it, app.json loses the flag, and no later welcome says it again", async () => {
    const made = await rig();
    await updateAppState((state) => ({ ...state, modelTeam: true, modelTeamNotice: true }));
    const pid = await made.openTrusted("proyectos/equipo");
    const other = await made.openTrusted("proyectos/otro");
    expect((await stateOf(made, pid)).welcome?.teamKept).toBe(true);
    expect((await readAppState()).modelTeamNotice).toBeUndefined();
    expect((await readAppState()).modelTeam).toBe(true);
    expect((await stateOf(made, pid)).welcome?.teamKept).toBeUndefined();
    // Another project open since before: its session re-read app.json, so it does not say it either.
    expect((await stateOf(made, other)).welcome?.teamKept).toBeUndefined();
  });

  it("an app.json that cannot be written does not fail the page load; the line stays owed (FFW-RR-3)", async () => {
    const made = await rig();
    await updateAppState((state) => ({ ...state, modelTeam: true, modelTeamNotice: true }));
    const pid = await made.openTrusted("proyectos/sin-escritura");
    // A directory where app.json should be: every write to it fails.
    const file = freevibePaths().appState;
    await rm(file, { force: true });
    await mkdir(file);
    const response = await made.get(`/app/api/projects/${pid}/state`);
    expect(response.status).toBe(200);
    expect((jsonOf(response).data as ProjectState).welcome?.teamKept).toBe(true);
    await rm(file, { recursive: true, force: true });
  });

  it("a page whose welcome card stays hidden (a resumed conversation) neither carries the line nor clears it", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/reanudar");
    await oneTurn(made, pid, "primera pregunta");
    await updateAppState((state) => ({ ...state, modelTeam: true, modelTeamNotice: true }));
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    await made.send("POST", "/app/api/projects/open", { pid, continueLast: true });
    expect((await stateOf(made, pid)).welcome?.teamKept).toBeUndefined();
    expect((await readAppState()).modelTeamNotice).toBe(true);
  });
});

describe("continueLast", () => {
  it("reopens a closed project with its last conversation; a plain open starts a new one", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/seguir");
    await oneTurn(made, pid, "primera pregunta");
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);

    expect(jsonOf(await made.send("POST", "/app/api/projects/open", { pid, continueLast: true })).data).toMatchObject({ status: "open", pid });
    const resumed = await stateOf(made, pid);
    expect(resumed.session.resumed).toBe(true);
    expect(resumed.transcript.filter((item) => item.kind === "user").map((item) => item["text"])).toEqual(["primera pregunta"]);

    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    await made.send("POST", "/app/api/projects/open", { pid });
    const fresh = await stateOf(made, pid);
    expect(fresh.session.resumed).toBe(false);
    expect(fresh.transcript).toEqual([]);
  });
});
