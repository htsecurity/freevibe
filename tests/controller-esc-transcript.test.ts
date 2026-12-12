/**
 * S3-R1-02: the Esc transcript is unchanged now that Esc goes through service.abort(). A scripted TUI
 * session on the line screen: Esc mid-turn with a queued message ("Lo paraste tú.", the queue back as one
 * draft with its sentence, nothing sent), then Esc on an open command card, which the card takes as its
 * cancel value ("rechazado", "Lo paraste tú.", nothing run). The same assertions pass on the pre-review
 * tree 2f4cd1a; a real rich-screen run on keyless Kilo printed the same lines on both trees.
 */import { existsSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, InputOptions, InputResult, Screen } from "../src/tui/screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

const tool = (id: string, name: string, args: object): Record<string, unknown> => ({ ...chatJson(""), choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] });

const HELD = "Los mensajes en cola no se han enviado: están en el cuadro de texto para editarlos, enviarlos o borrarlos.";

const cleanup: Array<() => Promise<void>> = [];
const savedHome = process.env.FREEVIBE_HOME;
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  setLang("en");
});

it("Esc mid-turn holds the queue as one draft; Esc on a card refuses it and stops the turn", async () => {
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
  setLang("es");
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  let requests = 0;
  const upstream = await startMockUpstream((_request, res) => {
    requests += 1;
    // Request 1 never answers: only Esc ends that turn. Request 2 asks to run a command (a card).
    if (requests === 2) replyJson(res, 200, tool("t1", "run_command", { command: "touch hecho.txt", why: "crear" }));
    else if (requests > 2) replyJson(res, 200, chatJson("vale"));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const handlers = new Set<() => void>();
  const line = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  let script: readonly InputResult[] = [
    { kind: "submit", text: "piensa mucho" },
    { kind: "submit", text: "crea hecho.txt" },
  ];
  const drafts: string[] = [];
  let turns = 0;
  const screen: Screen = {
    ...line,
    onInterrupt(handler) { handlers.add(handler); return () => { handlers.delete(handler); }; },
    // Esc on an open card is the card's own key: it answers the card's cancel value.
    choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
      return new Promise<T>((resolve) => { setTimeout(() => { resolve(prompt.cancelValue); }, 50); });
    },
    async readInput(options: InputOptions): Promise<InputResult> {
      if (options.initialText !== undefined) drafts.push(options.initialText);
      const [next, ...rest] = script;
      script = rest;
      return next ?? { kind: "exit" };
    },
    startQueuedInput(_options: InputOptions, onSubmit: (text: string) => void): () => void {
      turns += 1;
      if (turns === 1) {
        onSubmit("siguiente");
        setTimeout(() => { for (const handler of [...handlers]) handler(); }, 200);
      }
      return () => undefined;
    },
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  await app.run();
  const output = stripTerminal(written).replace(/\s+/gu, " ");
  const first = output.indexOf("Lo paraste tú.");
  expect(first).toBeGreaterThan(output.indexOf("piensa mucho"));
  expect(output.indexOf(HELD)).toBeGreaterThan(first);
  expect(drafts).toEqual(["siguiente"]);
  // The queued message was never sent as a turn: two requests, one per submitted turn.
  expect(requests).toBe(2);
  const card = output.indexOf("touch hecho.txt", output.indexOf("crea hecho.txt"));
  expect(card).toBeGreaterThan(0);
  expect(output.indexOf("rechazado", card)).toBeGreaterThan(card);
  expect(output.indexOf("Lo paraste tú.", card)).toBeGreaterThan(card);
  expect(existsSync(join(project.root, "hecho.txt"))).toBe(false);
}, 30_000);
