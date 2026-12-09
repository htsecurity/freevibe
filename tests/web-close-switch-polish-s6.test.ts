/**
 * S6-R3-03: closing a project while a conversation switch (resume) runs leaves no session lock behind: the
 * switch answers refused "closed" and gives up the writer it took, so another process (a terminal) can open
 * that conversation at once. Real hub, a slow model discovery so the close lands mid-switch; no paid call.
 */
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { chatJson } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const api = (pid: string, path: string): string => `/app/api/projects/${pid}/${path}`;
const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;
/** Model discovery runs on every conversation open: this long keeps the switch running when the close comes. */
const SLOW_DISCOVERY_MS = 500;
const CLOSE_AFTER_MS = 60;

async function idle(made: ApiRig, pid: string): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    const state = dataOf<{ turn?: unknown }>(await made.get(api(pid, "state")));
    if (state.turn === undefined) return;
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function sessionId(made: ApiRig, pid: string): Promise<string> {
  return dataOf<{ session: { id: string } }>(await made.get(api(pid, "state"))).session.id;
}

/** Another process tries the conversation's lock, as a terminal would. */
function lockFromOtherProcess(dir: string, id: string): Promise<string> {
  const module = pathToFileURL(resolve("dist/agent/session-lock.js")).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `import { acquireSessionLock } from ${JSON.stringify(module)}; const r = await acquireSessionLock(${JSON.stringify(dir)}, ${JSON.stringify(id)}); console.log(JSON.stringify({ ok: r.ok })); process.exit(0);`], { stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((done) => {
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.on("close", () => done(out.trim()));
  });
}

describe("close during a conversation switch (S6-R3-03)", () => {
  it("releases the resumed conversation's lock", async () => {
    const made = await apiRig({ reply: async () => chatJson("Hecho."), hub: { discover: async () => { await new Promise((done) => setTimeout(done, SLOW_DISCOVERY_MS)); return []; } } });
    cleanup.push(made.close);
    const pid = await made.openTrusted("proyectos/sw");
    expect((await made.send("POST", api(pid, "input"), { text: "uno", clientMsgId: "a" })).status).toBe(202);
    await idle(made, pid);
    const first = await sessionId(made, pid);
    // The turn's activity may still be unwinding: /new answers busy until it has.
    let started = "";
    for (let tries = 0; tries < 50 && started !== "applied"; tries += 1) {
      started = dataOf<{ status: string }>(await made.send("POST", api(pid, "new"), {})).status;
      if (started !== "applied") await new Promise((done) => setTimeout(done, 100));
    }
    expect(started).toBe("applied");

    const resuming = made.send("POST", api(pid, "resume"), { sessionId: first });
    await new Promise((done) => setTimeout(done, CLOSE_AFTER_MS));
    expect((await made.send("DELETE", `/app/api/projects/${pid}`)).status).toBe(200);
    await resuming;
    const lock = await lockFromOtherProcess(join(made.home, ".freevibe", "locks", "sessions"), first);
    expect(lock).toBe(JSON.stringify({ ok: true }));
  });
});
