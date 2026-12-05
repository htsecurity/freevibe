import { afterEach, describe, expect, it, vi } from "vitest";
import { LoopbackTransport, type FetchLike } from "../src/agent/client/loopback.js";
import { CLOUD_STALL_MS, LOCAL_STALL_MS } from "../src/agent/client/transport.js";
import type { ChatEvent, ChatRequest } from "../src/agent/types.js";

/**
 * A non-2xx answer whose body never ends must not hold send() and the single-flight lock: the
 * error body gets the same idle limit as an answer, and the error is mapped from the status and
 * whatever part of the body arrived.
 */

const encoder = new TextEncoder();
const REQUEST: ChatRequest = { model: "freevibe/agent", messages: [{ role: "user", content: "hola" }], stream: true };
const STOP = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;

interface Hanging {
  readonly status: number;
  readonly firstBytes: string;
  readonly provider?: string;
}

interface Harness {
  readonly transport: LoopbackTransport;
  readonly fetches: number;
  readonly cancelled: number;
}

/** The first fetch answers `hanging` with a body that sends `firstBytes` and then nothing; later fetches finish at once. */
function harness(hanging: Hanging): Harness {
  let fetches = 0;
  let cancelled = 0;
  const fetchImpl: FetchLike = () => {
    fetches += 1;
    if (fetches > 1) return Promise.resolve(new Response(STOP, { status: 200, headers: { "content-type": "text/event-stream" } }));
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(encoder.encode(hanging.firstBytes)),
      cancel: () => {
        cancelled += 1;
      },
    });
    const headers = { "content-type": "application/json", ...(hanging.provider ? { "x-freevibe-provider": hanging.provider } : {}) };
    return Promise.resolve(new Response(body, { status: hanging.status, headers }));
  };
  const transport = new LoopbackTransport({ baseUrl: "http://127.0.0.1:1/v1", token: "t", fetchImpl, isLocalProvider: (id) => id === "ollama" });
  return {
    transport,
    get fetches() {
      return fetches;
    },
    get cancelled() {
      return cancelled;
    },
  };
}

async function drain(events: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

const STILL_WAITING = "still waiting";
const peek = <T>(promise: Promise<T>): Promise<T | typeof STILL_WAITING> => Promise.race([promise, Promise.resolve(STILL_WAITING as typeof STILL_WAITING)]);

afterEach(() => {
  vi.useRealTimers();
});

describe("an error body that never ends", () => {
  it("is cut at the cloud idle limit, mapped by its status, and frees the lock, the body and the timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const setup = harness({ status: 503, firstBytes: '{"error":{"code":"no_pro' });
    const first = drain(setup.transport.send(REQUEST, new AbortController().signal));
    await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS - 1);
    expect(await peek(first)).toBe(STILL_WAITING);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toEqual([{ type: "error", error: { kind: "no_providers" } }]);
    expect(setup.cancelled).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    const second = await drain(setup.transport.send(REQUEST, new AbortController().signal));
    expect(setup.fetches).toBe(2);
    expect(second.at(-1)).toMatchObject({ type: "finish" });
  });

  it("keeps the part of the body that arrived as the message of any other status", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const setup = harness({ status: 400, firstBytes: "context length exceeded, and then" });
    const first = drain(setup.transport.send(REQUEST, new AbortController().signal));
    await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS);
    expect(await first).toEqual([{ type: "error", error: { kind: "http", status: 400, message: "context length exceeded, and then" } }]);
  });

  it("gets one budget for the whole body, so a body that drips a byte at a time is cut too", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let drip: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({ start: (controller) => void (drip = controller) });
    const transport = new LoopbackTransport({
      baseUrl: "http://127.0.0.1:1/v1",
      token: "t",
      isLocalProvider: () => false,
      fetchImpl: () => Promise.resolve(new Response(body, { status: 503 })),
    });
    const first = drain(transport.send(REQUEST, new AbortController().signal));
    const steps = 4;
    for (let step = 0; step < steps; step += 1) {
      drip?.enqueue(encoder.encode("x"));
      await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS / steps);
    }
    expect(await peek(first)).toEqual([{ type: "error", error: { kind: "no_providers" } }]);
  });

  it("gets the local limit when the error came from a local provider", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const setup = harness({ status: 500, firstBytes: "{", provider: "ollama" });
    const first = drain(setup.transport.send(REQUEST, new AbortController().signal));
    await vi.advanceTimersByTimeAsync(LOCAL_STALL_MS - 1);
    expect(await peek(first)).toBe(STILL_WAITING);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toEqual([{ type: "error", error: { kind: "http", status: 500, message: "{" } }]);
  });

  it("an abort while it hangs is still aborted", async () => {
    const setup = harness({ status: 503, firstBytes: "{" });
    const stop = new AbortController();
    const first = drain(setup.transport.send(REQUEST, stop.signal));
    await new Promise((resolve) => setImmediate(resolve));
    stop.abort();
    expect(await first).toEqual([{ type: "error", error: { kind: "aborted" } }]);
  });
});
