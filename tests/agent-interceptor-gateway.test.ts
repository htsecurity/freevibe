import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoopbackTransport } from "../src/agent/client/loopback.js";
import { createUpstreamInterceptor, type UpstreamInterceptor } from "../src/agent/gateway/interceptor.js";
import type { ChatEvent, ChatRequest, UpstreamEvent } from "../src/agent/types.js";
import type { Catalog } from "../src/catalog/schema.js";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import { nextDayStart } from "../src/usage/reset-time.js";
import { keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";

/**
 * §12.2 scenarios 10 and 11: the interceptor as the real embedded gateway's fetchImpl
 * (startGateway on port 0), mock upstreams, the committed captures, and LoopbackTransport.
 */

const TOKEN = "fv-local-test-token-0123456789";
const NOW = Date.UTC(2026, 11, 4, 10, 40);
const KILO = readFileSync(new URL("./fixtures/kilo-stream.sse", import.meta.url));
const NDJSON = readFileSync(new URL("./fixtures/ollama-native-stream.ndjson", import.meta.url));
const KEYS = keysFor("ALPHA_API_KEY", "BETA_API_KEY");
const ALPHA_KEY = KEYS.ALPHA_API_KEY?.value ?? "";

let alpha: MockUpstream;
let beta: MockUpstream;
let local: MockUpstream;
let gateway: RunningGateway | undefined;
let interceptor: UpstreamInterceptor;
let home: string;
let events: UpstreamEvent[];
let logLines: string[];

type Shape = (catalog: Catalog) => Catalog;

function withProvider(id: string, extra: Record<string, unknown>): Shape {
  return (catalog) => ({ ...catalog, providers: catalog.providers.map((p) => (p.id === id ? { ...p, ...extra } : p)) });
}

async function boot(shape: Shape = (catalog) => catalog): Promise<RunningGateway> {
  const catalog = shape(testCatalog({ alpha: alpha.url, beta: beta.url, local: local.url }));
  const config = testConfig({ port: 0, localModel: "qwen3.5:latest" });
  interceptor = createUpstreamInterceptor({ clock: () => NOW });
  interceptor.setContext({ catalog, config, keys: KEYS });
  interceptor.subscribe((event) => events.push(event));
  const running = await startGateway({
    catalog,
    config,
    keys: KEYS,
    version: "test",
    clock: () => NOW,
    usagePath: join(home, "usage.json"),
    log: (line) => logLines.push(line),
    fetchImpl: interceptor.fetch,
    headersTimeoutMs: 2000,
    firstDataTimeoutMs: 2000,
  });
  interceptor.attach({ cooldowns: running.cooldowns, usage: running.usage });
  gateway = running;
  return running;
}

async function send(model = "freevibe/coder"): Promise<ChatEvent[]> {
  if (!gateway) throw new Error("no gateway");
  const transport = new LoopbackTransport({ baseUrl: gateway.baseUrl, token: TOKEN, isLocalProvider: (id) => id === "local" });
  const request: ChatRequest = {
    model,
    stream: true,
    messages: [
      { role: "user", content: "lee package.json" },
      { role: "assistant", content: "voy", freevibe_origin: "gamma", reasoning_details: [{ text: "secreto de otro" }] },
      { role: "user", content: "sigue" },
    ],
  };
  interceptor.beginRequest();
  const out: ChatEvent[] = [];
  for await (const event of transport.send(request, new AbortController().signal)) out.push(event);
  return out;
}

function finish(list: readonly ChatEvent[]): Extract<ChatEvent, { type: "finish" }> {
  const found = list.find((event): event is Extract<ChatEvent, { type: "finish" }> => event.type === "finish");
  if (!found) throw new Error(`no finish in ${JSON.stringify(list)}`);
  return found;
}

const kiloStream = (_req: unknown, res: ServerResponse): void => {
  res.writeHead(200, { "content-type": "text/event-stream", "x-kilo-resolved-model": "reflection/beam-contributor" });
  res.end(KILO);
};

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "fv-s7-"));
  events = [];
  logLines = [];
  alpha = await startMockUpstream(kiloStream);
  beta = await startMockUpstream(kiloStream);
  local = await startMockUpstream((req, res) => {
    if (req.path !== "/api/chat") return replyJson(res, 404, { error: "not found" });
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.end(NDJSON);
  });
});

afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
  await Promise.all([alpha.close(), beta.close(), local.close()]);
  await rm(home, { recursive: true, force: true });
});

describe("cloud SSE through the real gateway (Kilo capture)", () => {
  it("records tok with the served model and tokens, emits tracker events, strips vendor fields upstream", async () => {
    const running = await boot();
    const list = await send();
    expect(finish(list)).toMatchObject({ reason: "tool_calls", toolCalls: [{ name: "read_file", args: "{\"path\": \"package.json\"}" }], usage: { prompt: 79, completion: 36 } });
    expect(list[0]).toEqual({ type: "served", provider: "alpha", model: "alpha-coder", attempt: 1 });

    const upstreamBody = alpha.requests[0]?.body as { messages: Record<string, unknown>[] };
    expect(JSON.stringify(upstreamBody)).not.toContain("freevibe_origin");
    expect(JSON.stringify(upstreamBody)).not.toContain("secreto de otro");

    expect(events).toEqual([
      { type: "attempt", n: 1, provider: "alpha", model: "alpha-coder" },
      { type: "upstream", provider: "alpha", model: "alpha-coder", status: 200 },
      { type: "served-model", provider: "alpha", model: "alpha-coder", served: "reflection/beam-contributor" },
    ]);
    // The tok event is written when the tap sees the upstream end, which can follow the client's [DONE].
    await vi.waitFor(() =>
      expect(running.usage.events(0).filter((event) => event.k === "tok")).toEqual([
        { v: 1, k: "tok", t: NOW, p: "alpha", m: "alpha-coder", served: "reflection/beam-contributor", pt: 79, ct: 36 },
      ]),
    );
    // The router's own req event carries no tokens for a stream, so nothing is counted twice.
    expect(running.usage.today()).toMatchObject([{ provider: "alpha", requests: 1, ok: 1, promptTokens: 79, completionTokens: 36 }]);
  });

  it("Groq-style headers become live events", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "x-ratelimit-limit-requests": "1000",
        "x-ratelimit-remaining-requests": "999",
        "x-ratelimit-reset-requests": "1m26.4s",
      });
      res.end(KILO);
    });
    const running = await boot(withProvider("alpha", { liveUsage: { headers: "groq-ratelimit" } }));
    await send();
    expect(running.usage.events(0).filter((event) => event.k === "live")).toEqual([
      { v: 1, k: "live", t: NOW, p: "alpha", m: "alpha-coder", parser: "groq-ratelimit", unit: "requests", window: "day", limit: 1000, remaining: 999, resetsAt: NOW + 86_400 },
    ]);
  });
});

