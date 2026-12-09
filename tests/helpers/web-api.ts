/**
 * The app plane over real HTTP with a hub whose projects run real embedded gateways on one scripted mock
 * upstream (no network, no paid call). HOME and FREEVIBE_HOME are a fresh temp folder. `stream` reads an
 * event stream frame by frame; every frame and response is recorded for the secret grep.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startEmbeddedGateway } from "../../src/agent/gateway/embedded.js";
import { updateAppState } from "../../src/app/app-state.js";
import { createAgentHub, type HubOptions } from "../../src/web/hub.js";
import type { AppPlaneOptions } from "../../src/web/plane.js";
import type { WireFrame } from "../../src/web/protocol.js";
import type { GatewayOptions } from "../../src/gateway/server.js";
import { appHeaders, bootPlane, signIn, type PlaneRig, type SignedIn } from "./app-plane.js";
import { keysFor, replyJson, startMockUpstream, testCatalog, testConfig, type MockUpstream } from "./fixtures.js";
import { jsonOf, rawRequest, type RawResponse } from "./raw-http.js";
import { MODEL, scripted, type ChatBody, type Reply } from "./web-hub.js";

export interface EventReader {
  readonly frames: WireFrame[];
  readonly status: Promise<number>;
  /** Waits for a frame that matches (already received or later). */
  next(match: (frame: WireFrame) => boolean, ms?: number): Promise<WireFrame>;
  close(): void;
  /** Resolves when the server ended the stream. */
  readonly ended: Promise<void>;
}

export interface ApiRig {
  readonly base: string;
  readonly home: string;
  readonly plane: PlaneRig;
  readonly session: SignedIn;
  readonly agent: MockUpstream;
  /** Every response body and stream frame text, for the secret grep. */
  readonly recorded: string[];
  setReply(reply: Reply): void;
  folder(rel: string, files?: Readonly<Record<string, string>>): Promise<string>;
  trust(root: string): Promise<void>;
  get(path: string, headers?: Record<string, string>): Promise<RawResponse>;
  send(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown, as?: SignedIn): Promise<RawResponse>;
  stream(path: string, lastEvent?: number, as?: SignedIn): EventReader;
  /** Opens a trusted folder and returns its pid. */
  openTrusted(rel: string, files?: Readonly<Record<string, string>>): Promise<string>;
  signInAgain(): Promise<SignedIn>;
  close(): Promise<void>;
}

function readFrames(res: IncomingMessage, frames: WireFrame[], recorded: string[], wake: () => void): void {
  let buffer = "";
  res.setEncoding("utf8");
  res.on("data", (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block.split("\n").find((line) => line.startsWith("data: "));
      if (data === undefined) continue;
      recorded.push(data);
      frames.push(JSON.parse(data.slice("data: ".length)) as WireFrame);
      wake();
    }
  });
}

export interface ApiRigOptions {
  readonly reply?: Reply;
  readonly hub?: Partial<HubOptions>;
  /** Gateway overrides; browser tests pass `dashboardHtml: undefined` to serve the built web client. */
  readonly gateway?: Partial<GatewayOptions>;
  /** Plane overrides (a stub folder picker, features); `hub` stays the rig's own. */
  readonly plane?: Partial<Omit<AppPlaneOptions, "hub">>;
}

export async function apiRig(options: ApiRigOptions = {}): Promise<ApiRig> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "fv-api-")));
  const home = join(base, "home");
  await mkdir(join(home, ".freevibe"), { recursive: true });
  // os.homedir() reads HOME on POSIX and USERPROFILE on Windows.
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, FREEVIBE_HOME: process.env.FREEVIBE_HOME };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.FREEVIBE_HOME = join(home, ".freevibe");
  let reply: Reply = options.reply ?? scripted([]);
  const agent = await startMockUpstream(async (req, res) => replyJson(res, 200, await reply(req.body as ChatBody, req)));
  const closedPort = "http://127.0.0.1:9/v1";
  const plane = await bootPlane(join(base, "audit.jsonl"), {
    ...options.plane,
    hub: (deps) => createAgentHub({
      ...deps,
      gatewayFactory: () => startEmbeddedGateway({ load: async () => ({ config: testConfig(), catalog: testCatalog({ alpha: agent.url, beta: closedPort }), keys: keysFor("ALPHA_API_KEY") }), usagePath: false }),
      discover: async () => [],
      trustFacts: async () => ({}),
      ...options.hub,
    }),
  }, options.gateway);
  const session = await signIn(plane);
  const recorded: string[] = [];
  const streams: EventReader[] = [];
  const keep = (response: RawResponse): RawResponse => {
    recorded.push(response.text);
    return response;
  };

  const rig: ApiRig = {
    base, home, plane, session, agent, recorded,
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
    get: async (path, headers = {}) => keep(await rawRequest(plane.port, { path, headers: appHeaders(plane, session, headers) })),
    async send(method, path, body, as = session) {
      const text = body === undefined ? undefined : JSON.stringify(body);
      return keep(await rawRequest(plane.port, { method, path, headers: appHeaders(plane, as, text === undefined ? {} : { "content-type": "application/json" }), ...(text !== undefined ? { body: text } : {}) }));
    },
    stream(path, lastEvent, as = session) {
      const frames: WireFrame[] = [];
      let wake: () => void = () => undefined;
      let changed = new Promise<void>((resolve) => { wake = resolve; });
      const bump = (): void => { const done = wake; changed = new Promise<void>((resolve) => { wake = resolve; }); done(); };
      let resolveStatus: (status: number) => void = () => undefined;
      let resolveEnded: () => void = () => undefined;
      const status = new Promise<number>((resolve) => { resolveStatus = resolve; });
      const ended = new Promise<void>((resolve) => { resolveEnded = resolve; });
      const headers = { host: `127.0.0.1:${plane.port}`, ...appHeaders(plane, as, lastEvent === undefined ? {} : { "x-fv-last-event": String(lastEvent) }) };
      const req = request({ host: "127.0.0.1", port: plane.port, path, headers, setHost: false }, (res) => {
        resolveStatus(res.statusCode ?? 0);
        res.on("end", () => resolveEnded());
        res.on("close", () => resolveEnded());
        readFrames(res, frames, recorded, bump);
      });
      req.on("error", () => { resolveStatus(0); resolveEnded(); });
      req.end();
      const reader: EventReader = {
        frames, status, ended,
        async next(match, ms = 10_000) {
          const deadline = Date.now() + ms;
          for (;;) {
            const found = frames.find(match);
            if (found !== undefined) return found;
            if (Date.now() > deadline) throw new Error(`no matching frame; got ${frames.map((frame) => frame.e.type).join(", ")}`);
            await Promise.race([changed, new Promise((resolve) => setTimeout(resolve, 50))]);
          }
        },
        close: () => req.destroy(),
      };
      streams.push(reader);
      return reader;
    },
    async openTrusted(rel, files = {}) {
      const root = await rig.folder(rel, files);
      await rig.trust(root);
      const response = await rig.send("POST", "/app/api/projects/open", { path: root });
      const data = jsonOf(response).data as { status: string; pid: string };
      if (response.status !== 200 || data.status !== "open") throw new Error(`open ${response.status}: ${response.text}`);
      return data.pid;
    },
    signInAgain: () => signIn(plane),
    async close() {
      for (const stream of streams) stream.close();
      await plane.close();
      await agent.close();
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) Reflect.deleteProperty(process.env, name);
        else process.env[name] = value;
      }
      await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
  return rig;
}
