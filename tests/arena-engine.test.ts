import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseArenaSpec, startArena, type ArenaEvent, type ArenaHandle, type LaneState } from "../src/arena/index.js";
import { sameModelId } from "../src/arena/lane.js";
import { replyJson } from "./helpers/fixtures.js";
import { ALPHA, arenaRig, askedModels, BETA, BETA_ANSWER_USD, LIVE, scripted, type ArenaRig } from "./helpers/arena-fixtures.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function rig(files: Readonly<Record<string, string>> = {}): Promise<ArenaRig> {
  const made = await arenaRig(files);
  cleanup.push(made.close);
  return made;
}

async function start(made: ArenaRig, spec: Record<string, unknown>): Promise<{ readonly handle: ArenaHandle; readonly events: ArenaEvent[] }> {
  const started = await startArena({ projectRoot: made.project.root, ...spec }, { gateway: made.gateway, liveModels: LIVE, lang: "en", throttleMs: 20 });
  if (!started.ok) throw new Error(`arena refused: ${started.error.code} ${started.error.message.en}`);
  const events: ArenaEvent[] = [];
  started.handle.subscribe((event) => events.push(event));
  return { handle: started.handle, events };
}

const updatesOf = (events: readonly ArenaEvent[], lane: number): LaneState[] =>
  events.flatMap((event) => (event.type === "lane-update" && event.lane.lane === lane ? [event.lane] : []));

it("pins every lane to its model: each upstream sees only its own model, and a failing model is never replaced", async () => {
  const made = await rig({ "readme.md": "# demo\n" });
  made.alpha.setHandler((_req, res) => replyJson(res, 500, { error: { message: "boom" } }));
  made.beta.setHandler(scripted([{ tool: "write_file", args: { path: "index.html", content: "<h1>hi</h1>\n" } }, { text: "Done." }]));
  const { handle } = await start(made, { task: "Build a page.", models: [ALPHA, BETA] });
  const result = await handle.done;
  expect(new Set(askedModels(made.alpha))).toEqual(new Set(["alpha-coder"]));
  expect(new Set(askedModels(made.beta))).toEqual(new Set(["beta-coder"]));
  const [alpha, beta] = result.lanes;
  expect(alpha?.status).toBe("failed");
  expect(alpha?.requests ?? 0).toBe(0);
  expect(beta?.status).toBe("finished");
  // Every request beta's upstream got is one of beta's own lane: nothing of alpha's lane went there.
  expect(made.beta.requests.length).toBe(beta?.requests);
  expect(beta?.servedBy).toEqual([BETA]);
  expect(beta?.mismatch).toBe(false);
  expect(beta?.preview).toBe("index.html");
});

