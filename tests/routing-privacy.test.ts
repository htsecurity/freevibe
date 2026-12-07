/**
 * Slice A (security audit 2026-12-07 §1a/1b): the fallback chain, escalation and the loop advisors are
 * decided by the PRIVACY CLASS of the session model's targets, not by route names. A session whose
 * data stays private (local, or a route of only local/no-train targets) gets no alternates, no
 * escalation and no cloud advisor; a direct no-train model never falls back, escalates or is advised
 * by a provider that may train on the data. The bundled catalog only: no network, no model calls.
 */
import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { modelPrivacy, type ModelPrivacyOf } from "../src/agent/model-privacy.js";
import { advisorCandidates, escalationTarget, fallbackChain, isPinnedModel } from "../src/agent/orchestrator/fallback-chain.js";
import { sessionSetup } from "../src/agent/session-setup.js";
import { createSpendMeter } from "../src/agent/spend.js";
import { helperModelFor, helperModels } from "../src/app/helper-models.js";
import type { Runtime } from "../src/lib/runtime.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { catalog } from "./app-views-fixtures.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const NO_TRAIN_ROUTE = "my/no-train";
const LOCAL_ROUTE = "my/local-only";
const runtime: Runtime = {
  catalog,
  config: testConfig({
    routes: {
      [NO_TRAIN_ROUTE]: [{ provider: "anthropic", model: "claude-sonnet-x" }, { provider: "openai", model: "gpt-x" }],
      [LOCAL_ROUTE]: [{ provider: "ollama", model: "qwen3-coder:30b" }],
    },
  }),
  keys: {},
};
const privacyOf: ModelPrivacyOf = (model) => modelPrivacy(runtime, undefined, model);

const ANTHROPIC = "anthropic/claude-sonnet-x";
const ANTHROPIC_OPUS = "anthropic/claude-opus-x";
const OPENAI = "openai/gpt-x";
const GEMINI = "gemini/gemini-x-flash";
const GROQ = "groq/llama-x";

function live(ref: string, vendor: string, extra: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 200_000,
    supportsTools: true, isChinese: false, quality: 50, speed: 50, keyState: "key", vendor, general: 50, coding: 50, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true, ...extra,
  };
}

const MODELS: readonly LiveModelInfo[] = [
  live(ANTHROPIC, "anthropic", { isFree: false, inputPer1M: 3, outputPer1M: 15 }),
  live(GEMINI, "google", { coding: 70, general: 70 }),
  live(OPENAI, "openai", { isFree: false, inputPer1M: 2, outputPer1M: 8, coding: 60, general: 60 }),
  live(GROQ, "meta", { coding: 65, general: 65 }),
];

describe("the privacy class of a session model's targets", () => {
  it("reads a direct model's provider and every target of a route", () => {
    expect(privacyOf(ANTHROPIC)).toEqual({ privacy: "no", route: false });
    expect(privacyOf(GEMINI)).toEqual({ privacy: "yes", route: false });
    expect(privacyOf("ollama/qwen3-coder:30b")).toEqual({ privacy: "local", route: false });
    expect(privacyOf("nowhere/model-x")).toEqual({ privacy: "unknown", route: false });
    expect(privacyOf(NO_TRAIN_ROUTE)).toEqual({ privacy: "no", route: true });
    expect(privacyOf(LOCAL_ROUTE)).toEqual({ privacy: "local", route: true });
    expect(privacyOf("freevibe/agent-private").privacy).toBe("no");
    // A mixed route takes its worst target.
    expect(privacyOf("freevibe/agent").privacy).toBe("yes");
  });
});

describe("fallback chain by privacy class", () => {
  it("audit probe: a direct Anthropic (no-train) session never falls back to a Gemini target that trains", () => {
    const chain = fallbackChain({ model: ANTHROPIC, liveModels: MODELS, prefs: {}, architect: GEMINI, privacyOf });
    expect(chain).not.toContain(GEMINI);
    expect(chain).not.toContain(GROQ);
    expect(chain).toEqual([OPENAI]);
  });

  it("a no-train architect is still the last link of a no-train session", () => {
    expect(fallbackChain({ model: ANTHROPIC, liveModels: MODELS, prefs: {}, architect: ANTHROPIC_OPUS, privacyOf })).toEqual([OPENAI, ANTHROPIC_OPUS]);
  });

  it("pins custom routes of only local or only no-train targets: no chain", () => {
    expect(isPinnedModel(NO_TRAIN_ROUTE, new Set(), privacyOf)).toBe(true);
    expect(isPinnedModel(LOCAL_ROUTE, new Set(), privacyOf)).toBe(true);
    expect(fallbackChain({ model: NO_TRAIN_ROUTE, liveModels: MODELS, prefs: {}, architect: ANTHROPIC_OPUS, privacyOf })).toEqual([]);
    expect(fallbackChain({ model: LOCAL_ROUTE, liveModels: MODELS, prefs: {}, architect: ANTHROPIC_OPUS, privacyOf })).toEqual([]);
  });

  it("pins a model on a local provider by its class, without the local provider set", () => {
    expect(fallbackChain({ model: "ollama/qwen3-coder:30b", liveModels: MODELS, prefs: {}, architect: ANTHROPIC, privacyOf })).toEqual([]);
  });

  it("pins a route that resolves to no target at all", () => {
    expect(isPinnedModel("freevibe/agent-local", new Set(), privacyOf)).toBe(true);
    expect(isPinnedModel("my/empty", new Set(), () => ({ privacy: undefined, route: true }))).toBe(true);
  });

  it("a session that may already train keeps every family", () => {
    expect(fallbackChain({ model: GROQ, liveModels: MODELS, prefs: {}, architect: ANTHROPIC, privacyOf })).toContain(GEMINI);
  });
});

