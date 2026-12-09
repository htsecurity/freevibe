/**
 * IA local "Usar este" while a turn runs (web spec §8.3, D21, P25): `PUT /models/local` saves the local
 * model at once, but a busy project keeps its model and gateway until the running turn ends; then the
 * gateway restarts and the project runs the agent-local route. The turn never changes model halfway.
 * Real embedded gateways on a scripted upstream whose answer waits for the test; fake Ollama; no network.
 */
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_LOCAL_ROUTE } from "../src/agent/gateway/agent-routes.js";
import { loadConfig } from "../src/lib/config.js";
import { chatJson } from "./helpers/fixtures.js";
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

describe("PUT /models/local on a busy project", () => {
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