it("shows an answer served by another model id as a mismatch", async () => {
  const made = await rig();
  made.alpha.setHandler((_req, res) => replyJson(res, 200, { id: "x", object: "chat.completion", created: 0, model: "alpha-other", choices: [{ index: 0, message: { role: "assistant", content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }));
  const { handle } = await start(made, { task: "Say done.", models: [ALPHA] });
  const [alpha] = (await handle.done).lanes;
  expect(alpha?.mismatch).toBe(true);
  expect(alpha?.servedBy).toEqual(["alpha/alpha-other"]);
});

it("streams live cost: an update after every answer, rising, and the totals match the result", async () => {
  const made = await rig();
  made.beta.setHandler(scripted([
    { tool: "write_file", args: { path: "a.txt", content: "a\n" } },
    { tool: "write_file", args: { path: "b.txt", content: "b\n" } },
    { text: "Done." },
  ]));
  const { handle, events } = await start(made, { task: "Write two files.", models: [ALPHA, BETA], caps: { maxCostUsd: 1 } });
  const result = await handle.done;
  const beta = result.lanes[1];
  expect(beta?.requests).toBe(3);
  expect(beta?.costUsd).toBeCloseTo(3 * BETA_ANSWER_USD, 6);
  const updates = updatesOf(events, 2);
  const costs = updates.map((lane) => lane.costUsd);
  expect(costs).toEqual([...costs].sort((a, b) => a - b));
  // One flushed update per answer, each with that answer counted.
  for (const requests of [1, 2, 3]) expect(updates.some((lane) => lane.requests === requests && Math.abs(lane.costUsd - requests * BETA_ANSWER_USD) < 1e-9)).toBe(true);
  expect(updates.some((lane) => lane.activity.kind === "writing" && lane.activity.path === "a.txt")).toBe(true);
  expect(result.lanes[0]?.costUsd).toBe(0);
  expect(result.totalCostUsd).toBeCloseTo(3 * BETA_ANSWER_USD, 6);
  // Order: the lane's last update comes before its lane-done, and arena-done is last.
  const kinds = events.map((event) => event.type);
  expect(kinds.at(-1)).toBe("arena-done");
  const betaDone = events.findIndex((event) => event.type === "lane-done" && event.lane.lane === 2);
  expect(events.slice(betaDone + 1).some((event) => event.type === "lane-update" && event.lane.lane === 2)).toBe(false);
  expect(handle.snapshot().result).toEqual(result);
});

it("the arena cap stops every lane, the free slow one included", async () => {
  const made = await rig();
  // Alpha keeps writing files slowly; beta spends $0.01 per answer.
  made.alpha.setHandler(scripted(Array.from({ length: 40 }, (_, i) => ({ tool: "write_file", args: { path: `n${i}.txt`, content: `${i}\n` } })), 40));
  made.beta.setHandler(scripted(Array.from({ length: 40 }, (_, i) => ({ tool: "write_file", args: { path: `m${i}.txt`, content: `${i}\n` } })), 5));
  const { handle, events } = await start(made, { task: "Keep going.", models: [ALPHA, BETA], caps: { maxCostUsd: 0.025, maxCostPerLaneUsd: 1 } });
  const result = await handle.done;
  expect(result.stoppedBy).toBe("cap");
  expect(events.some((event) => event.type === "arena-stop" && event.reason === "cap")).toBe(true);
  for (const lane of result.lanes) {
    expect(lane.status).toBe("budget");
    expect(lane.stopReason).toBe("arena-cap");
    expect(lane.requests).toBeLessThan(40);
  }
  // Stopped at the answer that reached the cap; a request already out can add at most one more.
  expect(result.totalCostUsd).toBeGreaterThanOrEqual(0.025);
  expect(result.totalCostUsd).toBeLessThanOrEqual(0.025 + BETA_ANSWER_USD + 1e-9);
});

it("a lane whose final answer reaches the arena cap is still finished; the others are stopped by the cap", async () => {
  const made = await rig();
  made.alpha.setHandler(scripted(Array.from({ length: 40 }, (_, i) => ({ tool: "write_file", args: { path: `n${i}.txt`, content: `${i}\n` } })), 40));
  made.beta.setHandler(scripted([{ tool: "write_file", args: { path: "a.txt", content: "a\n" } }, { text: "Done." }], 5));
  const { handle } = await start(made, { task: "Write a.txt.", models: [ALPHA, BETA], caps: { maxCostUsd: 0.015, maxCostPerLaneUsd: 1 } });
  const result = await handle.done;
  expect(result.stoppedBy).toBe("cap");
  expect(result.lanes[1]).toMatchObject({ status: "finished", stopReason: "done", requests: 2 });
  expect(result.lanes[0]).toMatchObject({ status: "budget", stopReason: "arena-cap" });
});

it("a lane's own cap stops only that lane", async () => {
  const made = await rig();
  made.beta.setHandler(scripted(Array.from({ length: 40 }, (_, i) => ({ tool: "write_file", args: { path: `m${i}.txt`, content: `${i}\n` } }))));
  const { handle } = await start(made, { task: "Keep going.", models: [ALPHA, BETA], caps: { maxCostUsd: 1, maxCostPerLaneUsd: 0.02 } });
  const result = await handle.done;
  expect(result.stoppedBy).toBeUndefined();
  expect(result.lanes[0]?.status).toBe("finished");
  expect(result.lanes[1]?.stopReason).toBe("lane-cap");
  expect(result.lanes[1]?.status).toBe("budget");
});

it("stop() ends every lane as stopped and skips the check", async () => {
  const made = await rig();
  made.alpha.setHandler(scripted(Array.from({ length: 40 }, (_, i) => ({ tool: "write_file", args: { path: `n${i}.txt`, content: `${i}\n` } })), 30));
  const { handle, events } = await start(made, { task: "Keep going.", models: [ALPHA], check: "test -f n0.txt" });
  await new Promise<void>((resolve) => {
    const off = handle.subscribe((event) => {
      if (event.type === "lane-update" && event.lane.requests >= 2) { off(); resolve(); }
    });
  });
  handle.stop();
  const result = await handle.done;
  expect(result.stoppedBy).toBe("user");
  expect(result.lanes[0]?.status).toBe("stopped");
  expect(result.lanes[0]?.check?.status).toBe("skipped");
  expect(events.some((event) => event.type === "arena-stop" && event.reason === "user")).toBe(true);
});

it("saves each lane's raw events, redacted, next to run.json", async () => {
  const made = await rig();
  const { handle } = await start(made, { task: "Say done.", models: [ALPHA] });
  const result = await handle.done;
  const log = await readFile(join(made.project.home, "arena", result.runId, "lane-1.jsonl"), "utf8");
  const types = log.trim().split("\n").map((line) => (JSON.parse(line) as { type: string }).type);
  expect(types).toContain("request-done");
  expect(types).toContain("turn-end");
  expect(log).not.toContain("sk-alpha_api_key-secret-value");
});

it("stamps every saved event with the time it happened, in order and inside the run", async () => {
  const made = await rig();
  const { handle } = await start(made, { task: "Say done.", models: [ALPHA] });
  const result = await handle.done;
  const log = await readFile(join(made.project.home, "arena", result.runId, "lane-1.jsonl"), "utf8");
  const stamps = log.trim().split("\n").map((line) => (JSON.parse(line) as { ts?: unknown }).ts);
  expect(stamps.every((ts) => typeof ts === "number")).toBe(true);
  const times = stamps as number[];
  expect(times).toEqual([...times].sort((a, b) => a - b));
  expect(times[0]).toBeGreaterThanOrEqual(result.startedAt);
  expect(times[times.length - 1]).toBeLessThanOrEqual(result.endedAt);
});

it("runs the lanes at the same time: both upstreams hold a request at once (one gateway per lane)", async () => {
  const made = await rig();
  let arrived = 0;
  let release: () => void = () => undefined;
  const both = new Promise<void>((resolve) => { release = resolve; });
  const overlapped: boolean[] = [];
  const barrier = (upstream: typeof made.alpha): void => {
    const answer = scripted([{ text: "Done." }]);
    upstream.setHandler(async (req, res) => {
      arrived += 1;
      if (arrived >= 2) release();
      const met = await Promise.race([both.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000))]);
      overlapped.push(met);
      await answer(req, res);
    });
  };
  barrier(made.alpha);
  barrier(made.beta);
  const { handle, events } = await start(made, { task: "Say done.", models: [ALPHA, BETA] });
  const result = await handle.done;
  expect(result.lanes.map((lane) => lane.status)).toEqual(["finished", "finished"]);
  expect(overlapped).toEqual([true, true]);
  // Each lane's saved log holds only its own provider's request events (no crosstalk between lanes).
  for (const [lane, own] of [[1, "alpha"], [2, "beta"]] as const) {
    const log = await readFile(join(made.project.home, "arena", result.runId, `lane-${lane}.jsonl`), "utf8");
    const providers = log.trim().split("\n").map((line) => JSON.parse(line) as { type: string; provider?: string }).filter((event) => event.type === "attempt").map((event) => event.provider);
    expect(providers.length).toBeGreaterThan(0);
    expect(new Set(providers)).toEqual(new Set([own]));
  }
  expect(events.some((event) => event.type === "arena-done")).toBe(true);
});

it("a lane that keeps getting rate limited ends as quota after a few waits; the other lane is not held up", async () => {
  const made = await rig();
  made.beta.setHandler((_req, res) => {
    res.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
    res.end(JSON.stringify({ error: { message: "slow down" } }));
  });
  const { handle, events } = await start(made, { task: "Say done.", models: [ALPHA, BETA] });
  const result = await handle.done;
  expect(result.lanes[0]).toMatchObject({ status: "finished", stopReason: "done" });
  expect(result.lanes[1]).toMatchObject({ status: "failed", stopReason: "quota", requests: 0 });
  expect(result.lanes[1]?.error?.detail).toBe("rate_limited");
  const waits = updatesOf(events, 2).filter((lane) => lane.activity.kind === "waiting");
  expect(waits.length).toBeGreaterThan(0);
  // Only beta's own upstream got beta's requests (no fallback), and it was asked a bounded number of times.
  expect(new Set(askedModels(made.beta))).toEqual(new Set(["beta-coder"]));
  expect(made.beta.requests.length).toBeLessThanOrEqual(1 + 2 * 2);
}, 20_000);

it("resends a pinned lane's request on the same model after a transient 5xx", async () => {
  const made = await rig();
  let failures = 1;
  const answer = scripted([{ text: "Done." }]);
  made.beta.setHandler(async (req, res) => {
    if (failures > 0) {
      failures -= 1;
      replyJson(res, 500, { error: { message: "temporary" } });
      return;
    }
    await answer(req, res);
  });
  const { handle } = await start(made, { task: "Say done.", models: [BETA] });
  const [beta] = (await handle.done).lanes;
  expect(beta).toMatchObject({ status: "finished", stopReason: "done", requests: 1 });
  // The second request reached the provider: the resend left the process, on the same model.
  expect(askedModels(made.beta)).toEqual(["beta-coder", "beta-coder"]);
}, 15_000);

it("a dated id of the lane's own model is no mismatch and is priced at the lane model's price", async () => {
  const made = await rig();
  made.beta.setHandler((_req, res) => replyJson(res, 200, { id: "x", object: "chat.completion", created: 0, model: "beta-coder-20260101", choices: [{ index: 0, message: { role: "assistant", content: "Done." }, finish_reason: "stop" }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }));
  const { handle } = await start(made, { task: "Say done.", models: [BETA] });
  const [beta] = (await handle.done).lanes;
  expect(beta?.mismatch).toBe(false);
  expect(beta?.servedBy).toEqual(["beta/beta-coder-20260101"]);
  expect(beta?.costUsd).toBeCloseTo(BETA_ANSWER_USD, 9);
});

it("refuses a paid model with a $0 cap before anything starts, and never trims the project path", async () => {
  const made = await rig();
  const refused = await startArena({ projectRoot: made.project.root, task: "t", models: [ALPHA, BETA], caps: { maxCostUsd: 0 } }, { gateway: made.gateway, liveModels: LIVE, lang: "en" });
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(refused.error).toMatchObject({ code: "invalid-spec", fields: ["caps.maxCostUsd"] });
  // A free model with a $0 cap is fine.
  const free = await startArena({ projectRoot: made.project.root, task: "Say done.", models: [ALPHA], caps: { maxCostUsd: 0 } }, { gateway: made.gateway, liveModels: LIVE, lang: "en" });
  expect(free.ok).toBe(true);
  if (free.ok) await free.handle.done;
  const parsed = parseArenaSpec({ task: "t", models: [ALPHA], projectRoot: "/Users/me/proj " });
  expect(parsed.ok && parsed.spec.projectRoot).toBe("/Users/me/proj ");
});

it.skipIf(process.platform === "win32")("keeps the copies private and drops the starting snapshot once the results are saved", async () => {
  const made = await rig({ "readme.md": "# demo\n" });
  const { handle } = await start(made, { task: "Say done.", models: [ALPHA] });
  const result = await handle.done;
  const meta = join(made.project.home, "arena", result.runId);
  expect(await readdir(meta)).not.toContain("base");
  expect((await stat(join(made.copiesRoot, result.runId))).mode & 0o077).toBe(0);
});

it("keeps a tool step on the board a moment before 'thinking' replaces it", async () => {
  const made = await rig();
  made.alpha.setHandler(scripted([{ tool: "write_file", args: { path: "a.txt", content: "a\n" } }, { text: "Done." }]));
  const { handle, events } = await start(made, { task: "Write a.txt.", models: [ALPHA] });
  const seen: Array<{ readonly kind: string; readonly at: number }> = [];
  handle.subscribe((event) => {
    if (event.type === "lane-update") seen.push({ kind: event.lane.activity.kind, at: Date.now() });
  });
  await handle.done;
  const writing = updatesOf(events, 1).some((lane) => lane.activity.kind === "writing");
  expect(writing).toBe(true);
  // The second answer comes at once, so "thinking" never shows up straight after the write: done follows it.
  const afterWrite = seen.slice(seen.findIndex((item) => item.kind === "writing") + 1).map((item) => item.kind);
  expect(afterWrite.includes("thinking")).toBe(false);
});

it("sameModelId: a dated or prefixed spelling of the lane's id matches, another release does not", () => {
  expect(sameModelId("beta-coder", "beta-coder-20260101")).toBe(true);
  expect(sameModelId("gemini-2.5-pro", "models/gemini-2.5-pro")).toBe(true);
  expect(sameModelId("gpt-4o", "gpt-4o-2024-08-06")).toBe(true);
  expect(sameModelId("gpt-4o-2024-05-13", "gpt-4o-2024-08-06")).toBe(false);
  expect(sameModelId("gpt-4o", "gpt-4o-mini")).toBe(false);
});
