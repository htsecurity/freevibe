/**
 * The AI judge streams its request (v0.5.1): a slow free model on Kilo needs more than 60 s to write the
 * judge's answer, and Kilo (or the path to it) closes any request that has sent no byte for 60 s, so a
 * non-streamed judge was cut before its answer. These tests run on the offline mock providers: a provider
 * that cuts silent non-streamed requests, the bill read from the stream's usage, and the streamed path's
 * own limit (no first token in time), which a non-streamed request did not have. Since v0.5.2 the judge's
 * request is patient: keep-alive comments keep it waiting for its first token up to a cap, while a provider
 * that sends nothing still fails at the ordinary first-data limit.
 */
import type { ServerResponse } from "node:http";
import { afterEach, expect, it } from "vitest";
import { startEmbeddedGateway, type EmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { judgeFailureText, judgeRun, type JudgeRunInput, type RunRecord } from "../src/arena/index.js";
import { JUDGE_MAX_OUTPUT_TOKENS } from "../src/arena/index.js";
import { keysFor, sseChunk, startMockUpstream, testCatalog, testConfig, type MockRequest } from "./helpers/fixtures.js";
import { ALPHA, arenaRig, entryLetters, finishedRace, judgeAnswerFor, LIVE, liveModel, openRouterGateway, writeStep, type ArenaRig } from "./helpers/arena-fixtures.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function judgedRace(): Promise<{ readonly made: ArenaRig; readonly record: RunRecord }> {
  const made = await arenaRig({ "readme.md": "hi\n" });
  cleanup.push(made.close);
  const record = await finishedRace(made, [writeStep("index.html", "<h1>One</h1>\n")], [writeStep("index.html", "<h1>Two</h1>\n")]);
  return { made, record };
}

function judgeInput(made: ArenaRig, record: RunRecord, over: Partial<JudgeRunInput> = {}): JudgeRunInput {
  return { record, model: ALPHA, gateway: made.gateway, liveModels: LIVE, lang: "en", signal: new AbortController().signal, now: () => 42, ...over };
}

/** The last chunk of an OpenRouter-style stream: the finish reason and the usage, with what it charged. */
function finishChunk(usage: Record<string, unknown>): string {
  return `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`;
}

/** Kilo's behaviour without the 60 s wait: a request that would stay silent is closed; a streamed one is answered as real SSE. */
function cutsSilentRequests({ body }: MockRequest, res: ServerResponse): void {
  if (body.stream !== true) {
    res.socket?.destroy();
    return;
  }
  const answer = JSON.stringify(judgeAnswerFor(entryLetters(body)));
  const half = Math.floor(answer.length / 2);
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(sseChunk(answer.slice(0, half)));
  res.write(sseChunk(answer.slice(half)));
  res.write(finishChunk({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10, cost: 0.0123 }));
  res.end("data: [DONE]\n\n");
}

