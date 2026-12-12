/**
 * T-PEND-5 for the TUI (S7-R1-03): AppController's /plan-uso passes the session's spending to buildPlan, so the
 * planner request is billed through the meter and counted in the stats (the paid filter itself is
 * plan-build-spending.test.ts, the path this wiring feeds). Chat-only
 * controller on a mock upstream; no live discovery; FREEVIBE_HOME is a temp folder; no network.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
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

const PLAN_JSON = JSON.stringify({ title: "t", summary: "s", assignments: {}, roleNotes: {}, recommendations: [] });

function appState(budgetUsd: number | undefined): AppState {
  return {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: { advisor: "beta/beta-coder" }, spanishOffered: false,
    ...(budgetUsd === undefined ? {} : { budgetUsd }),
  };
}

async function controller(budgetUsd: number | undefined): Promise<{ readonly app: AppController; readonly models: () => readonly string[] }> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const models: string[] = [];
  const upstream = await startMockUpstream((request, res) => {
    models.push(String((request.body as { model?: unknown } | undefined)?.model ?? ""));
    replyJson(res, 200, chatJson(PLAN_JSON));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: upstream.url }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const out = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const app = new AppController({ gateway, screen: createLineScreen(new PassThrough(), out), root: project.root, displayRoot: project.root, chatOnly: true, subfolder: false, state: appState(budgetUsd), model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  return { app, models: () => models };
}

describe("/plan-uso custom in the TUI goes through the meter (T-PEND-5)", () => {
  it("the planner request is billed and counted (the planner stays within the session's privacy: here its own model)", async () => {
    const { app, models } = await controller(undefined);
    await app.open();
    const result = await app.plan({ kind: "custom", text: "lo mejor" });
    expect(result.status).toBe("planned");
    expect(models()).toEqual(["alpha-coder"]);
    expect(app.stats.snapshot({ now: Date.now(), effort: "medium" }).totalRequests).toBe(1);
  });
});
