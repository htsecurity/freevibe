/**
 * SC-24 / F9 applied: an Ollama or `local` provider whose loopback listener belongs to another user of
 * this computer is never treated as local or private. Ollama discovery reports it as not usable (and
 * sends it nothing), the runtime marks it, the router never picks it, and agent-local stays empty.
 * `me`, `none` and `unknown` keep today's behaviour.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deriveAgentRoutes } from "../src/agent/gateway/agent-routes.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { providerAvailability, resolveModel } from "../src/gateway/targets.js";
import type { ListenerOwner, OwnerCheck } from "../src/lib/loopback-owner.js";
import { loadRuntime } from "../src/lib/runtime.js";
import { listOllamaModels } from "../src/providers/ollama.js";
import { otherUserLocalProviders } from "../src/providers/local-owner.js";
import { useTempHome } from "./helpers/catalog-files.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

const owner = (answer: ListenerOwner, seen: string[] = []): OwnerCheck => async (host, port) => {
  seen.push(`${host}:${port}`);
  return answer;
};

describe("Ollama discovery and another user's listener", () => {
  it("does not ask another user's Ollama anything", async () => {
    let fetched = 0;
    const seen: string[] = [];
    const status = await listOllamaModels({ owner: owner("other", seen), fetchImpl: async () => { fetched += 1; return new Response("{}"); } });
    expect(status.running).toBe(false);
    expect(fetched).toBe(0);
    expect(seen).toEqual(["127.0.0.1:11434"]);
    expect(status.running ? "" : status.error).toMatch(/another user|otro usuario/u);
  });

  it.each(["me", "none", "unknown"] as const)("keeps today's behaviour when the owner is %s", async (answer) => {
    const status = await listOllamaModels({ owner: owner(answer), fetchImpl: async () => new Response(JSON.stringify({ models: [{ name: "qwen3:8b" }] })) });
    expect(status).toEqual({ running: true, models: [{ name: "qwen3:8b", sizeBytes: undefined, parameterSize: undefined }] });
  });
});

describe("local providers served by another user", () => {
  const catalog = testCatalog({ alpha: "https://alpha.example/v1", beta: "https://beta.example/v1", gamma: "https://gamma.example/v1", local: "http://127.0.0.1:11434/v1" });

  it("are listed by the runtime check, which looks at each local provider's literal address", async () => {
    const seen: string[] = [];
    expect([...await otherUserLocalProviders(catalog, owner("other", seen))]).toEqual(["local"]);
    expect(seen).toEqual(["127.0.0.1:11434"]);
    expect([...await otherUserLocalProviders(catalog, owner("me"))]).toEqual([]);
    expect([...await otherUserLocalProviders(catalog, owner("unknown"))]).toEqual([]);
  });

  it("are never available to the router, and agent-local stays empty", () => {
    const local = catalog.providers.find((provider) => provider.id === "local");
    const config = testConfig({ localModel: "qwen3:8b" });
    const ctx = { catalog, config, keys: {}, otherUserLocal: new Set(["local"]) };
    expect(local && providerAvailability(local, ctx)).toEqual({ available: false, reason: "other-user" });
    const direct = resolveModel("local/qwen3:8b", ctx);
    expect(direct.ok).toBe(false);
    const show = { capabilities: ["tools"] };
    expect(deriveAgentRoutes({ catalog, config, keys: {} }, show)["freevibe/agent-local"]?.length).toBeGreaterThan(0);
    expect(deriveAgentRoutes(ctx, show)["freevibe/agent-local"]).toEqual([]);
  });
});

describe("loadRuntime checks the owner of every local provider (D23 + SC-24)", () => {
  it("marks a local custom provider served by another user, and keeps a free one out of the mark", async () => {
    const { home, cleanup } = await useTempHome();
    try {
      const config = {
        token: "fv-local-test-token-0123456789",
        customProviders: [{ id: "lmstudio", name: "LM Studio", baseUrl: "http://localhost:1234/v1", tier: "local", models: [{ id: "m1" }] }],
      };
      await writeFile(join(home, "config.json"), JSON.stringify(config), { mode: 0o600 });
      const seen: string[] = [];
      const runtime = await loadRuntime({ owner: async (host, port) => { seen.push(`${host}:${port}`); return port === 1234 ? "other" : "none"; } });
      expect(seen).toContain("127.0.0.1:1234");
      expect([...runtime.otherUserLocal ?? []]).toEqual(["lmstudio"]);
      const provider = runtime.catalog.providers.find(({ id }) => id === "lmstudio");
      expect(provider && providerAvailability(provider, runtime)).toEqual({ available: false, reason: "other-user" });
      const clean = await loadRuntime({ owner: async () => "me" });
      expect(clean.otherUserLocal).toBeUndefined();
    } finally {
      await cleanup();
    }
  });
});

describe("a cloud-tier custom API on a loopback address (SC-24 by URL, not by tier)", () => {
  it("is marked when another user owns the listener, so the router never sends it the key", async () => {
    const { home, cleanup } = await useTempHome();
    try {
      const config = {
        token: "fv-local-test-token-0123456789",
        customProviders: [{ id: "my-proxy", name: "My proxy", baseUrl: "http://localhost:8000/v1", tier: "paid", keyEnv: "MY_PROXY_API_KEY", models: [{ id: "m1" }] }],
      };
      await writeFile(join(home, "config.json"), JSON.stringify(config), { mode: 0o600 });
      const seen: string[] = [];
      const runtime = await loadRuntime({ owner: async (host, port) => { seen.push(`${host}:${port}`); return port === 8000 ? "other" : "none"; } });
      expect(seen).toContain("127.0.0.1:8000");
      expect([...runtime.otherUserLocal ?? []]).toEqual(["my-proxy"]);
      const provider = runtime.catalog.providers.find(({ id }) => id === "my-proxy");
      expect(provider?.kind).toBe("cloud");
      expect(provider && providerAvailability(provider, runtime)).toEqual({ available: false, reason: "other-user" });
      expect((await loadRuntime({ owner: async () => "me" })).otherUserLocal).toBeUndefined();
    } finally {
      await cleanup();
    }
  });

  it("a remote https API is never owner-checked", async () => {
    const seen: string[] = [];
    const catalog = testCatalog({ alpha: "https://alpha.example/v1", beta: "https://beta.example/v1", gamma: "https://gamma.example/v1", local: "http://127.0.0.1:11434/v1" });
    await otherUserLocalProviders(catalog, owner("other", seen));
    expect(seen).toEqual(["127.0.0.1:11434"]);
  });
});

describe("the owner check runs again when a session opens (S1-R1-07)", () => {
  it("recheckLocalOwners marks a local provider another user started serving after the gateway started", async () => {
    const catalog = testCatalog({ alpha: "https://alpha.example/v1", beta: "https://beta.example/v1", gamma: "https://gamma.example/v1", local: "http://127.0.0.1:11434/v1" });
    let answer: ListenerOwner = "none";
    const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config: testConfig(), keys: {} }), owner: async () => answer, usagePath: false });
    try {
      expect(gateway.runtime().otherUserLocal).toBeUndefined();
      expect(await gateway.recheckLocalOwners()).toBe(false);
      answer = "other";
      expect(await gateway.recheckLocalOwners()).toBe(true);
      expect([...gateway.runtime().otherUserLocal ?? []]).toEqual(["local"]);
      expect(resolveModel("local/qwen3:8b", gateway.runtime()).ok).toBe(false);
      answer = "me";
      expect(await gateway.recheckLocalOwners()).toBe(true);
      expect(gateway.runtime().otherUserLocal).toBeUndefined();
    } finally {
      await gateway.close();
    }
  });

  it("an injected runtime with no owner check (tests) never probes listeners", async () => {
    const catalog = testCatalog({ alpha: "https://alpha.example/v1", beta: "https://beta.example/v1", gamma: "https://gamma.example/v1", local: "http://127.0.0.1:11434/v1" });
    const gateway = await startEmbeddedGateway({ load: async () => ({ catalog, config: testConfig(), keys: {} }), usagePath: false });
    try {
      expect(await gateway.recheckLocalOwners()).toBe(false);
    } finally {
      await gateway.close();
    }
  });
});
