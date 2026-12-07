/**
 * Slice A (security audit 2026-12-07 §1c): free never goes paid unasked. From a free session with no
 * spend cap above $0, ask_advisor never sends to a paid advisor and run_subtask never runs a paid model
 * (the agent's own pick included): a free alternative is used when there is one, else the tool refuses
 * and nothing is sent. A paid session, or one with a /maxcost cap, keeps today's behaviour.
 * Scripted transport and stub child runner only: no model calls.
 */
import { describe, expect, it } from "vitest";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import { createSpendMeter, type Billing } from "../src/agent/spend.js";
import { createAskAdvisorTool } from "../src/agent/tools/advisor.js";
import { createRunSubtaskTool, type SubtaskRole } from "../src/agent/tools/subtask.js";
import type { AgentEvent, AnswerOrigin, ChatEvent, ChatRequest, HostToolContext, Transport } from "../src/agent/types.js";

const FREE_SESSION = "openrouter/qwen/qwen3-coder:free";
const PAID_SESSION = "anthropic/claude-sonnet-x";
const PAID = "anthropic/claude-opus-x";
const FREE_ADVISOR = "openrouter/z-ai/glm-5:free";
const FREE_WORKER = "openrouter/nvidia/nemotron:free";

const executor: HostExecutor = { kind: "host", root: "/r", shellLabel: "bash", run: () => Promise.reject(new Error("never")) };
const origin: AnswerOrigin = { provider: "openrouter", model: "qwen/qwen3-coder:free" };
const ctx: HostToolContext = {
  root: "/r", signal: new AbortController().signal, mode: "ask", outBudgetChars: 8000, executor,
  redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 },
};

function billing(ceiling?: number): Billing {
  return { meter: createSpendMeter(ceiling), costOf: (usage) => (usage.model.endsWith(":free") ? 0 : 0.01), freeModel: (model) => model.endsWith(":free") };
}

function recordingTransport(): { readonly transport: Transport; readonly sent: () => readonly string[] } {
  const sent: string[] = [];
  const transport: Transport = {
    async *send(request: ChatRequest): AsyncIterable<ChatEvent> {
      sent.push(request.model);
      yield { type: "finish", reason: "stop", text: "use a smaller diff", toolCalls: [] };
    },
  };
  return { transport, sent: () => sent };
}

function advisorTool(options: { readonly session: string; readonly role: string; readonly alternatives?: readonly string[]; readonly ceiling?: number }) {
  const recorder = recordingTransport();
  const tool = createAskAdvisorTool({
    transport: recorder.transport, resolveModel: () => options.role, billing: billing(options.ceiling),
    sessionModel: () => options.session, alternatives: () => options.alternatives ?? [],
  });
  return { tool, sent: recorder.sent };
}

describe("ask_advisor from a free session", () => {
  it("audit probe: with no cap and no free advisor, a paid advisor gets nothing and the tool says why", async () => {
    const { tool, sent } = advisorTool({ session: FREE_SESSION, role: PAID });
    const prepared = await tool.prepare({ question: "why does it loop?" }, ctx, origin);
    expect(prepared.refusal).toMatch(/paid/u);
    const result = await tool.execute({ question: "why does it loop?" }, ctx);
    expect(result.ok).toBe(false);
    expect(result.content).toMatch(/paid/u);
    expect(result.summary?.es).toMatch(/de pago/u);
    expect(sent()).toEqual([]);
  });

  it("asks a free advisor instead when there is one", async () => {
    const { tool, sent } = advisorTool({ session: FREE_SESSION, role: PAID, alternatives: [PAID, FREE_ADVISOR] });
    expect((await tool.prepare({ question: "q" }, ctx, origin)).refusal).toBeUndefined();
    const result = await tool.execute({ question: "q" }, ctx);
    expect(result.ok).toBe(true);
    expect(sent()).toEqual([FREE_ADVISOR]);
  });

  it("a free advisor role is asked as before", async () => {
    const { tool, sent } = advisorTool({ session: FREE_SESSION, role: FREE_ADVISOR, alternatives: [PAID] });
    await tool.execute({ question: "q" }, ctx);
    expect(sent()).toEqual([FREE_ADVISOR]);
  });

  it("with a /maxcost cap above $0 the paid advisor is asked (the cap still applies)", async () => {
    const { tool, sent } = advisorTool({ session: FREE_SESSION, role: PAID, ceiling: 5 });
    await tool.execute({ question: "q" }, ctx);
    expect(sent()).toEqual([PAID]);
  });

  it("a paid session keeps its paid advisor", async () => {
    const { tool, sent } = advisorTool({ session: PAID_SESSION, role: PAID });
    await tool.execute({ question: "q" }, ctx);
    expect(sent()).toEqual([PAID]);
  });
});

