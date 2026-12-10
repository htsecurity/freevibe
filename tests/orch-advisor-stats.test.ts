/**
 * v0.4 orch a5#3: a consult the agent makes through the ask_advisor tool reports what the meter billed,
 * so /stats shows it as an advisor row (before, only the /advisor command did). Scripted transport only.
 */
import { describe, expect, it } from "vitest";
import { helperTools } from "../src/agent/orchestrator/helper-tools.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createSpendMeter, type Billing } from "../src/agent/spend.js";
import { SessionStatsTracker } from "../src/agent/stats.js";
import { createAskAdvisorTool } from "../src/agent/tools/advisor.js";
import type { ChatEvent, HostToolContext, Transport } from "../src/agent/types.js";

describe("ask_advisor and /stats", () => {
  const executor: HostExecutor = { kind: "host", root: "/r", shellLabel: "bash", run: () => Promise.reject(new Error("never")) };
  const ctx: HostToolContext = {
    root: "/r", signal: new AbortController().signal, mode: "ask", outBudgetChars: 8000, executor,
    redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 },
  };
  const ADVISOR = "kilo/nvidia/nemotron-3-ultra-550b-a55b:free";
  const transport: Transport = {
    async *send(): AsyncIterable<ChatEvent> {
      yield { type: "served", provider: "kilo", model: "nvidia/nemotron-3-ultra-550b-a55b:free" } as ChatEvent;
      yield { type: "finish", reason: "stop", text: "check the sign", toolCalls: [], usage: { prompt: 80, completion: 113 } } as ChatEvent;
    },
  };

  it("a consult made through the tool becomes an advisor row", async () => {
    const stats = new SessionStatsTracker();
    const tool = createAskAdvisorTool({
      transport, resolveModel: () => ADVISOR,
      billing: { meter: createSpendMeter(), costOf: () => 0, freeModel: () => true },
      onRequestDone: (event) => stats.recordRequestDone(event, "advisor"),
    });
    const result = await tool.execute({ question: "why -1?" }, ctx);
    expect(result.ok).toBe(true);
    const rows = stats.snapshot({ effort: "medium" }).byModel;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "advisor", requests: 1, promptTokens: 80, completionTokens: 113 });
  });

  it("the shared factory wires the tool's consult to the advisor role", async () => {
    const stats = new SessionStatsTracker();
    const billing: Billing = { meter: createSpendMeter(), costOf: () => 0, freeModel: () => true };
    const tools = helperTools({
      autoAdvisor: true, autoSubtasks: false, transport, billing,
      helpers: { advisor: () => ADVISOR, subtask: () => undefined, advisors: (list) => list, planner: () => undefined },
      sessionModel: () => "kilo/meta/muse-ember-1.1:free", loopAdvisors: () => [], emit: () => undefined,
      onHelperRequest: (event, role) => stats.recordRequestDone(event, role),
      child: { executor, transport, globalSecrets: [], lang: "en", askPermission: () => Promise.resolve({ kind: "deny" }) },
    });
    expect(tools.map((tool) => tool.name)).toEqual(["ask_advisor"]);
    await tools[0]?.execute({ question: "why -1?" }, ctx);
    expect(stats.snapshot({ effort: "medium" }).byModel).toMatchObject([{ role: "advisor", requests: 1 }]);
  });
});
