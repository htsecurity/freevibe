/**
 * Premium cost fix, item 3: spend uses the provider's `usage.cost` when OpenRouter returns it; otherwise
 * cached reads are priced at cacheReadPer1M and cache writes at 1.25x input. The direct-Anthropic adapter
 * used to report prompt_tokens = input_tokens (the uncached remainder only), so a cached session was
 * billed ~11x too low and /maxcost stopped far too late. Fixtures copy the recorded Anthropic usage shape.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { completionToChunk, parseFrame } from "../src/agent/client/accumulate.js";
import { estimateCallCostUsdCached } from "../src/agent/orchestrator/pricing.js";
import { costOfCall } from "../src/agent/session-setup.js";
import { billAnswer, createSpendMeter, usageCounts } from "../src/agent/spend.js";
import type { TokenUsage } from "../src/agent/types.js";
import { consultAdvisor } from "../src/agent/tools/advisor.js";
import { adaptAnthropicResponse } from "../src/gateway/anthropic.js";
import { hostSession, recordingHost, scriptedTransport, servedEvent, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

/** The audit's probe: 40 fresh in, 5,000 written, 90,000 read, 300 out. */
const RECORDED_USAGE = { input_tokens: 40, cache_creation_input_tokens: 5_000, cache_read_input_tokens: 90_000, output_tokens: 300 };
/** Sonnet-class list prices ($3 in, $15 out, reads at 0.1x = $0.30, writes at 1.25x = $3.75). */
const EXPECTED_USD = (40 * 3 + 5_000 * 3.75 + 90_000 * 0.3 + 300 * 15) / 1_000_000;

function jsonResponse(usage: Record<string, number>): Response {
  return new Response(JSON.stringify({
    id: "msg_1", model: "claude-sonnet-4-6", stop_reason: "end_turn",
    content: [{ type: "text", text: "ok" }],
    usage,
  }), { status: 200, headers: { "content-type": "application/json" } });
}

async function usageFromJson(usage: Record<string, number>): Promise<TokenUsage | undefined> {
  const adapted = await adaptAnthropicResponse(jsonResponse(usage), "claude-sonnet-4-6", false);
  return completionToChunk(await adapted.json())?.usage;
}

