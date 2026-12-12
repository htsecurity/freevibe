/**
 * Every local model, Ollama and OpenAI-compatible (spec 2026-12-11, Task 3): every installed Ollama model is
 * listed with its full name, and an unusable one says why; a custom local server (LM Studio, llama-server)
 * is listed from /v1/models and spoken to as OpenAI-compatible, never with Ollama's /api/show or /api/chat;
 * the automatic picks (routes, roles, the start model, the arena) do not change. Fakes only: a fetchImpl
 * that plays Ollama and node:http servers on port 0. No request reaches the real Ollama on 11434.
 */
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { refPrivacy } from "../src/agent/model-privacy.js";
import { catalogFreeRefs } from "../src/agent/orchestrator/model-team.js";
import { headlessRoles, singleStartModel } from "../src/agent/orchestrator/session-roles.js";
import { listAllLocalModels, listLocalModels, localUnusableText, rememberLocalPick, type LocalModelsState } from "../src/agent/service/local-models.js";
import type { ChatEvent, ChatRequest } from "../src/agent/types.js";
import { updateAppState, type AppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import { defaultArenaModels, pickDefaultModels } from "../src/arena/models.js";
import { loadCatalog } from "../src/catalog/load.js";
import type { Catalog } from "../src/catalog/schema.js";
import { resolveModel, type TargetContext } from "../src/gateway/targets.js";
import type { FetchLike } from "../src/gateway/upstream.js";
import { loadConfig, updateConfig, type CustomProviderConfig, type UserConfig } from "../src/lib/config.js";
import { setLang } from "../src/lib/lang.js";
import { mergeCustomProviders, type Runtime } from "../src/lib/runtime.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { readyAccess } from "../src/providers/readiness.js";
import { localApi, listOpenAiLocalModels } from "../src/providers/local-api.js";
import { discoverModels } from "../src/providers/discovery.js";
import { clearLiveCatalogCache, discoverAllReadyModels, type LiveModelInfo } from "../src/providers/live-catalog.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { guardFetch, isRealOllamaUrl, REAL_OLLAMA_REFUSED } from "./helpers/no-real-ollama.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const GB = 1024 ** 3;
/** The owner's Qwen4: 39.5 GiB exactly. */
const QWEN4_BYTES = 42_412_802_048;
const NDJSON = readFileSync(new URL("./fixtures/ollama-native-stream.ndjson", import.meta.url));
const plain = (text: string): string => stripTerminal(text);

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
  setLang("es");
  clearLiveCatalogCache();
});
afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
  clearLiveCatalogCache();
});

// ---------------------------------------------------------------- fakes

interface FakeModel { readonly name: string; readonly size: number; readonly tools: boolean }
const INSTALLED: readonly FakeModel[] = [
  { name: "fake-coder:7b", size: 4 * GB, tools: true },
  { name: "fake-chat:3b", size: 2 * GB, tools: false },
  { name: "qwen4-uncensored:Q3_K", size: QWEN4_BYTES, tools: true },
];

/** A fetchImpl that plays Ollama on 11434: /api/tags and /api/show; everything else 404. */
function fakeOllama(models: readonly FakeModel[] = INSTALLED): FetchLike & { readonly asked: string[] } {
  const asked: string[] = [];
  const impl = async (input: string, init: RequestInit): Promise<Response> => {
    asked.push(input);
    if (input.endsWith(":11434/api/tags")) return Response.json({ models: models.map(({ name, size }) => ({ name, size })) });
    if (input.endsWith(":11434/api/show")) {
      const name = (JSON.parse(String(init.body ?? "{}")) as { model?: string }).model ?? "";
      const found = models.find((model) => model.name === name);
      return Response.json({ capabilities: found?.tools === false ? ["completion"] : ["completion", "tools"], model_info: { "llama.context_length": 32_768 } });
    }
    return new Response("not found", { status: 404 });
  };
  return Object.assign(impl, { asked });
}

interface FakeServer { readonly url: string; readonly paths: string[]; readonly close: () => Promise<void> }

/** A node:http server on port 0 that records paths; `handle` answers each request. */
async function fakeServer(handle: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<FakeServer> {
  const paths: string[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      paths.push((req.url ?? "/").split("?")[0] ?? "/");
      handle(req, res, Buffer.concat(chunks).toString("utf8"));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const close = (): Promise<void> => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  cleanup.push(close);
  return { url: `http://127.0.0.1:${port}`, paths, close };
}

/** LM Studio: /v1/models lists `ids`; /v1/chat/completions streams one answer. */
function lmStudio(ids: readonly string[]) {
  return fakeServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: ids.map((id) => ({ id, object: "model" })) }));
      return;
    }
    if (req.url === "/v1/chat/completions") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "hola desde lm studio" } }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    res.writeHead(404).end("not found");
  });
}

