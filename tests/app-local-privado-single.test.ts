/**
 * /local and /privado with one model for everything (spec 2026-12-11 Task 5, Q2), through the real command
 * switch on a real AppController: /local picks a concrete model on this computer (never the local-only route
 * with the team off), says why and how when nothing can be used, and keeps the Solo local route behind a usable
 * model with the team on; /privado stays the one route the team off runs, and the screens call it Privado.
 * The local listing is stubbed (Task 3's seam), so nothing reaches Ollama; the catalog's local provider is a
 * closed port named "ollama".
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { LocalModelRow, LocalModelsState } from "../src/agent/service/local-models.js";
import { readAppState, updateAppState, type AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import type { Catalog } from "../src/catalog/schema.js";
import { loadConfig, type UserConfig } from "../src/lib/config.js";
import { setLang, type Lang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoiceOption } from "../src/tui/screen.js";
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
  effort: "medium", autoAdvisor: true, autoSubtasks: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false, modelTeam: false,
};

const LOCAL_ROUTE = "freevibe/agent-local";
const PRIVATE_ROUTE = "freevibe/agent-private";

function live(ref: string): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: 0, outputPer1M: 0, isFree: true,
    contextLength: 200_000, supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor: providerId, general: 50, coding: 50,
    confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}

function row(id: string, over: Partial<LocalModelRow> = {}): LocalModelRow {
  return { id, provider: "ollama", ref: `ollama/${id}`, sizeBytes: 4_000_000_000, tools: true, fits: true, eligible: true, recommended: false, ...over };
}

const CODER = row("fake-coder:7b", { recommended: true });
const CHAT = row("fake-chat:3b", { tools: false, eligible: false, unusable: { kind: "no-tools" } });
const HUGE = row("fake-huge:70b", { sizeBytes: 42_400_000_000, fits: false, eligible: false, unusable: { kind: "too-big", sizeBytes: 42_400_000_000, memoryBytes: 25_769_803_776 } });

const CUSTOM = row("qwen", { provider: "lmstudio", ref: "lmstudio/qwen", tools: false, toolsUnknown: true });

/** testCatalog with its local provider named "ollama", as the shipped catalog names it: a closed port, or `url`. */
function withOllama(base: Catalog, url?: string): Catalog {
  return {
    ...base,
    providers: base.providers.map((provider) => (provider.id === "local" ? { ...provider, id: "ollama", ...(url === undefined ? {} : { baseUrl: `${url}/v1` }) } : provider)),
    routes: base.routes.map((route) => ({ ...route, candidates: route.candidates.map((candidate) => (candidate.provider === "local" ? { ...candidate, provider: "ollama" } : candidate)) })),
  };
}

interface Rig {
  readonly app: AppController;
  readonly root: string;
  /** Every model the commands asked the app to switch to (the switch itself is not run). */
  readonly chosen: string[];
  /** The lines committed since the rig started, without colours. */
  readonly committed: () => string[];
  /** Every picker's option values. */
  readonly values: () => unknown[][];
  /** The footer the screen drew last, without colours. */
  readonly footer: () => string;
  readonly run: () => Promise<string>;
  readonly answer: (...values: readonly unknown[]) => void;
}

interface RigOptions {
  readonly team?: boolean;
  readonly listed?: LocalModelsState;
  /** Record the switches instead of running them. */
  readonly recordOnly?: boolean;
  readonly root?: string;
  /** A fake Ollama the "ollama" provider points to (else a closed port). */
  readonly ollamaUrl?: string;
  readonly config?: Partial<UserConfig>;
}

