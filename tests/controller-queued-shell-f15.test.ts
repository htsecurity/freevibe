/**
 * F15 in the TUI (a named S3 change, web spec §1.4, Q10): a `!` queued while the turn runs is held as a
 * draft when the turn then writes files, and runs as before when it writes nothing. A real AppController
 * on a mock upstream; the screen is a line screen with a type-ahead composer that queues one message.
 */
import { access } from "node:fs/promises";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { InputOptions, InputResult, Screen } from "../src/tui/screen.js";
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
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "auto-edit", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

type Body = { readonly messages: readonly { readonly role: string }[] };

const writeTest = (body: Body): Record<string, unknown> => body.messages.some(({ role }) => role === "tool")
  ? chatJson("listo")
  : { ...chatJson(""), choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "w1", type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "tests/x.test.js", content: "// new\n" }) } }] } }] };

async function session(reply: (body: Body) => Record<string, unknown>): Promise<{ readonly root: string; readonly inputs: InputOptions[]; readonly output: () => string }> {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream(({ body }, res) => { replyJson(res, 200, reply(body as Body)); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const line = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const inputs: InputOptions[] = [];
  const script: InputResult[] = [{ kind: "submit", text: "escribe un test" }];
  const screen: Screen = {
    ...line,
    async readInput(options: InputOptions): Promise<InputResult> {
      inputs.push(options);
      return script.shift() ?? { kind: "exit" };
    },
    startQueuedInput(_options: InputOptions, onSubmit: (text: string) => void): () => void {
      onSubmit("!touch ran.txt");
      return () => undefined;
    },
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  await app.run();
  return { root: project.root, inputs, output: () => stripTerminal(written).replace(/\s+/gu, " ") };
}

const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false);

describe("a queued `!` and the AI's writes (F15)", () => {
  it("after a turn that wrote tests/x.test.js the queued command is back as a draft and did not run", async () => {
    const { root, inputs, output } = await session(writeTest);
    expect(await exists(`${root}/tests/x.test.js`)).toBe(true);
    expect(await exists(`${root}/ran.txt`)).toBe(false);
    expect(inputs.at(-1)?.initialText).toBe("!touch ran.txt");
    expect(output()).toContain("Este comando se escribió antes de que la IA cambiara archivos; no se ha ejecutado.");
  });

  it("after a turn that wrote nothing it runs as before", async () => {
    const { root, inputs } = await session(() => chatJson("hola"));
    expect(await exists(`${root}/ran.txt`)).toBe(true);
    expect(inputs.at(-1)?.initialText).toBeUndefined();
  });
});
