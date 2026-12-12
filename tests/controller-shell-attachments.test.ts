/**
 * The TUI after the attachments and `!` rules moved to the service (S3): the same blocks, notes and lines.
 * A real AppController on a mock upstream and a line screen; `ls` runs for real in a temp project.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vitest";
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
});

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

async function tui(chatOnly = false): Promise<{ readonly app: AppController; readonly output: () => string }> {
  const project = await createTempProject({ "notes.txt": "hola\n", ".env": "A=1\n" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("ok")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const screen = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  await app.open();
  return { app, output: () => stripTerminal(written).replace(/\s+/gu, " ") };
}

it("attaches a project file and says which one it could not attach", async () => {
  const { app, output } = await tui();
  expect(await app.attachments("mira @notes.txt y @.env")).toEqual(["User-attached file notes.txt:\nhola\n"]);
  expect(output()).toContain("No se pudo adjuntar .env.");
});

it("`!ls` prints the output and notes it for the model", async () => {
  const { app, output } = await tui();
  await app.shell("ls");
  expect(output()).toContain("notes.txt");
  expect(app.pendingNote).toMatch(/^User ran this command: ls\nRedacted output:\n.*notes\.txt/su);
});

it("`!` in chat-only says so and runs nothing", async () => {
  const { app, output } = await tui(true);
  await app.shell("ls");
  expect(output()).toContain("Solo chat en esta carpeta.");
  expect(app.pendingNote).toBeUndefined();
});
