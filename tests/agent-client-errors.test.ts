import { describe, expect, it } from "vitest";
import { LoopbackTransport } from "../src/agent/client/loopback.js";
import { CLOUD_STALL_MS, errorFromResponse } from "../src/agent/client/transport.js";
import type { ChatEvent } from "../src/agent/types.js";

const signal = (): AbortSignal => new AbortController().signal;

function json(status: number, payload: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json", ...headers } });
}

describe("gateway error mapping", () => {
  it("429 all_providers_rate_limited carries retry-after and sanitized attempts", async () => {
    const response = json(
      429,
      {
        error: {
          message: "Every free provider is at its limit",
          code: "all_providers_rate_limited",
          attempts: [
            { provider: "kilo", model: "kilo-auto/free", outcome: "rate_limited", status: 429, message: "slow down sk-secret" },
            { provider: "groq", model: "openai/gpt-oss-120b", outcome: "cooldown", message: "resting", retryInMs: 5000 },
            { provider: "x\u001b[2J", model: "m", outcome: "something-new" },
            { nonsense: true },
          ],
        },
      },
      { "retry-after": "42" },
    );
    expect(await errorFromResponse(response, signal(), CLOUD_STALL_MS)).toEqual({
      kind: "rate_limited",
      retryAfterMs: 42_000,
      attempts: [
        // The message is kept as one line: the gateway redacts known keys before it answers, and each
        // caller that shows it redacts again with its own secrets (the judge's cleanText).
        { provider: "kilo", model: "kilo-auto/free", kind: "rate_limited", status: 429, message: "slow down sk-secret" },
        { provider: "groq", model: "openai/gpt-oss-120b", kind: "cooldown", message: "resting" },
        { provider: "x [2J", model: "m", kind: "upstream" },
      ],
    });
  });

  it("a cooldown attempt keeps the failure that benched it; an unknown reason or one on another kind is dropped", async () => {
    const response = json(429, { error: { code: "all_providers_rate_limited", attempts: [
      { provider: "alpha", model: "a", outcome: "cooldown", message: "resting", reason: "not_found" },
      { provider: "beta", model: "b", outcome: "cooldown", message: "resting", reason: "made-up" },
      { provider: "gamma", model: "g", outcome: "rate_limited", status: 429, reason: "auth" },
    ] } });
    expect(await errorFromResponse(response, signal(), CLOUD_STALL_MS)).toEqual({ kind: "rate_limited", attempts: [
      { provider: "alpha", model: "a", kind: "cooldown", message: "resting", reason: "not_found" },
      { provider: "beta", model: "b", kind: "cooldown", message: "resting" },
      { provider: "gamma", model: "g", kind: "rate_limited", status: 429 },
    ] });
  });

  it("a 429 without a usable retry-after has no retryAfterMs", async () => {
    const error = await errorFromResponse(json(429, { error: { code: "all_providers_rate_limited", attempts: [] } }, { "retry-after": "soon" }), signal(), CLOUD_STALL_MS);
    expect(error).toEqual({ kind: "rate_limited", attempts: [] });
  });

  it("502 all_providers_failed lists the attempts", async () => {
    const response = json(502, { error: { code: "all_providers_failed", attempts: [{ provider: "a", model: "b", outcome: "auth", status: 401 }] } });
    expect(await errorFromResponse(response, signal(), CLOUD_STALL_MS)).toEqual({ kind: "all_failed", attempts: [{ provider: "a", model: "b", kind: "auth", status: 401 }] });
  });

  it("502 all_providers_failed keeps each attempt's own message, on one line", async () => {
    const response = json(502, { error: { code: "all_providers_failed", attempts: [{ provider: "kilo", model: "m", outcome: "network", message: "fetch failed\n(UND_ERR_SOCKET)" }] } });
    const error = await errorFromResponse(response, signal(), CLOUD_STALL_MS);
    expect(error).toEqual({ kind: "all_failed", attempts: [{ provider: "kilo", model: "m", kind: "network", message: "fetch failed (UND_ERR_SOCKET)" }] });
  });

  it("an attempt message that is a provider's JSON error body keeps only its message, control characters dropped", async () => {
    const said = JSON.stringify({ error: { message: "Invalid key \u001b]52;c;cHduZWQ=\u0007\u001b[2J", code: 401 } });
    const response = json(502, { error: { code: "all_providers_failed", attempts: [{ provider: "a", model: "b", outcome: "auth", status: 401, message: said }] } });
    const error = await errorFromResponse(response, signal(), CLOUD_STALL_MS);
    expect(error).toEqual({ kind: "all_failed", attempts: [{ provider: "a", model: "b", kind: "auth", status: 401, message: "Invalid key ]52;c;cHduZWQ= [2J" }] });
    // eslint-disable-next-line no-control-regex
    expect(JSON.stringify(error)).not.toMatch(/\u001b|\\u001b|\u0007|\\u0007/);
    // Ollama's error shape wraps the provider's body in a string: it is unwrapped too.
    const wrapped = json(502, { error: { code: "all_providers_failed", attempts: [{ provider: "local", model: "q", outcome: "auth", status: 401, message: JSON.stringify({ error: said }) }] } });
    expect(await errorFromResponse(wrapped, signal(), CLOUD_STALL_MS)).toEqual({ kind: "all_failed", attempts: [{ provider: "local", model: "q", kind: "auth", status: 401, message: "Invalid key ]52;c;cHduZWQ= [2J" }] });
  });

  it("503 no_providers", async () => {
    expect(await errorFromResponse(json(503, { error: { code: "no_providers", message: "x" } }), signal(), CLOUD_STALL_MS)).toEqual({ kind: "no_providers" });
  });

  it("the code decides before the status", async () => {
    expect(await errorFromResponse(json(500, { error: { code: "no_providers" } }), signal(), CLOUD_STALL_MS)).toEqual({ kind: "no_providers" });
  });

  it("any other status is http with one line of at most 300 characters", async () => {
    const long = `context too long ${"x".repeat(1000)}`;
    const error = await errorFromResponse(json(400, { error: { message: `line one\nline two ${long}` } }), signal(), CLOUD_STALL_MS);
    expect(error).toMatchObject({ kind: "http", status: 400 });
    if (error.kind !== "http") return;
    expect(error.message.startsWith("line one line two context too long")).toBe(true);
    expect(error.message.length).toBeLessThanOrEqual(300);
  });

  it("a passed-through body that is not JSON is used as text", async () => {
    const response = new Response("Bad Request: tools not supported", { status: 400, headers: { "content-type": "text/plain" } });
    expect(await errorFromResponse(response, signal(), CLOUD_STALL_MS)).toEqual({ kind: "http", status: 400, message: "Bad Request: tools not supported" });
  });

  it("an empty body falls back to the status text", async () => {
    expect(await errorFromResponse(new Response(null, { status: 401, statusText: "Unauthorized" }), signal(), CLOUD_STALL_MS)).toEqual({ kind: "http", status: 401, message: "Unauthorized" });
  });

  it("reads at most 64 KiB of an error body", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(16 * 1024).fill(0x61));
      },
    });
    const error = await errorFromResponse(new Response(body, { status: 500 }), signal(), CLOUD_STALL_MS);
    expect(error).toMatchObject({ kind: "http", status: 500 });
    expect(pulled).toBeLessThanOrEqual(6);
  });
});

