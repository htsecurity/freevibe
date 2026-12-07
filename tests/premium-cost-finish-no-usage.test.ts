/**
 * Premium cost round 4 (N3): a finished answer whose provider sent no usage billed only its text and tool
 * arguments as output, so 48,000 streamed reasoning chars cost 0 output tokens finished but ~12k tokens when
 * the same stream broke (F2). Now the no-usage estimate counts the reasoning too, in the loop and in an advisor
 * consult. Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { estimateTokens } from "../src/agent/context.js";
import { createSpendMeter, type CallUsage } from "../src/agent/spend.js";
import { consultAdvisor } from "../src/agent/tools/advisor.js";
import type { ChatEvent } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, servedEvent, textAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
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

const THINKING = 48_000;
const thinking: readonly ChatEvent[] = [servedEvent("alpha"), ...Array.from({ length: 4 }, (): ChatEvent => ({ type: "reasoning", chars: THINKING / 4 })), { type: "text", text: "Done." }];
const finishedNoUsage: ScriptAnswer = { events: [...thinking, { type: "finish", reason: "stop", text: "Done.", toolCalls: [] }] };
const broken: ScriptAnswer = { events: [...thinking, { type: "error", error: { kind: "stream_broken", partialText: "Done." } }] };

describe("N3: a finished answer without usage bills its reasoning as output", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  const firstBilled = async (first: ScriptAnswer): Promise<CallUsage | undefined> => {
    const cost = recordingCost();
    const session = await hostSession(project.root, scriptedTransport([first, textAnswer("alpha", "done")]), recordingHost(), { spend: createSpendMeter(), costOf: cost.costOf });
    await session.runTurn("hi", signal());
    return cost.calls()[0];
  };

  it("loop: finished without usage bills at least as much output as the same stream broken", async () => {
    const finished = await firstBilled(finishedNoUsage);
    const brokenUsage = await firstBilled(broken);
    expect(finished?.completionTokens).toBe(estimateTokens(THINKING + "Done.".length));
    expect(finished?.completionTokens ?? 0).toBeGreaterThanOrEqual(brokenUsage?.completionTokens ?? Number.POSITIVE_INFINITY);
  });

  it("advisor: a consult finished without usage bills at least as much output as the same stream broken", async () => {
    const consult = async (events: readonly ChatEvent[]): Promise<CallUsage | undefined> => {
      const cost = recordingCost();
      await consultAdvisor({ transport: scriptedTransport([{ events: [...events] }]), model: "alpha/advisor", question: "why?", signal: signal(), billing: { meter: createSpendMeter(), costOf: cost.costOf } });
      return cost.calls()[0];
    };
    const finished = await consult(finishedNoUsage.events);
    const brokenUsage = await consult(broken.events);
    expect(finished?.completionTokens).toBe(estimateTokens(THINKING + "Done.".length));
    expect(finished?.completionTokens ?? 0).toBeGreaterThanOrEqual(brokenUsage?.completionTokens ?? Number.POSITIVE_INFINITY);
  });
});
