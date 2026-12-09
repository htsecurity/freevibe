/**
 * A web AgentHub on real embedded gateways and one scripted mock upstream (no network, no paid call):
 * HOME and FREEVIBE_HOME point at a fresh temp folder for the test, so nothing touches ~/.freevibe or the
 * real home. `reply` answers each chat request from its messages; tool calls are OpenAI-shaped.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { updateAppState } from "../../src/app/app-state.js";
import { createConsentDesk, type ConsentDesk } from "../../src/web/consent.js";
import { createHubEvents, type HubEvents } from "../../src/web/hub-events.js";
import { createAgentHub, type AgentHub, type HubOptions } from "../../src/web/hub.js";
import type { WireFrame } from "../../src/web/protocol.js";
import { promptWire } from "../../src/web/wire.js";
import { chatJson, keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockRequest, type MockUpstream } from "./fixtures.js";

export type ChatBody = { readonly messages: readonly { readonly role: string; readonly content?: unknown }[]; readonly model?: string };
export type Reply = (body: ChatBody, request: MockRequest) => Record<string, unknown> | Promise<Record<string, unknown>>;
export type ToolSpec = { readonly name: string; readonly args: Record<string, unknown> };

export const MODEL = "alpha/alpha-coder";

export function toolCall(id: string, call: ToolSpec): Record<string, unknown> {
  return { ...chatJson(""), choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] };
}

/** Runs `calls` in order (one per tool result so far), then answers `final`. */
export function scripted(calls: readonly ToolSpec[], final = "Hecho."): Reply {
  return (body) => {
    const done = body.messages.filter(({ role }) => role === "tool").length;
    const next = calls[done];
    return next === undefined ? chatJson(final) : toolCall(`call${done}`, next);
  };
}

export interface HubRig {
  readonly base: string;
  readonly home: string;
  readonly hub: AgentHub;
  readonly desk: ConsentDesk;
  readonly events: HubEvents;
  readonly upstream: MockUpstream;
  /** Every hub frame published so far. */
  readonly hubFrames: WireFrame[];
  setReply(reply: Reply): void;
  /** A folder under the temp home (created), as a realpath. */
  folder(rel: string, files?: Readonly<Record<string, string>>): Promise<string>;
  /** Trusts `root` and pins the test model to it, as a first open would leave it. */
  trust(root: string): Promise<void>;
  close(): Promise<void>;
}

export interface HubRigOptions extends Partial<Omit<HubOptions, "broker" | "events" | "lang">> {
  readonly reply?: Reply;
}

export async function hubRig(options: HubRigOptions = {}): Promise<HubRig> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "fv-hub-")));
  const home = join(base, "home");
  await mkdir(join(home, ".freevibe"), { recursive: true });
  // os.homedir() reads HOME on POSIX and USERPROFILE on Windows.
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, FREEVIBE_HOME: process.env.FREEVIBE_HOME };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.FREEVIBE_HOME = join(home, ".freevibe");
  let reply: Reply = options.reply ?? scripted([]);
  const upstream = await startMockUpstream(async (request, res) => replyJson(res, 200, await reply(request.body as ChatBody, request)));
  const closed = "http://127.0.0.1:9/v1";
  const redactor = { redact: (text: string) => text };
  const events = createHubEvents(redactor);
  const hubFrames: WireFrame[] = [];
  events.subscribe((frame) => hubFrames.push(frame));
  const desk = createConsentDesk({
    onOpen: (prompt) => events.publish({ type: "prompt-open", prompt: promptWire(prompt, redactor) }),
    emit: (event) => events.publish(event),
  });
  const hub = createAgentHub({
    broker: desk.broker, events, lang: () => "es",
    gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: upstream.url, beta: closed }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false }),
    discover: async () => [],
    trustFacts: async () => ({}),
    ...options,
  });
  return {
    base, home, hub, desk, events, upstream, hubFrames,
    setReply: (next) => { reply = next; },
    async folder(rel, files = {}) {
      const root = join(home, rel);
      await mkdir(root, { recursive: true });
      for (const [name, content] of Object.entries(files)) {
        await mkdir(dirname(join(root, name)), { recursive: true });
        await writeFile(join(root, name), content);
      }
      return realpath(root);
    },
    async trust(root) {
      await updateAppState((state) => ({ ...state, privacyAck: true, trustedFolders: { ...state.trustedFolders, [root]: true }, projectModels: { ...state.projectModels, [root]: MODEL } }));
    },
    async close() {
      await hub.shutdown();
      desk.close();
      await upstream.close();
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
      await rm(base, { recursive: true, force: true });
    },
  };
}

/** Polls `check` until it returns a value (or throws after `ms`). */
export async function until<T>(check: () => T | undefined | Promise<T | undefined>, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
