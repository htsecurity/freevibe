import { afterEach, describe, expect, it, vi } from "vitest";
import { LoopbackTransport, type FetchLike } from "../src/agent/client/loopback.js";
import { CLOUD_STALL_MS, LOCAL_STALL_MS, SingleFlight } from "../src/agent/client/transport.js";
import type { ChatEvent, ChatRequest } from "../src/agent/types.js";

const encoder = new TextEncoder();
const REQUEST: ChatRequest = { model: "freevibe/agent", messages: [{ role: "user", content: "hola" }], stream: true };

/** A response body the test writes to by hand. */
interface Pipe {
  readonly stream: ReadableStream<Uint8Array>;
  write(text: string): void;
  close(): void;
  fail(): void;
  readonly cancelled: boolean;
}

function pipe(): Pipe {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    stream,
    write: (text) => controller?.enqueue(encoder.encode(text)),
    close: () => controller?.close(),
    fail: () => controller?.error(new Error("socket hang up")),
    get cancelled() {
      return cancelled;
    },
  };
}

const textFrame = (text: string): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`;
const stopFrame = `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;

interface Exchange {
  readonly body: Pipe;
  readonly signal: AbortSignal | undefined;
}

/** Each fetch gets a fresh hand-driven body; `provider` picks the routing header. */
function harness(provider = "kilo"): { transport: LoopbackTransport; exchanges: Exchange[] } {
  const exchanges: Exchange[] = [];
  const fetchImpl: FetchLike = (_url, init) => {
    const body = pipe();
    exchanges.push({ body, signal: init?.signal ?? undefined });
    const headers = { "content-type": "text/event-stream", "x-freevibe-provider": provider, "x-freevibe-model": "m" };
    return Promise.resolve(new Response(body.stream, { status: 200, headers }));
  };
  const transport = new LoopbackTransport({
    baseUrl: "http://127.0.0.1:1/v1",
    token: "t",
    fetchImpl,
    isLocalProvider: (id) => id === "ollama",
  });
  return { transport, exchanges };
}

function iterate(transport: LoopbackTransport, signal: AbortSignal = new AbortController().signal): AsyncIterator<ChatEvent> {
  return transport.send(REQUEST, signal)[Symbol.asyncIterator]();
}

async function drain(iterator: AsyncIterator<ChatEvent>): Promise<ChatEvent[]> {
  const events: ChatEvent[] = [];
  for (let next = await iterator.next(); !next.done; next = await iterator.next()) events.push(next.value);
  return events;
}

/** Reads up to the `finish` or `error` event and stops there, the way a consumer may (types.ts: the stream ends after it). */
async function untilTerminal(iterator: AsyncIterator<ChatEvent>): Promise<ChatEvent> {
  for (let next = await iterator.next(); !next.done; next = await iterator.next()) {
    if (next.value.type === "finish" || next.value.type === "error") return next.value;
  }
  throw new Error("the stream ended with no finish or error");
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  vi.useRealTimers();
});

describe("single-flight mutex", () => {
  it("hands the lock to one waiter at a time, in order", async () => {
    const flight = new SingleFlight();
    const order: string[] = [];
    const first = await flight.acquire(new AbortController().signal);
    const second = flight.acquire(new AbortController().signal).then((release) => (order.push("second"), release));
    const third = flight.acquire(new AbortController().signal).then((release) => (order.push("third"), release));
    await settle();
    expect(order).toEqual([]);
    first?.();
    first?.();
    (await second)?.();
    (await third)?.();
    expect(order).toEqual(["second", "third"]);
  });

  it("an aborted waiter leaves the queue without taking the lock", async () => {
    const flight = new SingleFlight();
    const holder = await flight.acquire(new AbortController().signal);
    const stop = new AbortController();
    const waiter = flight.acquire(stop.signal);
    const next = flight.acquire(new AbortController().signal);
    stop.abort();
    expect(await waiter).toBeUndefined();
    holder?.();
    expect(typeof (await next)).toBe("function");
  });

  it("sends at most one request at a time and starts the next only after the first ends", async () => {
    const { transport, exchanges } = harness();
    const first = iterate(transport);
    expect((await first.next()).value).toMatchObject({ type: "served" });
    const second = iterate(transport);
    const secondServed = second.next();
    await settle();
    expect(exchanges).toHaveLength(1);
    exchanges[0]?.body.write(textFrame("uno") + stopFrame);
    await drain(first);
    expect((await secondServed).value).toMatchObject({ type: "served" });
    expect(exchanges).toHaveLength(2);
    exchanges[1]?.body.write(stopFrame);
    expect((await drain(second)).at(-1)).toMatchObject({ type: "finish" });
  });

  it("a request aborted while queued never reaches the gateway, and the queue moves on", async () => {
    const { transport, exchanges } = harness();
    const first = iterate(transport);
    await first.next();
    const stop = new AbortController();
    const queued = iterate(transport, stop.signal);
    const queuedNext = queued.next();
    await settle();
    stop.abort();
    expect((await queuedNext).value).toEqual({ type: "error", error: { kind: "aborted" } });
    expect((await queued.next()).done).toBe(true);
    exchanges[0]?.body.write(stopFrame);
    await drain(first);
    const third = iterate(transport);
    await third.next();
    expect(exchanges).toHaveLength(2);
    exchanges[1]?.body.write(stopFrame);
    await drain(third);
  });

  it("a consumer that stops reading early releases the lock and cancels the body", async () => {
    const { transport, exchanges } = harness();
    for await (const event of transport.send(REQUEST, new AbortController().signal)) {
      if (event.type === "served") break;
    }
    expect(exchanges[0]?.body.cancelled).toBe(true);
    expect(exchanges[0]?.signal?.aborted).toBe(true);
    const next = iterate(transport);
    await next.next();
    expect(exchanges).toHaveLength(2);
  });
});

