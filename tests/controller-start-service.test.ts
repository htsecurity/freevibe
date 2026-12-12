/**
 * S3-R1-01 (web spec §1.4 start, §1.6 the TUI delegates): the TUI's startup is service.start: the
 * sandbox if asked, a session, the latest one with --continue; the TUI announces the mode itself after
 * its welcome, so the Auto notice still follows the welcome and appears once. Mock upstream, line screen.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

async function controller(options: { readonly mode?: AppState["mode"]; readonly chatOnly?: boolean; readonly continueLast?: boolean } = {}): Promise<{ readonly app: AppController; readonly output: () => string; readonly input: PassThrough }> {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const input = new PassThrough();
  const screen = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: options.chatOnly ?? false, subfolder: false, state: appState(options.mode ?? "ask"), model: "alpha/alpha-coder", ...(options.continueLast ? { continueLast: true } : {}) });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  return { app, output: () => stripTerminal(written).replace(/\s+/gu, " "), input };
}

const times = (text: string, part: string): number => text.split(part).length - 1;

describe("run() starts through the service", () => {
  it("calls service.start once with the CLI's options and leaves the announcement to the TUI", async () => {
    const { app, input } = await controller({ continueLast: true });
    const start = vi.spyOn(app.service, "start");
    const running = app.run();
    input.end();
    await running;
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ enterSandbox: false, continueLast: true, announce: false });
  });

  it("in Auto, the notice comes once, after the welcome", async () => {
    const { app, output, input } = await controller({ mode: "auto" });
    const running = app.run();
    input.end();
    await running;
    expect(times(output(), NOTICE)).toBe(1);
    expect(output().indexOf("freevibe")).toBeLessThan(output().indexOf(NOTICE));
  });
});
