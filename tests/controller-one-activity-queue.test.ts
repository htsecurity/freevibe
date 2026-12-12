/**
 * One activity at a time, the queue drain and the held draft in the TUI (web spec §1.4 "One activity
 * per service", S3 unit "one activity, queue drain and held-draft"): text typed while a turn runs
 * (slash commands included) is queued, never started beside the running turn; after a finished turn the
 * queue drains in order, each item as the next input; after an unfinished one (here an upstream error)
 * nothing queued is sent and it all comes back as one draft with the queued.held sentence. This rule
 * still lives in AppController's run loop with the shared TypeAheadQueue (S3 part 3 decision); the web's
 * service.input takes it in S5. Real AppController on a mock upstream; the screen is a line screen with
 * a scripted input box and a type-ahead composer.
 */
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
  setLang("en");
});

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

const HELD = "Los mensajes en cola no se han enviado: están en el cuadro de texto para editarlos, enviarlos o borrarlos.";
const STATUS_LINE = "▍Estado Gateway de la app";

type Body = { readonly messages: readonly { readonly role: string; readonly content?: unknown }[] };

interface Run {
  /** The last user message of every upstream request, in arrival order. */
  readonly asked: readonly string[];
  /** The most requests the upstream ever had open at once. */
  readonly maxInFlight: number;
  readonly inputs: readonly InputOptions[];
  readonly output: string;
}

/** The user sends "primera"; while it runs they queue "segunda" and "/estado". */
async function session(status: number): Promise<Run> {
  const project = await createTempProject({ "package.json": "{}" });
  cleanup.push(project.cleanup);
  const asked: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const upstream = await startMockUpstream(async ({ body }, res) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const user = (body as Body).messages.filter(({ role }) => role === "user").at(-1);
    asked.push(typeof user?.content === "string" ? user.content : JSON.stringify(user?.content));
    await new Promise((resolve) => setTimeout(resolve, 20));
    inFlight -= 1;
    if (status === 200) replyJson(res, 200, chatJson("hecho"));
    else replyJson(res, status, { error: { message: "bad request" } });
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const line = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const inputs: InputOptions[] = [];
  let script: readonly InputResult[] = [{ kind: "submit", text: "primera" }];
  let typedAhead = false;
  const screen: Screen = {
    ...line,
    async readInput(options: InputOptions): Promise<InputResult> {
      inputs.push(options);
      const [next, ...rest] = script;
      script = rest;
      return next ?? { kind: "exit" };
    },
    startQueuedInput(_options: InputOptions, onSubmit: (text: string) => void): () => void {
      if (!typedAhead) {
        typedAhead = true;
        onSubmit("segunda");
        onSubmit("/estado");
      }
      return () => undefined;
    },
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { await app.close(); });
  await app.run();
  return { asked: asked.map((text) => text.split("\n\n")[0] ?? text), maxInFlight, inputs, output: stripTerminal(written).replace(/\s+/gu, " ") };
}

describe("one activity at a time in the TUI, with the type-ahead queue", () => {
  it("text queued during a turn waits for it, then drains in order (the slash command too) after it finished", async () => {
    const run = await session(200);
    expect(run.maxInFlight).toBe(1);
    expect(run.asked).toEqual(["primera", "segunda"]);
    const second = run.output.indexOf("segunda");
    expect(second).toBeGreaterThan(run.output.indexOf("primera"));
    // Legacy Windows consoles draw the mark as "|" (src/tui/glyphs.ts).
    expect(Math.max(run.output.lastIndexOf(STATUS_LINE), run.output.lastIndexOf(STATUS_LINE.replace("▍", "|")))).toBeGreaterThan(second);
    expect(run.output).not.toContain(HELD);
    // The input box opened only once the queue was empty, with no draft.
    expect(run.inputs.map((options) => options.initialText)).toEqual([undefined, undefined]);
  });

  it("after a turn that did not finish (an error) nothing queued is sent: it is back as one draft with the sentence", async () => {
    const run = await session(400);
    expect(run.asked.every((text) => text === "primera")).toBe(true);
    expect(run.output).toContain(HELD);
    expect(run.inputs.at(-1)?.initialText).toBe("segunda\n/estado");
  });
});
