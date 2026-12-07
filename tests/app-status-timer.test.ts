import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startStatusTicker } from "../src/app/status-ticker.js";
import { shortModel } from "../src/app/views/format.js";
import { thinkingStatus, waitingStatus } from "../src/app/views/turn.js";
import { setLang } from "../src/lib/lang.js";
import { plain } from "./app-views-fixtures.js";

beforeEach(() => setLang("es"));

describe("thinking status with a live timer", () => {
  it("shows the short model name and the seconds so far", () => {
    const status = thinkingStatus(0, { elapsedMs: 12_400, model: shortModel("openrouter/qwen/qwen3-coder:free") });
    expect(plain([status])[0]).toBe("pensando… · Qwen 3 Coder · 12 s");
  });

  it("keeps the reasoning characters when there are some", () => {
    const status = thinkingStatus(1_240, { elapsedMs: 3_000, model: shortModel("openrouter/qwen/qwen3-coder:free") });
    expect(plain([status])[0]).toBe("pensando… 1.240 car. · Qwen 3 Coder · 3 s");
  });

  it("is unchanged without a timer", () => {
    expect(plain([thinkingStatus()])[0]).toBe("pensando…");
    expect(plain([thinkingStatus(10)])[0]).toBe("pensando… 10 car.");
  });

  it("the waiting status counts whole seconds", () => {
    expect(plain([waitingStatus({ provider: "kilo", name: shortModel("kilo-auto/free") }, 61_900)])[0]).toContain("esperando a kilo › Kilo Auto · 1 min");
  });
});

describe("status ticker", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("re-renders every second while spinning and stops when cleared", () => {
    let spinning = true;
    const render = vi.fn();
    const stop = startStatusTicker(render, () => spinning);
    vi.advanceTimersByTime(3_000);
    expect(render).toHaveBeenCalledTimes(3);
    spinning = false;
    vi.advanceTimersByTime(2_000);
    expect(render).toHaveBeenCalledTimes(3);
    stop();
    spinning = true;
    vi.advanceTimersByTime(5_000);
    expect(render).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer behind when the work resolves or throws", async () => {
    const run = async (work: () => Promise<void>): Promise<void> => {
      const stop = startStatusTicker(() => undefined, () => true);
      try { await work(); } finally { stop(); }
    };
    await run(async () => undefined);
    await expect(run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(vi.getTimerCount()).toBe(0);
  });
});
