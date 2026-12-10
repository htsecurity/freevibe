/**
 * v0.4 orch a5#0: `-p` registers the helper tools the app has (ask_advisor, run_subtask) when the saved
 * team switches them on, and the system prompt names only the tools that are really registered.
 * Mock upstream only: no model calls.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHostExecutor } from "../src/agent/exec/host-executor.js";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { runHeadless, type HeadlessTeam } from "../src/agent/headless.js";
import { orchestrationNote } from "../src/agent/orchestrator/orchestration-note.js";
import type { AgentEvent } from "../src/agent/types.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

interface Seen {
  readonly tools: readonly string[];
  readonly system: string;
}

type Reply = (body: Record<string, unknown>) => unknown;

async function headlessRun(team: HeadlessTeam | undefined, reply: Reply = () => chatJson("Done"), extra: { readonly maxRequests?: number } = {}): Promise<{ readonly seen: readonly Seen[]; readonly events: readonly AgentEvent[]; readonly code: number }> {
  const project = await createTempProject({ "a.ts": "export const a = 1;\n" });
  cleanup.push(project.cleanup);
  const seen: Seen[] = [];
  const upstream = await startMockUpstream(({ body }, res) => {
    const tools = (body.tools as Array<{ function: { name: string } }> | undefined) ?? [];
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    seen.push({ tools: tools.map((tool) => tool.function.name), system: String(messages.find(({ role }) => role === "system")?.content ?? "") });
    replyJson(res, 200, reply(body));
  });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  const executor = await createHostExecutor({ root: project.root, providerEnvNames: [], secretValues: gateway.secrets() });
  const events: AgentEvent[] = [];
  const result = await runHeadless({ executor, gateway, lang: "en", prompt: "Say done.", ...(team ? { team } : {}), ...extra, emit: (event) => { events.push(event); } });
  return { seen, events, code: result.code };
}

describe("orchestration note", () => {
  it("names only the tools that are registered", () => {
    const webOnly = orchestrationNote(["web_search", "web_fetch"]) ?? "";
    expect(webOnly).toContain("web_search/web_fetch");
    expect(webOnly).not.toContain("run_subtask");
    expect(webOnly).not.toContain("ask_advisor");
    expect(orchestrationNote(["run_subtask"])).toContain("run_subtask");
    expect(orchestrationNote(["run_subtask"])).not.toContain("ask_advisor");
    expect(orchestrationNote([])).toBeUndefined();
  });

  it("keeps the full text when every helper is there", () => {
    expect(orchestrationNote(["web_search", "web_fetch", "ask_advisor", "run_subtask"])).toBe(
      "<orchestration>\nUse run_subtask (role: explore/implement/test/review) to offload codebase scanning or subtasks to fast worker models. Use ask_advisor for quick architecture/debugging sanity checks. Use web_search/web_fetch for live docs.\n</orchestration>",
    );
  });
});

describe("headless -p helper tools", () => {
  it("without a team, the model is neither given nor told about run_subtask and ask_advisor", async () => {
    const { seen, code } = await headlessRun(undefined);
    expect(code).toBe(0);
    expect(seen[0]?.tools).toContain("web_search");
    expect(seen[0]?.tools).not.toContain("run_subtask");
    expect(seen[0]?.tools).not.toContain("ask_advisor");
    expect(seen[0]?.system).not.toContain("run_subtask");
    expect(seen[0]?.system).not.toContain("ask_advisor");
  });

  it("with the saved team on, both helper tools are registered and named in the prompt", async () => {
    const { seen, code } = await headlessRun({ roles: { advisor: "alpha/alpha-model", worker: "alpha/alpha-model" }, autoAdvisor: true, autoSubtasks: true });
    expect(code).toBe(0);
    expect(seen[0]?.tools).toEqual(expect.arrayContaining(["run_subtask", "ask_advisor", "web_search", "web_fetch"]));
    expect(seen[0]?.system).toContain("run_subtask");
    expect(seen[0]?.system).toContain("ask_advisor");
  });

  it("/advisor off and /subtasks off are respected one by one", async () => {
    const { seen } = await headlessRun({ roles: { advisor: "alpha/alpha-model" }, autoAdvisor: true, autoSubtasks: false });
    expect(seen[0]?.tools).toContain("ask_advisor");
    expect(seen[0]?.tools).not.toContain("run_subtask");
    expect(seen[0]?.system).not.toContain("run_subtask");
  });
});

/** A tool-call answer in the OpenAI shape (the mock upstream's way to keep a run going). */
function toolCalls(list: ReadonlyArray<{ readonly name: string; readonly args: unknown }>): unknown {
  return {
    id: "chatcmpl-test", object: "chat.completion", created: 0, model: "mock",
    choices: [{ index: 0, message: { role: "assistant", tool_calls: list.map(({ name, args }, index) => ({ id: `call-${name}-${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
  };
}

describe("headless -p --max-requests (review sec-agent 0)", () => {
  const CAP = 10;
  const TEAM: HeadlessTeam = { roles: { advisor: "alpha/alpha-model", worker: "alpha/alpha-model" }, autoAdvisor: true, autoSubtasks: true };

  it("registers no helper tool, so every upstream request counts against the cap", async () => {
    let asked = 0;
    // A model that delegates on every request for as long as it is given tools (a new grep each time).
    const greedy: Reply = (body) => {
      asked += 1;
      const tools = (body.tools as readonly unknown[] | undefined) ?? [];
      if (tools.length === 0) return chatJson("Wrapped up");
      return toolCalls([
        { name: "run_subtask", args: { role: "explore", task: `CHILD-TASK ${asked}: look around` } },
        { name: "ask_advisor", args: { question: `ADVISOR-Q ${asked}` } },
        { name: "grep", args: { pattern: `needle${asked}` } },
      ]);
    };
    const { seen, code } = await headlessRun(TEAM, greedy, { maxRequests: CAP });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.length).toBeLessThanOrEqual(CAP);
    for (const request of seen) {
      expect(request.tools).not.toContain("run_subtask");
      expect(request.tools).not.toContain("ask_advisor");
      expect(request.system).not.toContain("run_subtask");
      expect(request.system).not.toContain("ask_advisor");
    }
    expect(code).toBe(6);
  });

  it("without the cap the same team still gets both helpers", async () => {
    const { seen } = await headlessRun(TEAM);
    expect(seen[0]?.tools).toEqual(expect.arrayContaining(["run_subtask", "ask_advisor"]));
  });
});
