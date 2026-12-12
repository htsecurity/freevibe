/**
 * Slice A at the app level: the AppController wires the privacy class and the free-session paid gate
 * into ask_advisor and run_subtask. A real turn on mock upstreams (alpha, the session; beta, a paid or
 * training helper; gamma, a free advisor of another vendor): the main model calls the helper tool and
 * the test counts what each upstream received. No live discovery (replaced on the instance), no app
 * state written, no real network.
 */
import { PassThrough, Writable } from "node:stream";
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import type { Catalog } from "../src/catalog/schema.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockRequest, type MockUpstream } from "./helpers/fixtures.js";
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

const MAIN_PROMPT = "hola-main";

function live(ref: string, vendor: string, free: boolean): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: free ? 0 : 3, outputPer1M: free ? 0 : 15, isFree: free,
    contextLength: 200_000, supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor, general: 50, coding: 50,
    confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}

function toolCallJson(name: string, args: Record<string, unknown>): Record<string, unknown> {
  return {
    id: "chatcmpl-tool", object: "chat.completion", created: 0, model: "alpha-coder",
    choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

/** The main turn's first request calls the helper; everything else (tool result, subtask child) gets text. */
function mainModel(call: { readonly name: string; readonly args: Record<string, unknown> }) {
  return (req: MockRequest, res: ServerResponse): void => {
    const messages = (req.body.messages ?? []) as readonly { readonly role: string; readonly content?: unknown }[];
    const first = messages.some((m) => m.role === "user" && String(m.content).includes(MAIN_PROMPT)) && !messages.some((m) => m.role === "tool");
    replyJson(res, 200, first ? toolCallJson(call.name, call.args) : chatJson("done", "alpha-coder"));
  };
}

function withPrivacy(catalog: Catalog, privacy: Readonly<Record<string, "yes" | "no">>): Catalog {
  return {
    ...catalog,
    providers: catalog.providers.map((p) => (privacy[p.id] === undefined ? p : { ...p, privacy: { ...p.privacy, trainsOnFreeTier: privacy[p.id] ?? p.privacy.trainsOnFreeTier } })),
  };
}

interface Setup {
  readonly call: { readonly name: string; readonly args: Record<string, unknown> };
  readonly roleModels: AppState["roleModels"];
  readonly liveModels: readonly LiveModelInfo[];
  readonly privacy?: Readonly<Record<string, "yes" | "no">>;
}

async function runTurn(setup: Setup): Promise<{ readonly alpha: MockUpstream; readonly beta: MockUpstream; readonly gamma: MockUpstream; readonly history: string }> {
  const project = await createTempProject({ "a.ts": "x\n" });
  cleanup.push(project.cleanup);
  const alpha = await startMockUpstream(mainModel(setup.call));
  const beta = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("paid advice", "beta-coder")));
  const gamma = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("free advice", "gamma-coder")));
  cleanup.push(alpha.close, beta.close, gamma.close);
  const catalog = withPrivacy(testCatalog({ alpha: alpha.url, beta: beta.url, gamma: gamma.url }), setup.privacy ?? {});
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY", "GAMMA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const screen = createLineScreen(new PassThrough(), new Writable({ write(_chunk, _encoding, done) { done(); } }));
  const state: AppState = {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: true, autoSubtasks: true, modelTeam: true, sandboxNetwork: "online", roleModels: setup.roleModels, spanishOffered: false,
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state, model: "alpha/alpha-coder" });
  app.discoverModels = async () => setup.liveModels;
  cleanup.push(async () => { app.session?.close(); });
  await app.open();
  await app.turn(MAIN_PROMPT);
  return { alpha, beta, gamma, history: JSON.stringify(app.session.history()) };
}

const ALPHA_FREE = live("alpha/alpha-coder", "alphaco", true);
const BETA_PAID = live("beta/beta-coder", "betaco", false);

describe("the app's helpers from a free session with no cap", () => {
  it("ask_advisor never reaches a paid advisor role and tells the model why", async () => {
    const run = await runTurn({ call: { name: "ask_advisor", args: { question: "why?" } }, roleModels: { advisor: "beta/beta-coder" }, liveModels: [ALPHA_FREE, BETA_PAID] });
    expect(run.beta.requests).toHaveLength(0);
    expect(run.history).toContain("Not sent: the advisor model is paid");
  });

  it("ask_advisor asks a free advisor of the loop's list instead", async () => {
    const run = await runTurn({
      call: { name: "ask_advisor", args: { question: "why?" } }, roleModels: { advisor: "beta/beta-coder" },
      liveModels: [ALPHA_FREE, BETA_PAID, live("gamma/gamma-coder", "gammaco", true)],
    });
    expect(run.beta.requests).toHaveLength(0);
    expect(run.gamma.requests).toHaveLength(1);
  });

  it("a session model whose price nobody knows (missing from live data) is a free session: no paid helper", async () => {
    const run = await runTurn({ call: { name: "ask_advisor", args: { question: "why?" } }, roleModels: { advisor: "beta/beta-coder" }, liveModels: [BETA_PAID] });
    expect(run.beta.requests).toHaveLength(0);
    expect(run.history).toContain("Not sent: the advisor model is paid");
  });

  it("run_subtask never runs a paid model the agent names", async () => {
    const run = await runTurn({ call: { name: "run_subtask", args: { role: "explore", task: "look around", model: "beta/beta-coder" } }, roleModels: {}, liveModels: [ALPHA_FREE, BETA_PAID] });
    expect(run.beta.requests).toHaveLength(0);
    expect(run.history).toContain("beta/beta-coder is paid");
    expect(run.alpha.requests.some((req) => JSON.stringify(req.body.messages).includes("look around"))).toBe(true);
  });
});

describe("the app's helpers by privacy class", () => {
  it("a no-train session's training advisor goes through the private route: the trainer gets nothing", async () => {
    const run = await runTurn({
      call: { name: "ask_advisor", args: { question: "why?" } }, roleModels: { advisor: "beta/beta-coder" },
      liveModels: [ALPHA_FREE, live("beta/beta-coder", "betaco", true)], privacy: { alpha: "no", beta: "yes" },
    });
    expect(run.beta.requests).toHaveLength(0);
    expect(run.history).not.toContain("Not sent");
  });
});
