/**
 * A4 item 2 at the app level: AppController keeps one spend meter across reopened sessions, the stats
 * total is that meter, and a saved $0 ceiling means free models only (paid requests never go out). Chat-only
 * controller on a mock upstream: no live discovery (replaced on the instance), no app state written.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import { DEFAULT_MAX_STEP_USD } from "../src/agent/session-window.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { stripSgr } from "./helpers/fake-tty.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
});
afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
});

function appState(budgetUsd: number | undefined): AppState {
  return {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
    ...(budgetUsd === undefined ? {} : { budgetUsd }),
  };
}

async function controller(budgetUsd: number | undefined, choose?: Screen["choose"]): Promise<{ readonly app: AppController; readonly requests: () => number }> {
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
  const lines = createLineScreen(new PassThrough(), new Writable({ write(_chunk, _encoding, done) { done(); } }));
  const screen: Screen = choose === undefined ? lines : { ...lines, choose };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: true, subfolder: false, state: appState(budgetUsd), model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  return { app, requests: () => requests };
}

describe("the app's one spend counter", () => {
  it("survives a reopen and is the stats total", async () => {
    const { app } = await controller(5);
    await app.open();
    await app.turn("hola");
    const spent = app.spend.spent();
    expect(spent).toBeGreaterThan(0);
    await app.open(app.session.history(), app.writer, true);
    expect(app.session.spentUsd()).toBe(spent);
    expect(app.session.budget()).toBe(5);
    expect(app.stats.snapshot({ effort: "medium" }).totalCostUsd).toBe(spent);
  });

  it("a saved ceiling of 0 means free models only: a paid model is not sent", async () => {
    const { app, requests } = await controller(0);
    await app.open();
    expect(app.spend.limit()).toBe(0);
    await app.turn("hola");
    expect(requests()).toBe(0);
  });

  it("/maxcost 0 keeps the $0 ceiling in the meter and the saved state", async () => {
    const { app } = await controller(5);
    await app.open();
    await app.setBudget(0);
    expect(app.spend.limit()).toBe(0);
    expect(app.state.budgetUsd).toBe(0);
  });
});

describe("the $5 checkpoint card (premium cost fix item 5)", () => {
  it("without /maxcost, a paid request after $5 spent shows the cancel-first card; its default stops the turn", async () => {
    const shown: ChoicePrompt<unknown>[] = [];
    const choose = (async (prompt: ChoicePrompt<unknown>) => {
      shown.push(prompt);
      return prompt.options[prompt.initialIndex ?? 0]?.value;
    }) as Screen["choose"];
    const { app, requests } = await controller(undefined, choose);
    await app.open();
    app.spend.add(5.5);
    await app.turn("hola");
    expect(requests()).toBe(0);
    expect(shown).toHaveLength(1);
    expect(stripSgr(shown[0]?.title ?? "")).toContain("$5.50");
    await app.open(app.session.history(), app.writer, true);
    await app.turn("sigue");
    expect(shown).toHaveLength(1);
    expect(requests()).toBe(1);
  });

  it("with /maxcost set there is no card", async () => {
    const shown: ChoicePrompt<unknown>[] = [];
    const choose = (async (prompt: ChoicePrompt<unknown>) => { shown.push(prompt); return prompt.cancelValue; }) as Screen["choose"];
    const { app, requests } = await controller(50, choose);
    await app.open();
    app.spend.add(5.5);
    await app.turn("hola");
    expect(shown).toHaveLength(0);
    expect(requests()).toBe(1);
  });
});

describe("/ajustes coste (premium cost fix item 4)", () => {
  it("saves the step cost through the real command and the app reads it live", async () => {
    const { app } = await controller(undefined);
    await app.open();
    expect(app.maxStepUsd()).toBe(DEFAULT_MAX_STEP_USD);
    await runSlash(app, "/ajustes", "coste 0,8");
    expect(app.maxStepUsd()).toBe(0.8);
    expect(app.state.maxStepUsd).toBe(0.8);
  });
});
