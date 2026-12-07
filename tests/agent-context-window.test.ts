/**
 * A1 item 1: the context window comes from the model the session actually uses (live discovery, then
 * the catalog, then resolveWindow over an alias's candidates), capped so cost stays bounded. A large
 * window keeps more tool results, the automatic summary turns on, and dropped groups leave a
 * deterministic attempt ledger behind.
 */
import { writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { ATTEMPT_LEDGER_PREFIX } from "../src/agent/attempt-ledger.js";
import { KEEP_TOOL_RESULTS, OMITTED_TOOL_RESULT, SUMMARY_INSTRUCTION, budgetFor, keepToolResultsFor, planRequest } from "../src/agent/context.js";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { runHeadless } from "../src/agent/headless.js";
import { FREE_WINDOW_CAP, PAID_WINDOW_CAP, sessionModelProfile } from "../src/agent/session-window.js";
import type { HistoryEntry } from "../src/agent/types.js";
import type { Catalog } from "../src/catalog/schema.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** The test catalog with these models on alpha (the first cloud provider). */
function catalogWith(models: readonly { readonly id: string; readonly context?: number }[], alphaUrl = "https://alpha.example.com/v1"): Catalog {
  const base = testCatalog({ alpha: alphaUrl, beta: "https://beta.example.com/v1" });
  return {
    ...base,
    providers: base.providers.map((provider) => (provider.id === "alpha" ? { ...provider, models: models.map((model) => ({ tags: ["coder" as const], ...model })) } : provider)),
  };
}

const keys = keysFor("ALPHA_API_KEY", "BETA_API_KEY");

describe("sessionModelProfile", () => {
  it("gives a cloud model its own context, not the local Ollama window", () => {
    const context = { catalog: catalogWith([{ id: "big:free", context: 1_000_000 }]), config: testConfig(), keys };
    const profile = sessionModelProfile({ model: "alpha/big:free", context, localWindow: 8_192 });
    expect(profile).toEqual({ window: FREE_WINDOW_CAP, free: true, local: false });
  });

  it("caps a paid model lower than a free one", () => {
    const context = { catalog: catalogWith([{ id: "pro", context: 1_000_000 }, { id: "small", context: 64_000 }]), config: testConfig(), keys };
    expect(sessionModelProfile({ model: "alpha/pro", context }).window).toBe(PAID_WINDOW_CAP);
    expect(sessionModelProfile({ model: "alpha/small", context }).window).toBe(64_000);
  });

  it("a paid model on a provider the catalog marks billing: never is not taken for free", () => {
    const base = catalogWith([{ id: "anthropic/claude-x", context: 1_000_000 }]);
    const catalog: Catalog = { ...base, providers: base.providers.map((provider) => (provider.id === "alpha" ? { ...provider, billing: "never" as const } : provider)) };
    expect(sessionModelProfile({ model: "alpha/anthropic/claude-x", context: { catalog, config: testConfig(), keys } })).toEqual({ window: PAID_WINDOW_CAP, free: false, local: false });
  });

  it("prefers live discovery over the catalog, and live isFree over the id", () => {
    const context = { catalog: catalogWith([{ id: "pro", context: 32_000 }]), config: testConfig(), keys };
    const liveModels = [{ ref: "alpha/pro", contextLength: 400_000, isFree: true }];
    expect(sessionModelProfile({ model: "alpha/pro", context, liveModels })).toEqual({ window: FREE_WINDOW_CAP, free: true, local: false });
  });

  it("an alias gets the smallest capped window of its cloud candidates (unknown when one is unknown)", () => {
    const catalog = testCatalog({ alpha: "https://alpha.example.com/v1", beta: "https://beta.example.com/v1" });
    const withContexts: Catalog = {
      ...catalog,
      providers: catalog.providers.map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model, context: provider.id === "alpha" ? 200_000 : 64_000 })) })),
    };
    const config = testConfig();
    expect(sessionModelProfile({ model: "freevibe/coder", context: { catalog: withContexts, config, keys } }).window).toBe(64_000);
    expect(sessionModelProfile({ model: "freevibe/coder", context: { catalog, config, keys } }).window).toBeUndefined();
  });

  it("uses the local window only for a local model, or when the last answer came from the alias's local candidate", () => {
    const catalog = testCatalog({ alpha: "https://alpha.example.com/v1", beta: "https://beta.example.com/v1" });
    const withContexts: Catalog = { ...catalog, providers: catalog.providers.map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model, context: 200_000 })) })) };
    const context = { catalog: withContexts, config: testConfig({ localModel: "qwen3.5:latest" }), keys };
    expect(sessionModelProfile({ model: "freevibe/local", context, localWindow: 8_192 })).toEqual({ window: 8_192, free: true, local: true });
    expect(sessionModelProfile({ model: "freevibe/coder", context, localWindow: 8_192 }).window).toBe(PAID_WINDOW_CAP);
    expect(sessionModelProfile({ model: "freevibe/coder", context, localWindow: 8_192, lastProvider: "local" }).window).toBe(8_192);
    expect(sessionModelProfile({ model: "freevibe/coder", context, localWindow: 8_192, lastProvider: "alpha" }).window).toBe(PAID_WINDOW_CAP);
  });
});

