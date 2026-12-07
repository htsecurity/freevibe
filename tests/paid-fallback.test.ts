/**
 * A free-model session never reaches a paid model without the user's opt-in: the fallback chain, the
 * escalation target and the loop advisors keep only free models unless the session model is paid or a
 * /maxcost ceiling above $0 is set. When a fallback link does serve, the user is told even on the
 * session's first answer. Mock upstreams and a scripted transport only: no model calls.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { createAgentSession } from "../src/agent/loop.js";
import { fallbackChain } from "../src/agent/orchestrator/fallback-chain.js";
import { registerLiveModelPrice } from "../src/agent/orchestrator/pricing.js";
import { sessionSetup } from "../src/agent/session-setup.js";
import { createSpendMeter } from "../src/agent/spend.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { emptyAnswer, fakeClock, hostSession, recordingHost, recordingRunner, scriptedTransport, TEST_SHELL, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;
const cleanup: Array<() => Promise<void>> = [];
beforeEach(async () => {
  project = await createTempProject({ "a.ts": "x\n", "b.ts": "y\n" });
});
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  await project.cleanup();
});

function live(ref: string, vendor: string, free: boolean, coding: number): LiveModelInfo {
  const [providerId = "", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId,
    inputPer1M: free ? 0 : 3, outputPer1M: free ? 0 : 15, isFree: free, contextLength: 200_000, supportsTools: true, isChinese: false,
    quality: coding, speed: 50, keyState: "key", vendor, general: coding, coding, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true,
  };
}

const BALANCED = { preference: "balanced", wantsCheapPremium: true, efforts: ["medium"] } as const;

/** alpha (free) rate-limited for 10 minutes; beta (paid) answers. The app's own session setup. */
async function freeHeadPaidArchitect(ceiling: number | undefined) {
  const alpha = await startMockUpstream((_r, res) => replyJson(res, 429, { error: { message: "rate limited" } }, { "retry-after": "600" }));
  const beta = await startMockUpstream((_r, res) => replyJson(res, 200, chatJson("paid answer", "beta-coder")));
  cleanup.push(alpha.close, beta.close);
  const catalog = testCatalog({ alpha: alpha.url, beta: beta.url });
  const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config: testConfig(), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  registerLiveModelPrice("alpha/alpha-coder", { inputPer1M: 0, outputPer1M: 0, isFree: true, quality: 3, speed: 3, supportsEffort: false });
  registerLiveModelPrice("beta/beta-coder", { inputPer1M: 3, outputPer1M: 15, isFree: false, quality: 5, speed: 3, supportsEffort: true });
  const liveModels = [live("alpha/alpha-coder", "alphaco", true, 40), live("beta/beta-coder", "betaco", false, 60)];
  const spend = createSpendMeter(ceiling);
  const executor = await createHostExecutor({ root: project.root, shell: TEST_SHELL, providerEnvNames: [], secretValues: [], runner: recordingRunner().run });
  const host = recordingHost();
  const setup = sessionSetup({
    gateway, windowModels: () => liveModels, spend,
    fallback: { liveModels: () => liveModels, prefs: () => BALANCED, architect: () => "beta/beta-coder", sessionModel: () => "alpha/alpha-coder" },
  });
  const session = await createAgentSession({ ...setup, executor, host, lang: "en", shell: TEST_SHELL, clock: fakeClock(), model: "alpha/alpha-coder" });
  const summary = await session.runTurn("hola", new AbortController().signal);
  session.close();
  return { summary, host, spend, beta };
}

describe("a free session and paid fallbacks", () => {
  it("with no ceiling, a 429 on the free model never reaches the paid architect: the quota card asks", async () => {
    const { host, spend, beta } = await freeHeadPaidArchitect(undefined);
    expect(beta.requests).toHaveLength(0);
    expect(spend.spent()).toBe(0);
    expect(host.questions().map((q) => q.kind)).toContain("quota");
  });

  it("with a ceiling the paid link serves, and the first answer says the model changed", async () => {
    const { summary, host, beta } = await freeHeadPaidArchitect(5);
    expect(summary.stoppedBy).toBe("done");
    expect(beta.requests).toHaveLength(1);
    const switches = host.notices().filter((n) => n.kind === "provider-switch");
    expect(switches).toHaveLength(1);
    expect(switches[0]).toMatchObject({ from: { provider: "alpha", model: "alpha-coder" }, to: { provider: "beta", model: "beta-coder" } });
  });

  it("the chain also keeps a free alternate of another family when the best alternate is paid", () => {
    const models = [live("or/nvidia/free-a:free", "nvidia", true, 40), live("or/z-ai/glm:free", "z-ai", true, 35), live("or/deepseek/v4", "deepseek", false, 70)];
    const chain = fallbackChain({ model: "or/nvidia/free-a:free", liveModels: models, prefs: BALANCED, architect: "or/deepseek/v4" });
    expect(chain).toContain("or/z-ai/glm:free");
    expect(chain).toContain("or/deepseek/v4");
  });
});

describe("escalation and advisors from a free session", () => {
  const freeModel = (model: string): boolean => model.endsWith(":free");
  const costOf = (usage: { readonly model: string }): number => (usage.model.endsWith(":free") ? 0 : 0.01);

  it("two empty replies do not escalate to a paid architect without a ceiling", async () => {
    const transport = scriptedTransport([emptyAnswer("or"), emptyAnswer("or"), textAnswer("or", "ok")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: "or/m:free", escalationModel: () => "or/arch", freeModel, costOf });
    await session.runTurn("go", new AbortController().signal);
    expect(host.notices().filter((n) => n.kind === "escalated")).toEqual([]);
    expect(transport.requests().map((r) => r.model)).not.toContain("or/arch");
  });

  it("with a ceiling above $0 the same turn escalates", async () => {
    const transport = scriptedTransport([emptyAnswer("or"), emptyAnswer("or"), textAnswer("or", "ok")]);
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: "or/m:free", escalationModel: () => "or/arch", freeModel, costOf, budgetUsd: 5 });
    await session.runTurn("go", new AbortController().signal);
    expect(host.notices().filter((n) => n.kind === "escalated")).toHaveLength(1);
  });

  it("the loop advisor list keeps only free advisors without a ceiling", async () => {
    const a = toolAnswer("or", [{ name: "read_file", args: { path: "a.ts" } }]);
    const b = toolAnswer("or", [{ name: "read_file", args: { path: "b.ts" } }]);
    const transport = scriptedTransport([a, b, a, b], (request) => textAnswer("or", request.tools === undefined ? "try another way" : "done"));
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: "or/m:free", advisorModels: () => ["or/paid-advisor", "or/adv:free"], freeModel, costOf });
    await session.runTurn("go", new AbortController().signal);
    const models = transport.requests().map((r) => r.model);
    expect(models).not.toContain("or/paid-advisor");
    expect(models).toContain("or/adv:free");
  });
});