function subtaskTool(options: { readonly session: string; readonly roleModel: string | undefined; readonly ceiling?: number }) {
  const ran: string[] = [];
  const events: AgentEvent[] = [];
  const tool = createRunSubtaskTool({
    resolveModel: (_role: SubtaskRole, override?: string) => override ?? options.roleModel,
    billing: billing(options.ceiling), sessionModel: () => options.session,
    emit: (event) => events.push(event),
    runChild: async ({ model }) => {
      ran.push(model);
      return { ok: true, model, output: "found it", requests: 1 };
    },
  });
  return { tool, ran: () => ran, events: () => events };
}

describe("run_subtask from a free session", () => {
  it("audit probe: a paid model the agent names is not run; the free worker role runs it and the result says so", async () => {
    const { tool, ran } = subtaskTool({ session: FREE_SESSION, roleModel: FREE_WORKER });
    const args = { role: "explore" as const, task: "find the bug", model: PAID };
    expect((await tool.prepare(args, ctx, origin)).refusal).toBeUndefined();
    const result = await tool.execute(args, ctx);
    expect(ran()).toEqual([FREE_WORKER]);
    expect(result.content).toContain(PAID);
    expect(result.content).toMatch(/paid/u);
  });

  it("falls back to the free session model when the worker role is paid too", async () => {
    const { tool, ran } = subtaskTool({ session: FREE_SESSION, roleModel: PAID });
    await tool.execute({ role: "review", task: "review the diff", model: PAID }, ctx);
    expect(ran()).toEqual([FREE_SESSION]);
  });

  it("never announces or starts the paid model", async () => {
    const { tool, ran, events } = subtaskTool({ session: FREE_SESSION, roleModel: FREE_WORKER });
    await tool.execute({ role: "explore", task: "t", model: PAID }, ctx);
    expect(ran()).not.toContain(PAID);
    expect(events().flatMap((event) => (event.type === "subtask-start" ? [event.model] : []))).toEqual([FREE_WORKER]);
  });

  it("with a cap above $0, or from a paid session, the named model runs as before", async () => {
    const capped = subtaskTool({ session: FREE_SESSION, roleModel: FREE_WORKER, ceiling: 5 });
    await capped.tool.execute({ role: "explore", task: "t", model: PAID }, ctx);
    expect(capped.ran()).toEqual([PAID]);
    const paid = subtaskTool({ session: PAID_SESSION, roleModel: FREE_WORKER });
    await paid.tool.execute({ role: "explore", task: "t", model: PAID }, ctx);
    expect(paid.ran()).toEqual([PAID]);
  });
});

describe("privacy first, then the paid gate", () => {
  it("a free no-train session's training advisor is rewritten to the private route, which is paid: nothing is sent", async () => {
    const { helperModels } = await import("../src/app/helper-models.js");
    const { catalog } = await import("./app-views-fixtures.js");
    const { testConfig } = await import("./helpers/fixtures.js");
    const session = "cloudflare/llama-x";
    const cloudflare = { CLOUDFLARE_API_KEY: { value: "test-cf", source: "env" as const }, CLOUDFLARE_ACCOUNT_ID: { value: "acct", source: "env" as const } };
    const helpers = helperModels({ sessionModel: () => session, runtime: () => ({ catalog, config: testConfig(), keys: cloudflare }), resolveRole: () => "gemini/gemini-x-flash" });
    expect(helpers.advisor()).toBe("freevibe/agent-private");
    const recorder = recordingTransport();
    const free: Billing = { ...billing(), freeModel: (model) => model === session || model.endsWith(":free") };
    const tool = createAskAdvisorTool({ transport: recorder.transport, resolveModel: helpers.advisor, billing: free, sessionModel: () => session });
    const result = await tool.execute({ question: "q" }, ctx);
    expect(result.ok).toBe(false);
    expect(recorder.sent()).toEqual([]);
  });
});
