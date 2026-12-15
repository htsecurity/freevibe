/**
 * Review of slice A (A-1, A-3): the free-session gate with the app's REAL price seams (the bundled
 * catalog, gatewayModelProfile, costOfCall), not a `:free ? 0 : 0.01` stub.
 * - A-1: the recommended route freevibe/agent counts as a free session even when live data cannot prove
 *   every target free (discovery failed, or a target is missing from it): only a head KNOWN to be paid
 *   (or a cap above $0) lets helpers, fallbacks, escalation and loop advice reach paid models.
 * - A-3: a paid model of an agent-named family on a gateway that also serves free models (kilo, requesty)
 *   is not free because of its provider, and a definite "paid" from live data is never overridden.
 * Stub transports and a stub fetch: no network, no model calls.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { BUNDLED_GATEWAY_FREE, clearLiveModelPrices, knownModelPrice, modelCostProfile } from "../src/agent/orchestrator/pricing.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { gatewayFreeCheck, sessionSetup } from "../src/agent/session-setup.js";
import type { WindowGateway, WindowModelInfo } from "../src/agent/session-window.js";
import { createSpendMeter, isFreeRequest, paidLinksAllowed, reachableModels, type Billing } from "../src/agent/spend.js";
import { createAskAdvisorTool } from "../src/agent/tools/advisor.js";
import { createRunSubtaskTool } from "../src/agent/tools/subtask.js";
import type { ChatEvent, ChatRequest, HostToolContext, Transport } from "../src/agent/types.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { FetchLike } from "../src/gateway/upstream.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders, type Runtime } from "../src/lib/runtime.js";
import { clearLiveCatalogCache, discoverAllReadyModels } from "../src/providers/live-catalog.js";
import { emptyAnswer, hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const catalog = await loadCatalogFrom(bundledCatalogDir());
const key = (value: string) => ({ value, source: "env" as const });
const config = userConfigSchema.parse({ token: "fv-local-test-token-0123456789" });

function gatewayWith(keys: Runtime["keys"]): WindowGateway {
  const runtime: Runtime = { catalog, config, keys };
  return { runtime: () => runtime, localInfo: () => undefined, localWindow: () => undefined };
}

/** Gemini, Groq and OpenRouter keys (placeholders): freevibe/agent resolves to their free targets. */
const FREE_KEYS = gatewayWith({ GEMINI_API_KEY: key("test-gemini"), GROQ_API_KEY: key("test-groq"), OPENROUTER_API_KEY: key("test-openrouter") });
const GATEWAY_KEYS = gatewayWith({ KILO_API_KEY: key("test-kilo"), REQUESTY_API_KEY: key("test-requesty") });

const AGENT = "freevibe/agent";
const PAID = "openrouter/anthropic/claude-opus-4.6";
const info = (ref: string, isFree: boolean): WindowModelInfo => ({ ref, isFree, contextLength: 128_000 });
const AGENT_TARGETS = [
  "gemini/gemini-4-hydrogen", "gemini/gemini-3.8-flash", "groq/openai/gpt-oss-120b", "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
  "gemini/gemini-3.6-flash", "groq/qwen/qwen3.8-27b",
];
const INCOMPLETE = AGENT_TARGETS.filter((ref) => ref !== "groq/qwen/qwen3.8-27b").map((ref) => info(ref, true));

const executor: HostExecutor = { kind: "host", root: "/r", shellLabel: "bash", run: () => Promise.reject(new Error("never")) };
const ctx: HostToolContext = {
  root: "/r", signal: new AbortController().signal, mode: "ask", outBudgetChars: 8000, executor,
  redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 },
};

function billingOf(gateway: WindowGateway, live: readonly WindowModelInfo[], ceiling?: number): Billing {
  return { meter: createSpendMeter(ceiling), ...gatewayFreeCheck(gateway, () => live) };
}

/** Runs one subtask naming `wanted` and one ask_advisor whose role is `advisor`; returns the models reached. */
async function helpersReach(billing: Billing, head: string, wanted: string, advisor: string): Promise<{ readonly ran: readonly string[]; readonly sent: readonly string[] }> {
  const ran: string[] = [];
  const sent: string[] = [];
  const subtask = createRunSubtaskTool({
    resolveModel: (_role, override) => override ?? head, billing, sessionModel: () => head, emit: () => undefined,
    runChild: async ({ model }) => { ran.push(model); return { ok: true, model, output: "x", requests: 1 }; },
  });
  await subtask.execute({ role: "explore", task: "look", model: wanted }, ctx);
  const transport: Transport = {
    async *send(request: ChatRequest): AsyncIterable<ChatEvent> {
      sent.push(request.model);
      yield { type: "finish", reason: "stop", text: "ok", toolCalls: [] };
    },
  };
  await createAskAdvisorTool({ transport, resolveModel: () => advisor, billing, sessionModel: () => head, alternatives: () => [] }).execute({ question: "q" }, ctx);
  return { ran, sent };
}

