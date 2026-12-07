/**
 * Premium cost round 3 (F5): /estadisticas priced its rows from the table without the cache-write surcharge
 * or OpenRouter's reported cost, so the rows came to 14 % less than the meter in an Anthropic session with
 * cache writes. request-done now carries the cache-write tokens and the provider's cost, and the app prices
 * rows with the meter's own costOfCall. Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { costOfCall } from "../src/agent/session-setup.js";
import { createSpendMeter } from "../src/agent/spend.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import type { AgentEvent, ChatEvent } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, servedEvent, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;

/** Five read_file steps then a text answer, each with `usage(n)`, served by `provider`/`model`. */
function usageScript(provider: string, model: string, usage: (n: number) => Extract<ChatEvent, { type: "finish" }>["usage"]): (request: unknown) => ScriptAnswer {
  let n = 0;
  return () => {
    n += 1;
    const finish: ChatEvent = n > 5
      ? { type: "finish", reason: "stop", text: "done", toolCalls: [], usage: usage(n) }
      : { type: "finish", reason: "tool_calls", text: "", toolCalls: [{ id: `c${n}`, name: "read_file", args: JSON.stringify({ path: "a.txt" }) }], usage: usage(n) };
    return { events: [servedEvent(provider, model), finish] };
  };
}

function rowsAgainstMeter(events: readonly AgentEvent[], spent: number): { readonly rows: number; readonly meter: number } {
  const stats = new SessionStatsTracker(0, () => spent, costOfCall);
  for (const event of events) stats.observeEvent(event);
  return { rows: stats.snapshot({ effort: "medium" }).byModel.reduce((sum, row) => sum + row.costUsd, 0), meter: spent };
}

describe("F5: /estadisticas rows add up to the meter", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  async function run(provider: string, model: string, usage: (n: number) => Extract<ChatEvent, { type: "finish" }>["usage"]): Promise<{ readonly rows: number; readonly meter: number; readonly events: readonly AgentEvent[] }> {
    const meter = createSpendMeter();
    const host = recordingHost({ answer: () => ({ kind: "continue" }), permission: () => ({ kind: "allow" }) });
    const transport = scriptedTransport([], usageScript(provider, model, usage));
    const session = await hostSession(project.root, transport, host, { window: () => 122_324, costOf: costOfCall, spend: meter, stepCap: 50 });
    await session.runTurn("go", signal());
    return { ...rowsAgainstMeter(host.events(), meter.spent()), events: host.events() };
  }

  it("answers that wrote to the cache: rows include the cache-write surcharge", async () => {
    const result = await run("anthropic", "claude-opus-4-6", (n) => ({ prompt: 100_000, completion: 2_000, cached: n === 1 ? 0 : 80_000, cacheWrite: n === 1 ? 100_000 : 20_000 }));
    expect(result.meter).toBeGreaterThan(0);
    expect(result.rows).toBeCloseTo(result.meter, 9);
    const done = result.events.find((event) => event.type === "request-done");
    expect(done).toMatchObject({ cacheWriteTokens: 100_000 });
  });

  it("OpenRouter answers with a reported cost: rows use it, like the meter", async () => {
    const result = await run("openrouter", "anthropic/claude-opus-4.6", () => ({ prompt: 50_000, completion: 1_000, cached: 40_000, costUsd: 0.123 }));
    expect(result.meter).toBeCloseTo(6 * 0.123, 9);
    expect(result.rows).toBeCloseTo(result.meter, 9);
  });

  it("a subtask's request-done is recorded with the same price (recordRequestDone)", () => {
    const stats = new SessionStatsTracker(0, undefined, costOfCall);
    const event: Extract<AgentEvent, { type: "request-done" }> = {
      type: "request-done", origin: { provider: "openrouter", model: "x/y" }, promptTokens: 10, completionTokens: 1, estimated: false, reasoningChars: 0, latencyMs: 1, cachedTokens: 0, costUsd: 0.5,
    };
    stats.recordRequestDone(event, "subtask");
    expect(stats.snapshot({ effort: "medium" }).byModel).toMatchObject([{ role: "subtask", costUsd: 0.5 }]);
  });
});