/**
 * An Ollama on a random port: /api/tags lists fake-coder:7b and fake-chat:3b (1 GB each); /api/show says
 * whether a model has tools (`tools`: every model, or by name); /api/chat streams the native capture.
 */
function ollamaServer(tools: boolean | ((model: string) => boolean)) {
  return fakeServer((req, res, body) => {
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "fake-coder:7b", size: GB }, { name: "fake-chat:3b", size: GB }] }));
      return;
    }
    if (req.url === "/api/show") {
      const model = (JSON.parse(body || "{}") as { model?: string }).model ?? "";
      const has = typeof tools === "function" ? tools(model) : tools;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ capabilities: has ? ["completion", "tools"] : ["completion"], model_info: { "llama.context_length": 32_768 } }));
      return;
    }
    if (req.url === "/api/chat") {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.end(NDJSON);
      return;
    }
    res.writeHead(404).end("not found");
  });
}

const lmstudioConfig = (baseUrl: string, models: CustomProviderConfig["models"] = [{ id: "qwen", tags: ["tools", "coder"] }]): CustomProviderConfig => ({
  id: "lmstudio", name: "LM Studio", protocol: "openai", baseUrl, tier: "local", models,
});

function runtimeOf(catalog: Catalog, config: UserConfig, keys: Runtime["keys"] = {}): Runtime {
  return { catalog: mergeCustomProviders(catalog, config), config, keys };
}

