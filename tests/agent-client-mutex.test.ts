import { describe, expect, it } from "vitest";
import { SingleFlight } from "../src/agent/client/transport.js";

/** SingleFlight edge cases that the transport's own signal checks would otherwise hide. */

const live = (): AbortSignal => new AbortController().signal;
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const PENDING = "pending";
const state = async <T>(promise: Promise<T>): Promise<T | typeof PENDING> => {
  await settle();
  return Promise.race([promise, Promise.resolve(PENDING as typeof PENDING)]);
};

describe("SingleFlight", () => {
  it("a stale second release does nothing: the next waiter stays queued until the current holder releases", async () => {
    const flight = new SingleFlight();
    const releaseA = await flight.acquire(live());
    const b = flight.acquire(live());
    const c = flight.acquire(live());
    releaseA?.();
    const releaseB = await b;
    expect(typeof releaseB).toBe("function");
    releaseA?.();
    expect(await state(c)).toBe(PENDING);
    releaseB?.();
    expect(typeof (await state(c))).toBe("function");
  });

  it("an already-aborted signal never takes a free lock", async () => {
    const flight = new SingleFlight();
    expect(await flight.acquire(AbortSignal.abort())).toBeUndefined();
    expect(typeof (await state(flight.acquire(live())))).toBe("function");
  });

  it("an already-aborted signal does not queue behind a held lock", async () => {
    const flight = new SingleFlight();
    const holder = await flight.acquire(live());
    expect(await state(flight.acquire(AbortSignal.abort()))).toBeUndefined();
    holder?.();
    expect(typeof (await state(flight.acquire(live())))).toBe("function");
  });
});