describe("cancellation", () => {
  it("an already-aborted signal yields aborted without any fetch", async () => {
    const { transport, exchanges } = harness();
    const stop = new AbortController();
    stop.abort();
    expect(await drain(iterate(transport, stop.signal))).toEqual([{ type: "error", error: { kind: "aborted" } }]);
    expect(exchanges).toHaveLength(0);
  });

  it("aborting mid-stream yields aborted once, cancels the body and leaves no timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { transport, exchanges } = harness();
    const stop = new AbortController();
    const iterator = iterate(transport, stop.signal);
    await iterator.next();
    exchanges[0]?.body.write(textFrame("algo"));
    expect((await iterator.next()).value).toEqual({ type: "text", text: "algo" });
    const pending = iterator.next();
    stop.abort();
    expect((await pending).value).toEqual({ type: "error", error: { kind: "aborted" } });
    expect((await iterator.next()).done).toBe(true);
    expect(exchanges[0]?.body.cancelled).toBe(true);
    expect(exchanges[0]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborting while waiting for headers yields aborted even if fetch ignores the signal", async () => {
    const transport = new LoopbackTransport({ baseUrl: "http://127.0.0.1:1/v1", token: "t", isLocalProvider: () => false, fetchImpl: () => new Promise<Response>(() => undefined) });
    const stop = new AbortController();
    const iterator = iterate(transport, stop.signal);
    const pending = iterator.next();
    await settle();
    stop.abort();
    expect((await pending).value).toEqual({ type: "error", error: { kind: "aborted" } });
  });

  it("a fetch that rejects is a network error with one safe line", async () => {
    const transport = new LoopbackTransport({ baseUrl: "http://127.0.0.1:1/v1", token: "t", isLocalProvider: () => false, fetchImpl: () => Promise.reject(new TypeError("fetch failed\n\u001b[31mECONNREFUSED")) });
    const events = await drain(iterate(transport));
    expect(events).toEqual([{ type: "error", error: { kind: "network", message: "fetch failed [31mECONNREFUSED" } }]);
  });
});