async function usageFromStream(start: Record<string, number>, end: Record<string, number>): Promise<TokenUsage | undefined> {
  const events = [
    `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "msg_s", model: "claude-sonnet-4-6", usage: start } })}\n\n`,
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
    `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: end })}\n\n`,
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
  const adapted = await adaptAnthropicResponse(new Response(events, { status: 200, headers: { "content-type": "text/event-stream" } }), "claude-sonnet-4-6", true);
  const body = await adapted.text();
  const usages = body.split("\n\n").flatMap((block) => {
    const data = block.replace(/^data: /u, "");
    const frame = data.startsWith("{") ? parseFrame(data) : undefined;
    return frame?.kind === "chunk" && frame.chunk.usage ? [frame.chunk.usage] : [];
  });
  return usages.at(-1);
}

describe("direct Anthropic usage in the OpenAI shape", () => {
  it("JSON: prompt = input + cache reads + cache writes, with reads and writes reported apart", async () => {
    expect(await usageFromJson(RECORDED_USAGE)).toEqual({ prompt: 95_040, completion: 300, cached: 90_000, cacheWrite: 5_000 });
  });

  it("JSON without any cache fields keeps the plain counts", async () => {
    expect(await usageFromJson({ input_tokens: 120, output_tokens: 45 })).toEqual({ prompt: 120, completion: 45 });
  });

  it("stream: the message_start counts plus the message_delta output", async () => {
    const { output_tokens: output, ...start } = RECORDED_USAGE;
    expect(await usageFromStream({ ...start, output_tokens: 1 }, { output_tokens: output })).toEqual({ prompt: 95_040, completion: 300, cached: 90_000, cacheWrite: 5_000 });
  });

  it("stream: a message_delta that repeats the cumulative input counts wins over message_start", async () => {
    const usage = await usageFromStream({ input_tokens: 10, output_tokens: 1 }, { input_tokens: 40, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 5_000, output_tokens: 300 });
    expect(usage).toEqual({ prompt: 95_040, completion: 300, cached: 90_000, cacheWrite: 5_000 });
  });
});

describe("OpenRouter usage fields", () => {
  it("parses prompt_tokens_details.cache_write_tokens and usage.cost", () => {
    const chunk = completionToChunk({
      choices: [{ index: 0, message: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 95_040, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 90_000, cache_write_tokens: 5_000 }, cost: 0.0512 },
    });
    expect(chunk?.usage).toEqual({ prompt: 95_040, completion: 300, cached: 90_000, cacheWrite: 5_000, costUsd: 0.0512 });
  });

  it("a BYOK answer adds the upstream inference cost to OpenRouter's fee", () => {
    const chunk = completionToChunk({
      choices: [{ index: 0, message: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 1, cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: 0.02 } },
    });
    expect(chunk?.usage?.costUsd).toBeCloseTo(0.021, 9);
  });

  it("a BYOK answer whose upstream cost is missing or null falls back to the price table", () => {
    const usage = (details: unknown) => completionToChunk({
      choices: [{ index: 0, message: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100_000, completion_tokens: 2_000, cost: 0, is_byok: true, ...(details === undefined ? {} : { cost_details: details }) },
    })?.usage;
    for (const details of [undefined, null, { upstream_inference_cost: null }, {}]) {
      const counts = usage(details);
      expect(counts?.costUsd).toBeUndefined();
      const billed = costOfCall({ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", promptTokens: counts?.prompt ?? 0, completionTokens: counts?.completion ?? 0, cachedTokens: 0 });
      expect(billed).toBeGreaterThan(0.3);
    }
  });

  it("a negative or non-number cost is dropped", () => {
    const usage = (cost: unknown) => completionToChunk({ choices: [{ index: 0, message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 1, cost } })?.usage;
    expect(usage(-1)).toEqual({ prompt: 10, completion: 1 });
    expect(usage("0.5")).toEqual({ prompt: 10, completion: 1 });
  });
});

describe("pricing", () => {
  it("cache writes cost 1.25x input, reads cacheReadPer1M (0.1x when unpublished), the rest input", () => {
    expect(estimateCallCostUsdCached("anthropic/claude-sonnet-4-6", 95_040, 300, 90_000, 5_000)).toBeCloseTo(EXPECTED_USD, 9);
  });

  it("without writes the price is unchanged", () => {
    expect(estimateCallCostUsdCached("anthropic/claude-sonnet-4-6", 1_000, 0, 0)).toBeCloseTo(0.003, 9);
  });

  it("the audit probe end to end: adapter, accumulator and costOfCall bill ~$0.0504, not ~$0.0045", async () => {
    const usage = await usageFromJson(RECORDED_USAGE);
    const cost = costOfCall({ provider: "anthropic", model: "claude-sonnet-4-6", ...usageCounts(usage, { promptTokens: 0, completionTokens: 0 }) });
    expect(cost).toBeCloseTo(EXPECTED_USD, 9);
    expect(cost).toBeGreaterThan(0.05);
  });

  it("costOfCall trusts OpenRouter's usage.cost over the price table", () => {
    expect(costOfCall({ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", promptTokens: 95_040, completionTokens: 300, cachedTokens: 90_000, costUsd: 0.0123 })).toBe(0.0123);
  });

  it("costOfCall ignores a cost field from any other provider (unit not documented)", () => {
    const priced = costOfCall({ provider: "anthropic", model: "claude-sonnet-4-6", promptTokens: 1_000, completionTokens: 0, cachedTokens: 0, costUsd: 99 });
    expect(priced).toBeCloseTo(0.003, 9);
  });

  it("usageCounts carries reads, writes and cost; the estimate fills a missing usage", () => {
    expect(usageCounts({ prompt: 9, completion: 2, cached: 3, cacheWrite: 4, costUsd: 0.5 }, { promptTokens: 1, completionTokens: 1 }))
      .toEqual({ promptTokens: 9, completionTokens: 2, cachedTokens: 3, cacheWriteTokens: 4, costUsd: 0.5 });
    expect(usageCounts(undefined, { promptTokens: 7, completionTokens: 8 })).toEqual({ promptTokens: 7, completionTokens: 8, cachedTokens: 0 });
  });

  it("billAnswer adds the priced cost to the meter", () => {
    const meter = createSpendMeter();
    billAnswer({ meter, costOf: costOfCall }, "openrouter/anthropic/claude-sonnet-4.6", { promptTokens: 1, completionTokens: 1, cachedTokens: 0, costUsd: 0.25 });
    expect(meter.spent()).toBeCloseTo(0.25, 9);
  });
});

/** An OpenRouter answer whose usage carries reads, writes and the charged cost. */
const chargedAnswer = (text: string): ScriptAnswer => ({
  events: [
    servedEvent("openrouter", "anthropic/claude-sonnet-4.6"),
    { type: "text", text },
    { type: "finish", reason: "stop", text, toolCalls: [], usage: { prompt: 95_040, completion: 300, cached: 90_000, cacheWrite: 5_000, costUsd: 0.0512 } },
  ],
});

describe("the loop and the advisor bill the charged cost", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("a loop answer adds OpenRouter's usage.cost to the meter", async () => {
    const meter = createSpendMeter();
    const session = await hostSession(project.root, scriptedTransport([chargedAnswer("ok")]), recordingHost(), { model: "openrouter/anthropic/claude-sonnet-4.6", spend: meter, costOf: costOfCall });
    await session.runTurn("hi", new AbortController().signal);
    expect(meter.spent()).toBeCloseTo(0.0512, 9);
  });

  it("an advisor consult adds OpenRouter's usage.cost to the meter", async () => {
    const meter = createSpendMeter();
    await consultAdvisor({ transport: scriptedTransport([chargedAnswer("advice")]), model: "openrouter/anthropic/claude-sonnet-4.6", question: "q", signal: new AbortController().signal, billing: { meter, costOf: costOfCall } });
    expect(meter.spent()).toBeCloseTo(0.0512, 9);
  });
});
