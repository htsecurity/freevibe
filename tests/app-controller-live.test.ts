import { afterEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AgentEvent, ToolResult } from "../src/agent/types.js";
import { readAppState } from "../src/app/app-state.js";
import { AppController } from "../src/app/controller.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { compact } from "../src/app/views/format.js";
import { setLang } from "../src/lib/lang.js";
import type { SafeText } from "../src/lib/safe-text.js";
import type { LiveState, Screen } from "../src/tui/screen.js";
import { EMPTY_LIVE } from "../src/tui/screen.js";
import { hostSession, scriptedTransport, servedEvent, textAnswer, type ScriptAnswer } from "./helpers/agent-fixtures.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";
import { stripSgr } from "./helpers/fake-tty.js";
import { lineGlyphs } from "./helpers/line-glyphs.js";
import { createTempProject } from "./helpers/temp-project.js";

/**
 * The controller with a real agent session on a scripted transport and a fake screen that records
 * what is committed and what the live area shows. No network: the catalog points at a closed port.
 */

const cleanup: Array<() => Promise<void>> = [];
/** The controller's glyphs on this machine: ASCII in line mode on win32 (CI), Unicode elsewhere. */
const G = lineGlyphs();
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

interface FakeScreen extends Screen {
  readonly committed: string[];
  /** Every status line the live area showed, in order (plain text). */
  readonly statuses: string[];
  live(): LiveState;
}

function fakeScreen(columns: number): FakeScreen {
  const committed: string[] = [];
  const statuses: string[] = [];
  let live: LiveState = EMPTY_LIVE;
  const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
  return {
    kind: "line",
    committed,
    statuses,
    live: () => live,
    columns: () => columns,
    start: () => undefined,
    stop: () => undefined,
    commit: (lines: readonly SafeText[]) => { committed.push(...lines.map((line) => stripSgr(line))); },
    setLive: (state) => {
      live = state;
      const status = state.status === undefined ? undefined : stripSgr(state.status);
      if (status && statuses.at(-1) !== status) statuses.push(status);
    },
    readInput: never,
    choose: never,
    readLine: () => Promise.resolve(undefined),
    suspend: () => Promise.resolve(),
    resume: () => undefined,
    onInterrupt: () => () => undefined,
    onResize: () => () => undefined,
  };
}

interface HarnessOptions {
  /** What gateway.localWindow() reports (the local num_ctx); undefined until it is read. */
  readonly localWindow?: number;
  /** The session's model ref. */
  readonly model?: string;
}

async function harness(answers: readonly ScriptAnswer[] = [textAnswer("alpha", "Hecho.")], options: HarnessOptions = {}): Promise<{ controller: AppController; screen: FakeScreen; root: string }> {
  setLang("es");
  const project = await createTempProject({ "src/a.ts": "export const a = 1;\n" });
  cleanup.push(project.cleanup);
  const closed = "http://127.0.0.1:9/v1";
  const embedded = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: closed, beta: closed }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(embedded.close);
  const gateway = "localWindow" in options ? { ...embedded, localWindow: () => options.localWindow, refreshLocalWindow: () => Promise.resolve() } : embedded;
  const screen = fakeScreen(80);
  const controller = new AppController({ gateway, screen, root: project.root, displayRoot: "~/p", chatOnly: false, subfolder: false, state: await readAppState() });
  const writer = controller.store.start(project.root);
  controller.writer = writer;
  controller.session = await hostSession(project.root, scriptedTransport(answers), {
    emit: (event) => controller.emit(event),
    askPermission: () => Promise.resolve({ kind: "deny" }),
    ask: () => Promise.resolve({ kind: "stop" }),
  }, { writer, ...(options.model ? { model: options.model } : {}) });
  cleanup.push(async () => { controller.session.close(); await writer.flush(); });
  return { controller, screen, root: project.root };
}

