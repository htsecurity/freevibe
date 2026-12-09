/**
 * S1-R2-01: the hold behind SandboxExecutor.whileQuiescent. The copy is read only while the executor's
 * command lock is held (no command can start), none is running, and the engine listed no container of
 * the sandbox; anything else refuses without running the work.
 */
import { describe, expect, it } from "vitest";
import { SingleFlight } from "../src/agent/client/transport.js";
import { holdQuiet, type QuietHoldParts } from "../src/agent/sandbox/quiet-hold.js";

const parts = (overrides: Partial<QuietHoldParts> = {}): QuietHoldParts => ({
  lock: new SingleFlight(),
  waitMs: 50,
  idle: () => true,
  noContainers: async () => true,
  ...overrides,
});

describe("holdQuiet (S1-R2-01)", () => {
  it("runs the work while holding the command lock, so no command starts until it settles", async () => {
    const lock = new SingleFlight();
    const order: string[] = [];
    const held = holdQuiet(parts({ lock }), async () => {
      order.push("work start");
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push("work end");
      return 7;
    });
    const command = lock.acquire(new AbortController().signal).then((release) => {
      order.push("command starts");
      release?.();
    });
    await Promise.all([held, command]);
    expect(await held).toEqual({ ok: true, value: 7 });
    expect(order).toEqual(["work start", "work end", "command starts"]);
  });

  it("refuses when a command keeps the lock past the wait", async () => {
    const lock = new SingleFlight();
    const release = await lock.acquire(new AbortController().signal);
    let ran = false;
    const result = await holdQuiet(parts({ lock, waitMs: 20 }), async () => { ran = true; });
    release?.();
    expect(result).toEqual({ ok: false });
    expect(ran).toBe(false);
  });

  it.each([
    ["a container of the sandbox is listed", parts({ noContainers: async () => false })],
    ["the engine does not answer", parts({ noContainers: () => Promise.reject(new Error("docker down")) })],
    ["the executor is not idle (a removal was not confirmed, or it was disposed)", parts({ idle: () => false })],
  ])("refuses without running the work when %s", async (_label, given) => {
    let ran = false;
    const result = await holdQuiet(given, async () => { ran = true; });
    expect(result).toEqual({ ok: false });
    expect(ran).toBe(false);
  });

  it("releases the lock when the work throws", async () => {
    const lock = new SingleFlight();
    await expect(holdQuiet(parts({ lock }), () => Promise.reject(new Error("read failed")))).rejects.toThrow("read failed");
    const release = await lock.acquire(AbortSignal.timeout(20));
    expect(release).toBeDefined();
    release?.();
  });
});
