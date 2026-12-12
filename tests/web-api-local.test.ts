/**
 * IA local "Usar este" while a turn runs (web spec §8.3, D21, P25): `PUT /models/local` saves the local
 * model at once, but a busy project keeps its model and gateway until the running turn ends; then the
 * gateway restarts and the project runs the agent-local route. The turn never changes model halfway.
 * Real embedded gateways on a scripted upstream whose answer waits for the test; fake Ollama; no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_LOCAL_ROUTE } from "../src/agent/gateway/agent-routes.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { LocalModelRow } from "../src/agent/service/local-models.js";
import { readAppState, updateAppState } from "../src/app/app-state.js";
import type { Catalog } from "../src/catalog/schema.js";
import { loadConfig, updateConfig } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { chatJson, keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { apiRig, type ApiRig } from "./helpers/web-api.js";
import { jsonOf } from "./helpers/raw-http.js";
import { MODEL, until, type ChatBody } from "./helpers/web-hub.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const GB = 1024 ** 3;
const fakeOllama = async (input: string | URL | Request): Promise<Response> => {
  if (String(input).endsWith("/api/tags")) return Response.json({ models: [{ name: "qwen3:8b", size: GB }] });
  return Response.json({ capabilities: ["completion", "tools"], model_info: {} });
};

const dataOf = <T>(response: { text: string }): T => jsonOf(response as never).data as T;

async function sessionModel(made: ApiRig, pid: string): Promise<string | undefined> {
  return dataOf<{ snapshot?: { model: string } }>(await made.get(`/app/api/projects/${pid}/state`)).snapshot?.model;
}

describe("PUT /models/local on a busy project (team on)", () => {
  it("keeps the running turn on its model; after the turn the gateway restarts and the project runs agent-local", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const models: string[] = [];
    const made = await apiRig({
      reply: async (body: ChatBody) => {
        models.push(String(body.model));
        await held;
        return chatJson("Hecho.");
      },
      plane: { localModels: { fetchImpl: fakeOllama, owner: async () => "me" } },
    });
    cleanup.push(made.close);
    // The rig's temp home first: the team setting goes to its app.json.
    await updateAppState((state) => ({ ...state, modelTeam: true }));
    const pid = await made.openTrusted("proyectos/app");
    const events = made.stream("/app/api/events");
    expect((await made.send("POST", `/app/api/projects/${pid}/input`, { text: "hola", clientMsgId: "m1" })).status).toBe(202);
    await until(() => (models.length > 0 ? true : undefined));

    const used = await made.send("PUT", "/app/api/models/local", { model: "qwen3:8b", pid });
    expect(used.status).toBe(200);
    expect(dataOf<{ restart: string }>(used).restart).toBe("after-turn");
    expect((await loadConfig()).localModel).toBe("qwen3:8b");
    // Mid-turn: same model, no restart done yet.
    expect(await sessionModel(made, pid)).toBe(MODEL);
    expect(events.frames.some((frame) => frame.e.type === "restart" && frame.e.when === "done")).toBe(false);

    release();
    await events.next((frame) => frame.e.type === "restart" && frame.e.pid === pid && frame.e.when === "done");
    await until(async () => ((await sessionModel(made, pid)) === AGENT_LOCAL_ROUTE ? true : undefined));
    events.close();
  });
});

/** Ollama with a tools model and a chat-only one, and an LM Studio server on 127.0.0.1:1234 (all faked by URL). */
const fakeLocal = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url.startsWith("http://127.0.0.1:1234/")) return Response.json({ data: [{ id: "qwen" }] });
  if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: "fake-coder:7b", size: GB }, { name: "fake-chat:3b", size: GB }] });
  const name = (JSON.parse(String(init?.body ?? "{}")) as { model?: string }).model;
  return Response.json({ capabilities: name === "fake-chat:3b" ? ["completion"] : ["completion", "tools"], model_info: {} });
};

/** The test catalog with its local provider named as the shipped one (`ollama`). */
function withOllama(catalog: Catalog): Catalog {
  return { ...catalog, providers: catalog.providers.map((provider) => (provider.id === "local" ? { ...provider, id: "ollama" } : provider)) };
}

async function localRig(): Promise<ApiRig> {
  const made = await apiRig({
    plane: { localModels: { fetchImpl: fakeLocal, owner: async () => "me" } },
    hub: {
      gatewayFactory: async () => {
        // config.json as saved (custom servers, the local model), merged into the catalog as loadRuntime does.
        const saved = await loadConfig();
        const config = testConfig({ customProviders: saved.customProviders, ...(saved.localModel !== undefined ? { localModel: saved.localModel } : {}) });
        const catalog = mergeCustomProviders(withOllama(testCatalog({ alpha: made.agent.url, beta: "http://127.0.0.1:9/v1" })), config);
        return startEmbeddedGateway({ load: async () => ({ config, catalog, keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
      },
    },
  });
  cleanup.push(made.close);
  return made;
}

describe("the local listing and the team off (Task 10)", () => {
  it("GET /models/local lists an unusable model with its reason", async () => {
    const made = await localRig();
    await made.openTrusted("proyectos/app");
    const rows = dataOf<{ models: LocalModelRow[] }>(await made.get("/app/api/models/local")).models;
    expect(rows.find((r) => r.id === "fake-chat:3b")?.unusable).toEqual({ kind: "no-tools" });
    expect(rows.find((r) => r.id === "fake-coder:7b")?.unusable).toBeUndefined();
    expect(rows.find((r) => r.id === "fake-coder:7b")?.ref).toBe("ollama/fake-coder:7b");
  });

  it("GET /models/local lists a custom OpenAI-compatible local server's models", async () => {
    const made = await localRig();
    await updateConfig({ customProviders: [{ id: "lmstudio", name: "LM Studio", protocol: "openai", baseUrl: "http://127.0.0.1:1234/v1", tier: "local", models: [{ id: "qwen", tags: ["tools"] }] }] });
    await made.openTrusted("proyectos/app");
    const rows = dataOf<{ models: LocalModelRow[] }>(await made.get("/app/api/models/local")).models;
    expect(rows.map((r) => r.ref)).toContain("lmstudio/qwen");
    expect(rows.find((r) => r.ref === "lmstudio/qwen")?.toolsUnknown).toBe(true);
    // A custom server's model is never written to config.localModel (it is not an Ollama model).
    expect((await made.send("PUT", "/app/api/models/local", { model: "qwen" })).status).toBe(409);
    expect((await loadConfig()).localModel).toBeUndefined();
  });

  it("PUT /models/local pins the concrete model with the team off", async () => {
    const made = await localRig();
    const pid = await made.openTrusted("proyectos/app");
    const root = Object.keys((await readAppState()).projectModels)[0] ?? "";
    const used = await made.send("PUT", "/app/api/models/local", { model: "fake-coder:7b", pid });
    expect(used.status).toBe(200);
    expect((await loadConfig()).localModel).toBe("fake-coder:7b");
    await until(async () => ((await sessionModel(made, pid)) === "ollama/fake-coder:7b" ? true : undefined));
    // The switch runs after the gateway restart (the route answers first) and sets the session's model before
    // app.json is written (webModelPort.apply): the pin lands a moment later, slower on Windows CI disks.
    await until(async () => ((await readAppState()).projectModels[root] === "ollama/fake-coder:7b" ? true : undefined));
  });

  it("an unusable model is refused and nothing is saved", async () => {
    const made = await localRig();
    expect((await made.send("PUT", "/app/api/models/local", { model: "fake-chat:3b" })).status).toBe(409);
    expect((await loadConfig()).localModel).toBeUndefined();
  });
});