describe("escalation by privacy class", () => {
  it("never escalates a no-train session to a training architect, and keeps a no-train one", () => {
    expect(escalationTarget(ANTHROPIC, GEMINI, { privacyOf })).toBeUndefined();
    expect(escalationTarget(ANTHROPIC, ANTHROPIC_OPUS, { privacyOf })).toBe(ANTHROPIC_OPUS);
  });

  it("never escalates a local or private session", () => {
    expect(escalationTarget(LOCAL_ROUTE, "ollama/other", { privacyOf })).toBeUndefined();
    expect(escalationTarget(NO_TRAIN_ROUTE, ANTHROPIC_OPUS, { privacyOf })).toBeUndefined();
    expect(escalationTarget("freevibe/agent-private", ANTHROPIC_OPUS, {})).toBeUndefined();
  });

  it("the app's session setup applies the class rule to the chain and the escalation target", async () => {
    const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config: testConfig(), keys: {} }), usagePath: false });
    cleanup.push(gateway.close);
    let model = ANTHROPIC;
    const setup = sessionSetup({
      gateway, windowModels: () => MODELS, spend: createSpendMeter(undefined),
      fallback: { liveModels: () => MODELS, prefs: () => ({}), architect: () => GEMINI, sessionModel: () => model },
    });
    expect(setup.escalationModel?.()).toBeUndefined();
    expect(setup.route?.chain(ANTHROPIC)).not.toContain(GEMINI);
    model = GROQ;
    expect(setup.escalationModel?.()).toBe(GEMINI);
  });
});

describe("advisor candidates by privacy class", () => {
  it("a no-train coder gets no advisor that may train", () => {
    const candidates = advisorCandidates({ coder: ANTHROPIC, liveModels: MODELS, advisor: GEMINI, prefs: {}, privacyOf });
    expect(candidates).not.toContain(GEMINI);
    expect(candidates).not.toContain(GROQ);
    expect(candidates).toContain(OPENAI);
  });

  it.each([LOCAL_ROUTE, NO_TRAIN_ROUTE, "freevibe/agent-local", "freevibe/agent-private"])("a local or private coder (%s) gets no cloud advisor: it reflects on itself", (coder) => {
    expect(advisorCandidates({ coder, liveModels: MODELS, advisor: ANTHROPIC_OPUS, prefs: {}, privacyOf })).toEqual([coder]);
  });

  it("audit probe: a direct no-train coder with no other no-train family reflects on itself instead of getting no advice", () => {
    const models = [MODELS[0], live(ANTHROPIC_OPUS, "anthropic", { isFree: false }), live(GEMINI, "google"), live(GROQ, "meta")].filter((m): m is LiveModelInfo => m !== undefined);
    const candidates = advisorCandidates({ coder: ANTHROPIC, liveModels: models, advisor: GEMINI, prefs: {}, privacyOf });
    expect(candidates).toEqual([ANTHROPIC]);
    const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => runtime, resolveRole: () => GEMINI, privacyOf });
    expect(helpers.advisors(candidates)).toEqual([ANTHROPIC]);
  });

  it("with no advisor at all (none configured, no other model) the list stays empty", () => {
    const only = MODELS.filter((m) => m.ref === ANTHROPIC);
    expect(advisorCandidates({ coder: ANTHROPIC, liveModels: only, prefs: {}, privacyOf })).toEqual([]);
  });

  it("the loop of such a session gets the coder's own reflection, not NO_ADVICE", async () => {
    const project = await createTempProject({ "a.ts": "x\n", "b.ts": "y\n" });
    try {
      const models = [MODELS[0], live(GEMINI, "google")].filter((m): m is LiveModelInfo => m !== undefined);
      const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => runtime, resolveRole: () => GEMINI, privacyOf });
      const advisors = helpers.advisors(advisorCandidates({ coder: ANTHROPIC, liveModels: models, advisor: GEMINI, prefs: {}, privacyOf }));
      const a = toolAnswer("anthropic", [{ name: "read_file", args: { path: "a.ts" } }]);
      const b = toolAnswer("anthropic", [{ name: "read_file", args: { path: "b.ts" } }]);
      const transport = scriptedTransport([a, b, a, b], (request) => textAnswer("anthropic", request.tools === undefined ? "try another way" : "done"));
      const host = recordingHost();
      await (await hostSession(project.root, transport, host, { model: ANTHROPIC, advisorModels: () => advisors })).runTurn("go", new AbortController().signal);
      const consults = transport.requests().filter((r) => r.tools === undefined);
      expect(consults.map((r) => r.model)).toEqual([ANTHROPIC]);
      expect(transport.requests().map((r) => r.model)).not.toContain(GEMINI);
    } finally {
      await project.cleanup();
    }
  });

  it("a local advisor is kept for a local or private coder", () => {
    expect(advisorCandidates({ coder: NO_TRAIN_ROUTE, liveModels: MODELS, advisor: "ollama/qwen3-coder:30b", prefs: {}, privacyOf })).toEqual(["ollama/qwen3-coder:30b"]);
  });
});

