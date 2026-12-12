/**
 * In Spanish the advisor is "Asesor" on every screen (integration F4, review R4): the /advisor and
 * /loops messages, their /ayuda summaries, the stats panel and the turn notices too. The command name
 * /advisor stays. Mock upstream, no live discovery, line screen.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import { createSpendMeter, type Billing } from "../src/agent/spend.js";
import { createAskAdvisorTool, type AdvisorToolDeps } from "../src/agent/tools/advisor.js";
import { runToolCall, type ToolRegistry } from "../src/agent/tools/index.js";
import type { HostExecutor } from "../src/agent/sandbox/types.js";
import type { ChatEvent, HostToolContext, Transport } from "../src/agent/types.js";
import type { AppState } from "../src/app/app-state.js";
import { runSlash } from "../src/app/commands/index.js";
import { AppController } from "../src/app/controller.js";
import { helpLines } from "../src/app/views/help.js";
import { toolCardLines } from "../src/app/views/tool-card.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import { plain, viewContext } from "./app-views-fixtures.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockHandler } from "./helpers/fixtures.js";
import { createTempProject } from "./helpers/temp-project.js";

const cleanup: Array<() => Promise<void>> = [];
let savedHome: string | undefined;
beforeEach(async () => {
  savedHome = process.env.FREEVIBE_HOME;
  const home = await createTempProject();
  cleanup.push(home.cleanup);
  process.env.FREEVIBE_HOME = home.root;
  setLang("es");
});
afterEach(async () => {
  if (savedHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = savedHome;
  for (const close of cleanup.splice(0).reverse()) await close();
  setLang("en");
});

/** "Advisor" or "advisor" used as a word, not as the /advisor command. */
const ENGLISH_ADVISOR = /(?<!\/)\badvisor\b/iu;

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: true, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

async function controller(reply: MockHandler = (_request, res) => { replyJson(res, 200, chatJson("hola")); }): Promise<{ readonly app: AppController; readonly output: () => string }> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream(reply);
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const screen = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); });
  return { app, output: () => stripTerminal(written) };
}

/** Every Spanish string literal (`es: "…"`, `es: \`…\``) under `dir`. */
function spanishStrings(dir: string): readonly { readonly file: string; readonly text: string }[] {
  const walk = (folder: string): string[] => readdirSync(folder).flatMap((name) => {
    const full = path.join(folder, name);
    return statSync(full).isDirectory() ? walk(full) : full.endsWith(".ts") ? [full] : [];
  });
  const literal = /\bes:\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/gu;
  return walk(dir).flatMap((file) => [...readFileSync(file, "utf8").matchAll(literal)].map((match) => ({ file: path.relative(dir, file), text: match[2] ?? "" })));
}

describe("the advisor is «Asesor» in Spanish", () => {
  it("in /advisor and /loops", async () => {
    const { app, output } = await controller();
    await app.open();
    await runSlash(app, "/advisor", "");
    await runSlash(app, "/loops", "");
    const text = output();
    expect(text).toMatch(/Asesor: activo · modelo:/u);
    expect(text).toMatch(/Recuperación automática con Asesor: activada/u);
    expect(text.split("\n").filter((line) => ENGLISH_ADVISOR.test(line))).toEqual([]);
  });

  it("in /ayuda: the /advisor and /loops summaries", () => {
    const lines = plain(helpLines(viewContext(140, "es"), "all"));
    expect(lines.join("\n")).toMatch(/Asesor rápido/u);
    expect(lines.filter((line) => ENGLISH_ADVISOR.test(line))).toEqual([]);
  });

  it("in every Spanish string of the app (the /advisor command name aside)", () => {
    const leaks = spanishStrings(path.resolve("src")).filter(({ text }) => ENGLISH_ADVISOR.test(text));
    expect(leaks).toEqual([]);
  });

  it("in /advisor <question> when the consult fails or comes back empty (the model-facing text stays English)", async () => {
    const replies: readonly MockHandler[] = [
      (_request, res) => { replyJson(res, 400, { error: { message: "bad request" } }); },
      (_request, res) => { replyJson(res, 200, chatJson("")); },
    ];
    for (const reply of replies) {
      const { app, output } = await controller(reply);
      await app.open();
      await runSlash(app, "/advisor", "¿por qué falla el test?");
      const text = output();
      expect(text).toMatch(/Asesor \(alpha/u);
      expect(text.split("\n").filter((line) => ENGLISH_ADVISOR.test(line))).toEqual([]);
    }
  });

  describe("on the ask_advisor tool card, whatever stopped the consult", () => {
    const PAID = "zeta/paid-model";
    const FREE = "zeta/free-model";
    const billing = (limit: number | undefined, spent: number): Billing => {
      const meter = createSpendMeter(limit);
      meter.add(spent);
      return { meter, freeModel: (model) => model === FREE, paidModel: (model) => model === PAID };
    };
    const transport = (events: readonly ChatEvent[]): Transport => ({
      send: async function* () { yield* events; },
    }) as unknown as Transport;
    const executor: HostExecutor = { kind: "host", root: "/nonexistent", shellLabel: "/bin/bash", run: () => Promise.reject(new Error("no commands")) };
    const context: HostToolContext = {
      root: "/nonexistent", signal: new AbortController().signal, mode: "ask", outBudgetChars: 40_000,
      redactor: { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 }, executor,
    };
    const served: ChatEvent = { type: "served", provider: "zeta", model: "paid-model" } as ChatEvent;
    const cases: readonly (readonly [string, AdvisorToolDeps])[] = [
      ["the cost cap", { transport: transport([]), resolveModel: () => PAID, billing: billing(1, 2), sessionModel: () => PAID }],
      ["a paid advisor on a free session", { transport: transport([]), resolveModel: () => PAID, billing: billing(undefined, 0), sessionModel: () => FREE }],
      ["no advisor", { transport: transport([]), resolveModel: () => undefined }],
      ["an error", { transport: transport([served, { type: "error", error: { kind: "rate_limited" } } as ChatEvent]), resolveModel: () => PAID }],
      ["an empty answer", { transport: transport([served, { type: "finish", reason: "stop", text: "", toolCalls: [] } as ChatEvent]), resolveModel: () => PAID }],
    ];
    it.each(cases)("%s", async (_name, deps) => {
      const tool = createAskAdvisorTool(deps);
      const registry: ToolRegistry = { tools: [tool], defs: () => [], find: (name: string) => (name === tool.name ? tool : undefined) } as unknown as ToolRegistry;
      const call = { id: "1", name: "ask_advisor", args: JSON.stringify({ question: "¿por qué?" }) };
      const outcome = await runToolCall(call, {
        registry, context, compact: false, origin: { provider: "zeta", model: "coder" },
        askPermission: async () => ({ kind: "deny" }), onAllowSession: () => undefined,
      });
      if (outcome.kind !== "done") throw new Error(`unexpected outcome ${outcome.kind}`);
      expect(outcome.result.ok).toBe(false);
      // What the model reads stays English.
      expect(outcome.result.content).toMatch(/advisor|Advisor/u);
      const lines = plain(toolCardLines({ call, state: { kind: "finished", result: outcome.result, declined: false } }, viewContext(120, "es")));
      expect(lines[0]).toMatch(/^. Asesor\b/u);
      expect(lines.filter((line) => ENGLISH_ADVISOR.test(line))).toEqual([]);
      expect(lines.join("\n")).not.toMatch(/\b(?:skipped|unavailable|returned|available|configured|Not sent|advised)\b/u);
      expect(lines.length).toBeGreaterThan(1);
    });
  });
});
