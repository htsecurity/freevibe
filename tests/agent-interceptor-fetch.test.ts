import { describe, expect, it } from "vitest";
import { createUpstreamInterceptor, matchProvider, providerPrefixes } from "../src/agent/gateway/interceptor.js";
import { UpstreamTracker } from "../src/agent/gateway/tracker.js";
import type { UpstreamEvent } from "../src/agent/types.js";
import { testCatalog, testConfig } from "./helpers/fixtures.js";

/** Spec §2.2: URL → provider, the tracker, and the order of the jobs inside interceptor.fetch. */

const ALPHA = "http://127.0.0.1:7001/v1";
const BETA = "http://127.0.0.1:7002/v1";
const GAMMA = "http://127.0.0.1:7003/v1";
const LOCAL = "http://127.0.0.1:7004/v1";
const NOW = Date.UTC(2026, 11, 4, 10, 40);

function context(keys: Record<string, string> = { ALPHA_API_KEY: "sk-alpha-0123456789", BETA_API_KEY: "sk-beta-0123456789", GAMMA_API_KEY: "sk-gamma-012345678" }) {
  return {
    catalog: testCatalog({ alpha: ALPHA, beta: BETA, gamma: GAMMA, local: LOCAL }),
    config: testConfig({ localModel: "qwen3.5:latest" }),
    keys: Object.fromEntries(Object.entries(keys).map(([name, value]) => [name, { value, source: "file" as const }])),
  };
}

const chatBody = (model: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ model, stream: true, messages: [{ role: "user", content: "hola" }], ...extra });

describe("URL → provider", () => {
  it("matches the longest resolved base URL, on a path boundary", () => {
    const prefixes = providerPrefixes(context());
    expect(matchProvider(`${ALPHA}/chat/completions`, prefixes)?.provider.id).toBe("alpha");
    expect(matchProvider(`${LOCAL}/chat/completions`, prefixes)?.provider.id).toBe("local");
    expect(matchProvider("http://127.0.0.1:7001/v10/chat/completions", prefixes)).toBeUndefined();
    expect(matchProvider("https://elsewhere.example/v1/chat/completions", prefixes)).toBeUndefined();
  });

  it("resolves Cloudflare's account-id URL the way targets.ts does, and skips it while the id is missing", () => {
    expect(providerPrefixes(context()).some((entry) => entry.provider.id === "cf")).toBe(false);
    const ctx = context({ CF_API_KEY: "cf-key-0123456789", CF_ACCOUNT_ID: "acc 123" });
    const prefixes = providerPrefixes(ctx);
    expect(matchProvider("https://api.example.com/accounts/acc%20123/ai/v1/chat/completions", prefixes)?.provider.id).toBe("cf");
    expect(matchProvider("https://api.example.com/accounts/other/ai/v1/chat/completions", prefixes)).toBeUndefined();
  });

  it("prefers the longer of two nested base URLs", () => {
    const ctx = context();
    const nested = {
      ...ctx,
      catalog: { ...ctx.catalog, providers: ctx.catalog.providers.map((p) => (p.id === "beta" ? { ...p, baseUrl: `${ALPHA}/beta` } : p)) },
    };
    expect(matchProvider(`${ALPHA}/beta/chat/completions`, providerPrefixes(nested))?.provider.id).toBe("beta");
    expect(matchProvider(`${ALPHA}/chat/completions`, providerPrefixes(nested))?.provider.id).toBe("alpha");
  });
});

describe("tracker", () => {
  it("numbers attempts per app request and remembers the in-flight target", () => {
    const tracker = new UpstreamTracker();
    const events: UpstreamEvent[] = [];
    tracker.subscribe((event) => events.push(event));
    tracker.start("alpha", "alpha-coder");
    tracker.result("alpha", "alpha-coder", 429);
    tracker.start("beta", "beta-coder");
    expect(tracker.current()).toEqual({ provider: "beta", model: "beta-coder" });
    tracker.result("beta", "beta-coder", 200);
    // The stall guard benches the target whose stream is open, after the headers arrived.
    expect(tracker.current()).toEqual({ provider: "beta", model: "beta-coder" });
    tracker.beginRequest();
    expect(tracker.current()).toBeUndefined();
    tracker.start("alpha", "alpha-coder");
    expect(events).toEqual([
      { type: "attempt", n: 1, provider: "alpha", model: "alpha-coder" },
      { type: "upstream", provider: "alpha", model: "alpha-coder", status: 429 },
      { type: "attempt", n: 2, provider: "beta", model: "beta-coder" },
      { type: "upstream", provider: "beta", model: "beta-coder", status: 200 },
      { type: "attempt", n: 1, provider: "alpha", model: "alpha-coder" },
    ]);
  });

  it("sanitizes labels and survives a throwing listener", () => {
    const logged: string[] = [];
    const tracker = new UpstreamTracker((line) => logged.push(line));
    const events: UpstreamEvent[] = [];
    tracker.subscribe(() => {
      throw new Error("listener broke");
    });
    const off = tracker.subscribe((event) => events.push(event));
    tracker.start("alpha", "evil\u001b[2Jmodel");
    expect(events).toEqual([{ type: "attempt", n: 1, provider: "alpha", model: "evilmodel" }]);
    expect(logged).toHaveLength(1);
    off();
    tracker.start("alpha", "m");
    expect(events).toHaveLength(1);
  });
});

