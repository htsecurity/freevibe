/**
 * Premium cost round 3 (F7): the typed `/advisor <question>` consulted the advisor with no billing, so a paid
 * consult added $0 to the meter, ignored the /maxcost ceiling and never counted towards the $5 checkpoint.
 * It now bills through the app's meter like ask_advisor. Chat-only controller on a mock upstream: no live
 * discovery, no app state written outside a temp FREEVIBE_HOME, no network.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { createSpendMeter } from "../src/agent/spend.js";
import { consultAdvisor, type ConsultRequestDone } from "../src/agent/tools/advisor.js";
import type { ChatEvent, Transport } from "../src/agent/types.js";
import type { AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { createLineScreen } from "../src/tui/line-screen.js";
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
  setLang("es");
});
afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
});

function appState(budgetUsd: number | undefined): AppState {
  return {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: { advisor: "alpha/alpha-coder" }, spanishOffered: false,
    ...(budgetUsd === undefined ? {} : { budgetUsd }),
  };
}

async function controller(budgetUsd: number | undefined): Promise<{ readonly app: AppController; readonly requests: () => number; readonly output: () => string }> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  let requests = 0;
  const upstream = await startMockUpstream((_request, res) => {
    requests += 1;
    replyJson(res, 200, chatJson("Mira el import."));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const out = new Writable({ write(chunk, _encoding, done) { written += String(chunk); done(); } });
  const app = new AppController({ gateway, screen: createLineScreen(new PassThrough(), out), root: project.root, displayRoot: project.root, chatOnly: true, subfolder: false, state: appState(budgetUsd), model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  return { app, requests: () => requests, output: () => stripSgr(written) };
}

describe("F7: /advisor <question> is metered", () => {
  it("a paid consult adds its cost to the app's meter", async () => {
    const { app, requests } = await controller(undefined);
    await app.open();
    await runSlash(app, "/advisor", "¿por qué falla el test?");
    expect(requests()).toBe(1);
    expect(app.spend.spent()).toBeGreaterThan(0);
  });

  it("the /maxcost ceiling stops a paid consult, with a Spanish message", async () => {
    const { app, requests, output } = await controller(0);
    await app.open();
    await runSlash(app, "/advisor", "¿por qué falla el test?");
    expect(requests()).toBe(0);
    expect(app.spend.spent()).toBe(0);
    expect(output()).toContain("tope de gasto");
  });
});

describe("N5: /advisor <question> shows in /estadisticas as an advisor call", () => {
  it("a consult counts as one advisor call, like ask_advisor", async () => {
    const { app } = await controller(undefined);
    await app.open();
    await runSlash(app, "/advisor", "¿por qué falla el test?");
    expect(app.stats.snapshot({ effort: "medium" }).advisorCalls).toBe(1);
  });

  it("a consult the /maxcost ceiling skipped is not counted", async () => {
    const { app } = await controller(0);
    await app.open();
    await runSlash(app, "/advisor", "¿por qué falla el test?");
    expect(app.stats.snapshot({ effort: "medium" }).advisorCalls).toBe(0);
  });
});

describe("R4-2: /advisor <question> adds a row and a request to /estadisticas", () => {
  it("rows and the request count add up to the meter after a paid consult", async () => {
    const { app } = await controller(undefined);
    await app.open();
    await runSlash(app, "/advisor", "¿por qué falla el test?");
    const snap = app.stats.snapshot({ effort: "medium" });
    expect(snap.totalRequests).toBe(1);
    expect(snap.byModel).toHaveLength(1);
    expect(snap.byModel[0]?.role).toBe("advisor");
    const rowSum = snap.byModel.reduce((sum, row) => sum + row.costUsd, 0);
    expect(rowSum).toBeGreaterThan(0);
    expect(rowSum).toBeCloseTo(app.spend.spent(), 12);
    expect(snap.totalCostUsd).toBeCloseTo(rowSum, 12);
  });

  it("a consult the /maxcost ceiling skipped adds no row", async () => {
    const { app } = await controller(0);
    await app.open();
    await runSlash(app, "/advisor", "¿por qué falla el test?");
    const snap = app.stats.snapshot({ effort: "medium" });
    expect(snap.totalRequests).toBe(0);
    expect(snap.byModel).toHaveLength(0);
  });
});

describe("R4-2: consultAdvisor reports what it billed", () => {
  const consult = async (events: readonly ChatEvent[]): Promise<readonly ConsultRequestDone[]> => {
    const done: ConsultRequestDone[] = [];
    const transport: Transport = { async *send() { yield* events; } };
    const billing = { meter: createSpendMeter(), costOf: () => 0.01, freeModel: () => false };
    await consultAdvisor({ transport, model: "alpha/m", question: "¿qué falla?", signal: new AbortController().signal, billing, onRequestDone: (event) => done.push(event) });
    return done;
  };

  it("a served consult that broke is reported with the estimate it was billed at", async () => {
    const done = await consult([{ type: "served", provider: "alpha", model: "m" }, { type: "text", text: "Mira" }, { type: "error", error: { kind: "stream_broken", partialText: "Mira" } }]);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ origin: { provider: "alpha", model: "m" }, estimated: true, cachedTokens: 0 });
    expect(done[0]?.promptTokens).toBeGreaterThan(0);
  });

  it("a consult no provider served reports nothing", async () => {
    expect(await consult([{ type: "error", error: { kind: "rate_limited", attempts: [] } }])).toHaveLength(0);
  });
});
