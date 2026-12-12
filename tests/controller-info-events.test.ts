/**
 * The TUI prints the service's `info` events (S3-R3-04): a Full consent another client asked for, answered
 * in the terminal, whose apply throws prints the localized error line (reason redacted); a failed gateway
 * restart prints that line once and restartGateway() rejects with RestartFailedError, which the run loop
 * does not print a second time.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { RestartFailedError } from "../src/agent/service/session-lifecycle.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, InputResult, Screen } from "../src/tui/screen.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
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
  vi.restoreAllMocks();
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

async function harness(script: readonly InputResult[] = []) {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const lines: string[] = [];
  const line = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
  const screen: Screen = {
    ...line,
    commit(committed: readonly SafeText[]) { lines.push(...committed.map((text) => stripTerminal(text))); },
    async choose<T>(prompt: ChoicePrompt<T>): Promise<T> { return (prompt.options[0]?.value ?? prompt.cancelValue) as T; },
    async readInput(): Promise<InputResult> {
      const [next, ...rest] = pending;
      pending = rest;
      return next ?? { kind: "exit" };
    },
  };
  let pending = script;
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
  await app.open();
  return { app, gateway, lines };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe("info events in the TUI", () => {
  it("a web-opened Full consent answered here whose apply throws prints the error line", async () => {
    const h = await harness();
    vi.spyOn(h.app.session, "setMode").mockImplementation(() => { throw new Error("EACCES /tmp/estado.json"); });
    const result = await h.app.service.setMode("full", { id: "tab", kind: "web" });
    expect(result.status).toBe("awaiting-consent");
    await settle();
    const errors = h.lines.filter((text) => text.includes("No se pudieron activar los permisos completos"));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("EACCES /tmp/estado.json");
  });

  it("a failed gateway restart prints its line once and restartGateway() rejects with RestartFailedError", async () => {
    const h = await harness();
    vi.spyOn(h.gateway, "restart").mockRejectedValue(new Error("EADDRINUSE 127.0.0.1:4141"));
    await expect(h.app.restartGateway()).rejects.toBeInstanceOf(RestartFailedError);
    await settle();
    const errors = h.lines.filter((text) => text.includes("No se pudo reiniciar el gateway"));
    expect(errors).toEqual([expect.stringContaining("EADDRINUSE 127.0.0.1:4141")]);
  });

  it("from a slash command in the run loop: the failure line once, no second error line", async () => {
    const h = await harness([{ kind: "submit", text: "/ajustes steps 50" }]);
    vi.spyOn(h.gateway, "restart").mockRejectedValue(new Error("EADDRINUSE 127.0.0.1:4141"));
    await h.app.run();
    expect(h.lines.filter((text) => text.includes("No se pudo reiniciar el gateway"))).toHaveLength(1);
    expect(h.lines.filter((text) => text.includes("The gateway restart failed"))).toEqual([]);
  });
});