describe("interceptor.fetch", () => {
  it("strips vendor fields, tracks the attempt and returns the provider's answer", async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (url: string, init: RequestInit): Promise<Response> => {
      sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return Promise.resolve(new Response(`data: ${JSON.stringify({ model: "real-alpha", choices: [] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }));
    };
    const interceptor = createUpstreamInterceptor({ fetchImpl, clock: () => NOW });
    interceptor.setContext(context());
    const events: UpstreamEvent[] = [];
    interceptor.subscribe((event) => events.push(event));
    const body = JSON.stringify({ model: "alpha-coder", stream: true, messages: [{ role: "assistant", content: "x", freevibe_origin: "beta", reasoning_details: [1] }] });
    const { fetch } = interceptor;
    const response = await fetch(`${ALPHA}/chat/completions`, { method: "POST", body });
    await response.text();
    expect(sent[0]?.body).toEqual({ model: "alpha-coder", stream: true, messages: [{ role: "assistant", content: "x" }] });
    expect(events).toEqual([
      { type: "attempt", n: 1, provider: "alpha", model: "alpha-coder" },
      { type: "upstream", provider: "alpha", model: "alpha-coder", status: 200 },
      { type: "served-model", provider: "alpha", model: "alpha-coder", served: "real-alpha" },
    ]);
  });

  it("passes init.signal through unchanged", async () => {
    let seen: AbortSignal | null | undefined;
    const interceptor = createUpstreamInterceptor({
      fetchImpl: (_url, init) => {
        seen = init.signal;
        return Promise.resolve(new Response("{}", { headers: { "content-type": "application/json" } }));
      },
    });
    interceptor.setContext(context());
    const signal = new AbortController().signal;
    await interceptor.fetch(`${ALPHA}/chat/completions`, { method: "POST", body: chatBody("alpha-coder"), signal });
    expect(seen).toBe(signal);
  });

  it("a URL that matches no provider goes out untouched and untracked", async () => {
    const calls: string[] = [];
    const interceptor = createUpstreamInterceptor({ fetchImpl: (url, init) => (calls.push(String(init.body)), Promise.resolve(new Response("ok"))) });
    interceptor.setContext(context());
    const events: UpstreamEvent[] = [];
    interceptor.subscribe((event) => events.push(event));
    const body = JSON.stringify({ model: "m", messages: [], freevibe_origin: "x" });
    expect(await (await interceptor.fetch("https://elsewhere.example/v1/chat/completions", { method: "POST", body })).text()).toBe("ok");
    expect(calls).toEqual([body]);
    expect(events).toEqual([]);
  });

  it("a network failure rejects unchanged (the router decides unreachable) and emits no invented status", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) });
    const interceptor = createUpstreamInterceptor({ fetchImpl: () => Promise.reject(refused) });
    interceptor.setContext(context());
    const events: UpstreamEvent[] = [];
    interceptor.subscribe((event) => events.push(event));
    await expect(interceptor.fetch(`${BETA}/chat/completions`, { method: "POST", body: chatBody("beta-coder") })).rejects.toBe(refused);
    expect(events).toEqual([{ type: "attempt", n: 1, provider: "beta", model: "beta-coder" }]);
    expect(interceptor.current()).toEqual({ provider: "beta", model: "beta-coder" });
  });

  it("sends a local provider through the native adapter", async () => {
    const urls: string[] = [];
    const ndjson = [
      { model: "qwen3.5:latest", message: { role: "assistant", content: "hola" }, done: false },
      { model: "qwen3.5:latest", message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 3, eval_count: 1 },
    ].map((line) => JSON.stringify(line)).join("\n");
    const interceptor = createUpstreamInterceptor({ fetchImpl: (url) => (urls.push(url), Promise.resolve(new Response(ndjson))) });
    interceptor.setContext(context());
    const response = await interceptor.fetch(`${LOCAL}/chat/completions`, { method: "POST", body: chatBody("qwen3.5:latest") });
    expect(urls).toEqual(["http://127.0.0.1:7004/api/chat"]);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toContain("[DONE]");
  });

  it("before setContext, every call passes straight through", async () => {
    const interceptor = createUpstreamInterceptor({ fetchImpl: () => Promise.resolve(new Response("raw")) });
    expect(await (await interceptor.fetch(`${ALPHA}/chat/completions`, { method: "POST", body: chatBody("a") })).text()).toBe("raw");
  });
});
