/**
 * The one "enabled Ollama-API provider" rule and the probe-based local choice (Task 10 fix round 1): the
 * TUI controller, the web session, the gateway probe, GET/PUT /models/local and the local listing read the
 * same two helpers (local-api.ts, local-models.ts) instead of four inline copies. Pure: a test catalog, no network.
 */
import { describe, expect, it } from "vitest";
import { listAllLocalModels, probedLocalChoice } from "../src/agent/service/local-models.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { enabledOllamaProvider } from "../src/providers/local-api.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

const catalog = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" });
const runtimeWith = (config: Parameters<typeof testConfig>[0] = {}, otherUser: readonly string[] = []) => ({
  catalog, config: testConfig(config), otherUserLocal: new Set(otherUser),
});
const TOOLS = { capabilities: ["completion", "tools"] };

describe("enabledOllamaProvider", () => {
  it("is the catalog's local Ollama-API provider while it is enabled and ours", () => {
    expect(enabledOllamaProvider(runtimeWith())?.id).toBe("local");
    expect(enabledOllamaProvider(runtimeWith({ disabledProviders: ["local"] }))).toBeUndefined();
    expect(enabledOllamaProvider(runtimeWith({}, ["local"]))).toBeUndefined();
  });
});

describe("probedLocalChoice", () => {
  it("is config.localModel under that provider when the probe says it can use tools", () => {
    expect(probedLocalChoice(runtimeWith({ localModel: "qwen3:8b" }), TOOLS)).toBe("local/qwen3:8b");
  });

  it("offers nothing without a configured model, without tools, or without an enabled provider", () => {
    expect(probedLocalChoice(runtimeWith(), TOOLS)).toBeUndefined();
    expect(probedLocalChoice(runtimeWith({ localModel: "qwen3:8b" }), { capabilities: ["completion"] })).toBeUndefined();
    expect(probedLocalChoice(runtimeWith({ localModel: "qwen3:8b" }), undefined)).toBeUndefined();
    expect(probedLocalChoice(runtimeWith({ localModel: "qwen3:8b", disabledProviders: ["local"] }), TOOLS)).toBeUndefined();
    expect(probedLocalChoice(runtimeWith({ localModel: "gpt-oss:120b-cloud" }), TOOLS)).toBeUndefined();
  });
});

describe("listAllLocalModels says which local servers are on (FR-d)", () => {
  /** Nothing here may reach a real server: a call is recorded and refused (Ollama "off"). */
  const calls: string[] = [];
  const refuse = async (input: string | URL | Request): Promise<Response> => {
    calls.push(String(input));
    throw new Error("connection refused");
  };
  const list = (runtime: ReturnType<typeof runtimeWith>) => listAllLocalModels(runtime, { fetchImpl: refuse, owner: async () => "me", totalMemBytes: 16 * 1024 ** 3, timeoutMs: 200 });

  it("another user's Ollama: otherUser, no request to its port", async () => {
    calls.length = 0;
    expect(await list(runtimeWith({}, ["local"]))).toEqual({ running: false, otherUser: true, servers: "ollama", models: [] });
    expect(calls).toEqual([]);
  });

  it("our Ollama off: not running, not another user's", async () => {
    expect(await list(runtimeWith())).toEqual({ running: false, servers: "ollama", models: [] });
  });

  it("no local provider on: servers none (the section is hidden)", async () => {
    expect(await list(runtimeWith({ disabledProviders: ["local"] }))).toEqual({ running: false, servers: "none", models: [] });
  });

  it("only a custom OpenAI-compatible server on: servers custom", async () => {
    const config = testConfig({ disabledProviders: ["local"], customProviders: [{ id: "lmstudio", name: "LM Studio", protocol: "openai", baseUrl: "http://127.0.0.1:1234/v1", tier: "local", models: [{ id: "placeholder", tags: ["coder"] }] }] });
    const runtime = { catalog: mergeCustomProviders(catalog, config), config, otherUserLocal: new Set<string>() };
    expect(await list(runtime)).toEqual({ running: false, servers: "custom", models: [] });
  });
});
