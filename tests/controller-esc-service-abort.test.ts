/**
 * S3-R1-02 (web spec §1.4 abort() "= Esc", §1.6 the TUI delegates): the TUI's Esc goes through
 * service.abort(), the same path the web's /abort takes, and a card the TUI draws is dismissed when the
 * broker settles its prompt elsewhere (an abort, another client's answer), so no dead card stays up.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startEmbeddedGateway } from "../src/agent/gateway/embedded.js";
import type { AppState } from "../src/app/app-state.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import { AppController } from "../src/app/controller.js";
import { setLang } from "../src/lib/lang.js";
import { stripTerminal } from "../src/lib/sanitize.js";
import { createLineScreen } from "../src/tui/line-screen.js";
import type { ChoicePrompt, Screen } from "../src/tui/screen.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig } from "./helpers/fixtures.js";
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

const STATE: AppState = {
  trustedFolders: {}, privacyAck: true, projectModels: {}, mode: "ask", ui: "plain", thinking: false, tierPreference: "balanced",
  effort: "medium", autoAdvisor: false, autoSubtasks: false, modelTeam: true, sandboxNetwork: "online", roleModels: {}, spanishOffered: false,
};

type Body = { readonly messages: readonly { readonly role: string }[] };
const touch = (body: Body): Record<string, unknown> => body.messages.some(({ role }) => role === "tool")
  ? chatJson("listo")
  : { ...chatJson(""), choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "run_command", arguments: JSON.stringify({ command: "touch hecho.txt" }) } }] } }] };

interface Rig {
  readonly app: AppController;
  readonly interrupts: Set<() => void>;
  /** Prompts whose choose is still waiting; cancelPrompt settles the newest with its cancel value. */
  readonly open: ChoicePrompt<unknown>[];
  readonly cancelled: () => number;
  /** The user picks `value` on the newest open card. */
  readonly pick: (value: unknown) => void;
  readonly output: () => string;
}

async function rig(reply: (body: Body, res: Parameters<Parameters<typeof startMockUpstream>[0]>[1]) => void): Promise<Rig> {
  const project = await createTempProject();
  cleanup.push(project.cleanup);
  const upstream = await startMockUpstream(({ body }, res) => { reply(body as Body, res); });
  cleanup.push(upstream.close);
  const gateway = await startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: "http://127.0.0.1:9/v1" }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false });
  cleanup.push(gateway.close);
  let written = "";
  const line = createLineScreen(new PassThrough(), new Writable({ write(chunk: Buffer, _encoding, done) { written += chunk.toString(); done(); } }));
  const interrupts = new Set<() => void>();
  const open: ChoicePrompt<unknown>[] = [];
  const waiting: Array<(value?: unknown) => void> = [];
  let cancelled = 0;
  const screen: Screen = {
    ...line,
    onInterrupt(handler) { interrupts.add(handler); return () => { interrupts.delete(handler); }; },
    choose<T>(prompt: ChoicePrompt<T>): Promise<T> {
      open.push(prompt as ChoicePrompt<unknown>);
      return new Promise<T>((resolve) => { waiting.push((value) => resolve(value === undefined ? prompt.cancelValue : value as T)); });
    },
    cancelPrompt() {
      cancelled += 1;
      waiting.pop()?.();
    },
  };
  const app = new AppController({ gateway, screen, root: project.root, displayRoot: project.root, chatOnly: false, subfolder: false, state: STATE, model: "alpha/alpha-coder" });
  app.discoverModels = async () => [];
  cleanup.push(async () => { app.session?.close(); await app.writer?.release(); });
  await app.open();
  return { app, interrupts, open, cancelled: () => cancelled, pick: (value) => waiting.pop()?.(value), output: () => stripTerminal(written) };
}

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

describe("Esc in the TUI is service.abort()", () => {
  it("Esc during a turn calls service.abort(), which ends the turn as interrupted", async () => {
    const { app, interrupts, output } = await rig(() => { /* the upstream never answers: only Esc ends the turn */ });
    const abort = vi.spyOn(app.service, "abort");
    const turn = app.turn("haz algo");
    await until(() => interrupts.size > 0 && app.service.activity() === "turn");
    for (const handler of [...interrupts]) handler();
    await turn;
    expect(abort).toHaveBeenCalledTimes(1);
    expect(app.service.activity()).toBeUndefined();
    expect(interrupts.size).toBe(0);
    expect(output()).not.toContain("hecho.txt");
  });
});

describe("Esc during the user's `!` command holds the queue (S3-R2-01, a named TUI change)", () => {
  it("the text queued meanwhile is not sent: it comes back to the input box with the held sentence", async () => {
    const { app, interrupts, output } = await rig(() => { /* no model call */ });
    const shell = app.shell("sleep 30");
    await until(() => interrupts.size > 0 && app.service.activity() === "shell");
    expect(app.service.input("borra todo lo de ayer", TUI_CLIENT)).toMatchObject({ status: "queued" });
    for (const handler of [...interrupts]) handler();
    await shell;
    await app.service.idle();
    expect(app.service.queued()).toEqual([]);
    expect(output()).toContain("Los mensajes en cola no se han enviado");
  });
});

describe("a card settled elsewhere is dismissed", () => {
  it("service.abort() from another client closes the TUI's open card; nothing runs", async () => {
    const { app, open, cancelled } = await rig((body, res) => { replyJson(res, 200, touch(body)); });
    const turn = app.turn("crea hecho.txt");
    await until(() => open.length === 1 && app.service.pending().length === 1);
    app.service.abort();
    await turn;
    expect(cancelled()).toBe(1);
    expect(app.service.pending()).toEqual([]);
    expect(existsSync(join(app.root, "hecho.txt"))).toBe(false);
  });

  it("another client's answer closes the TUI's card and decides", async () => {
    const { app, open, cancelled } = await rig((body, res) => { replyJson(res, 200, touch(body)); });
    const turn = app.turn("crea hecho.txt");
    await until(() => open.length === 1 && app.service.pending().length === 1);
    const prompt = app.service.pending()[0];
    if (!prompt) throw new Error("no prompt");
    // The web's key guard (keyGuardMs) has to pass first.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(app.service.answer(prompt.id, { value: "deny-tell", note: "usa otro nombre" }, { id: "tab", kind: "web" })).toMatchObject({ ok: true });
    await turn;
    expect(cancelled()).toBe(1);
    expect(app.service.pending()).toEqual([]);
    expect(existsSync(join(app.root, "hecho.txt"))).toBe(false);
  });

  it("the TUI's own answer closes the prompt without a dismissal, and the command runs", async () => {
    const { app, open, cancelled, pick } = await rig((body, res) => { replyJson(res, 200, touch(body)); });
    const turn = app.turn("crea hecho.txt");
    await until(() => open.length === 1);
    pick("allow");
    await turn;
    expect(cancelled()).toBe(0);
    expect(app.service.pending()).toEqual([]);
    expect(existsSync(join(app.root, "hecho.txt"))).toBe(true);
  });
});
