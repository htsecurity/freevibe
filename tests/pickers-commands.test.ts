/**
 * v0.4 audit, slash commands with nothing to show (a7#10), /new feedback (a7#9), /compact on an empty
 * conversation (a7#5) and /usage drawn once (a7#1): each runs through the real command on a controller
 * with a mock upstream. No app state is written and no live discovery runs.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import { localProbe } from "../src/app/usage.js";
import { getLang, setLang, type Lang } from "../src/lib/lang.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { stripSgr } from "./helpers/fake-tty.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
let savedLang: Lang;
beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  savedLang = getLang();
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
});
afterEach(async () => {
  setLang(savedLang);
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
});

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

interface Harness {
  readonly app: AppController;
  readonly requests: () => number;
  /** Everything committed to the screen so far, without colours. */
  readonly printed: () => string;
  readonly prompts: ChoicePrompt<unknown>[];
  readonly cleared: () => number;
}

async function harness(options: { readonly chatOnly?: boolean; readonly answer?: (prompt: ChoicePrompt<unknown>) => unknown } = {}): Promise<Harness> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  let requests = 0;
  const upstream = await startMockUpstream((_request, res) => {
    requests += 1;
    replyJson(res, 200, chatJson("hola"));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const chunks: string[] = [];
  const lines = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { chunks.push(chunk.toString("utf8")); done(); } }));
  const prompts: ChoicePrompt<unknown>[] = [];
  let cleared = 0;
  const choose = (async (prompt: ChoicePrompt<unknown>) => {
    prompts.push(prompt);
    return options.answer ? options.answer(prompt) : prompt.cancelValue;
  }) as Screen["choose"];
  const screen: Screen = { ...lines, choose, clear: () => { cleared += 1; } };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: options.chatOnly ?? true, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  await app.open();
  return { app, requests: () => requests, printed: () => stripSgr(chunks.join("")), prompts, cleared: () => cleared };
}

const LANGS = ["en", "es"] as const;

describe.each(LANGS)("commands with nothing to list say so in one line (%s)", (lang) => {
  it("/diff in a new session opens no menu", async () => {
    setLang(lang);
    const { app, prompts, printed } = await harness();
    await runSlash(app, "/diff", "");
    expect(prompts).toHaveLength(0);
    expect(printed()).toContain(lang === "en" ? "No files changed in this session yet." : "Aún no hay archivos cambiados en esta sesión.");
  });

  it("/permissions with no grants opens no menu", async () => {
    setLang(lang);
    const { app, prompts, printed } = await harness();
    await runSlash(app, "/permisos", "");
    expect(prompts).toHaveLength(0);
    expect(printed()).toContain(lang === "en" ? "No command permissions granted this session." : "No has dado permisos de comandos en esta sesión.");
  });

  it("/resume with no earlier sessions opens no menu", async () => {
    setLang(lang);
    const { app, prompts, printed } = await harness({ chatOnly: false });
    await runSlash(app, "/reanudar", "");
    expect(prompts).toHaveLength(0);
    expect(printed()).toContain(lang === "en" ? "No earlier sessions in this project." : "No hay sesiones anteriores en este proyecto.");
  });

  it("/compact on an empty conversation calls no model", async () => {
    setLang(lang);
    const { app, requests, printed } = await harness();
    await runSlash(app, "/compactar", "");
    expect(requests()).toBe(0);
    expect(printed()).toContain(lang === "en" ? "Nothing to compact yet." : "Aún no hay nada que compactar.");
    expect(printed()).not.toMatch(/Context estimate|Contexto estimado|Could not|No se pudo/u);
  });

  it("/new clears the screen and says a new session started", async () => {
    setLang(lang);
    const { app, printed, cleared } = await harness();
    const before = printed().length;
    await runSlash(app, "/nuevo", "");
    expect(cleared()).toBe(1);
    expect(printed().slice(before)).toContain(lang === "en" ? "New session started." : "Sesión nueva.");
  });

  it("/usage prints the table once and then asks which provider to detail in a short menu", async () => {
    setLang(lang);
    const { app, printed, prompts } = await harness();
    await runSlash(app, "/uso", "");
    expect(printed().match(lang === "en" ? /Usage · /gu : /Uso · /gu)).toHaveLength(1);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.body).toEqual([]);
    expect(stripSgr(prompts[0]?.title ?? "")).toBe(lang === "en" ? "Detail per provider" : "Detalle por proveedor");
    expect(stripSgr(prompts[0]?.hint ?? "")).toContain("Esc");
  });
});

describe("/usage detail and refresh", () => {
  it("Enter on a provider prints its detail and returns to the menu without printing the table again", async () => {
    setLang("en");
    let asked = 0;
    const { app, printed, prompts } = await harness({
      answer: (prompt) => { asked += 1; return asked === 1 ? prompt.options[0]?.value : prompt.cancelValue; },
    });
    await runSlash(app, "/uso", "");
    expect(prompts).toHaveLength(2);
    expect(printed().match(/Usage · /gu)).toHaveLength(1);
    expect(printed()).toContain("Last live reading");
  });
});

describe("/compact with a conversation", () => {
  it("still compacts once there is something to compact", async () => {
    setLang("en");
    const { app, requests, printed } = await harness();
    await app.turn("hola ".repeat(2_000));
    const sent = requests();
    await runSlash(app, "/compactar", "");
    expect(requests()).toBeGreaterThan(sent);
    expect(printed()).toContain("Context estimate");
  });
});

describe("/usage and Ollama (a7#12)", () => {
  it("with no local model chosen it never claims Ollama is not running", () => {
    expect(localProbe(false, undefined)).toEqual({ running: true, model: undefined });
    expect(localProbe(false, "")).toEqual({ running: true, model: "" });
  });

  it("a chosen model that did not answer is still «not running», and one that answered is running", () => {
    expect(localProbe(false, "qwen3.5")).toEqual({ running: false, model: "qwen3.5" });
    expect(localProbe(true, "qwen3.5")).toEqual({ running: true, model: "qwen3.5" });
  });
});
