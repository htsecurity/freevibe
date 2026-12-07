/**
 * A3 item 2: the automatic advisor on a loop gets the turn's objective, the recent calls and the attempt
 * ledger; a failing advisor falls back to the next one, then to the main model without tools, and the
 * user is told when no advisor answered.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { advisorCandidates } from "../src/agent/orchestrator/fallback-chain.js";
import type { ChatRequest } from "../src/agent/types.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { errorAnswer, hostSession, recordingHost, recordingRunner, scriptedTransport, textAnswer, toolAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
});

afterEach(async () => {
  await project.cleanup();
});

const signal = (): AbortSignal => new AbortController().signal;
const MAIN = "or/main-model";
const OBJECTIVE = "Make the scene compile with the new decorators";

function compilerRunner() {
  let runs = 0;
  return {
    ...recordingRunner(),
    run: async () => {
      runs += 1;
      const output = `[vite:esbuild] Transform failed with 1 error:\n/project/src/scene-${runs}.tsx:5:0: ERROR: Decorators are not valid here\n`;
      return { exitCode: 1, timedOut: false, interrupted: false, output, droppedBytes: 0, ms: 100 };
    },
  };
}

/** Three builds trigger the loop detector; advisor requests are answered by `advise`; the rest end the turn. */
function loopTransport(advise: (request: ChatRequest) => ScriptAnswer) {
  let builds = 0;
  const commands = ["npm run build", "npx vite build", "npm exec vite build"];
  return scriptedTransport([], (request) => {
    if (request.tools === undefined) return advise(request);
    const command = commands[builds];
    builds += 1;
    return command === undefined ? textAnswer("or", "Fixed the decorator.") : toolAnswer("or", [{ name: "run_command", args: { command } }]);
  });
}

const userText = (request: ChatRequest): string => request.messages.filter((m) => m.role === "user").map((m) => String(m.content)).join("\n");

describe("automatic advisor on a loop", () => {
  it("sends the turn objective, the last calls with their exit code and first error line", async () => {
    const transport = loopTransport(() => textAnswer("adv", "1. Use the legacy decorators flag."));
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: MAIN, runner: compilerRunner(), advisorModels: () => ["adv/one"] });
    await session.runTurn(OBJECTIVE, signal());
    const advisorRequests = transport.requests().filter((request) => request.tools === undefined);
    expect(advisorRequests).toHaveLength(1);
    const text = userText(advisorRequests[0] as ChatRequest);
    expect(text).toContain(OBJECTIVE);
    expect(text).toContain("npm exec vite build");
    expect(text).toContain("exit 1");
    expect(text).toContain("Decorators are not valid here");
    expect(host.events()).toContainEqual(expect.objectContaining({ type: "advisor", model: "adv/adv-model" }));
  });

  it("a 429 from the first advisor falls back to the next one", async () => {
    const transport = loopTransport((request) => request.model === "adv/one"
      ? errorAnswer({ kind: "rate_limited", retryAfterMs: 30_000, attempts: [] })
      : textAnswer("adv", "Try the other flag."));
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: MAIN, runner: compilerRunner(), advisorModels: () => ["adv/one", "adv/two"] });
    await session.runTurn(OBJECTIVE, signal());
    expect(transport.requests().filter((r) => r.tools === undefined).map((r) => r.model)).toEqual(["adv/one", "adv/two"]);
    expect(host.notices().filter((n) => n.kind === "advisor-unavailable")).toEqual([]);
    expect(host.notices()).toContainEqual(expect.objectContaining({ kind: "loop-detected", advisorUsed: "adv/adv-model" }));
  });

  it("when every advisor fails the main model reflects without tools, and the user sees «advisor unavailable (429)»", async () => {
    const transport = loopTransport((request) => request.model === MAIN
      ? textAnswer("or", "Reflection: stop rebuilding, read the config.")
      : errorAnswer({ kind: "rate_limited", retryAfterMs: 30_000, attempts: [] }));
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: MAIN, runner: compilerRunner(), advisorModels: () => ["adv/one"] });
    await session.runTurn(OBJECTIVE, signal());
    const noTools = transport.requests().filter((r) => r.tools === undefined);
    expect(noTools.map((r) => r.model)).toEqual(["adv/one", MAIN]);
    expect(host.notices()).toContainEqual({ kind: "advisor-unavailable", reason: "429", fallback: MAIN });
    const note = session.history().find((entry) => entry.role === "note");
    expect(note?.role === "note" ? note.text : "").toContain("stop rebuilding");
  });

  it("when nothing answers, the notice still says so and the turn goes on", async () => {
    const transport = loopTransport(() => errorAnswer({ kind: "rate_limited", attempts: [] }));
    const host = recordingHost();
    const session = await hostSession(project.root, transport, host, { model: MAIN, runner: compilerRunner(), advisorModels: () => ["adv/one"] });
    expect((await session.runTurn(OBJECTIVE, signal())).stoppedBy).toBe("done");
    expect(host.notices()).toContainEqual({ kind: "advisor-unavailable", reason: "429" });
  });
});

function live(ref: string, vendor: string, general: number, extra: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const modelId = ref.split("/").slice(1).join("/");
  return {
    ref, providerId: "openrouter", providerName: "OpenRouter", modelId, displayName: modelId,
    inputPer1M: 0.2, outputPer1M: 1, isFree: false, contextLength: 200_000, supportsTools: true, isChinese: false,
    quality: general, speed: 50, keyState: "key", vendor, general, coding: general, confidence: 1, capabilitySource: "measured",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: true, ...extra,
  };
}

describe("advisor candidates", () => {
  const coder = "openrouter/nvidia/big";
  const models = [
    live(coder, "nvidia", 40),
    live("openrouter/google/tiny", "google", 20, { inputPer1M: 0.01, outputPer1M: 0.02 }),
    live("openrouter/nvidia/other", "nvidia", 50),
    live("openrouter/z-ai/glm", "z-ai", 42, { inputPer1M: 0.3, outputPer1M: 1.2 }),
    live("openrouter/anthropic/haiku", "anthropic", 45, { inputPer1M: 0.1, outputPer1M: 0.5 }),
  ];

  it("prefers other families at least as good as the coder, cheapest first, and keeps the advisor role last", () => {
    expect(advisorCandidates({ coder, liveModels: models, advisor: "openrouter/google/tiny", prefs: {} }))
      .toEqual(["openrouter/anthropic/haiku", "openrouter/z-ai/glm", "openrouter/google/tiny"]);
  });

  it("a free-only user only gets free advisors", () => {
    const free = live("openrouter/qwen/free:free", "qwen", 41, { isFree: true, inputPer1M: 0, outputPer1M: 0 });
    expect(advisorCandidates({ coder, liveModels: [...models, free], prefs: { preference: "free-first" } })).toEqual(["openrouter/qwen/free:free"]);
  });
});