beforeEach(() => {
  clearLiveModelPrices();
  clearLiveCatalogCache();
});

describe("A-1: the recommended route freevibe/agent is a free session", () => {
  it.each([
    ["no live data (discovery failed)", [] as readonly WindowModelInfo[]],
    ["live data missing one target", INCOMPLETE],
  ])("audit probe, %s: run_subtask and ask_advisor never reach a paid model", async (_label, live) => {
    const billing = billingOf(FREE_KEYS, live);
    expect(paidLinksAllowed(billing, AGENT)).toBe(false);
    const reached = await helpersReach(billing, AGENT, PAID, PAID);
    expect(reached.ran).toEqual([AGENT]);
    expect(reached.sent).toEqual([]);
  });

  it("a /maxcost cap above $0 still lets the paid helper run", async () => {
    const reached = await helpersReach(billingOf(FREE_KEYS, [], 5), AGENT, PAID, PAID);
    expect(reached.ran).toEqual([PAID]);
    expect(reached.sent).toEqual([PAID]);
  });

  it("a head known to be paid (price table or live data) keeps paid helpers", async () => {
    expect(paidLinksAllowed(billingOf(FREE_KEYS, []), "openrouter/anthropic/claude-sonnet-4.6")).toBe(true);
    expect(paidLinksAllowed(billingOf(FREE_KEYS, [info("openrouter/acme/coder-x", false)]), "openrouter/acme/coder-x")).toBe(true);
    const reached = await helpersReach(billingOf(FREE_KEYS, []), "openrouter/anthropic/claude-sonnet-4.6", PAID, PAID);
    expect(reached.ran).toEqual([PAID]);
  });

  it("a head whose price nobody knows does not unlock paid models", () => {
    expect(paidLinksAllowed(billingOf(FREE_KEYS, []), "openrouter/acme/coder-x")).toBe(false);
  });

  describe("R-4: the free agent routes never unlock paid helpers on their own", () => {
    const ONE_PAID = [...INCOMPLETE, info("groq/qwen/qwen3.8-27b", false)];

    it.each([AGENT, "freevibe/agent-fast", "freevibe/agent-reasoning", "agent"])("audit probe: %s with one target live-marked paid is not a paid session", async (head) => {
      const billing = billingOf(FREE_KEYS, ONE_PAID);
      expect(paidLinksAllowed(billing, head)).toBe(false);
      const reached = await helpersReach(billing, head, PAID, PAID);
      expect(reached.ran).toEqual([head]);
      expect(reached.sent).toEqual([]);
    });

    it("the alias is still not counted free, so a /maxcost cap still applies to it", () => {
      expect(isFreeRequest([AGENT], billingOf(FREE_KEYS, ONE_PAID))).toBe(false);
    });

    it("a /maxcost cap above $0 still unlocks the paid helper", async () => {
      const reached = await helpersReach(billingOf(FREE_KEYS, ONE_PAID, 5), AGENT, PAID, PAID);
      expect(reached.ran).toEqual([PAID]);
      expect(reached.sent).toEqual([PAID]);
    });

    it("a route the user defined with a target known to be paid is still a paid session", () => {
      const runtime: Runtime = { ...FREE_KEYS.runtime(), config: { ...config, routes: { "my/mix": [{ provider: "groq", model: "qwen/qwen3.8-27b" }, { provider: "gemini", model: "gemini-3.8-flash" }] } } };
      const gateway: WindowGateway = { runtime: () => runtime, localInfo: () => undefined, localWindow: () => undefined };
      expect(paidLinksAllowed(billingOf(gateway, ONE_PAID), "my/mix")).toBe(true);
    });
  });

  it("the app's session setup hands the loop the known-paid seam", async () => {
    const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config, keys: FREE_KEYS.runtime().keys }), usagePath: false });
    try {
      const setup = sessionSetup({ gateway, windowModels: () => [], spend: createSpendMeter(undefined) });
      const billing: Billing = { meter: setup.spend, costOf: setup.costOf, freeModel: setup.freeModel, paidModel: setup.paidModel };
      expect(paidLinksAllowed(billing, AGENT)).toBe(false);
      expect(paidLinksAllowed(billing, "openrouter/anthropic/claude-sonnet-4.6")).toBe(true);
    } finally {
      await gateway.close();
    }
  });

  it("the loop of a freevibe/agent session never escalates or asks a paid advisor without a cap", async () => {
    const project = await createTempProject({ "a.ts": "x\n", "b.ts": "y\n" });
    try {
      const check = gatewayFreeCheck(FREE_KEYS, () => []);
      const escalating = scriptedTransport([emptyAnswer("gemini"), emptyAnswer("gemini"), textAnswer("gemini", "ok")]);
      const host = recordingHost();
      await (await hostSession(project.root, escalating, host, { model: AGENT, escalationModel: () => PAID, ...check })).runTurn("go", new AbortController().signal);
      expect(escalating.requests().map((r) => r.model)).not.toContain(PAID);

      const a = toolAnswer("gemini", [{ name: "read_file", args: { path: "a.ts" } }]);
      const b = toolAnswer("gemini", [{ name: "read_file", args: { path: "b.ts" } }]);
      const looping = scriptedTransport([a, b, a, b], (request) => textAnswer("gemini", request.tools === undefined ? "try another way" : "done"));
      await (await hostSession(project.root, looping, recordingHost(), { model: AGENT, advisorModels: () => [PAID], ...check })).runTurn("go", new AbortController().signal);
      expect(looping.requests().map((r) => r.model)).not.toContain(PAID);
    } finally {
      await project.cleanup();
    }
  });
});

