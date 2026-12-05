import { describe, expect, it } from "vitest";
import type { Provider } from "../src/catalog/schema.js";
import { applyFreeFilter, discoverModels } from "../src/providers/discovery.js";
import { parseModelList } from "../src/providers/model-list.js";
import { fakeFetch, jsonResponse, richCatalog } from "./helpers/catalog-files.js";

const catalog = richCatalog();
const alpha = catalog.providers.find((p) => p.id === "alpha") as Provider;
const ollama = catalog.providers.find((p) => p.id === "ollama") as Provider;
const withFilter = (freeFilter: Provider["freeFilter"], models: Provider["models"] = alpha.models): Provider => ({ ...alpha, freeFilter, models });

describe("parseModelList", () => {
  it("reads the OpenAI {data: [...]} shape and keeps extra fields", () => {
    const entries = parseModelList({ object: "list", data: [{ id: "a", owned_by: "x" }, { id: "b" }] });
    expect(entries?.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(entries?.[0]).toMatchObject({ owned_by: "x" });
  });

  it("accepts a bare array", () => {
    expect(parseModelList([{ id: "a" }, { id: "b" }])?.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("skips malformed and duplicate entries one by one", () => {
    const entries = parseModelList({ data: [{ id: "ok" }, { id: "" }, { name: "no-id" }, "junk", null, { id: 5 }, { id: "ok" }] });
    expect(entries?.map((entry) => entry.id)).toEqual(["ok"]);
  });

  it("reads Cloudflare's { result: [{ name }] } shape, ids from name", () => {
    const entries = parseModelList({ success: true, result: [{ name: "@cf/qwen/coder", task: { name: "Text Generation" } }, { name: "" }, { id: "explicit", name: "other" }] });
    expect(entries?.map((entry) => entry.id)).toEqual(["@cf/qwen/coder", "explicit"]);
  });

  it("returns undefined when the body is not a list", () => {
    expect(parseModelList({ error: "nope" })).toBeUndefined();
    expect(parseModelList("text")).toBeUndefined();
    expect(parseModelList(undefined)).toBeUndefined();
  });
});

describe("applyFreeFilter", () => {
  const entries = parseModelList({
    data: [
      { id: "paid", pricing: { prompt: "0.000001", completion: "0.000002" } },
      { id: "free-str", pricing: { prompt: "0", completion: "0" } },
      { id: "free-num", pricing: { prompt: 0, completion: 0 } },
      { id: "half", pricing: { prompt: "0", completion: "0.1" } },
      { id: "vendor/model:free", pricing: { prompt: "0.5", completion: "0.5" } },
      { id: "kilo-auto/free" },
      { id: "openrouter/free", pricing: { prompt: "-1", completion: "-1" } },
      { id: "freemium-model" },
      { id: "no-pricing" },
      { id: "alpha-coder" },
    ],
  }) ?? [];

  it("all keeps everything", () => {
    expect(applyFreeFilter(entries, withFilter("all"))).toHaveLength(entries.length);
  });

  it("openrouter-free keeps zero-priced and :free models only", () => {
    expect(applyFreeFilter(entries, withFilter("openrouter-free"))).toEqual(["free-str", "free-num", "vendor/model:free", "kilo-auto/free", "openrouter/free"]);
  });

  it("curated keeps only ids listed in the catalog", () => {
    expect(applyFreeFilter(entries, withFilter("curated"))).toEqual(["alpha-coder"]);
    expect(applyFreeFilter(entries, withFilter("curated", []))).toEqual([]);
  });
});

describe("discoverModels", () => {
  it("lists a cloud provider's free models with its key", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [{ id: "x:free" }, { id: "y", pricing: { prompt: "1", completion: "1" } }] }));
    const result = await discoverModels(withFilter("openrouter-free"), { baseUrl: "https://api.example.com/v1/", apiKey: "sk-secret-123456" }, { fetchImpl });
    expect(result).toMatchObject({ ok: true, models: ["x:free"] });
    expect(fetchImpl.calls[0]?.url).toBe("https://api.example.com/v1/models");
  });

  it("reports a failure with the status", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ error: "bad key" }, 401));
    const result = await discoverModels(alpha, { baseUrl: "https://api.example.com/v1", apiKey: "sk-secret-123456" }, { fetchImpl });
    expect(result).toMatchObject({ ok: false, status: 401 });
  });

  it("rejects a 200 answer that is not a model list", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ hello: "world" }));
    const result = await discoverModels(alpha, { baseUrl: "https://api.example.com/v1", apiKey: undefined }, { fetchImpl });
    expect(result.ok).toBe(false);
  });

  it("reads Ollama's /api/tags for a local Ollama provider", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ models: [{ name: "qwen2.5:14b", size: 9e9 }, { name: "llama3.2:latest" }] }));
    const result = await discoverModels(ollama, { baseUrl: "http://127.0.0.1:11434/v1", apiKey: undefined }, { fetchImpl });
    expect(result).toMatchObject({ ok: true, models: ["qwen2.5:14b", "llama3.2:latest"] });
    expect(fetchImpl.calls[0]?.url).toBe("http://127.0.0.1:11434/api/tags");
  });

  it("reports Ollama as unreachable when nothing answers", async () => {
    const fetchImpl = fakeFetch(() => Promise.reject(new TypeError("fetch failed")));
    const result = await discoverModels(ollama, { baseUrl: "http://127.0.0.1:11434/v1", apiKey: undefined }, { fetchImpl });
    expect(result).toMatchObject({ ok: false, error: "fetch failed" });
  });
});
