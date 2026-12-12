/**
 * The model-failed card through the real AppController (spec 2026-12-11, Task 2): with the team off and
 * the one model failing (a mock upstream answering 502), the TUI shows "… no responde"; «Elegir otro
 * modelo…» stops the turn and opens /modelo once it has ended, and the model picked there becomes this
 * project's model. A line screen, live discovery stubbed; nothing leaves the machine.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { readAppState, updateAppState, type AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { stripSgr } from "./helpers/fake-tty.js";
import type { ChoicePrompt } from "../src/tui/screen.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";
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
  effort: "medium", autoAdvisor: false, autoSubtasks: false, sandboxNetwork: "online", roleModels: {}, spanishOffered: false, modelTeam: false,
};

interface Rig {
  readonly app: AppController;
  readonly alpha: MockUpstream;
  readonly beta: MockUpstream;
  readonly root: string;
  readonly prompts: ChoicePrompt<unknown>[];
  readonly run: () => Promise<string>;
}

/** Alpha always answers `status` (502 by default); `answers` are the picker answers by option value, in order (then cancel). */
async function rig(answers: readonly unknown[], status = 502): Promise<Rig> {
  const project = await createTempProject({ "a.txt": "hola\n" });
  cleanup.push(project.cleanup);
  const alpha = await startMockUpstream((_request, res) => { replyJson(res, status, { error: { message: "upstream down" } }); });
  cleanup.push(alpha.close);
  const beta = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("desde beta")); });
  cleanup.push(beta.close);
  const catalog = testCatalog({ alpha: alpha.url, beta: beta.url });
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  await updateAppState(() => STATE);
  let written = "";
  const input = new PassThrough();
  const screen = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const prompts: ChoicePrompt<unknown>[] = [];
  const queue = [...answers];
  screen.choose = async (request) => {
    prompts.push(request as ChoicePrompt<unknown>);
    written += `${[request.title, ...(request.body ?? []), ...request.options.map((option) => option.label)].join("\n")}\n`;
    const next = queue.shift();
    return request.options.find((option) => option.value === next)?.value ?? request.cancelValue;
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder", firstPrompt: "hola" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  const run = async (): Promise<string> => {
    const running = app.run();
    input.end();
    await running;
    return stripTerminal(written);
  };
  return { app, alpha, beta, root: project.root, prompts, run };
}

const title = (prompt: ChoicePrompt<unknown>): string => stripSgr(prompt.title);
const chats = (upstream: MockUpstream): number => upstream.requests.filter((request) => request.path.includes("chat/completions")).length;

describe("the model-failed card in the TUI", () => {
  it("after pick-model the TUI opens /modelo when the turn ends and the pick becomes the project model", async () => {
    const { app, alpha, beta, root, prompts, run } = await rig(["pick-model", "beta/beta-coder"]);
    const text = await run();
    expect(prompts.map(title)).toContain("Alpha Coder no responde");
    const failed = prompts.findIndex((prompt) => title(prompt) === "Alpha Coder no responde");
    const models = prompts.findIndex((prompt) => /^Modelos?\b/u.test(title(prompt)));
    expect(models).toBeGreaterThan(failed);
    expect((await readAppState()).projectModels[root]).toBe("beta/beta-coder");
    expect(app.session.model()).toBe("beta/beta-coder");
    expect(text).toMatch(/Se queda como modelo de este proyecto; vuelve con \/modelo/u);
    // Nothing went to beta by itself: the failed turn stayed on alpha.
    expect(chats(alpha)).toBeGreaterThan(0);
    expect(chats(beta)).toBe(0);
  });

  it("use-local switches the session through the model port mid-turn: the retry goes to that model, pinned, and the line says it stays", async () => {
    const { app, alpha, beta, root, prompts, run } = await rig(["use-local"]);
    // Stands in for a configured local model with tools (Task 3 lists them); beta answers in its place.
    app.localChoice = () => "beta/beta-coder";
    const text = await run();
    expect(prompts[0]?.options.map((option) => option.value)).toEqual(["retry", "pick-model", "use-local", "stop"]);
    expect(chats(alpha)).toBe(1);
    expect(chats(beta)).toBe(1);
    expect(app.session.model()).toBe("beta/beta-coder");
    expect((await readAppState()).projectModels[root]).toBe("beta/beta-coder");
    expect(text).toMatch(/Se queda como modelo de este proyecto; vuelve con \/modelo/u);
    expect(text).toMatch(/desde beta/u);
  });

  it.each([[401, /clave rechazada/u], [404, /modelo no encontrado/u]] as const)("an upstream %i is a configuration problem: no card, no retry, the turn names it", async (status, why) => {
    const { app, alpha, beta, prompts, run } = await rig(["retry"], status);
    const text = await run();
    expect(prompts.map(title)).not.toContain("Alpha Coder no responde");
    expect(prompts).toEqual([]);
    expect(text).toMatch(why);
    expect(text).not.toMatch(/no responde/u);
    expect(chats(alpha)).toBe(1);
    expect(chats(beta)).toBe(0);
    expect(app.session.model()).toBe("alpha/alpha-coder");
  });

  it("names the model as the footer does, never by its raw ref (v0.6.0, FR-f)", async () => {
    const { prompts, run } = await rig(["stop"]);
    await run();
    const labels = (prompts[0]?.options ?? []).map((option) => stripSgr(option.label));
    expect(labels[0]).toBe("Reintentar con Alpha Coder");
    expect([title(prompts[0] ?? { title: "" } as ChoicePrompt<unknown>), ...labels].join("\n")).not.toContain("alpha/alpha-coder");
  });

  it("«Parar aquí» ends the turn on the same model and opens nothing", async () => {
    const { app, beta, prompts, run } = await rig(["stop"]);
    await run();
    expect(prompts.map(title)).toEqual(["Alpha Coder no responde"]);
    expect(app.session.model()).toBe("alpha/alpha-coder");
    expect(chats(beta)).toBe(0);
  });
});
