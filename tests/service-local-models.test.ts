/**
 * The local model list (web spec §8.3, P25, S7 security): Ollama on 127.0.0.1 only; a `:cloud`/`-cloud`
 * model or one Ollama serves from a remote host is never listed as local; a model without tools or that
 * does not fit in memory is listed but not eligible; a listener another user owns lists nothing (SC-24).
 * A fake Ollama answers through an injected fetch (no network).
 */
import { describe, expect, it } from "vitest";
import { listLocalModels } from "../src/agent/service/local-models.js";
import { loadCatalog } from "../src/catalog/load.js";
import { recommendLocalModel } from "../src/providers/ollama.js";

const GB = 1024 ** 3;

function fakeOllama(models: readonly { name: string; size: number; tools?: boolean; remote?: boolean }[]) {
  const asked: string[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    asked.push(url);
    if (url.endsWith("/api/tags")) return Response.json({ models: models.map(({ name, size }) => ({ name, size })) });
    if (url.endsWith("/api/show")) {
      const name = (JSON.parse(String(init?.body ?? "{}")) as { model?: string; name?: string }).model ?? "";
      const found = models.find((model) => model.name === name);
      return Response.json({
        capabilities: found?.tools === false ? ["completion"] : ["completion", "tools"],
        model_info: { "llama.context_length": 32_768 },
        ...(found?.remote ? { remote_host: "https://ollama.com", remote_model: name } : {}),
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, asked };
}

describe("listLocalModels", () => {
  it("never lists a :cloud, -cloud or remote-served model; marks tools and fit", async () => {
    const { fetchImpl } = fakeOllama([
      { name: "qwen3:8b", size: 5 * GB },
      { name: "gpt-oss:120b-cloud", size: 1 },
      { name: "deepseek-v3.1:671b-cloud", size: 1 },
      { name: "kimi:cloud", size: 1 },
      { name: "sneaky:latest", size: 1 * GB, remote: true },
      { name: "llama3:70b", size: 40 * GB },
      { name: "gemma:2b", size: 2 * GB, tools: false },
    ]);
    const state = await listLocalModels({ fetchImpl, owner: async () => "me", totalMemBytes: 16 * GB, catalogLocal: [] });
    expect(state.running).toBe(true);
    const ids = state.models.map((model) => model.id);
    expect(ids).toEqual(["qwen3:8b", "llama3:70b", "gemma:2b"]);
    expect(ids.some((id) => /cloud|sneaky/u.test(id))).toBe(false);
    expect(state.models.find((model) => model.id === "llama3:70b")).toMatchObject({ fits: false, tools: true, eligible: false });
    expect(state.models.find((model) => model.id === "gemma:2b")).toMatchObject({ fits: true, tools: false, eligible: false });
    expect(state.models.find((model) => model.id === "qwen3:8b")).toMatchObject({ eligible: true });
  });

  it("a listener another user owns lists nothing and says so", async () => {
    const { fetchImpl, asked } = fakeOllama([{ name: "qwen3:8b", size: GB }]);
    const state = await listLocalModels({ fetchImpl, owner: async () => "other", totalMemBytes: 16 * GB, catalogLocal: [] });
    expect(state).toMatchObject({ running: false, otherUser: true, models: [] });
    expect(asked).toEqual([]);
  });

  it("Ollama not running: running false, no models", async () => {
    const state = await listLocalModels({ fetchImpl: async () => { throw new Error("ECONNREFUSED"); }, owner: async () => "me", totalMemBytes: GB, catalogLocal: [] });
    expect(state).toMatchObject({ running: false, models: [] });
  });

  it("marks the installed catalog model that fits as recommended, by its Ollama tag (S7-R3-05)", async () => {
    const catalogLocal = (await loadCatalog()).localModels;
    const memory = 24 * GB;
    const best = recommendLocalModel(catalogLocal, memory);
    if (best === undefined) throw new Error("the shipped catalog recommends no local model for 24 GB");
    expect(best.id).not.toBe(best.name);
    const other = catalogLocal.find((model) => model.id !== best.id && model.minMemoryGb * GB <= memory);
    const { fetchImpl } = fakeOllama([{ name: best.id, size: 7 * GB }, ...(other ? [{ name: other.id, size: 5 * GB }] : [])]);
    const state = await listLocalModels({ fetchImpl, owner: async () => "me", totalMemBytes: memory, catalogLocal });
    expect(state.models.find((model) => model.id === best.id)).toMatchObject({ recommended: true, eligible: true });
    if (other) expect(state.models.find((model) => model.id === other.id)).toMatchObject({ recommended: false });
  });
});
