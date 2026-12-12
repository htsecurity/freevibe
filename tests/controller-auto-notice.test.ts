/**
 * Turning Auto on outside the sandbox prints one notice line that explains the dirty rule and points to
 * /sandbox (PENDIENTE.md, user request 2026-12-06): from /modo, /ajustes and Shift+Tab (all through
 * setSessionMode) and from a saved default at startup. Mock upstream, no live discovery, line screen.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
  setLang("es");
});
afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

function appState(mode: AppState["mode"]): AppState {
  return {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode, ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
  };
}

const NOTICE = "Auto fuera del sandbox: los tests y builds se ejecutan sin preguntar solo si la IA no ha escrito nada";

async function controller(options: { readonly mode?: AppState["mode"]; readonly chatOnly?: boolean } = {}): Promise<{ readonly app: AppController; readonly output: () => string; readonly input: PassThrough }> {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const input = new PassThrough();
  const screen = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: options.chatOnly ?? false, subfolder: false, state: appState(options.mode ?? "ask"), model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  return { app, output: () => stripTerminal(written).replace(/\s+/gu, " "), input };
}

const times = (text: string, part: string): number => text.split(part).length - 1;

describe("the Auto notice outside the sandbox", () => {
  it("prints once when Auto is turned on (Shift+Tab, /modo and /ajustes all go through setSessionMode)", async () => {
    const { app, output } = await controller();
    await app.open();
    app.setSessionMode("auto-edit");
    expect(output()).not.toContain(NOTICE);
    app.setSessionMode("auto");
    expect(times(output(), NOTICE)).toBe(1);
    expect(output()).toContain("Para ejecutarlos aislados: /sandbox.");
    app.setSessionMode("auto");
    expect(times(output(), NOTICE)).toBe(1);
    app.setSessionMode("plan");
    app.setSessionMode("auto");
    expect(times(output(), NOTICE)).toBe(2);
  });

  it("is not printed in a chat-only session (nothing runs there)", async () => {
    const { app, output } = await controller({ chatOnly: true });
    await app.open();
    app.setSessionMode("auto");
    expect(output()).not.toContain(NOTICE);
  });

  it("prints at startup when Auto is the saved default", async () => {
    const { app, output, input } = await controller({ mode: "auto" });
    const running = app.run();
    input.end();
    await running;
    expect(times(output(), NOTICE)).toBe(1);
  });
});

describe("the dirty card's «Yes for this session» lasts one session", () => {
  it("is kept by a reopen of the same session and dropped by a new one; what was written stays written", async () => {
    const { app } = await controller();
    await app.open();
    app.session.changes.note();
    app.session.changes.acceptRisk();
    expect(app.session.changes.changed()).toBe(false);
    await app.open(app.session.history(), app.writer, true);
    expect(app.session.changes.changed()).toBe(false);
    await app.open();
    expect(app.session.changes.changed()).toBe(true);
  });
});

describe("/sandbox aplicar puts AI-written files on the host", () => {
  it("marks the app's change tracker, so Auto asks before the next project task on the host", async () => {
    const { app } = await controller();
    await app.open();
    expect(app.session.changes.changed()).toBe(false);
    app.noteProjectChanged();
    expect(app.session.changes.changed()).toBe(true);
  });
});
