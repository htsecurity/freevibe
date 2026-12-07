/**
 * Slice A recheck (R-1, R-2): a helper the privacy rule rewrites to freevibe/agent-private or
 * freevibe/agent-local must still be routable. When that route has no ready target (no Cloudflare and
 * no tool-capable local Ollama; a configured `:cloud` local model) the helper runs on the session model
 * itself, which keeps the session's privacy and is routable, instead of failing with 503 no_providers.
 * The bundled catalog and the embedded gateway's own resolution (resolveModel over agentRoutingContext):
 * no network, no model calls.
 */
import { describe, expect, it } from "vitest";
import type { OllamaModelInfo } from "../src/agent/gateway/ollama-native.js";
import { autoAssignRoles } from "../src/agent/orchestrator/roles.js";
import { gatewayFreeCheck } from "../src/agent/session-setup.js";
import { agentRoutingContext, type WindowGateway } from "../src/agent/session-window.js";
import { createSpendMeter, type Billing } from "../src/agent/spend.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createRunSubtaskTool } from "../src/agent/tools/subtask.js";
import type { HostToolContext } from "../src/agent/types.js";
import { helperModelFor, helperModels } from "../src/app/helper-models.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { resolveModel } from "../src/gateway/targets.js";
import { userConfigSchema } from "../src/lib/config.js";
import type { Runtime } from "../src/lib/runtime.js";

const catalog = await loadCatalogFrom(bundledCatalogDir());
const key = (value: string) => ({ value, source: "env" as const });
const TOOLS: OllamaModelInfo = { capabilities: ["completion", "tools"] };

/** Anthropic plus the free Gemini, Groq and OpenRouter keys (placeholders); no Cloudflare, no Ollama. */
const ANTHROPIC_USER: Runtime = {
  catalog,
  config: userConfigSchema.parse({ token: "fv-local-test-token-0123456789" }),
  keys: { ANTHROPIC_API_KEY: key("test-anthropic"), GEMINI_API_KEY: key("test-gemini"), GROQ_API_KEY: key("test-groq"), OPENROUTER_API_KEY: key("test-openrouter") },
};
const ANTHROPIC = "anthropic/claude-sonnet-4-6";

const routable = (runtime: Runtime, localInfo: OllamaModelInfo | undefined, model: string | undefined): boolean =>
  model !== undefined && resolveModel(model, agentRoutingContext(runtime, localInfo)).ok;

const executor: HostExecutor = { kind: "host", root: "/r", shellLabel: "bash", run: () => Promise.reject(new Error("never")) };
const ctx: HostToolContext = {
  root: "/r", signal: new AbortController().signal, mode: "ask", outBudgetChars: 8000, executor,
  redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 },
};

function billingOf(runtime: Runtime, localInfo: OllamaModelInfo | undefined, ceiling?: number): Billing {
  const gateway: WindowGateway = { runtime: () => runtime, localInfo: () => localInfo, localWindow: () => undefined };
  return { meter: createSpendMeter(ceiling), ...gatewayFreeCheck(gateway, () => []) };
}

