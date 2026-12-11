/**
 * An offline arena: two fake providers (alpha and beta, each its own mock upstream that records every
 * request), one embedded gateway with keys for both, live model entries for alpha/alpha-coder and
 * beta/beta-coder, and a temp project with FREEVIBE_HOME and FREEVIBE_ARENA_DIR set beside it (never the
 * real ~/.freevibe or ~/freevibe-arena). Prices are registered so cost is deterministic: alpha is free,
 * beta costs $0.01 per answer (7 + 3 tokens at $1000 per million).
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { startEmbeddedGateway, type EmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { clearLiveModelPrices, registerLiveModelPrice } from "../../src/agent/orchestrator/pricing.js";
import { clearLiveCatalogCache, type LiveModelInfo } from "../../src/providers/live-catalog.js";
import { loadRun, startArena, type RunRecord } from "../../src/arena/index.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockRequest, type MockUpstream } from "./fixtures.js";
import { createTempProject, type TempProject } from "./temp-project.js";

export const ALPHA = "alpha/alpha-coder";
export const BETA = "beta/beta-coder";
/** What one beta answer costs with the registered price. */
export const BETA_ANSWER_USD = 0.01;

export function liveModel(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "alpha", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId.toUpperCase(), modelId, displayName: modelId, inputPer1M: 0, outputPer1M: 0, isFree: true, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: Date.now(), general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

export const LIVE: readonly LiveModelInfo[] = [
  liveModel(ALPHA),
  liveModel(BETA, { isFree: false, inputPer1M: 1000, outputPer1M: 1000 }),
];

/** One scripted step: a tool call, or the final answer. */
export type Step = { readonly tool: string; readonly args: Record<string, unknown> } | { readonly text: string };

/** Answers each request with the step at the number of tool results so far (the last step repeats), echoing the model. */
export function scripted(steps: readonly Step[], delayMs = 0): (req: MockRequest, res: ServerResponse) => Promise<void> {
  return async ({ body }, res) => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const done = (body.messages as Array<{ role: string }>).filter(({ role }) => role === "tool").length;
    const step = steps[Math.min(done, steps.length - 1)] ?? { text: "Done." };
    const model = typeof body.model === "string" ? body.model : "mock";
    if ("text" in step) {
      replyJson(res, 200, chatJson(step.text, model));
      return;
    }
    replyJson(res, 200, {
      ...chatJson("", model),
      choices: [{ index: 0, message: { role: "assistant", tool_calls: [{ id: `call-${done}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }, finish_reason: "tool_calls" }],
    });
  };
}

export interface ArenaRig {
  readonly project: TempProject;
  readonly alpha: MockUpstream;
  readonly beta: MockUpstream;
  readonly gateway: EmbeddedGateway;
  readonly copiesRoot: string;
  readonly close: () => Promise<void>;
}

export async function arenaRig(files: Readonly<Record<string, string>> = {}): Promise<ArenaRig> {
  const project = await createTempProject(files);
  const previousArena = process.env.FREEVIBE_ARENA_DIR;
  const copiesRoot = join(project.base, "arena-copies");
  await mkdir(copiesRoot);
  process.env.FREEVIBE_ARENA_DIR = copiesRoot;
  registerLiveModelPrice(ALPHA, { inputPer1M: 0, outputPer1M: 0, isFree: true, quality: 3, speed: 3, supportsEffort: false });
  registerLiveModelPrice(BETA, { inputPer1M: 1000, outputPer1M: 1000, isFree: false, quality: 3, speed: 3, supportsEffort: false });
  const alpha = await startMockUpstream(scripted([{ text: "Done." }]));
  const beta = await startMockUpstream(scripted([{ text: "Done." }]));
  const gateway = await startEmbeddedGateway({
    load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: alpha.url, beta: beta.url }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") }),
    usagePath: false,
  });
  return {
    project, alpha, beta, gateway, copiesRoot,
    close: async () => {
      await gateway.close();
      await alpha.close();
      await beta.close();
      clearLiveModelPrices();
      clearLiveCatalogCache();
      if (previousArena === undefined) delete process.env.FREEVIBE_ARENA_DIR;
      else process.env.FREEVIBE_ARENA_DIR = previousArena;
      await project.cleanup();
    },
  };
}

/** The model ids a mock upstream was asked for, in order. */
export const askedModels = (upstream: MockUpstream): readonly unknown[] => upstream.requests.map(({ body }) => body.model);

/** The entry letters of an AI judge request, read from the `<entry id="…">` tags of its user messages. */
export function entryLetters(body: Record<string, unknown>): readonly string[] {
  const messages = Array.isArray(body.messages) ? (body.messages as Array<{ role?: unknown; content?: unknown }>) : [];
  const text = messages.filter((message) => message.role === "user").map((message) => (typeof message.content === "string" ? message.content : "")).join("\n");
  return [...new Set([...text.matchAll(/<entry id="([A-Z])">/gu)].map((match) => match[1] ?? ""))];
}

/** A valid judge answer for these letters: `winner` (default the first) scores 9, the others 4. */
export function judgeAnswerFor(letters: readonly string[], winner: string | null = letters[0] ?? null): Record<string, unknown> {
  return {
    winner,
    summary: `[${winner ?? "A"}] does the task best.`,
    entries: letters.map((id) => ({
      id,
      score: id === winner ? 9 : 4,
      verdict: id === winner ? "Complete and tidy." : "Misses part of the task.",
      strengths: ["Clear structure"],
      problems: id === winner ? [] : ["The page has no heading"],
    })),
  };
}

/** One judge answer: built from the request's entry letters; a string is sent as is, anything else as JSON. */
export type JudgeStep = (letters: readonly string[]) => unknown;

/**
 * A mock upstream handler that answers AI judge requests in order (the last step repeats), with the
 * fixture usage (7 + 3 tokens) and `finishReason` ("length" for an answer cut at max_tokens).
 */
export function judging(steps: readonly JudgeStep[], finishReason = "stop"): (req: MockRequest, res: ServerResponse) => void {
  let count = 0;
  return ({ body }, res) => {
    const step = steps[Math.min(count, steps.length - 1)] ?? (() => "");
    count += 1;
    const answer = step(entryLetters(body));
    const model = typeof body.model === "string" ? body.model : "mock";
    const json = chatJson(typeof answer === "string" ? answer : JSON.stringify(answer), model);
    const choices = json.choices as Array<Record<string, unknown>>;
    replyJson(res, 200, { ...json, choices: choices.map((choice) => ({ ...choice, finish_reason: finishReason })) });
  };
}

/** A write_file step. */
export const writeStep = (path: string, content: string): Step => ({ tool: "write_file", args: { path, content } });

/** A finished two-lane race on the rig (alpha and beta run their scripted steps); returns the saved record. */
export async function finishedRace(made: ArenaRig, alpha: readonly Step[], beta: readonly Step[], extra: Record<string, unknown> = {}): Promise<RunRecord> {
  made.alpha.setHandler(scripted([...alpha, { text: "Done." }]));
  made.beta.setHandler(scripted([...beta, { text: "Done." }]));
  const started = await startArena({ task: "Build a landing page.", models: [ALPHA, BETA], projectRoot: made.project.root, ...extra }, { gateway: made.gateway, liveModels: LIVE, lang: "en" });
  if (!started.ok) throw new Error(`refused: ${started.error.message.en}`);
  const { runId } = await started.handle.done;
  const record = await loadRun(runId);
  if (record === undefined) throw new Error("no record");
  return record;
}

/** The user message of a mock upstream's request (default: its last one), where the entries are. */
export function judgeUserMessage(upstream: MockUpstream, index = -1): string {
  const messages = (upstream.requests.at(index)?.body.messages ?? []) as Array<{ role?: string; content?: string }>;
  return messages.find((message) => message.role === "user")?.content ?? "";
}

/**
 * A second embedded gateway whose catalog also has a provider with the id "openrouter" (the one whose
 * answers carry their own `usage.cost`), served by `upstream`. The caller closes it.
 */
export async function openRouterGateway(made: ArenaRig, upstream: MockUpstream): Promise<EmbeddedGateway> {
  const base = testCatalog({ alpha: made.alpha.url, beta: made.beta.url });
  const alpha = base.providers.find((provider) => provider.id === "alpha");
  if (alpha === undefined) throw new Error("missing alpha");
  const catalog = { ...base, providers: [...base.providers, { ...alpha, id: "openrouter", name: "OpenRouter", baseUrl: upstream.url, keyEnv: "OPENROUTER_API_KEY" }] };
  return startEmbeddedGateway({
    load: async () => ({ config: testConfig(), catalog, keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY", "OPENROUTER_API_KEY") }),
    usagePath: false,
  });
}