function failedCommand(text: string, exitCode: number, output: string): AgentEvent {
  const result: ToolResult = { content: output, ok: false, summary: { en: "exit 1", es: "salida 1" }, fullOutput: output, command: { text, exitCode, ms: 10 } };
  return { type: "tool-end", callId: "c1", name: "run_command", result, declined: false };
}

describe("controller: turn-end handoff block", () => {
  it("stores objective, files, last failing command and how the turn ended in the session file", async () => {
    const { controller } = await harness();
    controller.emit(failedCommand("npm test", 1, "FAIL a.test.ts\nError: expected 1 to be 2\n"));
    await controller.turn("Haz un video de 30 s con el logo");
    await controller.writer?.flush();

    const loaded = await controller.store.load(controller.writer?.id ?? "");
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.session.handoff).toMatchObject({
      objective: "Haz un video de 30 s con el logo",
      files: [],
      failing: { command: "npm test", error: "Error: expected 1 to be 2" },
      ended: "done",
    });
  });

  it("/continuar resumes the previous session and prints its handoff block", async () => {
    const { controller, screen, root } = await harness();
    await controller.turn("Haz un video de 30 s con el logo");
    await controller.writer?.flush();
    const previousId = controller.writer?.id;

    controller.writer = controller.store.start(root); // a fresh session that has written nothing yet
    controller.open = () => Promise.resolve(); // keep the scripted session: open() builds a real one
    screen.committed.length = 0;
    expect(await controller.continueLatest()).toBe(true);
    const text = screen.committed.join("\n");
    expect(text).toContain(`${G.prompt} Haz un video de 30 s con el logo`);
    expect(text).toContain(` ${G.result} Retomas: «Haz un video de 30 s con el logo»`);
    expect(text).toContain("   Final        completado");
    const sessions = await controller.store.list(root);
    expect(sessions[0]?.id).toBe(previousId);
  });
});

describe("controller: live write progress", () => {
  it("shows «✎ escribiendo src/app.ts… 4,1 kB» while the call streams, then clears it", async () => {
    const { controller, screen } = await harness();
    controller.emit({ type: "tool-progress", index: 0, name: "write_file", chars: 40 });
    expect(stripSgr(screen.live().status ?? "")).toBe(`${G.write} escribiendo… 40 B`);
    expect(screen.live().spinning).toBe(false);
    controller.emit({ type: "tool-progress", index: 0, name: "write_file", chars: 4_130, path: "src/app.ts" });
    expect(stripSgr(screen.live().status ?? "")).toBe(`${G.write} escribiendo src/app.ts… 4,1 kB`);
    controller.emit({ type: "tool-start", call: { id: "c1", name: "write_file", args: "{}" }, name: "write_file" });
    expect(screen.live().status).toBeUndefined();
  });

  it("clears the line when the answer completes, even if the call never starts", async () => {
    const { controller, screen } = await harness();
    controller.emit({ type: "tool-progress", index: 0, name: "write_file", chars: 400, path: "a.ts" });
    controller.emit({ type: "request-done", origin: { provider: "alpha", model: "m" }, promptTokens: 1, completionTokens: 1, estimated: false, reasoningChars: 0, latencyMs: 5, cachedTokens: 0 });
    expect(screen.live().status).toBeUndefined();
  });

  it("gets the progress events from the stream through the agent loop", async () => {
    const answer: ScriptAnswer = {
      events: [
        servedEvent("alpha"),
        { type: "tool-progress", index: 0, name: "write_file", chars: 12 },
        { type: "tool-progress", index: 0, name: "write_file", chars: 2_048, path: "src/app.ts" },
        { type: "text", text: "Hecho." },
        { type: "finish", reason: "stop", text: "Hecho.", toolCalls: [], usage: { prompt: 10, completion: 2 } },
      ],
    };
    const { controller, screen } = await harness([answer]);
    await controller.turn("Escribe src/app.ts");
    expect(screen.statuses).toContain(`${G.write} escribiendo… 12 B`);
    expect(screen.statuses).toContain(`${G.write} escribiendo src/app.ts… 2,0 kB`);
    expect(screen.live().status).toBeUndefined();
  });

  it("redacts and strips the streamed path before it reaches the screen", async () => {
    const { controller, screen } = await harness();
    controller.emit({ type: "tool-progress", index: 0, name: "write_file", chars: 10, path: "src/\u001b[2Jx.ts" });
    expect(screen.live().status ?? "").not.toContain("\u001b[2J");
  });
});

