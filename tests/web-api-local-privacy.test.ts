/**
 * T-PEND-5, web half (web spec §3.4 privacy and free→paid row): a web project on a local Ollama model
 * (a local mock that answers /api/show with tool support and fails every chat with 503) never falls back
 * to a cloud model, although the live list offers a paid and a free cloud coder; the control, a cloud
 * session on a provider that is down, does fall back to the cloud mock. The TUI half and the rule itself
 * are core (tests/routing-privacy.test.ts, tests/paid-fallback.test.ts); `/plan-uso` on a private session
 * is tests/app-helper-models.test.ts (its web control is S7's). No paid call: both upstreams are local mocks.
 */
import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { updateAppState } from "../src/app/app-state.js";
import type { Catalog } from "../src/catalog/schema.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import type { WireFrame } from "../src/web/protocol.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";
import { apiRig } from "./helpers/web-api.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const LOCAL_MODEL = "local/qwen-test";
/** gamma's catalog URL is a closed port: a cloud provider that is down. */
const DOWN_CLOUD_MODEL = "gamma/gamma-coder";

const live = (providerId: string, modelId: string, isFree: boolean): LiveModelInfo => ({
  ref: `${providerId}/${modelId}`, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: isFree ? 0 : 3, outputPer1M: isFree ? 0 : 15,
  isFree, contextLength: 128_000, supportsTools: true, isChinese: false, quality: 0.9, speed: 0.5, keyState: "key", vendor: "acme", createdMs: 0, general: 60,
  coding: 60, confidence: 1, capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
});

/** A local Ollama stand-in: tool support on /api/show, every chat fails. */
const ollamaDown = (): Promise<MockUpstream> => startMockUpstream((req, res) => (req.path.includes("/api/show")
  ? replyJson(res, 200, { capabilities: ["completion", "tools"], model_info: { "qwen.context_length": 32_768 } })
  : replyJson(res, 503, { error: { message: "down" } })));

const turnEnd = (frame: WireFrame): boolean => frame.e.type === "activity" && frame.e["kind"] === "turn" && frame.e["state"] === "end";

/** Runs one turn on `model` and answers how many requests reached the cloud mock. */
async function cloudRequestsFor(model: string): Promise<number> {
  const cloud = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("nube")));
  cleanup.push(() => cloud.close());
  const local = await ollamaDown();
  cleanup.push(() => local.close());
  const base = testCatalog({ alpha: cloud.url, beta: cloud.url, local: local.url });
  const catalog: Catalog = { ...base, providers: base.providers.map((provider) => (provider.id === "alpha" ? { ...provider, id: "openrouter", keyEnv: "OPENROUTER_API_KEY" } : provider)) };
  const made = await apiRig({
    hub: {
      gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: keysFor("OPENROUTER_API_KEY", "BETA_API_KEY", "GAMMA_API_KEY") }), usagePath: false }),
      discover: async () => [live("openrouter", "alpha-coder", false), live("beta", "beta-coder", true)],
    },
  });
  cleanup.push(made.close);
  const root = await made.folder("proyectos/privado");
  await made.trust(root);
  // The team's fallback chain is what may leave for the cloud (with the team off nothing falls back at all).
  await updateAppState((state) => ({ ...state, modelTeam: true, projectModels: { ...state.projectModels, [root]: model } }));
  const { pid } = jsonOf(await made.send("POST", "/app/api/projects/open", { path: root })).data as { pid: string };
  const reader = made.stream(`/app/api/projects/${pid}/events`, 0);
  expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
  await reader.next(turnEnd);
  return cloud.requests.length;
}

describe("T-PEND-5 in the web (HTTP half of P53): a local session never leaves for the cloud", () => {
  it("a local model that fails ends the turn without one cloud request", async () => {
    expect(await cloudRequestsFor(LOCAL_MODEL)).toBe(0);
  });

  it("control: a cloud session whose provider is down does fall back to the cloud", async () => {
    expect(await cloudRequestsFor(DOWN_CLOUD_MODEL)).toBeGreaterThan(0);
  });
});
