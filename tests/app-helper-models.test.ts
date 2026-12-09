/**
 * Helper models (advisor, subtasks, the loop's own advisor consult) on a local-only or private session
 * (review: /privacidad "Usar solo Ollama" promised requests stay local while helpers used the cloud).
 */
import { describe, expect, it } from "vitest";
import { createAskAdvisorTool } from "../src/agent/tools/advisor.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { ChatEvent, ChatRequest, HostToolContext, Transport } from "../src/agent/types.js";
import { helperModels } from "../src/app/helper-models.js";
import type { Runtime } from "../src/lib/runtime.js";
import { catalog } from "./app-views-fixtures.js";
import { testConfig } from "./helpers/fixtures.js";

const runtime: Runtime = { catalog, config: testConfig({ localModel: "qwen3-coder:30b" }), keys: {} };
const CLOUD_TRAINER = "gemini/gemini-4-flash";
const CLOUD_PRIVATE = "anthropic/claude-haiku-5.5";
const LOCAL = "ollama/qwen3-coder:30b";

const resolvers = (sessionModel: string, roleModel: string | undefined) =>
  helperModels({ sessionModel: () => sessionModel, runtime: () => runtime, resolveRole: () => roleModel, localInfo: () => ({ capabilities: ["completion", "tools"] }) });

describe("helper models follow a local-only session", () => {
  it.each(["freevibe/agent-local", LOCAL])("on %s a cloud advisor or worker is routed to the local model", (session) => {
    const helpers = resolvers(session, CLOUD_TRAINER);
    expect(helpers.advisor()).toBe("freevibe/agent-local");
    expect(helpers.subtask("explore")).toBe("freevibe/agent-local");
    expect(helpers.subtask("review", CLOUD_PRIVATE)).toBe("freevibe/agent-local");
  });

  it("keeps a local helper model as it is", () => {
    expect(resolvers("freevibe/agent-local", LOCAL).advisor()).toBe(LOCAL);
  });

  it("on /privado a helper whose provider may train on the data goes through the private route", () => {
    const helpers = resolvers("freevibe/agent-private", CLOUD_TRAINER);
    expect(helpers.advisor()).toBe("freevibe/agent-private");
    expect(resolvers("freevibe/agent-private", CLOUD_PRIVATE).advisor()).toBe(CLOUD_PRIVATE);
  });

  it("changes nothing on an ordinary cloud session", () => {
    const helpers = resolvers("openrouter/zenith/nova-7", CLOUD_TRAINER);
    expect(helpers.advisor()).toBe(CLOUD_TRAINER);
    expect(helpers.subtask("explore", CLOUD_PRIVATE)).toBe(CLOUD_PRIVATE);
  });

  it("the loop's ordered advisors stay local on a local-only session and private on /privado", () => {
    const candidates = [CLOUD_TRAINER, CLOUD_PRIVATE, LOCAL];
    expect(resolvers("freevibe/agent-local", undefined).advisors(candidates)).toEqual(["freevibe/agent-local", LOCAL]);
    expect(resolvers("freevibe/agent-private", undefined).advisors(candidates)).toEqual(["freevibe/agent-private", CLOUD_PRIVATE, LOCAL]);
    expect(resolvers("openrouter/zenith/nova-7", undefined).advisors(candidates)).toEqual(candidates);
  });

  it("the real ask_advisor tool sends a local session's question to the local route, not the cloud", async () => {
    const sent: string[] = [];
    const transport: Transport = {
      async *send(request: ChatRequest): AsyncIterable<ChatEvent> {
        sent.push(request.model);
        yield { type: "finish", reason: "stop", text: "use a smaller diff", toolCalls: [] };
      },
    };
    const tool = createAskAdvisorTool({ transport, resolveModel: resolvers("freevibe/agent-local", CLOUD_TRAINER).advisor });
    const executor: HostExecutor = { kind: "host", root: "/p", shellLabel: "bash", run: () => Promise.reject(new Error("never runs")) };
    const context: HostToolContext = {
      root: "/p", signal: new AbortController().signal, mode: "ask", outBudgetChars: 8_000, executor,
      redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 },
    };
    await tool.execute({ question: "why does the test fail?" }, context);
    expect(sent).toEqual(["freevibe/agent-local"]);
  });
});

describe("the /plan-uso planner follows the session's privacy (§0.2-6, T-PEND-5 part)", () => {
  it("keeps the plan's own planner candidate on an ordinary session", () => {
    expect(resolvers("openrouter/zenith/nova-7", undefined).planner(CLOUD_TRAINER)).toBe(CLOUD_TRAINER);
  });

  it("routes a training candidate through the private route on /privado and the local route on a local session", () => {
    expect(resolvers("freevibe/agent-private", undefined).planner(CLOUD_TRAINER)).toBe("freevibe/agent-private");
    expect(resolvers("freevibe/agent-private", undefined).planner(CLOUD_PRIVATE)).toBe(CLOUD_PRIVATE);
    expect(resolvers("freevibe/agent-local", undefined).planner(CLOUD_PRIVATE)).toBe("freevibe/agent-local");
  });

  it("with no candidate at all, uses the session's own advisor (kept private), never nothing-checked", () => {
    expect(resolvers("freevibe/agent-private", CLOUD_TRAINER).planner(undefined)).toBe("freevibe/agent-private");
    expect(resolvers("openrouter/zenith/nova-7", undefined).planner(undefined)).toBeUndefined();
  });
});