describe("controller: live status names the model once, as the status bar does (F5)", () => {
  const nemotron: LiveModelInfo = {
    ref: "alpha/nvidia/nemotron-3.5-super-vl:free", providerId: "alpha", providerName: "alpha", modelId: "nvidia/nemotron-3.5-super-vl:free", displayName: "NVIDIA: Nemotron 3.5 Super VL (free)",
    inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 200_000, supportsTools: true, isChinese: false, quality: 0, speed: 0,
    keyState: "key", vendor: "nvidia", general: 0, coding: 0, confidence: 0, capabilitySource: "none",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
  };

  it("waiting and thinking use the live display name and leave the Esc hint to the status bar", async () => {
    const { controller, screen } = await harness();
    controller.liveModels = [nemotron];
    controller.emit({ type: "attempt", n: 1, provider: "alpha", model: "nvidia/nemotron-3.5-super-vl:free" });
    // v0.6.0: the provider by its catalog name (ALPHA in the test catalog, Kilo for kilo), never its id.
    expect(stripSgr(screen.live().status ?? "")).toBe("esperando a ALPHA › Nemotron 3.5 Super VL · 0 s");
    controller.emit({ type: "reasoning", chars: 147 });
    expect(stripSgr(screen.live().status ?? "")).toBe("pensando… 147 car. · Nemotron 3.5 Super VL · 0 s");
  });
});

describe("controller: the footer names the chosen model (Task 9)", () => {
  it("after another model answered, the footer keeps the chosen model's display name, as /modelo does", async () => {
    const { controller, screen } = await harness([], { model: "alpha/acme/mx-7:free" });
    const info = (providerId: string, modelId: string, displayName: string): LiveModelInfo => ({
      ref: `${providerId}/${modelId}`, providerId, providerName: providerId, modelId, displayName,
      inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 128_000, supportsTools: true, isChinese: false, quality: 0, speed: 0,
      keyState: "key", vendor: "x", general: 0, coding: 0, confidence: 0, capabilitySource: "none",
      isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
    });
    controller.liveModels = [info("alpha", "acme/mx-7:free", "Acme: Orchid Coder (free)"), info("beta", "other-model", "Other Model")];
    controller.render();
    const footer = (): string => stripSgr(screen.live().footer.join(" "));
    expect(footer()).toContain("Preguntar · Orchid Coder · /ayuda");
    controller.emit({ type: "answer", origin: { provider: "beta", model: "other-model" }, privacy: "unknown" });
    controller.render();
    expect(footer()).toContain("Preguntar · Orchid Coder · /ayuda");
    expect(footer()).not.toMatch(/Other Model|beta|Mx/u);
  });
});

