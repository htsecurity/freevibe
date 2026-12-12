/**
 * /estadisticas names each model like the status bar: the live display name ("Nemotron 3.5 Super VL"),
 * not the prettified id ("Nemotron 3 5 Super Vl"), in the table and in the stacked narrow layout
 * (review R6). Mock upstream, no live discovery, line screen.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import type { AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import { statsPanelLines } from "../src/app/views/stats-panel.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { NOW, plain, viewContext } from "./app-views-fixtures.js";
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

const NEMOTRON: LiveModelInfo = {
  ref: "alpha/nvidia/nemotron-3-5-super-vl", providerId: "alpha", providerName: "Alpha", modelId: "nvidia/nemotron-3-5-super-vl",
  displayName: "NVIDIA: Nemotron 3.5 Super VL", inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 128_000, supportsTools: true,
  isChinese: false, quality: 0.7, speed: 0.6, keyState: "key", vendor: "nvidia", createdMs: NOW, general: 50, coding: 50, confidence: 1,
  capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
};

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

function nemotronRequest(tracker: SessionStatsTracker): void {
  tracker.recordRequest({ provider: "alpha", model: "nvidia/nemotron-3-5-super-vl", role: "coder", promptTokens: 1_000, completionTokens: 100, estimated: false, latencyMs: 500, cachedTokens: 0 });
}

describe("/estadisticas model names", () => {
  it("uses the live display name, like the status bar", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
    cleanup.push(upstream.close);
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
    cleanup.push(gateway.close);
    let written = "";
    const screen = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
    const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
    app.discoverModels = async () => [NEMOTRON];
    cleanup.push(async () => { app.session?.close(); });
    await app.open();
    nemotronRequest(app.stats);
    // Through the loop's event, with a served id that differs from the requested one (an alias route).
    app.emit({ type: "request-done", origin: { provider: "alpha", model: "alpha-coder", served: "nvidia/nemotron-3-5-super-vl" }, promptTokens: 10, completionTokens: 5, estimated: false, reasoningChars: 0, latencyMs: 100, cachedTokens: 0 });
    expect(app.stats.snapshot({ effort: "medium" }).byModel.map((row) => row.ref)).toEqual([NEMOTRON.ref]);
    await runSlash(app, "/estadisticas", "");
    const text = stripTerminal(written);
    expect(text).toContain("Nemotron 3.5 Super VL");
    expect(text).not.toContain("Nemotron 3 5 Super Vl");
  });

  it("in the table and the stacked narrow layout when the facts are given; the tidy id without them", () => {
    const tracker = new SessionStatsTracker(0);
    nemotronRequest(tracker);
    const snap = tracker.snapshot({ now: 1_000, effort: "medium" });
    const facts = (ref: string) => (ref === NEMOTRON.ref ? { name: NEMOTRON.displayName } : undefined);
    for (const cols of [120, 40]) {
      const named = plain(statsPanelLines(snap, viewContext(cols, "es"), facts)).join("\n");
      expect(named).toContain("Nemotron 3.5 Super VL");
      expect(named).not.toContain("NVIDIA:");
    }
    expect(plain(statsPanelLines(snap, viewContext(120, "es"))).join("\n")).toContain("Nemotron 3 5 Super Vl");
  });
});
