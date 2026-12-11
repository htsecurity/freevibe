import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LoopbackTransport } from "../src/agent/client/loopback.js";
import { startGateway, type RunningGateway } from "../src/gateway/server.js";
import type { ChatEvent, ChatRequest } from "../src/agent/types.js";
import { keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./helpers/fixtures.js";

/**
 * The transport against the real embedded gateway code (startGateway on port 0) and mock upstreams:
 * the routing headers, error bodies and stream relay all come from the real router.
 */

const TOKEN = "fv-local-test-token-0123456789";
const KILO = readFileSync(new URL("./fixtures/kilo-stream.sse", import.meta.url));
const REQUEST: ChatRequest = { model: "freevibe/coder", messages: [{ role: "user", content: "lee package.json" }], stream: true };

let alpha: MockUpstream;
let beta: MockUpstream;
let gateway: RunningGateway;

async function boot(keys = keysFor("ALPHA_API_KEY", "BETA_API_KEY")): Promise<void> {
  gateway = await startGateway({
    catalog: testCatalog({ alpha: alpha.url, beta: beta.url }),
    config: testConfig({ port: 0 }),
    keys,
    version: "test",
    log: () => undefined,
    headersTimeoutMs: 2000,
    firstDataTimeoutMs: 2000,
  });
}

function transport(stallMs?: number): LoopbackTransport {
  return new LoopbackTransport({
    baseUrl: gateway.baseUrl,
    token: TOKEN,
    isLocalProvider: () => false,
    ...(stallMs ? { stallMs: { cloud: stallMs, local: stallMs } } : {}),
  });
}

async function collect(client: LoopbackTransport, signal = new AbortController().signal): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for await (const event of client.send(REQUEST, signal)) events.push(event);
  return events;
}

async function writeSlowly(res: ServerResponse, bytes: Buffer, size: number): Promise<void> {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (let at = 0; at < bytes.length; at += size) {
    res.write(bytes.subarray(at, at + size));
    await new Promise((resolve) => setImmediate(resolve));
  }
  res.end();
}

const limited = (res: ServerResponse): void => replyJson(res, 429, { error: { message: "slow down" } }, { "retry-after": "30" });

/** An upstream that sends one frame, then holds the stream open until the client goes away. */
function hangAfterFirstFrame(closed: { resolve?: () => void }): (req: unknown, res: ServerResponse) => void {
  return (_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Empiezo" } }] })}\n\n`);
    res.on("close", () => closed.resolve?.());
  };
}

function waitFor(closed: { resolve?: () => void }): Promise<void> {
  return new Promise((resolve) => (closed.resolve = resolve));
}

beforeEach(async () => {
  alpha = await startMockUpstream((_req, res) => void writeSlowly(res, KILO, 41));
  beta = await startMockUpstream((_req, res) => limited(res));
});

afterEach(async () => {
  await gateway?.close();
  await alpha.close();
  await beta.close();
});