const provider = (ctx: TargetContext, id: string) => {
  const found = ctx.catalog.providers.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no provider ${id}`);
  return found;
};

/** testCatalog plus an `ollama` provider on 11434 (as the shipped catalog has); `local` is the catalog's mock. */
function withOllama(urls: Parameters<typeof testCatalog>[0] = { alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }): Catalog {
  const base = testCatalog(urls);
  const local = base.providers.find((item) => item.id === "local");
  if (local === undefined) throw new Error("testCatalog has no local provider");
  return { ...base, providers: [...base.providers, { ...local, id: "ollama", name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", rank: 10 }] };
}

async function turn(gateway: Awaited<ReturnType<typeof startEmbeddedGateway>>, model: string): Promise<ChatEvent[]> {
  const request: ChatRequest = { model, stream: true, messages: [{ role: "user", content: "hola" }] };
  const out: ChatEvent[] = [];
  for await (const event of gateway.transport.send(request, new AbortController().signal)) out.push(event);
  return out;
}

const liveRefs = (models: readonly LiveModelInfo[]): string[] => models.map((model) => model.ref);

// ---------------------------------------------------------------- the listing

describe("the local listing", () => {
  it("lists every installed Ollama model with its full name", async () => {
    const { models: rows } = await listLocalModels({ fetchImpl: fakeOllama(), owner: async () => "me", totalMemBytes: 24 * GB, catalogLocal: [] });
    expect(rows.map((r) => [r.ref, r.id])).toEqual([["ollama/fake-coder:7b", "fake-coder:7b"], ["ollama/fake-chat:3b", "fake-chat:3b"], ["ollama/qwen4-uncensored:Q3_K", "qwen4-uncensored:Q3_K"]]);
    expect(rows.map((r) => r.unusable)).toEqual([undefined, { kind: "no-tools" }, { kind: "too-big", sizeBytes: QWEN4_BYTES, memoryBytes: 24 * GB }]);
    expect(rows.map((r) => r.provider)).toEqual(["ollama", "ollama", "ollama"]);
  });

  it("an unusable local model says why, in Spanish (GB = 1024³ bytes, as bytesToGb; no ',0')", () => {
    expect(plain(localUnusableText({ kind: "no-tools" }))).toBe("no sabe usar herramientas");
    expect(plain(localUnusableText({ kind: "too-big", sizeBytes: 39.5 * 1024 ** 3, memoryBytes: 24 * 1024 ** 3 }, "darwin"))).toBe("no cabe en la memoria: 39,5 GB y tu Mac tiene 24 GB");
    expect(plain(localUnusableText({ kind: "too-big", sizeBytes: 39.5 * 1024 ** 3, memoryBytes: 24 * 1024 ** 3 }, "linux"))).toBe("no cabe en la memoria: 39,5 GB y tu ordenador tiene 24 GB");
    expect(plain(localUnusableText({ kind: "no-info" }))).toBe("Ollama no dijo qué sabe hacer este modelo; vuelve a abrir /modelo");
    setLang("en");
    expect(plain(localUnusableText({ kind: "too-big", sizeBytes: QWEN4_BYTES, memoryBytes: 24 * GB }, "darwin"))).toBe("does not fit in memory: 39.5 GB and your Mac has 24 GB");
    expect(plain(localUnusableText({ kind: "no-tools" }))).toBe("cannot use tools");
  });

  it("Ollama's models are listed without config.localModel", async () => {
    const runtime = runtimeOf(withOllama(), testConfig({ disabledProviders: ["local"] }));
    const state = await listAllLocalModels(runtime, { fetchImpl: fakeOllama(), owner: async () => "me", totalMemBytes: 24 * GB });
    expect(state.running).toBe(true);
    expect(state.models.map((r) => r.ref)).toContain("ollama/fake-coder:7b");
  });

  it("the owner check follows the Ollama-API provider's own URL, not a fixed 11434", async () => {
    const seen: string[] = [];
    await listLocalModels({ fetchImpl: fakeOllama(), owner: async (host, port) => { seen.push(`${host}:${port}`); return "me"; }, totalMemBytes: GB, catalogLocal: [], baseUrl: "http://127.0.0.1:11555/v1", providerId: "local" });
    expect(seen).toEqual(["127.0.0.1:11555"]);
  });

  it("Ollama not running, or a hung /api/show, answers within the timeout", async () => {
    const never: FetchLike = () => new Promise<Response>(() => undefined);
    const ollama = fakeOllama();
    const tagsThenHangingShow: FetchLike = (input, init) => (input.endsWith("/api/tags") ? ollama(input, init) : new Promise<Response>(() => undefined));
    const started = Date.now();
    expect((await listLocalModels({ fetchImpl: never, owner: async () => "me", totalMemBytes: 24 * GB, catalogLocal: [], timeoutMs: 50 })).running).toBe(false);
    const hung = await listLocalModels({ fetchImpl: tagsThenHangingShow, owner: async () => "me", totalMemBytes: 24 * GB, catalogLocal: [], timeoutMs: 50 });
    expect(hung.running).toBe(true); // the whole listing, /api/show included, is bounded
    // R9: a model Ollama would not describe in time is still listed, with the reason, never dropped.
    expect(hung.models.map((r) => [r.id, r.unusable?.kind])).toEqual([["fake-coder:7b", "no-info"], ["fake-chat:3b", "no-info"], ["qwen4-uncensored:Q3_K", "too-big"]]);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("a custom local server is listed from /v1/models and never asked /api/show", async () => {
    const fake = await lmStudio(["qwen", "llama-3.2-3b"]);
    expect(await listOpenAiLocalModels(`${fake.url}/v1`, {})).toEqual(["qwen", "llama-3.2-3b"]);
    fake.paths.length = 0;
    const runtime = runtimeOf(withOllama(), testConfig({ disabledProviders: ["local", "ollama"], customProviders: [lmstudioConfig(`${fake.url}/v1`)] }));
    const state = await listAllLocalModels(runtime, { owner: async () => "me", totalMemBytes: 24 * GB });
    expect(fake.paths).toEqual(["/v1/models"]);
    expect(state.running).toBe(false); // running is Ollama's
    expect(state.models.map((r) => [r.ref, r.unusable, r.toolsUnknown])).toEqual([["lmstudio/qwen", undefined, true], ["lmstudio/llama-3.2-3b", undefined, true]]);
  });

  it("with Ollama disabled (the PTY smoke and README kit configs) nothing is sent to its port", async () => {
    const ollama = fakeOllama();
    const runtime = runtimeOf(withOllama(), testConfig({ disabledProviders: ["local", "ollama"] }));
    const state = await listAllLocalModels(runtime, { fetchImpl: ollama, owner: async () => "me", totalMemBytes: 24 * GB });
    expect(state).toEqual({ running: false, servers: "none", models: [] });
    expect(ollama.asked).toEqual([]);
  });

  it("a custom server that is not running lists nothing and does not hang", async () => {
    const fake = await lmStudio([]);
    await fake.close();
    expect(await listOpenAiLocalModels(`${fake.url}/v1`, { timeoutMs: 200 })).toEqual([]);
  });
});

// ---------------------------------------------------------------- names, readiness, discovery

describe("discovery and readiness", () => {
  it("keeps a vendor prefix strip for 'Anthropic: Claude' but not for 'fake-coder:7b'", async () => {
    const fetchImpl: FetchLike = async (input) => (input.endsWith("/v1/models")
      ? Response.json({ data: [{ id: "anthropic/claude-sonnet", name: "Anthropic: Claude", supported_parameters: ["tools"] }, { id: "acme/fake-coder:7b", name: "fake-coder:7b", supported_parameters: ["tools"] }] })
      : new Response("no", { status: 404 }));
    const ctx: TargetContext = { catalog: testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), config: testConfig(), keys: keysFor("ALPHA_API_KEY") };
    const models = await discoverAllReadyModels(ctx, { fetchImpl, forceRefresh: true });
    const names = ["alpha/anthropic/claude-sonnet", "alpha/acme/fake-coder:7b"].map((ref) => models.find((model) => model.ref === ref)?.displayName);
    expect(names).toEqual(["Claude", "fake-coder:7b"]);
  });

  it("discovery stays as it was: installed local models are not live models without config.localModel", async () => {
    const ctx: TargetContext = { catalog: withOllama(), config: testConfig(), keys: {} };
    expect(liveRefs(await discoverAllReadyModels(ctx, { fetchImpl: fakeOllama(), forceRefresh: true })).filter((ref) => ref.startsWith("ollama/"))).toEqual([]);
  });

  it("a custom OpenAI-compatible local server (config.customProviders) is ready without config.localModel; the catalog's local mock is not", () => {
    const ctx = runtimeOf(withOllama(), testConfig({ customProviders: [lmstudioConfig("http://127.0.0.1:1234/v1")] }));
    expect(localApi(provider(ctx, "lmstudio"), ctx)).toBe("openai");
    expect(localApi(provider(ctx, "local"), ctx)).toBe("ollama");
    expect(localApi(provider(ctx, "ollama"), ctx)).toBe("ollama");
    expect(readyAccess(provider(ctx, "lmstudio"), ctx)).toBeDefined();
    expect(readyAccess(provider(ctx, "local"), ctx)).toBeUndefined();
    expect(readyAccess(provider(ctx, "ollama"), ctx)).toBeUndefined();
  });

  it("a custom server on Ollama's own port is spoken to as Ollama", () => {
    const ctx = runtimeOf(withOllama(), testConfig({ customProviders: [{ ...lmstudioConfig("http://localhost:11434/v1"), id: "my-ollama" }] }));
    expect(localApi(provider(ctx, "my-ollama"), ctx)).toBe("ollama");
  });

  it("with config.localModel set, its live row appears only under the Ollama-API provider, not under a custom server", async () => {
    const ctx = runtimeOf(withOllama(), testConfig({ localModel: "fake-coder:7b", disabledProviders: ["local"], customProviders: [lmstudioConfig("http://127.0.0.1:1234/v1")] }));
    const models = await discoverAllReadyModels(ctx, { fetchImpl: fakeOllama(), forceRefresh: true });
    expect(liveRefs(models).filter((r) => r.endsWith("/fake-coder:7b"))).toEqual(["ollama/fake-coder:7b"]);
  });

  it("`freevibe models` asks each local provider in its own API: the catalog's local mock /api/tags, a custom server /v1/models", async () => {
    const ollama = await ollamaServer(true);
    const fake = await lmStudio(["qwen"]);
    const ctx = runtimeOf(testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1", local: `${ollama.url}/v1` }), testConfig({ customProviders: [lmstudioConfig(`${fake.url}/v1`)] }));
    const mock = await discoverModels(provider(ctx, "local"), { baseUrl: `${ollama.url}/v1`, apiKey: undefined }, {}, ctx);
    const custom = await discoverModels(provider(ctx, "lmstudio"), { baseUrl: `${fake.url}/v1`, apiKey: undefined }, {}, ctx);
    expect(ollama.paths).toEqual(["/api/tags"]);
    expect(fake.paths).toEqual(["/v1/models"]);
    expect(mock.ok).toBe(true);
    expect(custom.ok).toBe(true);
  });

  it("a custom local server's model counts as local for privacy", () => {
    const runtime = runtimeOf(withOllama(), testConfig({ customProviders: [lmstudioConfig("http://127.0.0.1:1234/v1")] }));
    expect(refPrivacy("lmstudio/qwen", runtime)).toBe("local");
  });
});

// ---------------------------------------------------------------- automatic picks (R10: literals from 306c1d6d)

/**
 * Captured by running this very scenario at Task 3's base commit 306c1d6dbef02bc51a3f7f333b4be89d7ac3d5bb,
 * before any Task 3 edit (shipped catalog, Ollama answering with three models, no config.localModel, and a
 * second run with an LM Studio server whose configured model is tagged tools). Never computed by the code under test.
 */
const BEFORE = { "freevibe/local": "no_providers", "freevibe/coder": ["kilo/kilo-auto/free", "kilo/nvidia/nemotron-3-ultra-550b-a55b:free"] };
const NEMOTRON = "kilo/nvidia/nemotron-3-ultra-550b-a55b:free";
const ROLES_BEFORE = { architect: NEMOTRON, coder: NEMOTRON, advisor: NEMOTRON, worker: NEMOTRON, reviewer: NEMOTRON };
const START_BEFORE = { ref: NEMOTRON, live: true };
const ARENA_BEFORE = {
  picks: ["kilo/baidu/ernie-5.5-flash-preview:free"],
  terminal: ["kilo/baidu/ernie-5.5-flash-preview:free", "kilo/recursive/flint-v1.1:free"],
  web: ["kilo/baidu/ernie-5.5-flash-preview:free", "kilo/recursive/flint-v1.1:free"],
};

async function automaticPicks(custom: boolean) {
  const config = testConfig(custom ? { customProviders: [lmstudioConfig("http://127.0.0.1:1234/v1")] } : {});
  const ctx = runtimeOf(await loadCatalog(), config);
  clearLiveCatalogCache();
  const live = await discoverAllReadyModels(ctx, { fetchImpl: fakeOllama(), forceRefresh: true, now: Date.parse("2026-12-11T12:00:00Z") });
  const resolveAll = (aliases: readonly string[]) => Object.fromEntries(aliases.map((alias) => {
    const resolved = resolveModel(alias, ctx);
    return [alias, resolved.ok ? resolved.targets.map((target) => `${target.provider.id}/${target.model}`) : resolved.code];
  }));
  const state = { roleModels: {}, tierPreference: "balanced" as const, effort: "medium" as const };
  return {
    resolved: resolveAll(["freevibe/local", "freevibe/coder"]),
    roles: headlessRoles({ runtime: ctx, liveModels: live, state }),
    start: singleStartModel({ runtime: ctx, liveModels: live, state, catalogFree: catalogFreeRefs(ctx) }),
    arenaPicks: {
      picks: pickDefaultModels(live),
      terminal: defaultArenaModels(live, { minLanes: 2, fillFromLocal: false, fillWithPaid: false }),
      web: defaultArenaModels(live, { minLanes: 2, fillFromLocal: true, fillWithPaid: true }),
    },
    liveLocal: live.filter((model) => model.keyState === "local").map((model) => model.ref),
  };
}

describe("automatic picks", () => {
  it.each([[false], [true]])("automatic picks are unchanged: with Ollama running (fake, three models) and no localModel (LM Studio connected: %s), freevibe/local, freevibe/coder, the team-on roles, singleStartModel and the arena's picks are what they were", async (custom) => {
    const { resolved, roles, start, arenaPicks, liveLocal } = await automaticPicks(custom);
    expect(resolved).toEqual(BEFORE);
    expect(roles).toEqual(ROLES_BEFORE);
    expect(start).toEqual(START_BEFORE);
    expect(arenaPicks).toEqual(ARENA_BEFORE);
    expect(liveLocal).toEqual([]);
  });

  it("a configured custom local server never becomes an automatic pick, even when discovery finds nothing", async () => {
    const config = testConfig({ customProviders: [lmstudioConfig("http://127.0.0.1:1234/v1")] });
    const ctx = runtimeOf(await loadCatalog(), config);
    const state = { roleModels: {}, tierPreference: "balanced" as const, effort: "medium" as const };
    const lmstudio = (ref: string | undefined): boolean => ref?.startsWith("lmstudio/") === true;
    expect(catalogFreeRefs(ctx).filter(lmstudio)).toEqual([]);
    expect(lmstudio(singleStartModel({ runtime: ctx, liveModels: [], state, catalogFree: catalogFreeRefs(ctx) })?.ref)).toBe(false);
    expect(Object.values(headlessRoles({ runtime: ctx, liveModels: [], state })).filter(lmstudio)).toEqual([]);
  });
});

// ---------------------------------------------------------------- the transport

describe("the turn to a local model", () => {
  it("the catalog's local mock on a random port still gets /api/show and /api/chat (native path unchanged)", async () => {
    const mock = await ollamaServer(true);
    const catalog = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1", local: `${mock.url}/v1` });
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: {} }), usagePath: false });
    cleanup.push(gateway.close);
    const events = await turn(gateway, "local/fake-coder:7b");
    expect(events.some((event) => event.type === "error")).toBe(false);
    expect(mock.paths).toContain("/api/show");
    expect(mock.paths).toContain("/api/chat");
  });

  it("a custom local server's turn goes to /v1/chat/completions, not /api/chat", async () => {
    const fake = await lmStudio(["qwen"]);
    const config = testConfig({ customProviders: [lmstudioConfig(`${fake.url}/v1`)] });
    const runtime = runtimeOf(testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }), config);
    const gateway = await startEmbeddedGateway({ load: async () => runtime, usagePath: false });
    cleanup.push(gateway.close);
    const events = await turn(gateway, "lmstudio/qwen");
    expect(events.filter((event) => event.type === "error")).toEqual([]);
    expect(fake.paths).not.toContain("/api/chat");
    expect(fake.paths).not.toContain("/api/show");
    expect(fake.paths).toContain("/v1/chat/completions");
  });

  it("the local-tools error is Spanish in Spanish and names the model", async () => {
    const mock = await ollamaServer(false);
    const catalog = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1", local: `${mock.url}/v1` });
    const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog, keys: {} }), usagePath: false });
    cleanup.push(gateway.close);
    const events = await turn(gateway, "local/fake-chat:3b");
    const error = events.find((event) => event.type === "error");
    const message = error?.type === "error" && "message" in error.error ? error.error.message : undefined;
    expect(message).toBe("El modelo local fake-chat:3b no sabe usar herramientas: elige otro con /modelo");
    expect(mock.paths).not.toContain("/api/chat");
  });
});

// ---------------------------------------------------------------- the guard

describe("the no-real-Ollama guard", () => {
  it("vitest never reaches the real Ollama: a fetch to 127.0.0.1:11434 is refused", async () => {
    let called = 0;
    const spy = (async () => { called += 1; return new Response("{}"); }) as typeof fetch;
    const guarded = guardFetch(spy);
    for (const url of ["http://127.0.0.1:11434/api/tags", "http://localhost:11434/api/show", "http://[::1]:11434/api/chat"]) {
      await expect(guarded(url)).rejects.toThrow(REAL_OLLAMA_REFUSED);
    }
    expect(called).toBe(0);
    await guarded("http://127.0.0.1:11435/api/tags");
    expect(called).toBe(1);
    expect(isRealOllamaUrl("http://127.0.0.1:4141/v1")).toBe(false);
  });

  it("the guard is a vitest setup file, so every test file runs behind it", () => {
    const config = readFileSync(new URL("../vitest.config.ts", import.meta.url), "utf8");
    expect(config).toMatch(/setupFiles:\s*\[[^\]]*"tests\/helpers\/no-real-ollama\.ts"/u);
    expect(String(globalThis.fetch)).not.toBe("");
    expect((globalThis.fetch as typeof fetch & { readonly [key: symbol]: unknown })[Symbol.for("freevibe.tests.noRealOllama")]).toBe(true);
  });
});

// ---------------------------------------------------------------- the controller

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, sandboxNetwork: "online", roleModels: {}, spanishOffered: false, modelTeam: false,
};

interface ControllerRig { readonly app: AppController; readonly root: string }

async function controllerRig(options: { readonly catalog: Catalog; readonly refreshLocalModels?: boolean; readonly config?: Partial<UserConfig> }): Promise<ControllerRig> {
  const project = await createTempProject({ "a.txt": "hola\n" });
  cleanup.push(project.cleanup);
  await updateConfig(options.config ?? {});
  const load = async (): Promise<Runtime> => {
    const config = { ...(await loadConfig()), port: 0 };
    return runtimeOf(options.catalog, config, keysFor("ALPHA_API_KEY"));
  };
  const gateway = await startEmbeddedGateway({ load, usagePath: false });
  cleanup.push(gateway.close);
  await updateAppState(() => STATE);
  const screen = createLineScreen(new PassThrough(), new Writable({ write(_chunk: Buffer, _encoding, done) { done(); } }));
  const app = new AppController({
    gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder",
    ...(options.refreshLocalModels !== undefined ? { refreshLocalModels: options.refreshLocalModels } : {}),
  });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  return { app, root: project.root };
}

const LISTED: LocalModelsState = {
  running: true,
  models: [
    { id: "fake-chat:3b", provider: "ollama", ref: "ollama/fake-chat:3b", tools: false, fits: true, eligible: false, recommended: false, unusable: { kind: "no-tools" } },
    { id: "qwen", provider: "lmstudio", ref: "lmstudio/qwen", tools: false, toolsUnknown: true, fits: true, eligible: true, recommended: false },
    { id: "fake-coder:7b", provider: "ollama", ref: "ollama/fake-coder:7b", tools: true, fits: true, eligible: true, recommended: false },
  ],
};

describe("the controller's local models", () => {
  it("a controller without refreshLocalModels lists nothing at session open; with it, the cache fills without blocking the welcome", async () => {
    const calls: number[] = [];
    for (const refresh of [false, true]) {
      const { app } = await controllerRig({ catalog: withOllama(), refreshLocalModels: refresh, config: { disabledProviders: ["ollama", "local"] } });
      let count = 0;
      let release: (state: LocalModelsState) => void = () => undefined;
      app.localModels = () => { count += 1; return new Promise<LocalModelsState>((resolve) => { release = resolve; }); };
      await app.open(); // resolves while the listing is still pending: it is not awaited
      calls.push(count);
      if (refresh) {
        expect(app.localChoice()).toBeUndefined();
        release(LISTED);
        await new Promise((resolve) => setImmediate(resolve));
        expect(app.localChoice()).toBe("ollama/fake-coder:7b");
      }
    }
    expect(calls).toEqual([0, 1]);
  });

  it("localChoice reads the cache: the configured model first, then the recommended one, never an unusable row or a custom server's", async () => {
    const { app } = await controllerRig({ catalog: withOllama(), refreshLocalModels: true, config: { disabledProviders: ["ollama", "local"], localModel: "other:1b" } });
    const recommended = { id: "rec:8b", provider: "ollama", ref: "ollama/rec:8b", tools: true, fits: true, eligible: true, recommended: true } as const;
    const configured = { id: "other:1b", provider: "ollama", ref: "ollama/other:1b", tools: true, fits: true, eligible: true, recommended: false } as const;
    let listed: LocalModelsState = { running: true, models: [...LISTED.models, recommended] };
    app.localModels = async () => listed;
    await app.open();
    await new Promise((resolve) => setImmediate(resolve));
    expect(app.localChoice()).toBe("ollama/rec:8b");
    listed = { running: true, models: [...LISTED.models, recommended, configured] };
    await app.open();
    await new Promise((resolve) => setImmediate(resolve));
    expect(app.localChoice()).toBe("ollama/other:1b");
    listed = { running: true, models: LISTED.models.filter((row) => row.provider !== "ollama" || row.unusable !== undefined) };
    await app.open();
    await new Promise((resolve) => setImmediate(resolve));
    expect(app.localChoice()).toBeUndefined();
  });

  it("picking an Ollama model writes config.localModel; picking a custom server's model does not", async () => {
    const ollama = await ollamaServer(true);
    const fake = await lmStudio(["qwen"]);
    const catalog: Catalog = { ...testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" }) };
    const local = catalog.providers.find((item) => item.id === "local");
    if (local === undefined) throw new Error("no local provider");
    const shaped: Catalog = { ...catalog, providers: [...catalog.providers, { ...local, id: "ollama", name: "Ollama", baseUrl: `${ollama.url}/v1`, rank: 10 }] };
    const { app } = await controllerRig({ catalog: shaped, config: { disabledProviders: ["local"], customProviders: [lmstudioConfig(`${fake.url}/v1`)] } });
    await app.open();
    const configs: UserConfig[] = [];
    await app.chooseModel("ollama/fake-coder:7b");
    await app.service.restarted();
    configs.push(await loadConfig());
    await app.chooseModel("lmstudio/qwen");
    await app.service.restarted();
    configs.push(await loadConfig());
    expect(configs.map((c) => c.localModel)).toEqual(["fake-coder:7b", "fake-coder:7b"]);
    expect(app.session.model()).toBe("lmstudio/qwen");
    // The restart after the Ollama pick loaded the new localModel into the gateway.
    expect(app.gateway.runtime().config.localModel).toBe("fake-coder:7b");
  });

  it("picking an Ollama model that cannot be used, or is not installed, leaves config.localModel as it was", async () => {
    const ollama = await ollamaServer((model) => model !== "fake-chat:3b");
    const catalog = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" });
    const local = catalog.providers.find((item) => item.id === "local");
    if (local === undefined) throw new Error("no local provider");
    const shaped: Catalog = { ...catalog, providers: [...catalog.providers, { ...local, id: "ollama", name: "Ollama", baseUrl: `${ollama.url}/v1`, rank: 10 }] };
    const { app } = await controllerRig({ catalog: shaped, config: { disabledProviders: ["local"], localModel: "fake-coder:7b" } });
    await app.open();
    const configs: (string | undefined)[] = [];
    for (const ref of ["ollama/fake-chat:3b", "ollama/missing-typo:1b"]) {
      await app.chooseModel(ref);
      await app.service.restarted();
      configs.push((await loadConfig()).localModel);
    }
    expect(configs).toEqual(["fake-coder:7b", "fake-coder:7b"]);
    expect(app.session.model()).toBe("ollama/missing-typo:1b"); // the session switch itself is unchanged
  });

  it("localChoice falls back to the gateway's probe when the listing gives no verdict on config.localModel", async () => {
    const choices: (string | undefined)[] = [];
    for (const tools of [true, false]) {
      const ollama = await ollamaServer(tools);
      const catalog = testCatalog({ alpha: "http://127.0.0.1:9/v1", beta: "http://127.0.0.1:9/v1" });
      const local = catalog.providers.find((item) => item.id === "local");
      if (local === undefined) throw new Error("no local provider");
      const shaped: Catalog = { ...catalog, providers: [...catalog.providers, { ...local, id: "ollama", name: "Ollama", baseUrl: `${ollama.url}/v1`, rank: 10 }] };
      const { app } = await controllerRig({ catalog: shaped, refreshLocalModels: true, config: { disabledProviders: ["local"], localModel: "fake-coder:7b" } });
      expect(app.gateway.localInfo()?.capabilities.includes("tools")).toBe(tools);
      const listings: LocalModelsState[] = [
        { running: false, models: [] }, // Ollama slow or late at session open
        { running: true, models: [] }, // the listing ran out of time before the configured model
        { running: true, models: [{ id: "fake-coder:7b", provider: "ollama", ref: "ollama/fake-coder:7b", tools: false, fits: true, eligible: false, recommended: false, unusable: { kind: "no-info" } }] },
        { running: true, models: [{ id: "fake-coder:7b", provider: "ollama", ref: "ollama/fake-coder:7b", tools: false, fits: true, eligible: false, recommended: false, unusable: { kind: "no-tools" } }] },
        { running: false, otherUser: true, models: [] },
      ];
      for (const listed of listings) {
        app.localModels = async () => listed;
        await app.open();
        await new Promise((resolve) => setImmediate(resolve));
        choices.push(app.localChoice());
      }
    }
    expect(choices).toEqual([
      "ollama/fake-coder:7b", "ollama/fake-coder:7b", "ollama/fake-coder:7b", undefined, undefined,
      undefined, undefined, undefined, undefined, undefined,
    ]);
  });
});

describe("remembering a local pick", () => {
  const runOf = (localModel: string): Runtime => runtimeOf(withOllama(), testConfig({ localModel, disabledProviders: ["local"] }));
  const runtime = (): Runtime => runOf("fake-chat:3b");

  /** fakeOllama, but /api/show for `slow` never answers. */
  function slowShow(slow: string, models: readonly FakeModel[] = INSTALLED): FetchLike & { readonly asked: string[] } {
    const base = fakeOllama(models);
    const impl = (input: string, init: RequestInit): Promise<Response> => {
      if (input.endsWith("/api/show") && String(init.body ?? "").includes(`"${slow}"`)) {
        base.asked.push(input);
        return new Promise<Response>(() => undefined);
      }
      return base(input, init);
    };
    return Object.assign(impl, { asked: base.asked });
  }

  it("a usable pick whose /api/show runs out of time is still saved, within the budget", async () => {
    const saved: string[] = [];
    const started = Date.now();
    const changed = await rememberLocalPick("ollama/fake-coder:7b", runtime(), {
      fetchImpl: slowShow("fake-coder:7b"), owner: async () => "me", totalMemBytes: 24 * GB, timeoutMs: 50, save: async (model) => { saved.push(model); },
    });
    expect([changed, saved]).toEqual([true, ["fake-coder:7b"]]);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("only the picked model is described: one /api/tags and one /api/show", async () => {
    const fetchImpl = fakeOllama();
    const saved: string[] = [];
    await rememberLocalPick("ollama/fake-coder:7b", runtime(), { fetchImpl, owner: async () => "me", totalMemBytes: 24 * GB, save: async (model) => { saved.push(model); } });
    expect(fetchImpl.asked.map((url) => new URL(url).pathname)).toEqual(["/api/tags", "/api/show"]);
    expect(saved).toEqual(["fake-coder:7b"]);
  });

  it("a pick past the listing's first 40 installed models is still saved", async () => {
    const many: FakeModel[] = [...Array.from({ length: 45 }, (_, index) => ({ name: `filler-${index}:1b`, size: GB, tools: true })), { name: "late-pick:7b", size: GB, tools: true }];
    const saved: string[] = [];
    await rememberLocalPick("ollama/late-pick:7b", runtime(), { fetchImpl: fakeOllama(many), owner: async () => "me", totalMemBytes: 24 * GB, save: async (model) => { saved.push(model); } });
    expect(saved).toEqual(["late-pick:7b"]);
  });

  it("a typo, a no-tools model, a too-big model, another user's Ollama or an Ollama that does not answer are not saved", async () => {
    const saved: string[] = [];
    const save = async (model: string): Promise<void> => { saved.push(model); };
    const never: FetchLike = () => new Promise<Response>(() => undefined);
    const results = [
      await rememberLocalPick("ollama/missing-typo:1b", runtime(), { fetchImpl: fakeOllama(), owner: async () => "me", totalMemBytes: 24 * GB, save }),
      await rememberLocalPick("ollama/qwen4-uncensored:Q3_K", runtime(), { fetchImpl: fakeOllama(), owner: async () => "me", totalMemBytes: 24 * GB, save }),
      await rememberLocalPick("ollama/fake-coder:7b", runtime(), { fetchImpl: fakeOllama(), owner: async () => "other", totalMemBytes: 24 * GB, save }),
      await rememberLocalPick("ollama/fake-coder:7b", runtime(), { fetchImpl: never, owner: async () => "me", totalMemBytes: 24 * GB, timeoutMs: 50, save }),
    ];
    const noTools = await rememberLocalPick("ollama/fake-chat:3b", runOf("fake-coder:7b"), { fetchImpl: fakeOllama(), owner: async () => "me", totalMemBytes: 24 * GB, save });
    expect([...results, noTools]).toEqual([false, false, false, false, false]);
    expect(saved).toEqual([]);
  });

});