describe("controller: context meter", () => {
  const liveModel = (providerId: string, modelId: string, contextLength: number, keyState: LiveModelInfo["keyState"]): LiveModelInfo => ({
    ref: `${providerId}/${modelId}`, providerId, providerName: providerId, modelId, displayName: modelId,
    inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength, supportsTools: true, isChinese: false, quality: 0, speed: 0,
    keyState, vendor: "qwen", general: 0, coding: 0, confidence: 0, capabilitySource: "none",
    isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
  });
  /** What the live catalog gives a local Ollama model: the OpenRouter market match's context, not num_ctx. */
  const marketMatched: readonly LiveModelInfo[] = [liveModel("local", "qwen3-coder:30b", 262_144, "local"), liveModel("alpha", "m", 128_000, "key")];
  /**
   * The context meter as the status snapshot both clients get (/contexto words it): the footer only says
   * «memoria casi llena» from LOW_MEMORY_PCT on (Task 9), so the window is read from the snapshot itself.
   */
  const ctxOf = (controller: AppController): string => {
    const context = controller.service.snapshot()?.context;
    if (!context) return "";
    if (context.limit === undefined || context.limit <= 0) return `memoria ~${String(compact(context.estimate))}`;
    return `memoria ${Math.min(999, Math.round((context.estimate / context.limit) * 100))}% de ${String(compact(context.limit))}`;
  };
  const localAnswer: AgentEvent = { type: "answer", origin: { provider: "local", model: "qwen3-coder:30b", served: "qwen3-coder:30b" }, privacy: "local" };
  const cloudAnswer: AgentEvent = { type: "answer", origin: { provider: "alpha", model: "m" }, privacy: "unknown" };

  async function withHistory(options: HarnessOptions): Promise<{ controller: AppController; screen: FakeScreen }> {
    const { controller, screen } = await harness([textAnswer("alpha", "x".repeat(2_000))], options);
    await controller.turn("y".repeat(40_000));
    controller.liveModels = marketMatched;
    return { controller, screen };
  }

  it("meters a local answer against the local window, never the market model's context", async () => {
    const { controller } = await withHistory({ localWindow: 16_384 });
    controller.emit(localAnswer);
    expect(ctxOf(controller)).toMatch(/^memoria \d+% de 16k$/u);
    expect(ctxOf(controller)).not.toContain("262k");
  });

  it("shows only the estimate while the local window is still unknown", async () => {
    const { controller } = await withHistory({ localWindow: undefined });
    controller.emit(localAnswer);
    expect(ctxOf(controller)).toMatch(/^memoria ~\d+(,\d)?k$/u);
  });

  it("uses the catalog context for a cloud answer, also right after a local one", async () => {
    const { controller } = await withHistory({ localWindow: 16_384 });
    controller.emit(localAnswer);
    controller.emit(cloudAnswer);
    expect(ctxOf(controller)).toMatch(/^memoria \d+% de 128k$/u);
  });

  it("meters a paid cloud model against the capped session window the loop prunes at, not its full context", async () => {
    const { controller } = await harness([], { localWindow: 16_384, model: "alpha/big" });
    controller.liveModels = [{ ...liveModel("alpha", "big", 1_000_000, "key"), isFree: false, inputPer1M: 0.5, outputPer1M: 2 }];
    controller.session.history = () => [{ role: "user", text: "z".repeat(40_000) }];
    controller.render();
    expect(ctxOf(controller)).toMatch(/^memoria \d+% de 128k$/u);
  });

  it("the footer says the memory runs low only from LOW_MEMORY_PCT on, in words (Task 9)", async () => {
    const { controller, screen } = await harness([], { localWindow: 16_384, model: "local/qwen3-coder:30b" });
    controller.liveModels = marketMatched;
    controller.session.history = () => [{ role: "user", text: "z".repeat(40_000) }];
    controller.render();
    expect(stripSgr(screen.live().footer.join(" "))).not.toMatch(/memoria/u);
    controller.session.history = () => [{ role: "user", text: "z".repeat(60_000) }];
    controller.render();
    expect(stripSgr(screen.live().footer.join(" "))).toContain("memoria casi llena · /compactar");
  });

  it("before any answer, a local session model is metered against the local window", async () => {
    const { controller } = await harness([], { localWindow: 16_384, model: "local/qwen3-coder:30b" });
    controller.liveModels = marketMatched;
    controller.session.history = () => [{ role: "user", text: "z".repeat(40_000) }];
    controller.render();
    expect(ctxOf(controller)).toMatch(/^memoria \d+% de 16k$/u);
  });
});
