/**
 * The ChangeTracker's lifetime in the TUI (web spec §1.4 ChangeTracker [WT], S3 unit "ChangeTracker
 * survives reopen" and "/nuevo forgets" the accepted risk). One tracker per run: every session the
 * controller opens (a reopen, /nuevo, /reanudar, a gateway restart, entering and leaving the sandbox)
 * gets the same instance, so what the AI wrote stays written. "Sí durante esta sesión, entiendo el
 * riesgo" lasts one session: a reopen of the same session keeps it, /nuevo drops it (forgetRisk,
 * controller.ts open). These rules still live in AppController (S3 part 3 decision); S5's
 * LiveProject takes them with the service lifecycle. The sandbox open is mocked with a fake minted
 * executor; mock upstream, line screen.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Manager from "../src/agent/sandbox/manager.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { FakeSandboxOpener } from "./helpers/fake-sandbox-open.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const sandbox = vi.hoisted(() => ({ opener: undefined as FakeSandboxOpener | undefined }));

vi.mock("../src/agent/sandbox/manager.js", async (importOriginal) => {
  const original = await importOriginal<typeof Manager>();
  const { fakeSandboxOpener } = await import("./helpers/fake-sandbox-open.js");
  sandbox.opener = fakeSandboxOpener();
  const opener = sandbox.opener;
  return { ...original, openPersistentSandbox: (options: { readonly projectRoot: string }) => opener.open(options) };
});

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
  await sandbox.opener?.cleanup();
  setLang("en");
});

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "auto", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "offline", roleModels: {}, spanishOffered: false,
};

async function controller(): Promise<AppController> {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const screen = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  await app.open();
  return app;
}

describe("one ChangeTracker per TUI run", () => {
  it("every session the run opens gets the same tracker, and a write stays written through all of them", async () => {
    const app = await controller();
    const tracker = app.session.changes;
    app.session.changes.note();
    const steps: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
      ["reopen", () => app.open(app.session.history(), app.writer, true)],
      ["/nuevo", () => runSlash(app, "/nuevo", "")],
      ["gateway restart", () => app.restartGateway()],
      ["sandbox enter", () => app.enterSandbox()],
      ["sandbox exit", () => app.exitSandbox()],
    ];
    for (const [name, step] of steps) {
      await step();
      expect(app.session.changes, name).toBe(tracker);
      expect(app.session.changes.state().written, name).toBe(true);
    }
    expect(sandbox.opener?.closes()).toBeGreaterThan(0);
  });

  it("the sandbox session itself shares it: a write noted inside the sandbox is the host's tracker too", async () => {
    const app = await controller();
    const tracker = app.session.changes;
    expect(await app.enterSandbox()).toBe(true);
    expect(app.sandboxSession).toBeDefined();
    expect(app.session.changes).toBe(tracker);
    app.session.changes.note();
    await app.exitSandbox();
    expect(app.session.changes.state().written).toBe(true);
  });
});

describe("the accepted risk lasts one session", () => {
  it("a reopen of the same session keeps it; /nuevo forgets it; the write stays written", async () => {
    const app = await controller();
    app.session.changes.note();
    app.session.changes.acceptRisk();
    await app.open(app.session.history(), app.writer, true);
    expect(app.session.changes.state()).toMatchObject({ written: true, riskAccepted: true });
    await runSlash(app, "/nuevo", "");
    expect(app.session.changes.state()).toMatchObject({ written: true, riskAccepted: false });
    expect(app.session.changes.changed()).toBe(true);
  });

  it("entering and leaving the sandbox keep it (grants preserved)", async () => {
    const app = await controller();
    app.session.changes.note();
    app.session.changes.acceptRisk();
    await app.enterSandbox();
    await app.exitSandbox();
    expect(app.session.changes.state()).toMatchObject({ written: true, riskAccepted: true });
  });
});
