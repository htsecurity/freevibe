/**
 * Pins what each caller passes to createAgentSession (web S3 part 1, before session-factory.ts takes
 * over the build): the option keys, the scalar values and which options are functions, for runHeadless
 * (host default, plan with --max-requests) and AppController.open (fresh, reopen keeping grants, after
 * /nuevo from Full, chat-only). The factory may share code between the two callers but must not add or
 * drop an option for either: headless passes no tracker, grants, journal, effort or session id.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway, type EmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { runHeadless } from "../src/agent/headless.js";
import type * as LoopModule from "../src/agent/loop.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const recorded = vi.hoisted((): Record<string, unknown>[] => []);
vi.mock("../src/agent/loop.js", async (importOriginal) => {
  const real = await importOriginal<typeof LoopModule>();
  return {
    ...real,
    createAgentSession: (options: Parameters<typeof real.createAgentSession>[0]) => {
      recorded.push({ ...options });
      return real.createAgentSession(options);
    },
  };
});

const SCALARS = ["lang", "mode", "model", "stepCap", "stepCapHard", "effort", "chatOnly"] as const;

/** Keys (sorted), the scalar options, and which of the rest are present but undefined. */
function shape(options: Record<string, unknown> | undefined): Record<string, unknown> {
  if (options === undefined) throw new Error("no createAgentSession call");
  const keys = Object.keys(options).sort();
  return {
    keys,
    scalars: Object.fromEntries(SCALARS.filter((key) => key in options).map((key) => [key, options[key]])),
    undefinedKeys: keys.filter((key) => options[key] === undefined),
    history: Array.isArray(options.history) ? options.history.length : options.history,
    extraTools: Array.isArray(options.extraTools) ? options.extraTools.map((tool: { name: string }) => tool.name) : options.extraTools,
    sessionId: typeof options.sessionId,
  };
}

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
beforeEach(async () => {
  recorded.splice(0);
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
  setLang("en");
});
afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function gatewayFor(): Promise<EmbeddedGateway> {
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("done")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  return gateway;
}

const SETUP_KEYS = ["bench", "costOf", "freeModel", "globalSecrets", "localAvailable", "maxStepUsd", "paidModel", "premiumInputPrice", "privacyOf", "routeCandidates", "spend", "transport", "upstream", "window"];

describe("runHeadless", () => {
  it("host, default options", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    const gateway = await gatewayFor();
    const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
    await runHeadless({ executor, gateway, lang: "en", prompt: "hi", model: "alpha/alpha-coder" });
    expect(shape(recorded[0])).toEqual({
      keys: [...SETUP_KEYS, "executor", "extraTools", "history", "host", "lang", "mode", "model", "shell", "stepCap", "writer"].sort(),
      scalars: { lang: "en", mode: "ask", model: "alpha/alpha-coder", stepCap: undefined },
      undefinedKeys: ["history", "stepCap", "writer"],
      history: undefined,
      extraTools: ["web_search", "web_fetch"],
      sessionId: "undefined",
    });
  });

  it("plan with --max-requests and a fallback", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    const gateway = await gatewayFor();
    const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
    await runHeadless({
      executor, gateway, lang: "es", prompt: "hi", model: "alpha/alpha-coder", mode: "plan", maxRequests: 3, stepCap: 9,
      fallback: { liveModels: [], prefs: { preference: "balanced", wantsCheapPremium: true, efforts: ["medium"] }, architect: undefined },
    });
    const pinned = shape(recorded[0]);
    expect(pinned.keys).toEqual([...SETUP_KEYS, "escalationModel", "executor", "extraTools", "history", "host", "lang", "mode", "model", "route", "shell", "stepCap", "stepCapHard", "writer"].sort());
    expect(pinned.scalars).toEqual({ lang: "es", mode: "plan", model: "alpha/alpha-coder", stepCap: 3, stepCapHard: true });
  });
});

function appState(overrides: Partial<AppState> = {}): AppState {
  return {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false, ...overrides,
  };
}

async function controller(options: { readonly chatOnly?: boolean; readonly state?: Partial<AppState> } = {}): Promise<AppController> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const gateway = await gatewayFor();
  const line = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
  const screen: Screen = { ...line, async choose<T>(prompt: ChoicePrompt<T>): Promise<T> { return prompt.cancelValue; } };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: options.chatOnly ?? false, subfolder: false, state: appState(options.state), model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
  return app;
}

const APP_KEYS = [
  ...SETUP_KEYS, "advisorModel", "advisorModels", "chatOnly", "changes", "effort", "escalationModel", "executor", "extraTools", "grants", "history", "host", "lang",
  // onAdvisorRequest (v0.4 orch a5#3): the loop's own advisor consult reports to /stats, in the app only.
  "mode", "model", "onAdvisorRequest", "premiumNotice", "route", "sessionId", "shell", "spendCheckpoint", "stepCap", "undo", "writer",
].sort();

describe("AppController.open", () => {
  it("fresh", async () => {
    const app = await controller({ state: { effort: "high", stepCap: 12 } });
    await app.open();
    expect(shape(recorded[0])).toEqual({
      keys: APP_KEYS,
      scalars: { lang: "en", mode: "ask", model: "alpha/alpha-coder", stepCap: 12, effort: "high", chatOnly: false },
      undefinedKeys: ["advisorModel", "advisorModels", "grants"],
      history: 0,
      extraTools: ["web_search", "web_fetch"],
      sessionId: "string",
    });
  });

  it("reopen keeping grants passes the previous grants and mode; /nuevo from Full starts in ask", async () => {
    const app = await controller({ state: { autoAdvisor: true } });
    await app.open();
    app.setSessionMode("full");
    await app.open(app.session.history(), app.writer, true);
    const kept = recorded[1];
    expect(shape(kept).scalars).toMatchObject({ mode: "full" });
    expect(kept?.grants).toBeDefined();
    expect(shape(kept).undefinedKeys).toEqual(["stepCap"]);
    expect(shape(kept).extraTools).toEqual(["web_search", "web_fetch", "ask_advisor"]);
    await app.open();
    expect(shape(recorded[2]).scalars).toMatchObject({ mode: "ask" });
    expect(recorded[2]?.grants).toBeUndefined();
  });

  it("chat-only: no tools, no journal, no writer", async () => {
    const app = await controller({ chatOnly: true });
    await app.open();
    const pinned = shape(recorded[0]);
    expect(pinned.keys).toEqual(APP_KEYS);
    expect(pinned.scalars).toMatchObject({ chatOnly: true });
    expect(pinned.undefinedKeys).toEqual(["advisorModel", "advisorModels", "grants", "sessionId", "stepCap", "undo", "writer"]);
    expect(pinned.extraTools).toEqual([]);
    expect(pinned.sessionId).toBe("undefined");
  });
});