it("a streamed judge survives a provider that closes silent requests, and is billed what the stream's usage reports", async () => {
  const { made, record } = await judgedRace();
  const upstream = await startMockUpstream(cutsSilentRequests);
  const gateway = await openRouterGateway(made, upstream);
  cleanup.push(async () => {
    await gateway.close();
    await upstream.close();
  });
  const judge = "openrouter/vendor/judge-model";
  const liveModels = [...LIVE, liveModel(judge, { isFree: false, inputPer1M: 1, outputPer1M: 1 })];
  const result = await judgeRun(judgeInput(made, record, { model: judge, gateway, liveModels }));
  if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ""}`);
  expect(upstream.requests).toHaveLength(1);
  expect(upstream.requests[0]?.body).toMatchObject({ model: "vendor/judge-model", stream: true, max_tokens: JUDGE_MAX_OUTPUT_TOKENS });
  expect(result.verdict).toMatchObject({ model: judge, costUsd: 0.0123, promptTokens: 7, completionTokens: 3 });
  expect(result.verdict.lanes.map((lane) => lane.lane)).toEqual([1, 2]);
});

/** A gateway on the rig's providers whose streams must show their first token within `firstDataTimeoutMs`. */
async function impatientGateway(made: ArenaRig, alphaUrl: string, firstDataTimeoutMs: number): Promise<EmbeddedGateway> {
  return startEmbeddedGateway({
    load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: alphaUrl, beta: made.beta.url }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }),
    usagePath: false,
    firstDataTimeoutMs,
  });
}

it("the streamed judge's limit: a first token later than the gateway waits for is reported as no answer in time", async () => {
  const { made, record } = await judgedRace();
  const timers: NodeJS.Timeout[] = [];
  // Headers at once, the first data line only after the gateway stopped waiting for it.
  const upstream = await startMockUpstream(({ body }, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.flushHeaders();
    timers.push(setTimeout(() => {
      if (res.destroyed) return;
      res.write(sseChunk(JSON.stringify(judgeAnswerFor(entryLetters(body)))));
      res.end("data: [DONE]\n\n");
    }, 1_500));
  });
  const gateway = await impatientGateway(made, upstream.url, 500);
  cleanup.push(async () => {
    for (const timer of timers) clearTimeout(timer);
    await gateway.close();
    await upstream.close();
  });
  const result = await judgeRun(judgeInput(made, record, { gateway, lang: "es" }));
  expect(upstream.requests).toHaveLength(1);
  expect(result).toMatchObject({ ok: false, reason: "upstream" });
  if (result.ok) throw new Error("judged");
  expect(judgeFailureText(result).es).toContain("sin respuesta a tiempo");
});

it("a provider that closes the connection is reported with the gateway's own words, not only \"network error\"", async () => {
  const { made, record } = await judgedRace();
  made.alpha.setHandler((_req, res) => {
    res.socket?.destroy();
  });
  const result = await judgeRun(judgeInput(made, record));
  expect(result).toMatchObject({ ok: false, reason: "upstream" });
  if (result.ok) throw new Error("judged");
  const text = judgeFailureText(result);
  expect(text.es).toMatch(/error de red: «fetch failed[^»]*»/u);
  expect(text.en).toMatch(/network error: “fetch failed[^”]*”/u);
  expect(result.detail).toMatch(/^all_failed: network: fetch failed/u);
});

/** A gateway like impatientGateway whose patient wait (the judge's) is also short. */
async function patientGateway(made: ArenaRig, alphaUrl: string, firstDataTimeoutMs: number, patientFirstDataMaxMs: number): Promise<EmbeddedGateway> {
  return startEmbeddedGateway({
    load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: alphaUrl, beta: made.beta.url }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }),
    usagePath: false,
    firstDataTimeoutMs,
    patientFirstDataMaxMs,
  });
}

const KEEP_ALIVE_EVERY_MS = 100;

/** Headers at once, then only keep-alive comments; the answer after `answerAfterMs` (never when undefined). */
function keepsAlive(timers: NodeJS.Timeout[], answerAfterMs: number | undefined) {
  return ({ body }: MockRequest, res: ServerResponse): void => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": PROCESSING\n\n");
    const keepAlive = setInterval(() => res.write(": PROCESSING\n\n"), KEEP_ALIVE_EVERY_MS);
    timers.push(keepAlive);
    res.on("close", () => clearInterval(keepAlive));
    if (answerAfterMs === undefined) return;
    timers.push(setTimeout(() => {
      clearInterval(keepAlive);
      if (res.destroyed) return;
      res.write(sseChunk(JSON.stringify(judgeAnswerFor(entryLetters(body)))));
      res.write(finishChunk({ prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 }));
      res.end("data: [DONE]\n\n");
    }, answerAfterMs));
  };
}

it("a judge whose provider sends keep-alive comments past the first-data limit still gets its verdict, and the patience flag never reaches the provider", async () => {
  const { made, record } = await judgedRace();
  const timers: NodeJS.Timeout[] = [];
  const upstream = await startMockUpstream(keepsAlive(timers, 2_500));
  const gateway = await patientGateway(made, upstream.url, 1_000, 10_000);
  cleanup.push(async () => {
    for (const timer of timers) clearTimeout(timer);
    await gateway.close();
    await upstream.close();
  });
  const result = await judgeRun(judgeInput(made, record, { gateway }));
  if (!result.ok) throw new Error(`${result.reason} ${result.detail ?? ""}`);
  expect(upstream.requests).toHaveLength(1);
  expect(upstream.requests[0]?.body).toMatchObject({ stream: true });
  expect(upstream.requests[0]?.body).not.toHaveProperty("freevibe_patient");
  expect(result.verdict.lanes.map((lane) => lane.lane)).toEqual([1, 2]);
});

it("a judge whose provider sends only keep-alive comments fails at the patient cap, as no answer in time, and is not resent", async () => {
  const { made, record } = await judgedRace();
  const timers: NodeJS.Timeout[] = [];
  const upstream = await startMockUpstream(keepsAlive(timers, undefined));
  const gateway = await patientGateway(made, upstream.url, 1_000, 3_000);
  cleanup.push(async () => {
    for (const timer of timers) clearTimeout(timer);
    await gateway.close();
    await upstream.close();
  });
  const started = Date.now();
  const result = await judgeRun(judgeInput(made, record, { gateway, lang: "es" }));
  expect(Date.now() - started).toBeGreaterThanOrEqual(3_000);
  expect(upstream.requests).toHaveLength(1);
  expect(result).toMatchObject({ ok: false, reason: "upstream" });
  if (result.ok) throw new Error("judged");
  expect(result.detail).toContain("no tokens within 3s, although the provider kept the request open");
  expect(judgeFailureText(result).es).toContain("sin respuesta a tiempo");
});

it("a judge whose provider sends headers and then nothing still fails at the silence limit, saying the provider sent nothing", async () => {
  const { made, record } = await judgedRace();
  const upstream = await startMockUpstream((_req, res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.flushHeaders();
  });
  const gateway = await patientGateway(made, upstream.url, 1_000, 10_000);
  cleanup.push(async () => {
    await gateway.close();
    await upstream.close();
  });
  const started = Date.now();
  const result = await judgeRun(judgeInput(made, record, { gateway, lang: "es" }));
  const took = Date.now() - started;
  expect(took).toBeGreaterThanOrEqual(1_000);
  expect(took).toBeLessThan(10_000);
  expect(upstream.requests).toHaveLength(1);
  expect(result).toMatchObject({ ok: false, reason: "upstream" });
  if (result.ok) throw new Error("judged");
  expect(result.detail).toContain("the provider sent nothing for 1s");
  expect(judgeFailureText(result).es).toContain("sin respuesta a tiempo");
});
