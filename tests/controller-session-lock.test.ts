/**
 * RF-6 and RF-5 in the TUI: /reanudar (and /continuar, -c) of a session another freevibe process is
 * writing, and /sandbox on a project whose sandbox another process has open, are refused with one line.
 * Mock upstream, line screen; the sandbox refusal comes before any VM work, so no engine is needed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { sandboxOpenLockFile } from "../src/agent/sandbox/manager.js";
import { createSessionStore } from "../src/agent/session-store.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { freevibePaths } from "../src/lib/paths.js";
import { processStartedAt } from "../src/lib/process-lock.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
let sleeper: ChildProcess | undefined;

beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
  setLang("es");
});

afterEach(async () => {
  sleeper?.kill();
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

const state: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

async function tui(): Promise<{ readonly app: AppController; readonly root: string; readonly output: () => string }> {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const screen = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  return { app, root: project.root, output: () => stripTerminal(written).replace(/\s+/gu, " ") };
}

async function heldByAnotherProcess(file: string): Promise<void> {
  sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ pid: sleeper.pid, started: await processStartedAt(sleeper.pid ?? 0), token: "0123456789abcdef01234567" }), { mode: 0o600 });
}

describe("entering a sandbox another process has open (RF-5)", () => {
  it("prints the in-use line and stays on the host", async () => {
    const { app, root, output } = await tui();
    await heldByAnotherProcess(sandboxOpenLockFile(root));
    await app.open();
    expect(await app.enterSandbox()).toBe(false);
    expect(output()).toContain("El sandbox de este proyecto lo está usando otra ventana de freevibe.");
    expect(app.sandboxSession).toBeUndefined();
  });
});

describe("resuming a session another process writes (RF-6)", () => {
  it("prints one line, returns false and keeps the current session", async () => {
    const { app, root, output } = await tui();
    const other = createSessionStore({ redactor: { redact: (text) => text } }).start(root);
    await other.append({ role: "user", text: "de otra ventana" });
    await other.release();
    await heldByAnotherProcess(join(freevibePaths().locks, "sessions", `${other.id}.lock`));

    await app.open();
    const current = app.writer?.id;
    expect(await app.resume(other.id)).toBe(false);
    expect(output()).toContain("Esa sesión está abierta en otra ventana de freevibe (la terminal o el panel web). Ciérrala allí o elige otra.");
    expect(app.writer?.id).toBe(current);
  });
});

describe("opening a session re-checks who serves the local providers (S1-R1-07, SC-24)", () => {
  it("open() (start, /nuevo, /reanudar) runs the gateway's owner check first", async () => {
    const { app } = await tui();
    const recheck = vi.spyOn(app.gateway, "recheckLocalOwners");
    await app.open();
    await app.open();
    expect(recheck).toHaveBeenCalledTimes(2);
  });
});