describe("helper models on a direct no-train session", () => {
  /** Cloudflare ready (placeholder key and account) and a tool-capable local model: both routes have targets. */
  const ready: Runtime = {
    ...runtime,
    config: { ...runtime.config, localModel: "qwen3-coder:30b" },
    keys: { CLOUDFLARE_API_KEY: { value: "test-cf", source: "env" }, CLOUDFLARE_ACCOUNT_ID: { value: "acct", source: "env" } },
  };
  const localInfo = () => ({ capabilities: ["completion", "tools"] });

  it("audit probe: an Anthropic session's training advisor goes through the private route", () => {
    const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => ready, resolveRole: () => GEMINI });
    expect(helpers.advisor()).toBe("freevibe/agent-private");
    expect(helpers.subtask("explore", GEMINI)).toBe("freevibe/agent-private");
    expect(helperModels({ sessionModel: () => ANTHROPIC, runtime: () => ready, resolveRole: () => OPENAI }).advisor()).toBe(OPENAI);
  });

  it("a custom route of only local targets keeps helpers local", () => {
    const helpers = helperModels({ sessionModel: () => LOCAL_ROUTE, runtime: () => ready, resolveRole: () => GEMINI, localInfo });
    expect(helpers.advisor()).toBe("freevibe/agent-local");
  });
});

describe("an Ollama model's class comes from its own id, not the configured local model (A-5)", () => {
  const withLocal = (localModel: string): Runtime => ({ ...runtime, config: testConfig({ localModel }) });

  it("audit probe: a truly local session keeps its helpers local while the configured model is :cloud", () => {
    const cloudConfigured = withLocal("glm-4.6:cloud");
    expect(modelPrivacy(cloudConfigured, undefined, "ollama/qwen3-coder:30b").privacy).toBe("local");
    // freevibe/agent-local is empty here (the configured model is :cloud), so the helper runs on the
    // session's own local model (R-2) rather than on the cloud advisor.
    expect(helperModelFor("ollama/qwen3-coder:30b", GEMINI, cloudConfigured)).toBe("ollama/qwen3-coder:30b");
    const resolve: ModelPrivacyOf = (model) => modelPrivacy(cloudConfigured, undefined, model);
    expect(helperModelFor("ollama/qwen3-coder:30b", GEMINI, cloudConfigured, { privacyOf: resolve })).toBe("ollama/qwen3-coder:30b");
  });

  it("a :cloud Ollama model leaves the machine even when the configured model is local", () => {
    const localConfigured = withLocal("qwen3-coder:30b");
    expect(modelPrivacy(localConfigured, undefined, "ollama/glm-4.6:cloud").privacy).toBe("leaves-machine");
    expect(modelPrivacy(localConfigured, undefined, "ollama/gpt-oss:120b-cloud").privacy).toBe("leaves-machine");
  });

  it("a route's local placeholder (@local) still takes the configured model", () => {
    const routes = { "my/local-pick": [{ provider: "ollama", model: "@local" }] };
    const pick = (localModel: string): Runtime => ({ ...runtime, config: testConfig({ localModel, routes }) });
    expect(modelPrivacy(pick("glm-4.6:cloud"), undefined, "my/local-pick").privacy).toBe("leaves-machine");
    expect(modelPrivacy(pick("qwen3-coder:30b"), undefined, "my/local-pick").privacy).toBe("local");
  });
});