describe("R-5: a direct model on a paid-tier provider is known paid even without a price", () => {
  const PAID_KEYS = gatewayWith({ XAI_API_KEY: key("test-xai"), OPENAI_API_KEY: key("test-openai") });

  it.each(["xai/grok-code-fast-1", "openai/codex-mini-latest"])("audit probe: %s with discovery failed keeps paid links and helpers", (head) => {
    const billing = billingOf(PAID_KEYS, []);
    expect(paidLinksAllowed(billing, head)).toBe(true);
    expect(reachableModels(billing, head, ["openai/gpt-5.2"])).toEqual(["openai/gpt-5.2"]);
  });

  it("a ':free' id on a paid-tier provider is not known paid, and a hybrid provider's unpriced model is not either", () => {
    const billing = billingOf(gatewayWith({ OPENAI_API_KEY: key("test-openai"), MISTRAL_API_KEY: key("test-mistral") }), []);
    expect(paidLinksAllowed(billing, "openai/some-model:free")).toBe(false);
    expect(paidLinksAllowed(billing, "mistral/acme-small")).toBe(false);
  });
});

describe("A-3: a paid model on a gateway that also serves free models", () => {
  const AGENT_NAMED = ["kilo/anthropic/claude-opus-4.6", "kilo/anthropic/claude-sonnet-4.6", "requesty/anthropic/claude-opus-4-6", "requesty/openai/gpt-5.2"];

  it.each(AGENT_NAMED)("audit probe: %s is not priced free because of its provider", (ref) => {
    expect(modelCostProfile(ref).isFree).toBe(false);
  });

  it("every free model the bundled catalog lists stays free", () => {
    const free = new Set(["gemini", "groq", "nvidia", "kilo", "cloudflare", "zai", "cohere", "requesty"]);
    const refs = catalog.providers.filter(({ id }) => free.has(id)).flatMap((p) => p.models.map((m) => `${p.id}/${m.id}`));
    expect(refs.length).toBeGreaterThan(20);
    expect(refs.filter((ref) => !modelCostProfile(ref).isFree)).toEqual([]);
  });

  it("a priceless paid entry in a gateway's live list is registered as paid", async () => {
    const listing = { data: [{ id: "anthropic/claude-opus-4.6", name: "Anthropic: Claude Opus 4.6", context_length: 200_000, supported_parameters: ["tools"] }, { id: "kilo-auto/free", name: "Kilo Auto Free", context_length: 200_000, supported_parameters: ["tools"] }] };
    const fetchImpl: FetchLike = async (url) => new Response(JSON.stringify(url.includes("kilo") ? listing : { data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    const models = await discoverAllReadyModels(GATEWAY_KEYS.runtime(), { fetchImpl });
    expect(models.find((m) => m.ref === "kilo/anthropic/claude-opus-4.6")?.isFree).toBe(false);
    expect(models.find((m) => m.ref === "kilo/kilo-auto/free")?.isFree).toBe(true);
    expect(modelCostProfile("kilo/anthropic/claude-opus-4.6").isFree).toBe(false);
  });

  it("a priceless model of a paid family on the user's own free-tier provider stays free", async () => {
    const listing = { data: [{ id: "qwen/qwen3-coder-30b", name: "Qwen3 Coder 30B", context_length: 128_000, supported_parameters: ["tools"] }] };
    const fetchImpl: FetchLike = async (url) => new Response(JSON.stringify(url.includes("127.0.0.1:8767") ? listing : { data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    const own = userConfigSchema.parse({
      token: "fv-local-test-token-0123456789",
      customProviders: [{ id: "selfhost", name: "Self-hosted", protocol: "openai", baseUrl: "http://127.0.0.1:8767/v1", tier: "free", models: [{ id: "placeholder", tags: ["coder", "tools"] }] }],
    });
    const runtime: Runtime = { catalog: mergeCustomProviders(catalog, own), config: own, keys: {} };
    const models = await discoverAllReadyModels(runtime, { fetchImpl });
    const ref = "selfhost/qwen/qwen3-coder-30b";
    expect(models.find((m) => m.ref === ref)?.isFree).toBe(true);
    const gateway: WindowGateway = { runtime: () => runtime, localInfo: () => undefined, localWindow: () => undefined };
    expect(paidLinksAllowed(billingOf(gateway, models), ref)).toBe(false);
  });

  it("uses the actual local provider to price custom models, even with a commercial model's name", () => {
    const own = userConfigSchema.parse({
      token: "fv-local-test-token-0123456789",
      customProviders: [{ id: "lab", name: "Local QA", protocol: "openai", baseUrl: "http://127.0.0.1:8809/v1", tier: "local", models: [{ id: "qwen3:0.6b", tags: ["coder", "tools"] }] }],
    });
    const runtime: Runtime = { catalog: mergeCustomProviders(catalog, own), config: own, keys: {} };
    const gateway: WindowGateway = { runtime: () => runtime, localInfo: () => undefined, localWindow: () => undefined };
    const check = gatewayFreeCheck(gateway, () => []);
    const counts = { promptTokens: 2000, completionTokens: 60, cachedTokens: 0 };
    for (const model of ["qwen3:0.6b", "grok-4", "gpt-5.2"]) expect(check.costOf({ provider: "lab", model, ...counts })).toBe(0);
    expect(check.costOf({ provider: "xai", model: "grok-4", requested: "lab/grok-4", ...counts })).toBeGreaterThan(0);
    expect(check.costOf({ provider: "unknown", model: "qwen3:0.6b", ...counts })).toBeGreaterThan(0);
  });

  it("audit probe: from a free kilo-auto session the real gate runs and sends no agent-named paid model", async () => {
    const billing = billingOf(GATEWAY_KEYS, []);
    const reached = await helpersReach(billing, "kilo/kilo-auto/free", "kilo/anthropic/claude-opus-4.6", "requesty/anthropic/claude-opus-4-6");
    expect(reached.ran).toEqual(["kilo/kilo-auto/free"]);
    expect(reached.sent).toEqual([]);
  });

  const UNLISTED = ["kilo/openai/gpt-oss-120b", "kilo/mistralai/mistral-medium-3.1", "kilo/x-ai/grok-code-fast-1", "kilo/meta-llama/llama-4-maverick", "requesty/mistral/mistral-medium-latest"];

  it.each(UNLISTED)("R-3 audit probe: an unlisted priceless gateway id outside the paid families (%s) is unknown, not free", (ref) => {
    expect(knownModelPrice(ref)).toBeUndefined();
    expect(modelCostProfile(ref).isFree).toBe(false);
    expect(isFreeRequest([ref], billingOf(GATEWAY_KEYS, []))).toBe(false);
  });

  it("R-3 audit probe: from a free kilo-auto session an agent-named unlisted kilo id never runs", async () => {
    const reached = await helpersReach(billingOf(GATEWAY_KEYS, []), "kilo/kilo-auto/free", "kilo/openai/gpt-oss-120b", "requesty/mistral/mistral-medium-latest");
    expect(reached.ran).toEqual(["kilo/kilo-auto/free"]);
    expect(reached.sent).toEqual([]);
  });

  it("R-3: the bundled gateway free list names only models the bundled catalog lists for that provider", () => {
    const listed = new Set(catalog.providers.flatMap((p) => p.models.map((m) => `${p.id}/${m.id}`.toLowerCase())));
    expect(BUNDLED_GATEWAY_FREE.size).toBeGreaterThan(0);
    expect([...BUNDLED_GATEWAY_FREE].filter((ref) => !listed.has(ref))).toEqual([]);
  });

  it("R-3: a priceless unlisted entry in a gateway's live list is not registered free; a listed one is", async () => {
    const kilo = { data: [{ id: "openai/gpt-oss-120b", name: "gpt-oss-120b", context_length: 128_000, supported_parameters: ["tools"] }] };
    const requesty = { data: [{ id: "nvidia/nemotron-3-ultra-550b-a55b", name: "Nemotron 3 Ultra", context_length: 128_000, supported_parameters: ["tools"] }] };
    const fetchImpl: FetchLike = async (url) => new Response(JSON.stringify(url.includes("kilo") ? kilo : url.includes("requesty") ? requesty : { data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    const models = await discoverAllReadyModels(GATEWAY_KEYS.runtime(), { fetchImpl });
    expect(models.find((m) => m.ref === "kilo/openai/gpt-oss-120b")?.isFree).toBe(false);
    expect(models.find((m) => m.ref === "requesty/nvidia/nemotron-3-ultra-550b-a55b")?.isFree).toBe(true);
  });

  it("R3-REG: after live discovery a priceless unlisted gateway entry is still unknown, never paid-unlocking", async () => {
    const kilo = { data: [
      { id: "openai/gpt-oss-120b", name: "gpt-oss-120b", context_length: 128_000, supported_parameters: ["tools"] },
      { id: "anthropic/claude-opus-4.6", name: "Anthropic: Claude Opus 4.6", context_length: 200_000, supported_parameters: ["tools"] },
    ] };
    const requesty = { data: [{ id: "mistral/mistral-medium-latest", name: "Mistral Medium", context_length: 128_000, supported_parameters: ["tools"] }] };
    const fetchImpl: FetchLike = async (url) => new Response(JSON.stringify(url.includes("kilo") ? kilo : url.includes("requesty") ? requesty : { data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    const models = await discoverAllReadyModels(GATEWAY_KEYS.runtime(), { fetchImpl });
    const billing = billingOf(GATEWAY_KEYS, models);
    for (const ref of ["kilo/openai/gpt-oss-120b", "requesty/mistral/mistral-medium-latest"]) {
      expect(knownModelPrice(ref)).toBeUndefined();
      expect(modelCostProfile(ref).isFree).toBe(false);
      expect(isFreeRequest([ref], billing)).toBe(false);
      expect(paidLinksAllowed(billing, ref)).toBe(false);
    }
    const reached = await helpersReach(billing, "kilo/openai/gpt-oss-120b", "kilo/anthropic/claude-opus-4.6", "kilo/anthropic/claude-opus-4.6");
    expect(reached.ran).toEqual(["kilo/openai/gpt-oss-120b"]);
    expect(reached.sent).toEqual([]);
    // A paid family's priceless entry stays known paid.
    expect(paidLinksAllowed(billing, "kilo/anthropic/claude-opus-4.6")).toBe(true);
  });

  it("R3-REG: a hybrid provider's priceless unlisted model is not known paid after discovery either", async () => {
    const mistral = gatewayWith({ MISTRAL_API_KEY: key("test-mistral") });
    const fetchImpl: FetchLike = async (url) => new Response(JSON.stringify(url.includes("mistral") ? { data: [{ id: "acme-small", name: "Acme Small", context_length: 128_000 }] } : { data: [] }), { status: 200, headers: { "content-type": "application/json" } });
    const models = await discoverAllReadyModels(mistral.runtime(), { fetchImpl });
    expect(models.some((m) => m.ref === "mistral/acme-small")).toBe(true);
    expect(paidLinksAllowed(billingOf(mistral, models), "mistral/acme-small")).toBe(false);
  });

  it("a definite paid answer from live data is never overridden by the provider's price shortcut", () => {
    const billing = billingOf(FREE_KEYS, [info("groq/moonshotai/kimi-k2-instruct", false)]);
    expect(isFreeRequest(["groq/moonshotai/kimi-k2-instruct"], billing)).toBe(false);
    expect(isFreeRequest(["groq/openai/gpt-oss-120b"], billing)).toBe(true);
  });
});