describe("errors through send()", () => {
  it("yields exactly one error event and no served event", async () => {
    const transport = new LoopbackTransport({
      baseUrl: "http://127.0.0.1:1/v1",
      token: "t",
      isLocalProvider: () => false,
      fetchImpl: () => Promise.resolve(json(503, { error: { code: "no_providers" } }, { "x-freevibe-provider": "kilo" })),
    });
    const events: ChatEvent[] = [];
    for await (const event of transport.send({ model: "m", messages: [], stream: true }, signal())) events.push(event);
    expect(events).toEqual([{ type: "error", error: { kind: "no_providers" } }]);
  });
});

describe("an error answer leaves nothing held", () => {
  it("a consumer that stops at the 503 error, without another next(), lets the next send reach the gateway", async () => {
    let fetches = 0;
    const transport = new LoopbackTransport({
      baseUrl: "http://127.0.0.1:1/v1",
      token: "t",
      isLocalProvider: () => false,
      fetchImpl: () => {
        fetches += 1;
        return Promise.resolve(json(503, { error: { code: "no_providers" } }));
      },
    });
    const first = transport.send({ model: "m", messages: [], stream: true }, signal())[Symbol.asyncIterator]();
    expect((await first.next()).value).toEqual({ type: "error", error: { kind: "no_providers" } });
    const second = transport.send({ model: "m", messages: [], stream: true }, signal())[Symbol.asyncIterator]();
    expect((await second.next()).value).toEqual({ type: "error", error: { kind: "no_providers" } });
    expect(fetches).toBe(2);
  });
});