describe("error resets through the real gateway", () => {
  it("a Cloudflare 3036 body benches the provider until 00:00 UTC, writes the bench, and the next provider answers", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 429, { success: false, errors: [{ code: 3036, message: "daily neurons used" }] }));
    const running = await boot(withProvider("alpha", { liveUsage: { errorBody: "cloudflare-code" }, rateLimitScope: "provider" }));
    const list = await send();
    expect(finish(list).reason).toBe("tool_calls");
    const midnight = nextDayStart(NOW, "UTC");
    expect(running.cooldowns.active()).toContainEqual({ key: "p:alpha", until: midnight, reason: "rate_limited" });
    expect(running.usage.events(0).filter((event) => event.k === "bench")).toEqual([
      { v: 1, k: "bench", t: NOW, p: "alpha", until: midnight, reason: "rate_limited", exhausted: true, resetsAt: midnight },
    ]);
    expect(events.map((event) => event.type === "attempt" ? `${event.n}:${event.provider}` : event.type === "upstream" ? `${event.status}` : event.type)).toEqual([
      "1:alpha",
      "429",
      "2:beta",
      "200",
      "served-model",
    ]);

    // The next request skips the benched provider without spending an attempt on it.
    await send();
    expect(alpha.requests).toHaveLength(1);
  });

  it("a 200 whose first frame is an in-band error writes no tok for that attempt; the next provider's does", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream", "x-kilo-resolved-model": "reflection/beam-contributor" });
      res.end(`data: ${JSON.stringify({ error: { message: "x", code: 429 } })}\n\n`);
    });
    const running = await boot();
    expect(finish(await send()).reason).toBe("tool_calls");
    await vi.waitFor(() => expect(running.usage.events(0).filter((event) => event.k === "tok")).toHaveLength(1));
    expect(running.usage.events(0).filter((event) => event.k === "tok")).toMatchObject([{ p: "beta", served: "reflection/beam-contributor" }]);
    expect(events.filter((event) => event.type === "served-model")).toEqual([
      { type: "served-model", provider: "beta", model: "beta-coder", served: "reflection/beam-contributor" },
    ]);
  });

  it("keys and escape sequences in provider errors reach no event, usage line, log line or client", async () => {
    const hostile = { error: { message: `Invalid key ${ALPHA_KEY} \u001b]52;c;cHduZWQ=\u0007\u001b[2J`, code: 401 } };
    alpha.setHandler((_req, res) => replyJson(res, 401, hostile));
    beta.setHandler((_req, res) => replyJson(res, 401, hostile));
    local.setHandler((_req, res) => replyJson(res, 401, hostile));
    const running = await boot();
    const list = await send();
    expect(list.at(-1)?.type).toBe("error");
    await running.close();
    gateway = undefined;
    const files = await readdir(join(home, "usage"));
    const written = (await Promise.all(files.map((file) => readFile(join(home, "usage", file), "utf8")))).join("");
    const everything = [JSON.stringify(list), JSON.stringify(events), JSON.stringify(running.usage.events(0)), written, logLines.join("\n")].join("\n");
    expect(written.length).toBeGreaterThan(0);
    expect(everything).not.toContain(ALPHA_KEY);
    // eslint-disable-next-line no-control-regex
    expect(everything).not.toMatch(/\u001b|\\u001b|\u0007|\\u0007/);
  });
});

describe("local Ollama through the native adapter (R2 capture)", () => {
  it("turns NDJSON into SSE the transport reads: two calls, tool_calls, usage, served local model", async () => {
    const running = await boot();
    const list = await send("freevibe/local");
    expect(local.requests[0]?.path).toBe("/api/chat");
    expect(local.requests[0]?.body).toMatchObject({ model: "qwen3.5:latest", stream: true, options: { num_ctx: expect.any(Number) } });
    expect(JSON.stringify(local.requests[0]?.body)).not.toContain("freevibe_origin");
    const done = finish(list);
    expect(done.reason).toBe("tool_calls");
    expect(done.toolCalls.map((call) => [call.name, call.args])).toEqual([
      ["list_files", "{\"path\":\".\"}"],
      ["read_file", "{\"path\":\"package.json\"}"],
    ]);
    expect(done.usage).toEqual({ prompt: 333, completion: 89 });
    await vi.waitFor(() =>
      expect(running.usage.events(0).filter((event) => event.k === "tok")).toEqual([
        { v: 1, k: "tok", t: NOW, p: "local", m: "qwen3.5:latest", served: "qwen3.5:latest", pt: 333, ct: 89 },
      ]),
    );
  });

  it("an Ollama error keeps its status, sanitized, and the router reports it", async () => {
    local.setHandler((_req, res) => replyJson(res, 404, { error: "model \"qwen3.5:latest\" not found, try pulling it first" }));
    await boot();
    const list = await send("freevibe/local");
    const last = list.at(-1);
    expect(last).toMatchObject({ type: "error", error: { kind: "all_failed", attempts: [{ provider: "local", kind: "not_found", status: 404 }] } });
    expect(events).toContainEqual({ type: "upstream", provider: "local", model: "qwen3.5:latest", status: 404 });
  });
});
