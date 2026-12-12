/**
 * The subtask child bills with the same free check as the app's billing() (meter + gatewayFreeCheck,
 * paidModel included): a model the price table calls free (a `:free` id) that live discovery KNOWS is
 * paid is not free for the child either, so its /maxcost ceiling stops it (and its $5 checkpoint asks).
 * Before, the child got freeModel + costOf only and sent such a model past a reached ceiling. Mock
 * upstreams, no live discovery, no network.
 */
import { PassThrough, Writable } from "node:stream";
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockRequest } from "./helpers/fixtures.js";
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
const CHILD_MODEL = "beta/beta-coder:free";

function live(ref: string, free: boolean): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: free ? 0 : 3, outputPer1M: free ? 0 : 15, isFree: free,
    contextLength: 200_000, supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor: providerId, general: 50, coding: 50,
    confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}

function subtaskCall(): Record<string, unknown> {
  const args = { role: "explore", task: "look around", model: CHILD_MODEL };
  return {
    id: "chatcmpl-tool", object: "chat.completion", created: 0, model: "alpha-coder",
    choices: [{ index: 0, message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "run_subtask", arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function mainModel(req: MockRequest, res: ServerResponse): void {
  const messages = (req.body.messages ?? []) as readonly { readonly role: string; readonly content?: unknown }[];
  const first = messages.some((m) => m.role === "user" && String(m.content).includes(MAIN_PROMPT)) && !messages.some((m) => m.role === "tool");
  replyJson(res, 200, first ? subtaskCall() : chatJson("done", "alpha-coder"));
}

async function childRequestsPastCeiling(): Promise<number> {
  const project = await createTempProject({ "a.ts": "x\n" });
  cleanup.push(project.cleanup);
  const alpha = await startMockUpstream(mainModel);
  const beta = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("child report", "beta-coder:free")));
  cleanup.push(alpha.close, beta.close);
  const catalog = testCatalog({ alpha: alpha.url, beta: beta.url });
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const screen = createLineScreen(new PassThrough(), new Writable({ write(_chunk, _encoding, done) { done(); } }));
  const state: AppState = {
    trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
    effort: "medium", autoAdvisor: false, autoSubtasks: true, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [live("alpha/alpha-coder", true), live(CHILD_MODEL, false)];
  cleanup.push(async () => { app.session?.close(); });
  await app.open();
  // A /maxcost ceiling above $0 (so paid helpers may run) that is already reached.
  app.spend.setLimit(1);
  app.spend.add(1);
  await app.turn(MAIN_PROMPT);
  expect(alpha.requests.some((req) => JSON.stringify(req.body.messages).includes("tool"))).toBe(true);
  return beta.requests.length;
}

describe("the subtask child's free check includes paidModel", () => {
  it("a ':free' id that live data knows is paid is stopped by the reached ceiling in the child", async () => {
    expect(await childRequestsPastCeiling()).toBe(0);
  });
});