describe("idle watchdog", () => {
  it("aborts with stall after 90 s with no SSE event (cloud), not before, and leaves nothing running", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { transport, exchanges } = harness("kilo");
    const iterator = iterate(transport);
    await iterator.next();
    const pending = iterator.next();
    await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS - 1);
    exchanges[0]?.body.write(": keep-alive comment\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"par");
    await vi.advanceTimersByTimeAsync(0);
    expect(await Promise.race([pending, Promise.resolve("still waiting")])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).value).toEqual({ type: "error", error: { kind: "stall" } });
    expect((await iterator.next()).done).toBe(true);
    expect(exchanges[0]?.body.cancelled).toBe(true);
    expect(exchanges[0]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("each complete event resets the clock", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { transport, exchanges } = harness("kilo");
    const iterator = iterate(transport);
    await iterator.next();
    for (const word of ["a", "b", "c"]) {
      const pending = iterator.next();
      await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS - 1000);
      exchanges[0]?.body.write(textFrame(word));
      expect((await pending).value).toEqual({ type: "text", text: word });
    }
    exchanges[0]?.body.write(stopFrame);
    expect((await drain(iterator)).at(-1)).toMatchObject({ type: "finish", text: "abc" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses 300 s for a local provider", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { transport } = harness("ollama");
    const iterator = iterate(transport);
    await iterator.next();
    const pending = iterator.next();
    await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS * 2);
    expect(await Promise.race([pending, Promise.resolve("still waiting")])).toBe("still waiting");
    await vi.advanceTimersByTimeAsync(LOCAL_STALL_MS - CLOUD_STALL_MS * 2);
    expect((await pending).value).toEqual({ type: "error", error: { kind: "stall" } });
  });

  it("is not armed before the headers arrive", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let answer: ((response: Response) => void) | undefined;
    const transport = new LoopbackTransport({
      baseUrl: "http://127.0.0.1:1/v1",
      token: "t",
      isLocalProvider: () => false,
      fetchImpl: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const iterator = iterate(transport);
    const pending = iterator.next();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(vi.getTimerCount()).toBe(0);
    answer?.(new Response(`${textFrame("tarde")}${stopFrame}`, { status: 200, headers: { "content-type": "text/event-stream" } }));
    expect((await pending).value).toEqual({ type: "text", text: "tarde" });
    expect((await drain(iterator)).at(-1)).toMatchObject({ type: "finish", text: "tarde" });
  });

  it("does not count the time a slow consumer spends between events", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { transport, exchanges } = harness("kilo");
    const iterator = iterate(transport);
    await iterator.next();
    exchanges[0]?.body.write(textFrame("uno"));
    expect((await iterator.next()).value).toEqual({ type: "text", text: "uno" });
    await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS * 3);
    exchanges[0]?.body.write(stopFrame);
    expect((await drain(iterator)).at(-1)).toMatchObject({ type: "finish" });
  });
});

describe("the terminal event leaves nothing held", () => {
  interface Ending {
    readonly label: string;
    readonly end: (body: Pipe, stop: AbortController) => unknown;
    readonly type: ChatEvent["type"];
    /** A body that already closed or errored cannot be cancelled any more. */
    readonly cancels: boolean;
  }
  const stall = (): Promise<unknown> => vi.advanceTimersByTimeAsync(CLOUD_STALL_MS);
  const finishedFrame = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "x" }, finish_reason: "stop" }] })}\n\n`;
  const endings: readonly Ending[] = [
    { label: "finish", end: (body) => body.write(textFrame("uno") + stopFrame), type: "finish", cancels: true },
    { label: "a stall after the finish_reason", end: (body) => (body.write(finishedFrame), stall()), type: "finish", cancels: true },
    { label: "abort mid-stream", end: (_body, stop) => stop.abort(), type: "error", cancels: true },
    { label: "body error", end: (body) => body.fail(), type: "error", cancels: false },
    { label: "clean end with no finish", end: (body) => (body.write(textFrame("medio")), body.close()), type: "error", cancels: false },
    { label: "stall", end: () => stall(), type: "error", cancels: true },
  ];

  for (const { label, end, type, cancels } of endings) {
    it(`after ${label}: lock released, body cancelled, fetch aborted, no timer, before any further next()`, async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { transport, exchanges } = harness();
      const stop = new AbortController();
      const first = iterate(transport, stop.signal);
      expect((await first.next()).value).toMatchObject({ type: "served" });
      const terminal = untilTerminal(first);
      await settle();
      const first0 = exchanges[0];
      if (!first0) throw new Error("no exchange");
      await end(first0.body, stop);
      expect((await terminal).type).toBe(type);
      expect(first0.body.cancelled).toBe(cancels);
      expect(first0.signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      const second = iterate(transport);
      expect((await second.next()).value).toMatchObject({ type: "served" });
      expect(exchanges).toHaveLength(2);
      exchanges[1]?.body.write(stopFrame);
      expect((await drain(second)).at(-1)).toMatchObject({ type: "finish" });
    });
  }

  it("an abort right after next() never reaches the gateway", async () => {
    const { transport, exchanges } = harness();
    const stop = new AbortController();
    const iterator = iterate(transport, stop.signal);
    const pending = iterator.next();
    stop.abort();
    expect((await pending).value).toEqual({ type: "error", error: { kind: "aborted" } });
    expect((await iterator.next()).done).toBe(true);
    expect(exchanges).toHaveLength(0);
  });

  it("a stall after the finish_reason keeps the complete answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { transport, exchanges } = harness();
    const iterator = iterate(transport);
    await iterator.next();
    const terminal = untilTerminal(iterator);
    await settle();
    exchanges[0]?.body.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "done" }, finish_reason: "stop" }] })}\n\n`);
    await vi.advanceTimersByTimeAsync(CLOUD_STALL_MS);
    expect(await terminal).toMatchObject({ type: "finish", reason: "stop", text: "done" });
  });
});
