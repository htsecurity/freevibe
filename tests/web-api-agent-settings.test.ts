/**
 * S7's settings over HTTP (web spec §2.6, §8.3, P25, P27, P32, P33, P34; S7-R1-07): `PUT /settings` saves
 * the local context, "Pensar más", the automatic advisor and subtasks (strict, one family per request, `lang`
 * alone keeps its S4 answer), audits the field names and restarts every live project (D21: now when idle,
 * after the running turn otherwise). `GET /projects/:pid/loops` is the TUI's /loops card. Real embedded
 * gateways on one scripted mock upstream; HOME and FREEVIBE_HOME are a fresh temp folder.
 */
import { afterEach, describe, expect, it } from "vitest";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { scripted, until } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(): Promise<ApiRig> {
  const made = await apiRig({ reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]) });
  cleanup.push(made.close);
  return made;
}

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;

describe("PUT /settings: the S7 fields", () => {
  it("saves thinking, the local context, the advisor and subtasks switches; no project open restarts nothing", async () => {
    const made = await rig();
    expect(dataOf(await made.send("PUT", "/app/api/settings", { thinking: true }))).toEqual({ thinking: true, restart: "none" });
    expect(dataOf(await made.send("PUT", "/app/api/settings", { localNumCtx: 8_192 }))).toEqual({ localNumCtx: 8_192, restart: "none" });
    expect(dataOf(await made.send("PUT", "/app/api/settings", { autoSubtasks: false, autoAdvisor: false }))).toEqual({ autoSubtasks: false, autoAdvisor: false, restart: "none" });
    const saved = await readAppState();
    expect([saved.thinking, saved.localNumCtx, saved.autoSubtasks, saved.autoAdvisor]).toEqual([true, 8_192, false, false]);
  });

  it("is strict: out-of-range context, unknown fields, an empty body or lang mixed in are 400 and save nothing", async () => {
    const made = await rig();
    const before = await readAppState();
    for (const body of [{ localNumCtx: 1_000 }, { localNumCtx: 2_000_000 }, { thinking: "yes" }, { stepCap: 3 }, {}, { lang: "en", thinking: true }]) {
      expect((await made.send("PUT", "/app/api/settings", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await readAppState()).toEqual(before);
    // The S4 language answer is unchanged.
    expect(dataOf(await made.send("PUT", "/app/api/settings", { lang: "en" }))).toEqual({ lang: "en", restart: "none" });
  });

  it("PUT agent settings { modelTeam: true } saves it; an unknown key is still refused", async () => {
    const made = await rig();
    await updateAppState((state) => ({ ...state, modelTeamNotice: true }));
    expect(dataOf(await made.send("PUT", "/app/api/settings", { modelTeam: true }))).toEqual({ modelTeam: true, restart: "none" });
    expect((await readAppState()).modelTeam).toBe(true);
    // Choosing the setting answers the once-only "your team stays on" line.
    expect((await readAppState()).modelTeamNotice).toBeUndefined();
    const bad = await made.send("PUT", "/app/api/settings", { modelTeam: true, team: true });
    expect(bad.status).toBe(400);
    expect((await made.send("PUT", "/app/api/settings", { modelTeam: "yes" })).status).toBe(400);
    expect(dataOf<{ modelTeam: boolean }>(await made.get("/app/api/roles")).modelTeam).toBe(true);
  });

  it("an idle project restarts now; a busy one after its turn (D21)", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    expect(dataOf<{ restart: string }>(await made.send("PUT", "/app/api/settings", { thinking: true })).restart).toBe("now");
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    await until(async () => (dataOf<{ pending: unknown[] }>(await made.get(`/app/api/projects/${pid}/state`)).pending.length > 0 ? true : undefined));
    expect(dataOf<{ restart: string }>(await made.send("PUT", "/app/api/settings", { autoSubtasks: false })).restart).toBe("after-turn");
  });
});

/** serve/start mount the plane with S8's admin services, so S8's settings-admin.ts takes the whole patch (§13 join). */
async function adminRig(): Promise<ApiRig> {
  const made = await apiRig({
    reply: scripted([{ name: "write_file", args: { path: "hola.txt", content: "hola\n" } }]),
    plane: { admin: { shells: () => Promise.resolve([]) } },
  });
  cleanup.push(made.close);
  return made;
}

describe("PUT /settings: the S7 fields through the admin services (§13 join)", () => {
  it("saves them to app.json and restarts the live projects as D21 says: now when idle, after the turn when busy", async () => {
    const made = await adminRig();
    const pid = await made.openTrusted("proyectos/app");
    const idle = dataOf<{ restart: string; mode: string }>(await made.send("PUT", "/app/api/settings", { thinking: true }));
    expect(idle).toMatchObject({ restart: "now", mode: "ask" });
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "crea hola", clientMsgId: "m1" })).status).toBe(202);
    await until(async () => (dataOf<{ pending: unknown[] }>(await made.get(`/app/api/projects/${pid}/state`)).pending.length > 0 ? true : undefined));
    expect(dataOf<{ restart: string }>(await made.send("PUT", "/app/api/settings", { autoSubtasks: false, autoAdvisor: false })).restart).toBe("after-turn");
    const saved = await readAppState();
    expect([saved.thinking, saved.autoSubtasks, saved.autoAdvisor]).toEqual([true, false, false]);
    expect(dataOf<{ autoAdvisor: boolean }>(await made.get(`/app/api/projects/${pid}/loops`)).autoAdvisor).toBe(false);
  });
});

describe("GET /projects/:pid/loops (P34)", () => {
  it("lists the loop detector's kinds and the automatic advisor's state and model", async () => {
    const made = await rig();
    const pid = await made.openTrusted("proyectos/app");
    const loops = dataOf<{ detectors: string[]; autoAdvisor: boolean; advisorModel?: string }>(await made.get(`/app/api/projects/${pid}/loops`));
    expect(loops.detectors).toEqual(["exact-repeat", "oscillation", "error-thrash", "no-progress", "text-repeat"]);
    expect(loops.autoAdvisor).toBe(true);
    await made.send("PUT", "/app/api/settings", { autoAdvisor: false });
    expect(dataOf<{ autoAdvisor: boolean }>(await made.get(`/app/api/projects/${pid}/loops`)).autoAdvisor).toBe(false);
  });
});