describe("tool results kept by window size", () => {
  it("keeps 3 up to 32k, 12 from 128k, and scales in between", () => {
    expect(keepToolResultsFor(undefined)).toBe(KEEP_TOOL_RESULTS);
    expect(keepToolResultsFor(8_192)).toBe(3);
    expect(keepToolResultsFor(32_768)).toBe(3);
    expect(keepToolResultsFor(80_000)).toBeGreaterThan(3);
    expect(keepToolResultsFor(80_000)).toBeLessThan(12);
    expect(keepToolResultsFor(131_072)).toBe(12);
    expect(keepToolResultsFor(1_000_000)).toBe(12);
  });

  it("a 128k window that has to prune keeps the newest 12 tool results", () => {
    const history: HistoryEntry[] = [
      { role: "user", text: "first" },
      ...Array.from({ length: 30 }, (_, i): HistoryEntry[] => [
        { role: "assistant", text: "", toolCalls: [{ id: `c${i}`, name: "read_file", args: `{"path":"f${i}.ts"}` }], origin: { provider: "p", model: "m" } },
        { role: "tool", callId: `c${i}`, name: "read_file", content: "r".repeat(16_000) },
      ]).flat(),
    ];
    const plan = planRequest({ system: "s", history, budget: budgetFor(131_072) });
    expect(plan.kind).toBe("send");
    if (plan.kind !== "send") return;
    const kept = plan.history.filter((entry) => entry.role === "tool" && entry.content !== OMITTED_TOOL_RESULT);
    expect(kept).toHaveLength(12);
  });
});

describe("attempt ledger", () => {
  const origin = { provider: "p", model: "m" };
  const command = (id: string, text: string): HistoryEntry => ({ role: "assistant", text: "", toolCalls: [{ id, name: "run_command", args: JSON.stringify({ command: text }) }], origin });
  const write = (id: string, file: string): HistoryEntry => ({ role: "assistant", text: "", toolCalls: [{ id, name: "write_file", args: JSON.stringify({ path: file, content: "x" }) }], origin });
  const tool = (id: string, name: string, content: string): HistoryEntry => ({ role: "tool", callId: id, name, content });
  const filler = (n: number): HistoryEntry[] => Array.from({ length: n }, (_, i): HistoryEntry[] => [
    { role: "assistant", text: "t".repeat(6_000), toolCalls: [{ id: `r${i}`, name: "read_file", args: `{"path":"r${i}.ts"}` }], origin },
    tool(`r${i}`, "read_file", "r".repeat(6_000)),
  ]).flat();
  const history: HistoryEntry[] = [
    { role: "user", text: "make it render" },
    command("c1", "npm install @motion-canvas/three"),
    tool("c1", "run_command", "exit 1 · 2.1 s\nnpm warn deprecated x\nnpm ERR! code E404\nnpm ERR! 404 Not Found - GET https://registry.npmjs.org/@motion-canvas%2fthree"),
    write("w1", "vite.config.ts"),
    tool("w1", "write_file", "Wrote vite.config.ts (+3 −1)."),
    write("w2", "broken.ts"),
    tool("w2", "write_file", "Error: the path is outside the project."),
    command("c2", "npm run build"),
    tool("c2", "run_command", "exit 0 · 4.0 s\nbuilt in 2s"),
    ...filler(12),
    { role: "user", text: "still broken" },
    ...filler(2),
  ];

  it("replaces the dropped groups with commands (exit code, first error line) and files changed", () => {
    const budget = budgetFor(16_384);
    const plan = planRequest({ system: "s", history, budget });
    expect(plan.kind).toBe("send");
    if (plan.kind !== "send") return;
    expect(plan.dropped).toBeGreaterThan(0);
    const ledger = plan.history.find((entry) => entry.role === "user" && entry.text.startsWith(ATTEMPT_LEDGER_PREFIX));
    expect(ledger).toBeDefined();
    const text = ledger?.role === "user" ? ledger.text : "";
    expect(text).toContain("npm install @motion-canvas/three");
    expect(text).toContain("exit 1");
    expect(text).toContain("npm ERR! code E404");
    expect(text).toContain("npm run build");
    expect(text).toContain("exit 0");
    expect(text).toContain("vite.config.ts");
    expect(text).not.toContain("broken.ts");
    expect(plan.history[0]).toEqual(history[0]);
    expect(plan.history[1]).toBe(ledger);
    expect(plan.estimate).toBeLessThanOrEqual(budget.limit);
    expect(planRequest({ system: "s", history, budget })).toEqual(plan);
  });

  it("is not added when nothing is dropped", () => {
    const plan = planRequest({ system: "s", history: history.slice(0, 9), budget: budgetFor(131_072) });
    expect(plan.kind === "send" && plan.history.some((entry) => entry.role === "user" && entry.text.startsWith(ATTEMPT_LEDGER_PREFIX))).toBe(false);
  });
});

