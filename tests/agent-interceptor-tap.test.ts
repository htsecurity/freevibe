import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Catalog, Provider } from "../src/catalog/schema.js";
import { UsageStore } from "../src/gateway/usage.js";
import { SERVED_MAX, recordLiveHeaders, servedLabel, tapSuccess } from "../src/agent/gateway/tap.js";

/** Spec §2.2 job 4: served model from the header or the body; tokens for SSE only; live headers. */

const NOW = Date.UTC(2026, 11, 4, 10, 40);
const KILO = readFileSync(new URL("./fixtures/kilo-stream.sse", import.meta.url));
const KILO_HEADER = readFileSync(new URL("./fixtures/kilo-stream.headers", import.meta.url), "utf8");

function capturedHeaders(): Headers {
  const lines = KILO_HEADER.split(/\r?\n/).slice(1).filter((line) => line.includes(":"));
  return new Headers(lines.map((line) => [line.slice(0, line.indexOf(":")).trim(), line.slice(line.indexOf(":") + 1).trim()] as [string, string]));
}

function slowStream(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}

let catalog: Catalog;
const provider = (id: string): Provider => {
  const found = catalog.providers.find((item) => item.id === id);
  if (!found) throw new Error(`no provider ${id}`);
  return found;
};

beforeAll(async () => {
  catalog = await loadCatalogFrom(bundledCatalogDir());
});

function deps(): { usage: UsageStore; clock: () => number; served: string[]; onServed: (served: string) => void } {
  const served: string[] = [];
  return { usage: new UsageStore(undefined, () => NOW), clock: () => NOW, served, onServed: (value) => served.push(value) };
}

describe("servedLabel", () => {
  it("keeps model-id characters and at most 80 characters", () => {
    expect(servedLabel("reflection/beam-contributor")).toBe("reflection/beam-contributor");
    expect(servedLabel("qwen3.5:latest")).toBe("qwen3.5:latest");
    expect(servedLabel("org/model@v2+fp8")).toBe("org/model@v2+fp8");
    expect(servedLabel("m".repeat(SERVED_MAX))).toBe("m".repeat(SERVED_MAX));
    expect(servedLabel("m".repeat(SERVED_MAX + 1))).toBeUndefined();
  });

  it("rejects anything else instead of rewriting it", () => {
    expect(servedLabel("evil\u001b]0;title\u0007model")).toBeUndefined();
    expect(servedLabel("two words")).toBeUndefined();
    expect(servedLabel("")).toBeUndefined();
    expect(servedLabel(42)).toBeUndefined();
    expect(servedLabel("modèle")).toBeUndefined();
  });
});

describe("SSE tap", () => {
  it("passes every byte through untouched and writes one tok event with the header's served model (Kilo capture)", async () => {
    const d = deps();
    const upstream = new Response(slowStream(KILO, 29), { status: 200, headers: capturedHeaders() });
    const out = await tapSuccess(upstream, { provider: provider("kilo"), model: "kilo-auto/free" }, d);
    expect(out.status).toBe(200);
    expect(out.headers.get("x-kilo-resolved-model")).toBe("reflection/beam-contributor");
    const relayed = Buffer.from(await out.arrayBuffer());
    expect(d.served).toEqual(["reflection/beam-contributor"]);
    expect(relayed.equals(KILO)).toBe(true);
    expect(d.usage.events(0)).toEqual([{ v: 1, k: "tok", t: NOW, p: "kilo", m: "kilo-auto/free", served: "reflection/beam-contributor", pt: 79, ct: 36 }]);
  });

  it("without the header, the served model is the first data chunk's model", async () => {
    const d = deps();
    const upstream = new Response(KILO, { status: 200, headers: { "content-type": "text/event-stream" } });
    const out = await tapSuccess(upstream, { provider: provider("kilo"), model: "kilo-auto/free" }, d);
    await out.text();
    expect(d.served).toEqual(["reflection/beam-contributor"]);
    expect(d.usage.events(0)).toMatchObject([{ k: "tok", served: "reflection/beam-contributor", pt: 79, ct: 36 }]);
  });

  it("a stream without usage records the served model only, never zero tokens", async () => {
    const d = deps();
    const sse = `data: ${JSON.stringify({ model: "x/y", choices: [{ index: 0, delta: { content: "hola" } }] })}\n\ndata: [DONE]\n\n`;
    await (await tapSuccess(new Response(sse, { headers: { "content-type": "text/event-stream" } }), { provider: provider("groq"), model: "y" }, d)).text();
    expect(d.usage.events(0)).toEqual([{ v: 1, k: "tok", t: NOW, p: "groq", m: "y", served: "x/y" }]);
  });

  it("a stream the reader cancels still records what it saw", async () => {
    const d = deps();
    const out = await tapSuccess(new Response(slowStream(KILO, 400), { headers: { "content-type": "text/event-stream" } }), { provider: provider("kilo"), model: "k" }, d);
    const reader = out.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(d.usage.events(0)).toEqual([{ v: 1, k: "tok", t: NOW, p: "kilo", m: "k", served: "reflection/beam-contributor" }]);
  });

  it("ignores a hostile model name and keeps nothing it cannot validate", async () => {
    const d = deps();
    const sse = `data: ${JSON.stringify({ model: "bad\u001b[2Jname", choices: [], usage: { prompt_tokens: -3, completion_tokens: 2.5 } })}\n\n`;
    await (await tapSuccess(new Response(sse, { headers: { "content-type": "text/event-stream" } }), { provider: provider("groq"), model: "y" }, d)).text();
    expect(d.served).toEqual([]);
    expect(d.usage.events(0)).toEqual([]);
  });
});

