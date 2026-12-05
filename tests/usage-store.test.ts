import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startGateway } from "../src/gateway/server.js";
import { UsageStore, localDay, setUsageSource } from "../src/gateway/usage.js";
import { EventLog, eventFileName, serializeEvent } from "../src/usage/event-log.js";
import { chatJson, replyJson, startMockUpstream, testCatalog, testConfig, keysFor } from "./helpers/fixtures.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let dir: string;
let usagePath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-usage-store-"));
  usagePath = join(dir, "usage.json");
  setUsageSource("daemon");
});

afterEach(async () => {
  setUsageSource("daemon");
  await rm(dir, { recursive: true, force: true });
});

function clockAt(start: number): { now: () => number; set: (value: number) => void } {
  let value = start;
  return { now: () => value, set: (next) => (value = next) };
}

describe("UsageStore", () => {
  it("without a path is memory-only and writes nothing", async () => {
    const store = new UsageStore(undefined);
    await store.load();
    store.record("alpha", "a", "ok", { prompt: 7, completion: 3 });
    await store.flush();
    expect(store.today()).toEqual([
      { day: localDay(Date.now()), provider: "alpha", model: "a", requests: 1, ok: 1, rateLimited: 0, failed: 0, promptTokens: 7, completionTokens: 3 },
    ]);
    expect(await readdir(dir)).toEqual([]);
  });

  it("keeps today()'s row shape and counts every outcome", () => {
    const store = new UsageStore(undefined);
    store.record("alpha", "a", "ok");
    store.record("alpha", "a", "rate_limited");
    store.record("alpha", "a", "failed");
    store.recordTokens("alpha", "a", { served: "a-v2", prompt: 4, completion: 6 });
    expect(store.today()).toEqual([
      { day: expect.any(String), provider: "alpha", model: "a", requests: 3, ok: 1, rateLimited: 1, failed: 1, promptTokens: 4, completionTokens: 6 },
    ]);
  });

  it("writes req events to <dir>/usage/<UTC day>.jsonl with the process source, and never touches usage.json", async () => {
    await writeFile(usagePath, JSON.stringify({ rows: [{ day: localDay(Date.now()), provider: "old", model: "x", requests: 9, ok: 9, rateLimited: 0, failed: 0, promptTokens: 0, completionTokens: 0 }] }));
    const before = await readFile(usagePath, "utf8");
    setUsageSource("app");
    const store = new UsageStore(usagePath);
    await store.load();
    store.record("alpha", "a", "ok");
    await store.flush();
    expect(store.today().map((row) => row.provider)).toEqual(["alpha"]);
    expect(await readFile(usagePath, "utf8")).toBe(before);
    const text = await readFile(join(dir, "usage", eventFileName(Date.now())), "utf8");
    expect(JSON.parse(text.trim())).toMatchObject({ v: 1, k: "req", src: "app", p: "alpha", m: "a", o: "ok" });
  });

  it("does not count its own lines twice after a refresh", async () => {
    const store = new UsageStore(usagePath);
    await store.load();
    store.record("alpha", "a", "ok");
    await store.flush();
    await store.refresh();
    await store.refresh();
    expect(store.today()[0]?.requests).toBe(1);
  });

  it("sees another process's events after refresh() and on load()", async () => {
    const app = new UsageStore(usagePath);
    const daemon = new UsageStore(usagePath);
    await app.load();
    await daemon.load();
    daemon.record("beta", "b", "rate_limited");
    await daemon.flush();
    expect(app.today()).toEqual([]);
    await app.refresh();
    expect(app.today()).toEqual([expect.objectContaining({ provider: "beta", requests: 1, rateLimited: 1 })]);
    const fresh = new UsageStore(usagePath);
    await fresh.load();
    expect(fresh.today()).toEqual([expect.objectContaining({ provider: "beta", requests: 1 })]);
  });

  it("records tokens, benches and live readings as events for the meters", async () => {
    const clock = clockAt(Date.UTC(2026, 11, 4, 12));
    const store = new UsageStore(usagePath, clock.now);
    await store.load();
    store.recordTokens("kilo", "kilo-auto/free", { served: "x/y", prompt: 1, completion: 2 });
    store.recordBench("cloudflare", undefined, { until: clock.now() + HOUR, reason: "rate_limited", exhausted: true, resetsAt: clock.now() + HOUR });
    store.recordLive("groq", "m", "groq-ratelimit", { unit: "requests", window: "day", limit: 1000, remaining: 990 });
    await store.flush();
    expect(store.events(0).map((event) => event.k)).toEqual(["tok", "bench", "live"]);
    const reader = new UsageStore(usagePath, clock.now);
    await reader.load();
    expect(reader.events(0).map((event) => event.k)).toEqual(["tok", "bench", "live"]);
  });

  it("keeps raw events for 48 h and daily aggregates for 35 days", async () => {
    const now = Date.UTC(2026, 11, 4, 12);
    const log = new EventLog(join(dir, "usage"));
    for (const age of [1 * HOUR, 47 * HOUR, 49 * HOUR, 10 * DAY, 34 * DAY, 36 * DAY]) {
      log.append({ v: 1, k: "req", t: now - age, src: "daemon", p: "cohere", m: "c", o: "ok" });
    }
    await log.flush();
    const store = new UsageStore(usagePath, () => now);
    await store.load();
    expect(store.events(0)).toHaveLength(2);
    expect(store.daily().reduce((sum, row) => sum + row.requests, 0)).toBe(5);
  });

  it("today() is the local day even when it spans two UTC day files", async () => {
    const now = Date.now();
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const log = new EventLog(join(dir, "usage"));
    log.append({ v: 1, k: "req", t: midnight.getTime() + 1, src: "daemon", p: "alpha", m: "a", o: "ok" });
    log.append({ v: 1, k: "req", t: midnight.getTime() - 1, src: "daemon", p: "alpha", m: "a", o: "ok" });
    log.append({ v: 1, k: "req", t: now, src: "daemon", p: "alpha", m: "a", o: "ok" });
    await log.flush();
    const store = new UsageStore(usagePath, () => now);
    await store.load();
    expect(store.today()[0]?.requests).toBe(2);
  });

  it("still logs an attempt whose token numbers are unusable, and memory matches the log", async () => {
    const store = new UsageStore(usagePath);
    await store.load();
    store.record("alpha", "a", "ok", { prompt: 1.5, completion: -1 });
    await store.flush();
    const text = await readFile(join(dir, "usage", eventFileName(Date.now())), "utf8");
    const line = JSON.parse(text.trim()) as Record<string, unknown>;
    expect(line).toMatchObject({ k: "req", p: "alpha", o: "ok" });
    expect(line).not.toHaveProperty("pt");
    expect(line).not.toHaveProperty("ct");
    const reader = new UsageStore(usagePath);
    await reader.load();
    expect(reader.today()).toEqual(store.today());
  });

  it("runs the 10 s refresh timer only between load() and flush(), never without a path", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const memory = new UsageStore(undefined);
      await memory.load();
      memory.record("alpha", "a", "ok");
      expect(vi.getTimerCount()).toBe(0);
      const store = new UsageStore(usagePath);
      store.record("alpha", "a", "ok");
      expect(vi.getTimerCount()).toBe(0);
      await store.load();
      expect(vi.getTimerCount()).toBe(1);
      await store.flush();
      expect(vi.getTimerCount()).toBe(0);
      store.record("alpha", "a", "ok");
      expect(vi.getTimerCount()).toBe(0);
      await store.load();
      expect(vi.getTimerCount()).toBe(1);
      await store.flush();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a record that arrives after flush() (a closing gateway) is still counted and logged, with no timer", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const store = new UsageStore(usagePath);
      await store.load();
      await store.flush();
      store.record("alpha", "a", "ok");
      await store.flush();
      expect(vi.getTimerCount()).toBe(0);
      expect(store.today()[0]).toMatchObject({ requests: 1 });
      const reader = new UsageStore(usagePath);
      await reader.load();
      expect(reader.today()[0]).toMatchObject({ requests: 1 });
      await reader.flush();
    } finally {
      vi.useRealTimers();
    }
  });

  it("memory and the log agree for text that JSON escaping expands", async () => {
    const store = new UsageStore(usagePath);
    store.recordTokens("kilo", "kilo-auto/free", { served: "\x1b".repeat(200), prompt: 5, completion: 5 });
    await store.flush();
    const reader = new UsageStore(usagePath);
    await reader.load();
    await reader.flush();
    expect(store.today()).toHaveLength(1);
    expect(reader.today()).toEqual(store.today());
  });

  it("deletes day files older than 35 days on load(), and again from refresh() once the UTC day changes", async () => {
    const start = Date.UTC(2026, 11, 4, 23, 0);
    const clock = clockAt(start);
    const usageDir = join(dir, "usage");
    const day = (offset: number): string => eventFileName(start + offset * DAY);
    const writer = new EventLog(usageDir);
    for (const offset of [-36, -35]) writer.append({ v: 1, k: "req", t: start + offset * DAY, src: "daemon", p: "alpha", m: "a", o: "ok" });
    await writer.flush();
    const store = new UsageStore(usagePath, clock.now);
    await store.load();
    expect(await readdir(usageDir)).toEqual([day(-35)]);
    await store.refresh();
    expect(await readdir(usageDir)).toEqual([day(-35)]);
    clock.set(start + 2 * HOUR);
    await store.refresh();
    expect(await readdir(usageDir)).toEqual([]);
    await store.flush();
  });

  it("skips corrupt lines in the log", async () => {
    const now = Date.now();
    const log = new EventLog(join(dir, "usage"));
    log.append({ v: 1, k: "req", t: now, src: "daemon", p: "alpha", m: "a", o: "ok" });
    await log.flush();
    await writeFile(join(dir, "usage", eventFileName(now)), `{"broken\n${serializeEvent({ v: 1, k: "req", t: now, src: "daemon", p: "alpha", m: "a", o: "failed" }) ?? ""}`, { flag: "a" });
    const store = new UsageStore(usagePath, () => now);
    await store.load();
    expect(store.today()[0]).toMatchObject({ requests: 2, failed: 1 });
  });
});

describe("through the gateway", () => {
  it("startGateway with a usage path writes the router's attempts to the event log", async () => {
    const alpha = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("hi")));
    const beta = await startMockUpstream((_req, res) => replyJson(res, 200, chatJson("hi")));
    const gateway = await startGateway({
      catalog: testCatalog({ alpha: alpha.url, beta: beta.url }),
      config: testConfig({ port: 0 }),
      keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY"),
      version: "test",
      usagePath,
      log: () => undefined,
    });
    try {
      const response = await fetch(`${gateway.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: "Bearer fv-local-test-token-0123456789", "content-type": "application/json" },
        body: JSON.stringify({ model: "freevibe/coder", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(response.status).toBe(200);
    } finally {
      await gateway.close();
      await alpha.close();
      await beta.close();
    }
    const text = await readFile(join(dir, "usage", eventFileName(Date.now())), "utf8");
    expect(JSON.parse(text.trim())).toMatchObject({ k: "req", src: "daemon", p: "alpha", o: "ok", pt: 7, ct: 3 });
  });
});
