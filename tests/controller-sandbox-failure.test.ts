/**
 * Web spec §7.3 in the TUI: when /sandbox cannot open the VM, the TUI prints the per-kind sentence from
 * copy-sandbox.ts (shared with the web), not a generic line with the kind code. The manager is mocked to
 * fail; mock upstream, line screen, no engine.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Manager from "../src/agent/sandbox/manager.js";
import type { SandboxFailure } from "../src/agent/sandbox/types.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const failing = vi.hoisted(() => ({ failure: { kind: "no-engine" } as SandboxFailure }));

vi.mock("../src/agent/sandbox/manager.js", async (importOriginal) => {
  const original = await importOriginal<typeof Manager>();
  return { ...original, openPersistentSandbox: async () => ({ ok: false, failure: failing.failure }) };
});

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;

beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
});

afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

const state: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "offline", roleModels: {}, spanishOffered: false,
};

async function tui(): Promise<{ readonly app: AppController; readonly output: () => string }> {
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
  return { app, output: () => stripTerminal(written).replace(/\s+/gu, " ") };
}

describe("a sandbox that cannot open (§7.3)", () => {
  it("prints the per-kind sentence in Spanish and stays on the host", async () => {
    setLang("es");
    failing.failure = { kind: "engine-stopped", engine: "docker-desktop" };
    const { app, output } = await tui();
    await app.open();
    expect(await app.enterSandbox()).toBe(false);
    expect(output()).toContain("Docker Desktop está instalado pero parado. Ábrelo y vuelve a intentarlo.");
    expect(output()).not.toContain("engine-stopped");
    expect(app.sandboxSession).toBeUndefined();
  });

  it("prints the per-kind sentence in English, values filled", async () => {
    setLang("en");
    failing.failure = { kind: "disk-space", freeBytes: 1_250_000_000 };
    const { app, output } = await tui();
    await app.open();
    expect(await app.enterSandbox()).toBe(false);
    expect(output()).toContain("Not enough disk space (1.3 GB free).");
  });
});
