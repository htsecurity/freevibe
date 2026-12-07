/**
 * Premium cost round 3 (F2): a request (or advisor consult) the provider served that then broke, stalled or
 * was aborted was billed with only its streamed text as output. Thinking and tool-call arguments already
 * received were billed as 0 tokens (~$0.90 of Opus thinking never metered on an Esc), and the prompt was
 * billed from the raw estimate, which under-counts when the calibration ratio is above 1 and the request
 * rewrote the cache. Now the reasoning and tool-argument characters are output too, and the prompt is the
 * calibrated estimate priced as a cache write (the upper bound). Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { estimateTokens } from "../src/agent/context.js";
import { createSpendMeter, type CallUsage } from "../src/agent/spend.js";
import { consultAdvisor } from "../src/agent/tools/advisor.js";
import type { AgentEvent, ChatEvent } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, servedEvent, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
const isFreeProbe = (usage: CallUsage): boolean => usage.promptTokens === 1 && usage.completionTokens === 1 && usage.cachedTokens === 0;

function recordingCost(): { readonly costOf: (usage: CallUsage) => number; readonly calls: () => readonly CallUsage[] } {
  let calls: readonly CallUsage[] = [];
  return {
    costOf: (usage) => {
      if (!isFreeProbe(usage)) calls = [...calls, usage];
      return 1;
    },
    calls: () => calls,
  };
}

const broken: ChatEvent = { type: "error", error: { kind: "stream_broken", partialText: "" } };
const THINKING = 48_000;
/** Reasoning arrives in increments; tool-progress carries each call's running total of argument characters. */
const thinkingThenBroken: ScriptAnswer = { events: [servedEvent("alpha"), ...Array.from({ length: 4 }, (): ChatEvent => ({ type: "reasoning", chars: THINKING / 4 })), broken] };
const argsThenBroken: ScriptAnswer = {
  events: [
    servedEvent("alpha"),
    { type: "tool-progress", index: 0, name: "write_file", chars: 5_000 },
    { type: "tool-progress", index: 0, name: "write_file", chars: 20_000 },
    { type: "tool-progress", index: 1, name: "read_file", chars: 30 },
    broken,
  ],
};
const done = (events: readonly AgentEvent[]): readonly Extract<AgentEvent, { type: "request-done" }>[] => events.flatMap((event) => (event.type === "request-done" ? [event] : []));

describe("F2: an unfinished request bills what the provider already generated", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  it("thinking streamed before the break is output, in the bill and in request-done", async () => {
    const cost = recordingCost();
    const host = recordingHost();
    const session = await hostSession(project.root, scriptedTransport([thinkingThenBroken, textAnswer("alpha", "done")]), host, { spend: createSpendMeter(), costOf: cost.costOf });
    await session.runTurn("hi", signal());
    expect(cost.calls()[0]).toMatchObject({ completionTokens: estimateTokens(THINKING), cachedTokens: 0 });
    expect(done(host.events())[0]).toMatchObject({ estimated: true, reasoningChars: THINKING, completionTokens: estimateTokens(THINKING) });
  });

  it("tool-call arguments received before the break are output (the running total of each call)", async () => {
    const cost = recordingCost();
    const session = await hostSession(project.root, scriptedTransport([argsThenBroken, textAnswer("alpha", "done")]), recordingHost(), { spend: createSpendMeter(), costOf: cost.costOf });
    await session.runTurn("hi", signal());
    expect(cost.calls()[0]?.completionTokens).toBe(estimateTokens("write_file".length + 20_000 + "read_file".length + 30));
  });

  it("the prompt is the calibrated estimate, all of it priced as a cache write (the upper bound)", async () => {
    const promptOf = async (firstUsage: number | undefined): Promise<CallUsage | undefined> => {
      const cost = recordingCost();
      const first = toolAnswer("alpha", [{ name: "read_file", args: { path: "a.txt" }, id: "c1" }]);
      const calibrating: ScriptAnswer = {
        events: first.events.map((event) => (event.type === "finish" ? (firstUsage === undefined ? { type: "finish", reason: event.reason, text: event.text, toolCalls: event.toolCalls } : { ...event, usage: { prompt: firstUsage, completion: 10 } }) : event)),
      };
      const session = await hostSession(project.root, scriptedTransport([calibrating, { events: [servedEvent("alpha"), broken] }, textAnswer("alpha", "done")]), recordingHost(), { spend: createSpendMeter(), costOf: cost.costOf });
      await session.runTurn("hi", signal());
      return cost.calls()[1];
    };
    const uncalibrated = await promptOf(undefined);
    // A first answer far above the estimate: the ratio is clamped to 2.
    const calibrated = await promptOf(10_000_000);
    expect(uncalibrated).toMatchObject({ cachedTokens: 0, cacheWriteTokens: uncalibrated?.promptTokens });
    expect(calibrated).toMatchObject({ cachedTokens: 0, cacheWriteTokens: calibrated?.promptTokens });
    expect(calibrated?.promptTokens).toBeGreaterThanOrEqual(2 * (uncalibrated?.promptTokens ?? 0) - 1);
  });
});

describe("F2: an unfinished advisor consult bills its thinking and tool arguments", () => {
  const consult = async (events: readonly ChatEvent[]): Promise<readonly CallUsage[]> => {
    const cost = recordingCost();
    await consultAdvisor({ transport: scriptedTransport([{ events: [...events] }]), model: "alpha/advisor", question: "why?", signal: signal(), billing: { meter: createSpendMeter(), costOf: cost.costOf } });
    return cost.calls();
  };

  it("40,000 reasoning chars then a broken stream: ~10k output tokens, prompt as a cache write", async () => {
    const calls = await consult([servedEvent("alpha", "advisor-1"), { type: "reasoning", chars: 40_000 }, { type: "text", text: "abcd" }, broken]);
    expect(calls[0]).toMatchObject({ completionTokens: estimateTokens(40_004), cachedTokens: 0, cacheWriteTokens: calls[0]?.promptTokens });
  });

  it("tool-call arguments before an abort are output", async () => {
    const calls = await consult([servedEvent("alpha", "advisor-1"), { type: "tool-progress", index: 0, name: "x", chars: 399 }, { type: "error", error: { kind: "aborted" } }]);
    expect(calls[0]?.completionTokens).toBe(100);
  });
});
