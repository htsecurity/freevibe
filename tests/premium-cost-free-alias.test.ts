/**
 * Premium cost round 4 (N4): the default free route `freevibe/agent` counted as paid when live discovery data
 * was missing (its own id has no price and no `:free` suffix), so a free session planned with step 2's
 * cache-friendly steps and kept less history. paidRequest now expands a gateway alias into the candidates it
 * may be served by (AgentSessionOptions.routeCandidates) and prices each. Only the drop mode reads this: the
 * /maxcost ceiling and the $5 checkpoint still treat an alias without a known price as paid.
 * Scripted transport: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { costOfCall } from "../src/agent/session-setup.js";
import { gatewayModelTargets, sessionModelProfile, agentRoutingContext } from "../src/agent/session-window.js";
import { createSpendMeter, isFreeRequest, type CallUsage } from "../src/agent/spend.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Runtime } from "../src/lib/runtime.js";
import { userConfigSchema } from "../src/lib/config.js";
import type { ChatRequest } from "../src/agent/types.js";
import { hostSession, recordingHost, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const signal = (): AbortSignal => new AbortController().signal;
const FREE_WINDOW = 32_768;
const STEPS = 30;
const ALIAS = "freevibe/agent";
/** The app's table: the free providers' models cost nothing, an id it does not know costs something. */
const costOf = (usage: CallUsage): number => (usage.provider === "groq" || usage.provider === "gemini" ? 0 : 0.01);
const freeCandidates = (model: string): readonly string[] => (model === ALIAS ? ["groq/gpt-oss-120b", "gemini/gemini-flash"] : []);
const paidCandidates = (model: string): readonly string[] => (model === ALIAS ? ["groq/gpt-oss-120b", "anthropic/claude-opus"] : []);

const isSummary = (request: ChatRequest): boolean => {
  const last = request.messages.at(-1);
  return typeof last?.content === "string" && last.content.startsWith("Summarize the conversation so far");
};
const withoutUsage = (answer: ScriptAnswer): ScriptAnswer => ({
  ...answer,
  events: answer.events.map((event) => (event.type === "finish" ? { type: "finish", reason: event.reason, text: event.text, toolCalls: event.toolCalls } : event)),
});
const firstCallId = (request: ChatRequest): string | undefined => request.messages.flatMap((message) => (message.role === "assistant" ? (message.tool_calls ?? []) : []))[0]?.id;

describe("N4: a free gateway alias plans like a free request", () => {
  let project: TempProject;
  beforeEach(async () => {
    project = await createTempProject({ "a.txt": "a\n" });
  });
  afterEach(async () => {
    await project.cleanup();
  });

  /** How often the first kept call moved over the last 12 requests of a write-heavy loop on the alias. */
  async function moves(routeCandidates: ((model: string) => readonly string[]) | undefined): Promise<number> {
    let step = 0;
    const content = (n: number): string => Array.from({ length: 400 }, (_, line) => `// ${n}-${line} ${"z".repeat(40)}`).join("\n");
    const transport = scriptedTransport([], (request): ScriptAnswer => {
      if (isSummary(request)) return withoutUsage(textAnswer("groq", ""));
      step += 1;
      if (step > STEPS) return withoutUsage(textAnswer("groq", "done"));
      return withoutUsage(toolAnswer("groq", [{ name: "write_file", args: { path: `w${step}.ts`, content: content(step) }, id: `c${step}` }]));
    });
    const host = recordingHost({ answer: () => ({ kind: "continue" }), permission: () => ({ kind: "allow" }) });
    const session = await hostSession(project.root, transport, host, {
      model: ALIAS, window: () => FREE_WINDOW, stepCap: 200, costOf, mode: "auto-edit", ...(routeCandidates === undefined ? {} : { routeCandidates }),
    });
    await session.runTurn("write all the files", signal());
    const last = transport.requests().filter((request) => !isSummary(request)).slice(-13, -1);
    return last.slice(1).filter((request, i) => firstCallId(request) !== firstCallId(last[i] as ChatRequest)).length;
  }

  it("every candidate free: drops one group per request, like a free model", async () => {
    expect(await moves(freeCandidates)).toBeGreaterThanOrEqual(10);
  });

  it("a paid candidate: drops in steps (paid)", async () => {
    expect(await moves(paidCandidates)).toBeLessThanOrEqual(7);
  });

  it("no candidates known: still paid (unknown price counts as paid)", async () => {
    expect(await moves(undefined)).toBeLessThanOrEqual(7);
  });

  it("the /maxcost ceiling still stops the alias without a known price, even with free candidates", async () => {
    const transport = scriptedTransport([textAnswer("groq", "hi")]);
    const spend = createSpendMeter(0);
    const session = await hostSession(project.root, transport, recordingHost(), { model: ALIAS, costOf, spend, routeCandidates: freeCandidates });
    await session.runTurn("hi", signal());
    expect(transport.requests()).toHaveLength(0);
  });
});

describe("N4: the app's seam prices the bundled agent routes by their candidates", () => {
  /** The bundled catalog with every key present (fixture values) and no live discovery data. */
  async function runtime(): Promise<Runtime> {
    const catalog = await loadCatalogFrom(bundledCatalogDir());
    const keys = Object.fromEntries(
      catalog.providers.flatMap((provider) => [...(provider.keyEnv && !provider.keyOptional ? [provider.keyEnv] : []), ...provider.extraEnv.map((extra) => extra.name)])
        .map((name) => [name, { value: "fixture-value", source: "env" as const }]),
    );
    return { catalog, keys, config: userConfigSchema.parse({ token: "fixture-token-not-a-secret", maxAttempts: 10 }) } as Runtime;
  }

  it("freevibe/agent and freevibe/agent-fast: the profile says not free, every candidate is priced free", async () => {
    const rt = await runtime();
    const gateway = { runtime: () => rt, localInfo: () => undefined, localWindow: () => undefined };
    for (const alias of ["freevibe/agent", "freevibe/agent-fast"]) {
      const freeModel = (model: string): boolean => sessionModelProfile({ model, context: agentRoutingContext(rt, undefined) }).free;
      const targets = gatewayModelTargets(gateway, alias);
      expect(targets.length).toBeGreaterThan(1);
      expect(isFreeRequest([alias], { costOf: costOfCall, freeModel })).toBe(false);
      expect(isFreeRequest(targets, { costOf: costOfCall, freeModel })).toBe(true);
    }
  });
});