describe("in-band errors in a 2xx (the router rejects them and tries the next target)", () => {
  it("an SSE first frame that is an error records nothing, even with the served header", async () => {
    const d = deps();
    const sse = `data: ${JSON.stringify({ error: { message: "busy", code: 429 } })}\n\n`;
    const response = new Response(sse, { headers: { "content-type": "text/event-stream", "x-kilo-resolved-model": "reflection/beam-contributor" } });
    const reader = (await tapSuccess(response, { provider: provider("kilo"), model: "k" }, d)).body?.getReader();
    await reader?.read();
    await reader?.cancel();
    expect(d.served).toEqual([]);
    expect(d.usage.events(0)).toEqual([]);
  });

  it("a JSON body without choices records nothing", async () => {
    const d = deps();
    const body = JSON.stringify({ model: "x/y", error: { message: "quota" } });
    const out = await tapSuccess(new Response(body, { headers: { "content-type": "application/json", "x-kilo-resolved-model": "x/y" } }), { provider: provider("kilo"), model: "k" }, d);
    expect(await out.text()).toBe(body);
    expect(d.served).toEqual([]);
    expect(d.usage.events(0)).toEqual([]);
  });
});

describe("JSON tap", () => {
  it("records the served model only: the router already counted the tokens", async () => {
    const d = deps();
    const body = JSON.stringify({ id: "c", object: "chat.completion", model: "openai/gpt-oss-120b", choices: [], usage: { prompt_tokens: 9, completion_tokens: 1 } });
    const out = await tapSuccess(new Response(body, { status: 200, headers: { "content-type": "application/json" } }), { provider: provider("groq"), model: "gpt-oss" }, d);
    expect(out.bodyUsed).toBe(false);
    expect(await out.text()).toBe(body);
    expect(d.usage.events(0)).toEqual([{ v: 1, k: "tok", t: NOW, p: "groq", m: "gpt-oss", served: "openai/gpt-oss-120b" }]);
  });

  it("the header wins over the body", async () => {
    const d = deps();
    const out = await tapSuccess(
      new Response(JSON.stringify({ model: "from-body", choices: [] }), { headers: { "content-type": "application/json", "x-kilo-resolved-model": "from-header" } }),
      { provider: provider("kilo"), model: "kilo-auto/free" },
      d,
    );
    await out.text();
    expect(d.served).toEqual(["from-header"]);
  });

  it("works before attach (no usage store)", async () => {
    const served: string[] = [];
    const out = await tapSuccess(new Response(KILO, { headers: { "content-type": "text/event-stream" } }), { provider: provider("kilo"), model: "k" }, { clock: () => NOW, onServed: (value) => served.push(value) });
    expect(Buffer.from(await out.arrayBuffer()).equals(KILO)).toBe(true);
    expect(served).toEqual(["reflection/beam-contributor"]);
  });
});

describe("live headers", () => {
  const groqHeaders = new Headers({
    "x-ratelimit-limit-requests": "1000",
    "x-ratelimit-remaining-requests": "998",
    "x-ratelimit-reset-requests": "2m52.8s",
    "x-ratelimit-limit-tokens": "8000",
    "x-ratelimit-remaining-tokens": "7700",
    "x-ratelimit-reset-tokens": "2.25s",
  });

  it("Groq readings become per-model live events", () => {
    const d = deps();
    recordLiveHeaders(groqHeaders, 200, { provider: provider("groq"), model: "openai/gpt-oss-120b" }, d);
    expect(d.usage.events(0)).toEqual([
      { v: 1, k: "live", t: NOW, p: "groq", m: "openai/gpt-oss-120b", parser: "groq-ratelimit", unit: "requests", window: "day", limit: 1000, remaining: 998, resetsAt: NOW + 172_800 },
      { v: 1, k: "live", t: NOW, p: "groq", m: "openai/gpt-oss-120b", parser: "groq-ratelimit", unit: "tokens", window: "minute", limit: 8000, remaining: 7700, resetsAt: NOW + 2250 },
    ]);
  });

  it("OpenRouter's 429 headers become a provider-wide reading; a 200 gives none", () => {
    const d = deps();
    const reset = Date.UTC(2026, 11, 5);
    const headers = new Headers({ "x-ratelimit-limit": "50", "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) });
    recordLiveHeaders(headers, 200, { provider: provider("openrouter"), model: "m:free" }, d);
    expect(d.usage.events(0)).toEqual([]);
    recordLiveHeaders(headers, 429, { provider: provider("openrouter"), model: "m:free" }, d);
    expect(d.usage.events(0)).toEqual([{ v: 1, k: "live", t: NOW, p: "openrouter", parser: "openrouter-429", unit: "requests", window: "day", limit: 50, remaining: 0, resetsAt: reset }]);
  });

  it("a provider without a header parser records nothing", () => {
    const d = deps();
    recordLiveHeaders(groqHeaders, 200, { provider: provider("kilo"), model: "k" }, d);
    expect(d.usage.events(0)).toEqual([]);
  });
});