describe("R-1: a direct no-train session with no private route keeps working helpers", () => {
  it("audit probe: the private route really is empty for this user", () => {
    expect(routable(ANTHROPIC_USER, undefined, "freevibe/agent-private")).toBe(false);
  });

  it("with the default balanced roles, run_subtask's and ask_advisor's models are routable", () => {
    const roles = autoAssignRoles(ANTHROPIC_USER);
    const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => ANTHROPIC_USER, resolveRole: (role) => roles[role] });
    for (const model of [helpers.advisor(), helpers.subtask("explore"), helpers.subtask("implement"), helpers.subtask("review")]) {
      expect(routable(ANTHROPIC_USER, undefined, model)).toBe(true);
    }
  });

  it.each(["gemini/gemini-3.8-flash", "groq/openai/gpt-oss-120b"])("a training advisor or worker role (%s) runs on the session model, never on the training provider", (role) => {
    const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => ANTHROPIC_USER, resolveRole: () => role });
    expect(helpers.advisor()).toBe(ANTHROPIC);
    expect(helpers.subtask("explore")).toBe(ANTHROPIC);
    expect(helpers.subtask("test", role)).toBe(ANTHROPIC);
  });

  it("a no-train helper role is kept as it is", () => {
    const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => ANTHROPIC_USER, resolveRole: () => "anthropic/claude-haiku-4-5" });
    expect(helpers.advisor()).toBe("anthropic/claude-haiku-4-5");
  });

  it("with Cloudflare ready the private route is used as before", () => {
    const withCloudflare: Runtime = { ...ANTHROPIC_USER, keys: { ...ANTHROPIC_USER.keys, CLOUDFLARE_API_KEY: key("test-cf"), CLOUDFLARE_ACCOUNT_ID: key("acct") } };
    const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => withCloudflare, resolveRole: () => "gemini/gemini-3.8-flash" });
    expect(helpers.advisor()).toBe("freevibe/agent-private");
    expect(routable(withCloudflare, undefined, helpers.advisor())).toBe(true);
  });

  it("with a tool-capable local Ollama the private route (local model first) is used as before", () => {
    const local: Runtime = { ...ANTHROPIC_USER, config: { ...ANTHROPIC_USER.config, localModel: "qwen3-coder:30b" } };
    const helpers = helperModels({ sessionModel: () => ANTHROPIC, runtime: () => local, resolveRole: () => "gemini/gemini-3.8-flash", localInfo: () => TOOLS });
    expect(helpers.advisor()).toBe("freevibe/agent-private");
    expect(routable(local, TOOLS, helpers.advisor())).toBe(true);
  });
});

describe("R-2: a truly local session whose configured local model is :cloud", () => {
  const cloudConfigured: Runtime = { ...ANTHROPIC_USER, config: { ...ANTHROPIC_USER.config, localModel: "glm-4.6:cloud" } };
  const LOCAL = "ollama/qwen3-coder:30b";

  it("audit probe: the local route is empty, the session model is routable", () => {
    expect(routable(cloudConfigured, TOOLS, "freevibe/agent-local")).toBe(false);
    expect(routable(cloudConfigured, TOOLS, LOCAL)).toBe(true);
  });

  it("helpers run on the session's own local model, which is routable", () => {
    expect(helperModelFor(LOCAL, "gemini/gemini-3.8-flash", cloudConfigured, { localInfo: TOOLS })).toBe(LOCAL);
    const helpers = helperModels({ sessionModel: () => LOCAL, runtime: () => cloudConfigured, resolveRole: () => "gemini/gemini-3.8-flash", localInfo: () => TOOLS });
    expect(routable(cloudConfigured, TOOLS, helpers.advisor())).toBe(true);
    expect(routable(cloudConfigured, TOOLS, helpers.subtask("explore"))).toBe(true);
  });

  it.each([undefined, 5])("run_subtask runs on the local model with no false 'is paid' note (cap %s)", async (ceiling) => {
    const helpers = helperModels({ sessionModel: () => LOCAL, runtime: () => cloudConfigured, resolveRole: () => "gemini/gemini-3.8-flash", localInfo: () => TOOLS });
    const ran: string[] = [];
    const tool = createRunSubtaskTool({
      resolveModel: helpers.subtask, billing: billingOf(cloudConfigured, TOOLS, ceiling), sessionModel: () => LOCAL, emit: () => undefined,
      runChild: async ({ model }) => { ran.push(model); return { ok: true, model, output: "found it", requests: 1 }; },
    });
    const result = await tool.execute({ role: "explore", task: "look" }, ctx);
    expect(ran).toEqual([LOCAL]);
    expect(result.content).not.toContain("is paid");
  });

  it("with a truly local configured model the local route is used as before", () => {
    const local: Runtime = { ...ANTHROPIC_USER, config: { ...ANTHROPIC_USER.config, localModel: "qwen3-coder:30b" } };
    expect(helperModelFor(LOCAL, "gemini/gemini-3.8-flash", local, { localInfo: TOOLS })).toBe("freevibe/agent-local");
  });
});