describe("headless sessions budget the window of their cloud model", () => {
  const STEPS = 24;

  it("a 200k-window cloud model still has every tool result at step 24", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    for (let i = 1; i < STEPS; i += 1) await writeFile(project.path(`f${i}.txt`), `${"some file content line\n".repeat(150)}`);
    let seen = 0;
    let lastMessages: Array<{ role: string; content?: string | null }> = [];
    const upstream = await startMockUpstream(({ body }, res) => {
      seen += 1;
      lastMessages = body.messages as typeof lastMessages;
      // A realistic prompt_tokens, so the provider's calibration ratio stays near 1.
      const usage = { prompt_tokens: Math.ceil(JSON.stringify(body).length / 4), completion_tokens: 10, total_tokens: 0 };
      if (seen >= STEPS) {
        replyJson(res, 200, { ...chatJson("Done"), usage });
        return;
      }
      replyJson(res, 200, {
        ...chatJson(""),
        usage,
        // A read plus a small write each step, so the loop detector sees progress.
        choices: [{ index: 0, message: { role: "assistant", tool_calls: [
          { id: `read-${seen}`, type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: `f${seen}.txt` }) } },
          { id: `note-${seen}`, type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: `notes/n${seen}.txt`, content: `step ${seen}\n` }) } },
        ] }, finish_reason: "tool_calls" }],
      });
    });
    cleanup.push(upstream.close);
    const catalog = catalogWith([{ id: "big:free", context: 200_000 }], upstream.url);
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys }), usagePath: false });
    cleanup.push(gateway.close);
    const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
    const result = await runHeadless({ executor, gateway, lang: "en", prompt: "Read the files.", model: "alpha/big:free", stepCap: 30, allowEdits: true });
    expect(result.code).toBe(0);
    expect(seen).toBe(STEPS);
    const tools = lastMessages.filter((message) => message.role === "tool");
    expect(tools).toHaveLength(2 * (STEPS - 1));
    expect(tools.filter((message) => message.content === OMITTED_TOOL_RESULT)).toHaveLength(0);
  });

  it("live models passed by the caller give the window when the catalog has no context (the shipped catalog has none)", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    const requests: Array<{ messages: Array<{ role: string; content?: string | null }> }> = [];
    const upstream = await startMockUpstream(({ body }, res) => {
      requests.push(body as (typeof requests)[number]);
      replyJson(res, 200, chatJson(requests.length === 1 ? "Objective: keep going." : "Done"));
    });
    cleanup.push(upstream.close);
    const catalog = catalogWith([{ id: "mid" }], upstream.url);
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys }), usagePath: false });
    cleanup.push(gateway.close);
    const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
    const history: HistoryEntry[] = [{ role: "user", text: "earlier task" }, { role: "assistant", text: "a".repeat(88_000), toolCalls: [], origin: { provider: "alpha", model: "mid" } }];
    const liveModels = [{ ref: "alpha/mid", contextLength: 40_000, isFree: false }];
    const result = await runHeadless({ executor, gateway, lang: "en", prompt: "Continue.", model: "alpha/mid", history, liveModels });
    expect(result.code).toBe(0);
    expect(requests[0]?.messages.at(-1)?.content).toBe(SUMMARY_INSTRUCTION);
  });

  it("turns the automatic summary on once the history passes 0.7 L of a known window", async () => {
    const project = await createTempProject();
    cleanup.push(project.cleanup);
    const requests: Array<{ messages: Array<{ role: string; content?: string | null }>; tools?: unknown }> = [];
    const upstream = await startMockUpstream(({ body }, res) => {
      requests.push(body as (typeof requests)[number]);
      replyJson(res, 200, chatJson(requests.length === 1 ? "Objective: keep going." : "Done"));
    });
    cleanup.push(upstream.close);
    const catalog = catalogWith([{ id: "mid", context: 40_000 }], upstream.url);
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys }), usagePath: false });
    cleanup.push(gateway.close);
    const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
    // About 23k tokens: over 0.7 L (≈22.3k) of a 40k window, under its 0.8 L pruning line.
    const history: HistoryEntry[] = [{ role: "user", text: "earlier task" }, { role: "assistant", text: "a".repeat(88_000), toolCalls: [], origin: { provider: "alpha", model: "mid" } }];
    const result = await runHeadless({ executor, gateway, lang: "en", prompt: "Continue.", model: "alpha/mid", history });
    expect(result.code).toBe(0);
    const first = requests[0];
    expect(first?.messages.at(-1)?.content).toBe(SUMMARY_INSTRUCTION);
    // R4-1: the summary keeps the loop's tools, for the cached prefix.
    expect(first?.tools).toEqual(requests[1]?.tools);
  });
});
