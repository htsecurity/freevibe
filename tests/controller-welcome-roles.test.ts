/**
 * The welcome card's team (Advisor, Subtareas) names the models the session really calls: on a
 * local-only session a cloud advisor or worker goes through the local route (helper-models.ts), so the
 * card must not show the cloud role (integration F3). Mock upstream, no live discovery, line screen.
 */
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { stripTerminal } from "../src/lib/sanitize.js";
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
  setLang("en");
});

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: true, autoSubtasks: true, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

function live(ref: string, free: boolean): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: free ? 0 : 3, outputPer1M: free ? 0 : 15, isFree: free,
    contextLength: 200_000, supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor: providerId, general: 50, coding: 50,
    confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}

async function welcome(model: string, state: Partial<AppState> = {}, liveModels: readonly LiveModelInfo[] = []): Promise<string> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream((_request, res) => { replyJson(res, 200, chatJson("hola")); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const input = new PassThrough();
  const screen = createLineScreen(input, new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: { ...STATE, ...state }, model });
  app.discoverModels = async () => liveModels;
  // The role choice the live optimizer would make: cloud advisor and worker.
  app.roleAssignments = () => ({ architect: "beta/beta-architect", coder: model, advisor: "beta/beta-advisor", worker: "beta/beta-worker" });
  cleanup.push(async () => { app.session?.close(); });
  const running = app.run();
  input.end();
  await running;
  return stripTerminal(written);
}

describe("the welcome card's team", () => {
  // These unpriced roles are not known to be free: the session reaches them under a ceiling above $0 (N1).
  it("shows the cloud advisor and worker on a cloud session", async () => {
    const text = await welcome("alpha/alpha-coder", { budgetUsd: 5 });
    expect(text).toMatch(/Beta Advisor/u);
    expect(text).toMatch(/Beta Worker/u);
  });

  it("on a local-only session shows the local route the helpers really use, not the cloud roles", async () => {
    const text = await welcome("freevibe/agent-local");
    expect(text).not.toMatch(/Beta Advisor/u);
    expect(text).not.toMatch(/Beta Worker/u);
    expect(text).toMatch(/Equipo: .*Asesor solo local/u);
    expect(text).toContain("Subtareas solo local");
  });

  it("on a local-only session leaves out the architect, which a pinned session never calls", async () => {
    const text = await welcome("freevibe/agent-local");
    expect(text).not.toMatch(/Beta Architect/u);
    expect(text).not.toMatch(/Arquitecto/u);
  });

  it("names neither the advisor nor the worker when the advisor and subtasks are switched off", async () => {
    const text = await welcome("alpha/alpha-coder", { autoAdvisor: false, autoSubtasks: false, budgetUsd: 5 });
    expect(text).not.toMatch(/Beta Advisor|Asesor/u);
    expect(text).not.toMatch(/Beta Worker|Subtareas/u);
    expect(text).toMatch(/Arquitecto Beta Architect/u);
  });

  describe("on a free session with no cap (N1: only the roles it may reach)", () => {
    // The live catalog knows the session model is free and the architect and advisor are paid.
    const PRICED = [live("alpha/alpha-coder", true), live("beta/beta-architect", false), live("beta/beta-advisor", false), live("beta/beta-worker", true)];

    it("leaves out the paid architect and advisor it may not call, and does not warn about paid models", async () => {
      const text = await welcome("alpha/alpha-coder", {}, PRICED);
      expect(text).not.toMatch(/beta-architect|Arquitecto/u);
      expect(text).not.toMatch(/beta-advisor|Asesor/u);
      expect(text).toMatch(/Subtareas beta-worker/u);
      expect(text).not.toContain("Usas modelos de pago sin tope");
    });

    it("names them again once a /maxcost ceiling above $0 lets the session spend", async () => {
      const text = await welcome("alpha/alpha-coder", { budgetUsd: 5 }, PRICED);
      expect(text).toMatch(/Arquitecto beta-architect/u);
      expect(text).toMatch(/Asesor beta-advisor/u);
    });

    it("names them when the session model itself is paid", async () => {
      const paidHead = [live("alpha/alpha-coder", false), ...PRICED.slice(1)];
      const text = await welcome("alpha/alpha-coder", {}, paidHead);
      expect(text).toMatch(/Arquitecto beta-architect/u);
      expect(text).toMatch(/Asesor beta-advisor/u);
      expect(text).toContain("Usas modelos de pago sin tope");
    });
  });
});