describe("LoopbackTransport against the real embedded gateway", () => {
  it("streams the Kilo capture relayed in small writes, with served from the routing headers", async () => {
    await boot();
    const events = await collect(transport());
    expect(events[0]).toEqual({ type: "served", provider: "alpha", model: "alpha-coder", attempt: 1 });
    expect(events.at(-1)).toMatchObject({
      type: "finish",
      reason: "tool_calls",
      toolCalls: [{ id: "call-987bbe9d-9967-4c44-939a-9c48a47e2af2", name: "read_file", args: '{"path": "package.json"}' }],
      usage: { prompt: 79, completion: 36 },
    });
    const sent = alpha.requests[0]?.body;
    expect(sent).toMatchObject({ stream: true, messages: [{ role: "user", content: "lee package.json" }] });
  });

  it("reports the attempt number when the router fell over to the second provider", async () => {
    alpha.setHandler((_req, res) => limited(res));
    beta.setHandler((_req, res) => void writeSlowly(res, KILO, 512));
    await boot();
    expect((await collect(transport()))[0]).toEqual({ type: "served", provider: "beta", model: "beta-coder", attempt: 2 });
  });

  it("maps the router's 429 all_providers_rate_limited", async () => {
    alpha.setHandler((_req, res) => limited(res));
    await boot();
    const events = await collect(transport());
    expect(events).toHaveLength(1);
    const error = events[0];
    expect(error).toMatchObject({ type: "error", error: { kind: "rate_limited", retryAfterMs: 30_000 } });
    if (error?.type !== "error" || error.error.kind !== "rate_limited") return;
    expect(error.error.attempts.map((item) => [item.provider, item.kind, item.status])).toEqual([
      ["alpha", "rate_limited", 429],
      ["beta", "rate_limited", 429],
    ]);
  });

  it("maps the router's 502 all_providers_failed", async () => {
    alpha.setHandler((_req, res) => replyJson(res, 500, { error: { message: "boom" } }));
    beta.setHandler((_req, res) => replyJson(res, 401, { error: { message: "bad key" } }));
    await boot();
    expect(await collect(transport())).toEqual([
      {
        type: "error",
        error: {
          kind: "all_failed",
          attempts: [
            { provider: "alpha", model: "alpha-coder", kind: "upstream", status: 500, message: "boom" },
            { provider: "beta", model: "beta-coder", kind: "auth", status: 401, message: "bad key" },
          ],
        },
      },
    ]);
  });

  it("maps the router's 503 no_providers", async () => {
    await boot({});
    expect(await collect(transport())).toEqual([{ type: "error", error: { kind: "no_providers" } }]);
  });

  it("maps a passed-through 400 to http with the provider's message", async () => {
    const tooLong = (res: ServerResponse): void => replyJson(res, 400, { error: { message: "This model's maximum context length is 8192 tokens" } });
    alpha.setHandler((_req, res) => tooLong(res));
    beta.setHandler((_req, res) => tooLong(res));
    await boot();
    const events = await collect(transport());
    expect(events).toEqual([{ type: "error", error: { kind: "http", status: 400, message: expect.stringContaining("maximum context length") } }]);
  });

  it("stream:false goes through the router's JSON path", async () => {
    alpha.setHandler((_req, res) =>
      replyJson(res, 200, { choices: [{ index: 0, message: { role: "assistant", content: "Hola" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1 } }),
    );
    await boot();
    const events: ChatEvent[] = [];
    for await (const event of transport().send({ ...REQUEST, stream: false }, new AbortController().signal)) events.push(event);
    expect(events).toEqual([
      { type: "served", provider: "alpha", model: "alpha-coder", attempt: 1 },
      { type: "text", text: "Hola" },
      { type: "finish", reason: "stop", text: "Hola", toolCalls: [], usage: { prompt: 3, completion: 1 } },
    ]);
  });

  it("a wrong token is an http 401, not a crash", async () => {
    await boot();
    const client = new LoopbackTransport({ baseUrl: gateway.baseUrl, token: "wrong", isLocalProvider: () => false });
    expect(await collect(client)).toMatchObject([{ type: "error", error: { kind: "http", status: 401 } }]);
  });

  it("an upstream that drops the stream mid-answer reaches the loop as stream_broken", async () => {
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "medio" } }] })}\n\n`);
      setImmediate(() => res.destroy());
    });
    await boot();
    expect((await collect(transport())).at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "medio" } });
  });
});

describe("real sockets: abort and stall close the connection", () => {
  it("abort mid-stream closes the upstream connection, and the next send goes through", async () => {
    const closed: { resolve?: () => void } = {};
    const upstreamClosed = waitFor(closed);
    alpha.setHandler(hangAfterFirstFrame(closed));
    await boot();
    const client = transport();
    const stop = new AbortController();
    const events: ChatEvent[] = [];
    for await (const event of client.send(REQUEST, stop.signal)) {
      events.push(event);
      if (event.type === "text") stop.abort();
    }
    expect(events.at(-1)).toEqual({ type: "error", error: { kind: "aborted" } });
    await upstreamClosed;
    alpha.setHandler((_req, res) => void writeSlowly(res, KILO, 4096));
    expect((await collect(client)).at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
  });

  it("abort before the headers closes the upstream connection, and the next send goes through", async () => {
    const closed: { resolve?: () => void } = {};
    const upstreamClosed = waitFor(closed);
    alpha.setHandler((_req, res) => void res.on("close", () => closed.resolve?.()));
    await boot();
    const client = transport();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    expect(await collect(client, stop.signal)).toEqual([{ type: "error", error: { kind: "aborted" } }]);
    await upstreamClosed;
    alpha.setHandler((_req, res) => void writeSlowly(res, KILO, 4096));
    expect((await collect(client)).at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
  });

  it("a stalled stream ends with stall, closes the upstream connection, and the next send goes through", async () => {
    const closed: { resolve?: () => void } = {};
    const upstreamClosed = waitFor(closed);
    alpha.setHandler(hangAfterFirstFrame(closed));
    await boot();
    const client = transport(150);
    const events = await collect(client);
    expect(events.map((event) => event.type)).toEqual(["served", "text", "error"]);
    expect(events.at(-1)).toEqual({ type: "error", error: { kind: "stall" } });
    await upstreamClosed;
    alpha.setHandler((_req, res) => void writeSlowly(res, KILO, 4096));
    expect((await collect(client)).at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
  });
});

describe("real sockets: the terminal event leaves nothing held", () => {
  it("a consumer that stops at finish, without another next(), frees the connection and the lock", async () => {
    const closed: { resolve?: () => void } = {};
    const upstreamClosed = waitFor(closed);
    alpha.setHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "listo" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      // The upstream never ends the response: only the client going away closes it.
      res.on("close", () => closed.resolve?.());
    });
    await boot();
    const client = transport();
    const iterator = client.send(REQUEST, new AbortController().signal)[Symbol.asyncIterator]();
    let last: ChatEvent | undefined;
    while (last?.type !== "finish" && last?.type !== "error") last = (await iterator.next()).value as ChatEvent;
    expect(last).toMatchObject({ type: "finish", reason: "stop", text: "listo" });
    await upstreamClosed;
    alpha.setHandler((_req, res) => void writeSlowly(res, KILO, 4096));
    expect((await collect(client)).at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
  });

  it("OpenRouter's in-band error after a complete-looking tool call, relayed by the router, never finishes", async () => {
    const frames = [
      { choices: [{ index: 0, delta: { content: "Empiezo" } }] },
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "write_file", arguments: '{"path":"a.txt","content":"x"}' } }] } }] },
      { error: { code: "server_error", message: "Provider disconnected unexpectedly" }, choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }] },
    ];
    alpha.setHandler((_req, res) => void writeSlowly(res, Buffer.from(`${frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")}data: [DONE]\n\n`), 4096));
    await boot();
    const events = await collect(transport());
    expect(events.some((event) => event.type === "finish")).toBe(false);
    expect(events.at(-1)).toEqual({ type: "error", error: { kind: "stream_broken", partialText: "Empiezo" } });
  });
});
