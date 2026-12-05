import { describe, expect, it } from "vitest";
import type { Provider } from "../src/catalog/schema.js";
import { modelsUrl, probeProvider, probeVerdict, resolveModelsUrl } from "../src/providers/probe.js";
import { fakeFetch, headerValue, jsonResponse, richCatalog } from "./helpers/catalog-files.js";

const catalog = richCatalog();
const alpha: Provider = { ...(catalog.providers.find((p) => p.id === "alpha") as Provider), headers: { "x-title": "freevibe" } };
const ollama = catalog.providers.find((p) => p.id === "ollama") as Provider;
const KEY = "sk-live-abcdefghijklmnop";
const access = { baseUrl: "https://api.example.com/v1", apiKey: KEY };

describe("probeVerdict", () => {
  it("maps results to ok / rejected / unreachable / error", () => {
    expect(probeVerdict({ ok: true, status: 200 })).toBe("ok");
    expect(probeVerdict({ ok: false, status: 401 })).toBe("rejected");
    expect(probeVerdict({ ok: false, status: 403 })).toBe("rejected");
    expect(probeVerdict({ ok: false })).toBe("unreachable");
    expect(probeVerdict({ ok: false, status: 500 })).toBe("error");
    expect(probeVerdict({ ok: false, status: 429 })).toBe("error");
  });
});

describe("probeProvider", () => {
  it("GETs the model list with the key and the provider headers", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [{ id: "a" }, { id: "b" }] }));
    const result = await probeProvider(alpha, access, { fetchImpl });
    expect(result).toMatchObject({ ok: true, status: 200, modelIds: ["a", "b"] });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    const call = fetchImpl.calls[0];
    expect(call?.url).toBe(modelsUrl(alpha, access));
    expect(call?.url).toBe("https://api.example.com/v1/models");
    expect(call?.init.method).toBe("GET");
    expect(call?.init.body).toBeUndefined();
    expect(headerValue(call?.init ?? {}, "authorization")).toBe(`Bearer ${KEY}`);
    expect(headerValue(call?.init ?? {}, "x-title")).toBe("freevibe");
  });

  it("uses the absolute modelsUrl with placeholders filled when the catalog has one", async () => {
    const cf: Provider = {
      ...alpha,
      extraEnv: [{ name: "CF_ACCOUNT_ID", label: { en: "Account", es: "Cuenta" }, secret: false }],
      modelsUrl: "https://api.example.com/client/v4/accounts/{CF_ACCOUNT_ID}/ai/models/search",
    };
    const listUrl = resolveModelsUrl(cf, (name) => (name === "CF_ACCOUNT_ID" ? "acc/1" : undefined));
    expect(listUrl).toBe("https://api.example.com/client/v4/accounts/acc%2F1/ai/models/search");
    expect(resolveModelsUrl(cf, () => undefined)).toBeUndefined();
    expect(resolveModelsUrl(alpha, () => "x")).toBeUndefined();
    const fetchImpl = fakeFetch(() => jsonResponse({ result: [{ name: "@cf/meta/llama" }] }));
    const result = await probeProvider(cf, { ...access, ...(listUrl ? { modelsUrl: listUrl } : {}) }, { fetchImpl });
    expect(fetchImpl.calls[0]?.url).toBe(listUrl);
    expect(result.modelIds).toEqual(["@cf/meta/llama"]);
  });

  it("probes a key-optional provider anonymously when there is no key", async () => {
    const anonymous: Provider = { ...alpha, keyOptional: true };
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [{ id: "m" }] }));
    const result = await probeProvider(anonymous, { baseUrl: "https://api.example.com/v1", apiKey: undefined }, { fetchImpl });
    expect(result.ok).toBe(true);
    expect(headerValue(fetchImpl.calls[0]?.init ?? {}, "authorization")).toBeUndefined();
  });

  it("sends no authorization header to a local provider", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ data: [] }));
    await probeProvider(ollama, { baseUrl: "http://127.0.0.1:11434/v1", apiKey: undefined }, { fetchImpl });
    expect(headerValue(fetchImpl.calls[0]?.init ?? {}, "authorization")).toBeUndefined();
  });

  it("redacts the key when the provider echoes it back", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse({ error: `Invalid key ${KEY}` }, 401));
    const result = await probeProvider(alpha, access, { fetchImpl });
    expect(result).toMatchObject({ ok: false, status: 401 });
    expect(result.error).toContain("[redacted]");
    expect(result.error).not.toContain(KEY);
  });

  it("redacts the key and extra secrets from network errors", async () => {
    const fetchImpl = fakeFetch(() => Promise.reject(new TypeError(`connect failed for ${KEY} and token-extra-secret`)));
    const result = await probeProvider(alpha, access, { fetchImpl, secrets: ["token-extra-secret"] });
    expect(result.ok).toBe(false);
    expect(result.status).toBeUndefined();
    expect(result.error).not.toContain(KEY);
    expect(result.error).not.toContain("token-extra-secret");
    expect(probeVerdict(result)).toBe("unreachable");
  });

  it("times out and calls it unreachable", async () => {
    const fetchImpl = fakeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const result = await probeProvider(alpha, access, { fetchImpl, timeoutMs: 50 });
    expect(probeVerdict(result)).toBe("unreachable");
    expect(result.error).toContain("no answer");
  });

  it("is ok without model ids when the body is not a list", async () => {
    const fetchImpl = fakeFetch(() => new Response("hello", { status: 200 }));
    const result = await probeProvider(alpha, access, { fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.modelIds).toBeUndefined();
  });
});
