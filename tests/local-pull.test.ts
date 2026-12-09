/**
 * The `ollama pull` runner behind IA local "Descargar" (web spec §8.3, S7-R2-03), alone: one pull at a time
 * (checked when it starts, not only when its card opens), a percentage over every layer that never goes
 * back, throttled `local-progress` frames, and every failure (another user's port, HTTP, a stall, close)
 * ending in the stored state. An injected fetch plays Ollama; nothing reaches the network.
 */
import { describe, expect, it } from "vitest";
import type { FetchLike } from "../src/gateway/upstream.js";
import { createLocalPulls, PULL_FRAME_GAP_MS, type LocalPulls, type PullState } from "../src/web/local-pull.js";
import { until } from "./helpers/web-hub.js";

interface Frame { readonly pct: number; readonly phase: string }

interface Scripted {
  readonly fetchImpl: FetchLike;
  readonly requests: Array<{ readonly url: string; readonly init: RequestInit }>;
  push(line: Record<string, unknown>): void;
  /** Sends raw text (not JSON). */
  raw(text: string): void;
  end(): void;
}

function scriptedPull(status = 200): Scripted {
  const requests: Array<{ readonly url: string; readonly init: RequestInit }> = [];
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  return {
    requests,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
      init.signal?.addEventListener("abort", () => controller?.error(new DOMException("aborted", "AbortError")));
      return new Response(status === 200 ? body : "{}", { status });
    },
    push: (line) => controller?.enqueue(encoder.encode(`${JSON.stringify(line)}\n`)),
    raw: (text) => controller?.enqueue(encoder.encode(text)),
    end: () => controller?.close(),
  };
}

/** Lets the runner read what was pushed. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

function runner(fetchImpl: FetchLike, extra: { readonly clock?: () => number; readonly idleTimeoutMs?: number; readonly owner?: "me" | "other" } = {}): { readonly pulls: LocalPulls; readonly frames: Frame[] } {
  const frames: Frame[] = [];
  const pulls = createLocalPulls({
    fetchImpl, owner: async () => extra.owner ?? "me",
    publish: (event) => { frames.push({ pct: event.pct, phase: event.phase }); },
    ...(extra.clock !== undefined ? { clock: extra.clock } : {}),
    ...(extra.idleTimeoutMs !== undefined ? { idleTimeoutMs: extra.idleTimeoutMs } : {}),
  });
  return { pulls, frames };
}

const ended = (pulls: LocalPulls): Promise<PullState> => until(async () => {
  const state = pulls.current();
  return state !== undefined && state.state !== "running" ? state : undefined;
});

describe("local pulls", () => {
  it("starts one pull at a time: a second start while one runs starts nothing", async () => {
    const ollama = scriptedPull();
    const { pulls } = runner(ollama.fetchImpl);
    expect(pulls.start("qwen3.5:4b")).toBe(true);
    expect(pulls.start("qwen3.5:9b")).toBe(false);
    await until(async () => (ollama.requests.length > 0 ? true : undefined));
    expect(ollama.requests).toHaveLength(1);
    ollama.push({ status: "success" });
    ollama.end();
    expect(await ended(pulls)).toEqual({ model: "qwen3.5:4b", state: "done", pct: 100, phase: "success" });
    expect(pulls.start("qwen3.5:9b")).toBe(true);
    pulls.close();
  });

  it("counts every layer, never goes back and never reads 100 before success", async () => {
    const ollama = scriptedPull();
    let now = 0;
    const { pulls, frames } = runner(ollama.fetchImpl, { clock: () => now });
    pulls.start("qwen3.5:4b");
    await until(async () => (ollama.requests.length > 0 ? true : undefined));
    const step = async (line: Record<string, unknown>): Promise<void> => {
      now += PULL_FRAME_GAP_MS;
      ollama.push(line);
      await settle();
    };
    await step({ status: "pulling a", digest: "sha256:a", total: 100, completed: 50 });
    expect(pulls.current()?.pct).toBe(50);
    await step({ status: "pulling b", digest: "sha256:b", total: 300, completed: 0 });
    expect(pulls.current()?.pct).toBe(50);
    await step({ status: "pulling b", digest: "sha256:b", total: 300, completed: 250 });
    expect(pulls.current()?.pct).toBe(75);
    await step({ status: "pulling a", digest: "sha256:a", total: 100, completed: 100 });
    await step({ status: "pulling b", digest: "sha256:b", total: 300, completed: 300 });
    expect(pulls.current()?.pct).toBe(99);
    ollama.push({ status: "success" });
    ollama.end();
    await ended(pulls);
    const percents = frames.map((frame) => frame.pct);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(frames.at(-1)).toEqual({ pct: 100, phase: "success" });
  });

  it("publishes a frame only when the phase or the whole percent changes, and not faster than the gap", async () => {
    const ollama = scriptedPull();
    const now = 1_000;
    const { pulls, frames } = runner(ollama.fetchImpl, { clock: () => now });
    pulls.start("qwen3.5:4b");
    await until(async () => (ollama.requests.length > 0 ? true : undefined));
    for (let completed = 0; completed <= 1_000; completed += 1) ollama.push({ status: "pulling a", digest: "sha256:a", total: 100_000, completed });
    ollama.push({ status: "success" });
    ollama.end();
    await ended(pulls);
    // The clock never moved: "starting", the first "downloading" frame and "success", nothing in between.
    expect(frames.map((frame) => frame.phase)).toEqual(["starting", "downloading", "success"]);
  });

  it("another user's Ollama is never asked: the pull fails at once (SC-24)", async () => {
    const ollama = scriptedPull();
    const { pulls, frames } = runner(ollama.fetchImpl, { owner: "other" });
    pulls.start("qwen3.5:4b");
    const state = await ended(pulls);
    expect(state.state).toBe("failed");
    expect(state.reason?.es).toContain("pertenece a otro usuario");
    expect(ollama.requests).toHaveLength(0);
    expect(frames.at(-1)?.phase).toBe("failed");
  });

  it("an HTTP error, a stall and a stream that ends early all end as failed, and the next pull may start", async () => {
    const refused = runner(scriptedPull(500).fetchImpl);
    refused.pulls.start("qwen3.5:4b");
    expect((await ended(refused.pulls)).reason?.es).toBe("Ollama no pudo descargarlo: HTTP 500");

    const stalled = scriptedPull();
    const idle = runner(stalled.fetchImpl, { idleTimeoutMs: 50 });
    idle.pulls.start("qwen3.5:4b");
    expect((await ended(idle.pulls)).reason?.es).toMatch(/^La descarga se paró/u);
    expect(idle.pulls.start("qwen3.5:4b")).toBe(true);
    idle.pulls.close();

    const cut = scriptedPull();
    const early = runner(cut.fetchImpl);
    early.pulls.start("qwen3.5:4b");
    await until(async () => (cut.requests.length > 0 ? true : undefined));
    cut.push({ status: "pulling manifest" });
    cut.end();
    expect((await ended(early.pulls)).state).toBe("failed");
  });

  it("a line that is not JSON is skipped, not fatal", async () => {
    const ollama = scriptedPull();
    const { pulls } = runner(ollama.fetchImpl);
    pulls.start("qwen3.5:4b");
    await until(async () => (ollama.requests.length > 0 ? true : undefined));
    ollama.push({ status: "pulling manifest" });
    // Raw garbage between two good lines.
    ollama.raw("not json {\n");
    ollama.push({ status: "success" });
    ollama.end();
    expect((await ended(pulls)).state).toBe("done");
  });
});