/** A fake Ollama on port 0 (never 11434): fake-coder:7b installed, with tools. */
async function fakeOllama(): Promise<string> {
  const server: Server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/api/tags") res.end(JSON.stringify({ models: [{ name: "fake-coder:7b", size: 4_000_000_000 }] }));
    else if (req.url === "/api/show") res.end(JSON.stringify({ capabilities: ["completion", "tools"], model_info: { "llama.context_length": 32_768 } }));
    else res.end("{}");
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  cleanup.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function rig(options: RigOptions = {}): Promise<Rig> {
  const project = options.root === undefined ? await createTempProject() : undefined;
  if (project) cleanup.push(project.cleanup);
  const root = options.root ?? project?.root ?? "";
  const alpha = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(alpha.close);
  const catalog = withOllama(testCatalog({ alpha: alpha.url, beta: "http://127.0.0.1:9/v1" }), options.ollamaUrl);
  const config = testConfig(options.config);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config, catalog, keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const saved = options.root === undefined ? { ...STATE, modelTeam: options.team === true } : { ...await readAppState(), modelTeam: options.team === true };
  await updateAppState(() => saved);
  let written = "";
  let footer: readonly SafeText[] = [];
  const committed: string[] = [];
  const values: unknown[][] = [];
  const answers: unknown[] = [];
  const input = new PassThrough();
  const screen = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const setLive = screen.setLive.bind(screen);
  screen.setLive = (state) => { footer = state.footer ?? footer; setLive(state); };
  screen.choose = async (request) => {
    values.push(request.options.map((option: ChoiceOption<unknown>) => option.value));
    if (answers.length === 0) return request.cancelValue;
    const next = answers.shift();
    return request.options.find((option) => option.value === next)?.value ?? request.cancelValue;
  };
  const app = new AppController({ gateway, screen, root, displayRoot: root, chatOnly: false, subfolder: false, state: saved });
  const models = [live("alpha/alpha-coder")];
  app.discoverModels = async () => { app.liveModels = models; return models; };
  const listed = options.listed ?? { running: true, models: [] };
  app.localModels = async () => listed;
  const commit = app.commit.bind(app);
  app.commit = (...lines) => { committed.push(...lines.map((line) => stripTerminal(line))); commit(...lines); };
  const chosen: string[] = [];
  if (options.recordOnly !== false) app.chooseModel = async (ref) => { chosen.push(ref); };
  cleanup.push(async () => { app.session?.close(); });
  const run = async (): Promise<string> => {
    const running = app.run();
    input.end();
    await running;
    return stripTerminal(written);
  };
  return {
    app, root, chosen, committed: () => [...committed], values: () => values, footer: () => footer.map((line) => stripTerminal(line)).join("\n"), run,
    answer: (...next) => { answers.push(...next); },
  };
}

/** The lines committed after `before` lines, as one text. */
const since = (lines: readonly string[], before: number): string => lines.slice(before).join("\n");


describe("/local", () => {
  it("/local with the team off pins a concrete local model, never freevibe/agent-local", async () => {
    // More rows than page 1 shows: /local lists every one, the unusable ones dim and never picked.
    const extra = Array.from({ length: 6 }, (_unused, index) => row(`extra-${index}:1b`));
    const { app, chosen, values, run, answer } = await rig({ listed: { running: true, models: [CHAT, CODER, HUGE, CUSTOM, ...extra] } });
    await run();
    answer("ollama/fake-coder:7b");
    await runSlash(app, "/local", "");
    expect(chosen).toEqual(["ollama/fake-coder:7b"]);
    const shown = values().at(-1) ?? [];
    expect(shown).toHaveLength(10);
    expect(shown).toContain("__unusable__:ollama/fake-chat:3b");
    // A custom local server's model (LM Studio, llama-server) can be picked too.
    expect(shown).toContain("lmstudio/qwen");
    expect(values().flat()).not.toContain(LOCAL_ROUTE);
  });

  it("an Ollama model picked in /local becomes config.localModel and the session's model (a fake Ollama on port 0)", async () => {
    const { app, root, run, answer } = await rig({ recordOnly: false, ollamaUrl: await fakeOllama(), listed: { running: true, models: [CODER] } });
    await run();
    answer("ollama/fake-coder:7b");
    await runSlash(app, "/local", "");
    await app.service.restarted();
    expect((await loadConfig()).localModel).toBe("fake-coder:7b");
    expect(app.session.model()).toBe("ollama/fake-coder:7b");
    expect((await readAppState()).projectModels[root]).toBe("ollama/fake-coder:7b");
  });

  it("/local with no local provider on says only how to get one, never that Ollama is not running", async () => {
    const { app, committed, values, run } = await rig({ config: { disabledProviders: ["ollama"] } });
    await run();
    const opened = values().length;
    const before = committed().length;
    await runSlash(app, "/local", "");
    const said = since(committed(), before);
    expect(said).toMatch(/^Instala un modelo con herramientas en Ollama o conecta un servidor local con \/conectar$/u);
    expect(values()).toHaveLength(opened);
  });

  it("/local with no usable model says why and how, and changes nothing", async () => {
    const { app, chosen, committed, values, run } = await rig({ listed: { running: true, models: [CHAT, HUGE] } });
    await run();
    const opened = values().length;
    const before = committed().length;
    await runSlash(app, "/local", "");
    const said = since(committed(), before);
    expect(said).toMatch(/fake-chat:3b: no sabe usar herramientas/u);
    expect(said).toMatch(/fake-huge:70b: no cabe en la memoria/u);
    expect(said).toMatch(/Instala un modelo con herramientas en Ollama o conecta un servidor local con \/conectar/u);
    expect(values()).toHaveLength(opened);
    expect(chosen).toEqual([]);
    expect((await loadConfig()).localModel).toBeUndefined();
  });

  it("/local with Ollama off says so and how to get a local model, and opens nothing", async () => {
    const { app, chosen, committed, values, run } = await rig({ listed: { running: false, models: [] } });
    await run();
    const opened = values().length;
    const before = committed().length;
    await runSlash(app, "/local", "");
    const said = since(committed(), before);
    expect(said).toMatch(/no sabe usar herramientas|Ollama no está en marcha/u);
    expect(said).toMatch(/\/conectar/u);
    expect(values()).toHaveLength(opened);
    expect(chosen).toEqual([]);
  });

  it("the Solo local route is offered only when a local model can be used (team on)", async () => {
    const { app, chosen, committed, values, run } = await rig({ team: true, listed: { running: true, models: [CHAT] } });
    await run();
    app.localChoice = () => undefined;
    const before = committed().length;
    await runSlash(app, "/local", "");
    expect(since(committed(), before)).toMatch(/\/conectar/u);
    await runSlash(app, "/modelo", "");
    expect(values().flat()).not.toContain(LOCAL_ROUTE);
    expect(chosen).toEqual([]);
    expect((await loadConfig()).localModel).toBeUndefined();
  });

  it("/local with the team on and a usable local model keeps today's flow: the model is saved, then the Solo local route", async () => {
    const { app, chosen, values, run, answer } = await rig({ team: true, listed: { running: true, models: [CHAT, CUSTOM, CODER] } });
    await run();
    app.localChoice = () => CODER.ref;
    answer("fake-coder:7b");
    await runSlash(app, "/local", "");
    // Only the usable Ollama models are offered on this path (today's list), by their Ollama name: never a custom server's.
    expect(values().at(-1)).toEqual(["fake-coder:7b", undefined]);
    expect((await loadConfig()).localModel).toBe("fake-coder:7b");
    expect(chosen).toEqual([LOCAL_ROUTE]);
  });
});

describe("/privado", () => {
  it("/privado with the team off keeps the private route, and the screens call it Privado", async () => {
    const first = await rig({ recordOnly: false });
    await first.run();
    const before = first.committed().length;
    await runSlash(first.app, "/privado", "");
    expect(first.app.session.model()).toBe("freevibe/agent-private");
    expect((await readAppState()).projectModels[first.root]).toBe(PRIVATE_ROUTE);
    // The private message is two lines (the local setup offer is a card, cancelled here).
    const message = first.committed().slice(before);
    expect(message).toHaveLength(2);
    // The next launch opens on Privado too: its welcome and the footer before any answer say Privado, never a model.
    const second = await rig({ recordOnly: false, root: first.root });
    const welcome = await second.run();
    const welcomeAndFooter = [welcome, first.footer(), second.footer()].join("\n");
    for (const footer of [first.footer(), second.footer()]) {
      expect(footer).toMatch(/Privado/u);
      expect(footer).not.toMatch(/alpha-coder/u);
    }
    expect(second.app.session.model()).toBe(PRIVATE_ROUTE);
    expect(welcomeAndFooter).toMatch(/Privado/u);
    expect(welcomeAndFooter).not.toMatch(/alpha-coder/u);
  });

  it.each(["es", "en"] as const)("the /privado message is two lines that fit 100 columns and keep the R-7 wording (%s)", async (language: Lang) => {
    setLang(language);
    const { app, committed, run } = await rig({ recordOnly: false });
    await run();
    const before = committed().length;
    await runSlash(app, "/privado", "");
    const message = committed().slice(before);
    expect(message).toHaveLength(2);
    for (const line of message) expect(line.length).toBeLessThanOrEqual(100);
    expect(message.join(" ")).toContain(language === "es" ? "tu modelo local y proveedores que no entrenan con tus datos" : "your local model and providers that don't train on your data");
    expect(message.join(" ")).not.toMatch(/no sale nada|nothing leaves|solo (tu )?modelo local|only (your )?local model|local-only/iu);
  });
});
