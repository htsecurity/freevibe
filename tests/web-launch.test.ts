/**
 * `freevibe web` launch flow (web spec SC-1, SC-2, SC-24, D6, F10):
 * - T-SEC-MINT: a server on the port without the secret (wrong proof, not freevibe, another user's
 *   listener) never gets the browser: the CLI prints launch.portTaken;
 * - T-SEC-FLOOD (CLI half): 429, 5xx, timeouts and nonce-expired make the CLI retry (0.5, 1, 2 s) and then
 *   print launch.retry, never launch.portTaken;
 * - T-SEC-A4: no launch code in any argv (spawn spy); osascript reads it from stdin on macOS; elsewhere
 *   the 0600 redirect file in a 0700 folder is deleted after the exchange or after 120 s;
 * - T-SEC-ORIGIN (CLI half): `--code` prints `{appOrigin}/?l=<nonce>#/entrar` and the launch URL is on
 *   the canonical origin with a per-launch query.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppMint } from "../src/lib/app-mint.js";
import { LAUNCH_BACKOFF_MS, requestLaunchCode } from "../src/web/launch/client.js";
import type { SpawnLike } from "../src/web/launch/open.js";
import { openWebPanel, type PanelDeps } from "../src/web/launch/panel.js";
import { codeEntryUrl, launchUrl } from "../src/web/launch/urls.js";
import { bootPlane, exchange, type PlaneRig } from "./helpers/app-plane.js";
import { jsonOf } from "./helpers/raw-http.js";

let dir: string;
let rigs: PlaneRig[] = [];
let fakes: Server[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-launch-"));
});
afterEach(async () => {
  await Promise.all(rigs.map((rig) => rig.close()));
  await Promise.all(fakes.map((server) => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })));
  rigs = [];
  fakes = [];
  await rm(dir, { recursive: true, force: true });
});

function fakeClock(): { now: () => number; advance: (ms: number) => void } {
  let at = Date.now();
  return { now: () => at, advance: (ms) => { at += ms; } };
}

async function boot(options: Parameters<typeof bootPlane>[1] = {}): Promise<PlaneRig> {
  const rig = await bootPlane(join(dir, "app-audit.jsonl"), { runDir: join(dir, "run"), ...options });
  rigs = [...rigs, rig];
  return rig;
}

function mintRecord(rig: PlaneRig): AppMint {
  return { pid: process.pid, port: rig.port, instanceId: "i".repeat(22), appOrigin: rig.origin, mintSecret: rig.plane.auth.mintSecret };
}

/** A server on 127.0.0.1 that is not freevibe (or is a squatter); it records the paths it saw. */
async function fakeServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(req.url ?? "");
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fakes = [...fakes, server];
  return { port: (server.address() as AddressInfo).port, seen };
}

const json = (res: ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

interface Spawned {
  readonly command: string;
  readonly args: readonly string[];
  readonly stdin: string[];
}

function spawnSpy(): { spawn: SpawnLike; calls: Spawned[] } {
  const calls: Spawned[] = [];
  const spawn: SpawnLike = (command, args) => {
    const stdin = new PassThrough();
    const record: Spawned = { command, args: [...args], stdin: [] };
    stdin.on("data", (chunk: Buffer) => record.stdin.push(chunk.toString("utf8")));
    calls.push(record);
    const listeners = new Map<string, () => void>();
    setImmediate(() => listeners.get("spawn")?.());
    return { stdin, once: (event, listener) => { listeners.set(event, listener as () => void); }, unref: () => undefined };
  };
  return { spawn, calls };
}

function panelDeps(rig: PlaneRig | undefined, overrides: Partial<PanelDeps> = {}): PanelDeps & { lines: string[]; calls: Spawned[] } {
  const lines: string[] = [];
  const spy = spawnSpy();
  return {
    lines,
    calls: spy.calls,
    readMint: () => Promise.resolve(rig ? mintRecord(rig) : undefined),
    removeMint: () => Promise.resolve(),
    answersAsFreevibe: () => Promise.resolve(false),
    ensureDaemon: () => Promise.resolve(false),
    owner: () => Promise.resolve("me"),
    sleep: () => Promise.resolve(),
    print: (line) => lines.push(line),
    opener: { platform: "darwin", spawn: spy.spawn, runDir: join(dir, "run") },
    lang: () => "es",
    ...overrides,
  };
}

const NO_SLEEP = (): Promise<void> => Promise.resolve();

describe("launch URLs (SC-1, T-SEC-ORIGIN)", () => {
  it("the launch URL is on the canonical origin with a per-launch query and the code in the fragment", () => {
    const url = launchUrl("http://127.0.0.1:4141", "c".repeat(43));
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:4141\/\?l=[A-Za-z0-9_-]{22}#k=c{43}$/u);
    expect(launchUrl("http://127.0.0.1:4141", "c".repeat(43))).not.toBe(url);
    expect(codeEntryUrl("http://[::1]:4141")).toMatch(/^http:\/\/\[::1\]:4141\/\?l=[A-Za-z0-9_-]{22}#\/entrar$/u);
  });
});

describe("requestLaunchCode (SC-2)", () => {
  it("challenges, checks the proof and mints a code from the real plane", async () => {
    const rig = await boot();
    const result = await requestLaunchCode(mintRecord(rig), {}, { owner: () => Promise.resolve("me"), sleep: NO_SLEEP });
    expect(result.kind).toBe("code");
    if (result.kind !== "code") return;
    expect((await exchange(rig, result.code)).status).toBe(200);
  });

  it("T-SEC-MINT: another user's listener is never contacted", async () => {
    const fake = await fakeServer((_req, res) => json(res, 200, {}));
    const record = { pid: process.pid, port: fake.port, instanceId: "i".repeat(22), appOrigin: `http://127.0.0.1:${fake.port}`, mintSecret: "s".repeat(43) };
    expect(await requestLaunchCode(record, {}, { owner: () => Promise.resolve("other"), sleep: NO_SLEEP })).toEqual({ kind: "port-taken" });
    expect(fake.seen).toEqual([]);
  });

  it("T-SEC-MINT: a server without the secret (wrong proof, HTML, 404) gets no mint and no browser", async () => {
    const handlers: ((req: IncomingMessage, res: ServerResponse) => void)[] = [
      (_req, res) => json(res, 200, { ok: true, data: { proof: "p".repeat(43), serverNonce: `1.${"a".repeat(22)}.${"b".repeat(43)}` } }),
      (_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<html>hi</html>"); },
      (_req, res) => json(res, 404, { error: "nope" }),
    ];
    for (const handler of handlers) {
      const fake = await fakeServer(handler);
      const record = { pid: process.pid, port: fake.port, instanceId: "i".repeat(22), appOrigin: `http://127.0.0.1:${fake.port}`, mintSecret: "s".repeat(43) };
      expect(await requestLaunchCode(record, {}, { owner: () => Promise.resolve("me"), sleep: NO_SLEEP })).toEqual({ kind: "port-taken" });
      expect(fake.seen.filter((path) => path.startsWith("/app/auth/mint"))).toEqual([]);
    }
  });

  it("T-SEC-FLOOD: 429 and 5xx make it retry with backoff, then say retry, never port-taken", async () => {
    for (const status of [429, 500, 503]) {
      const fake = await fakeServer((_req, res) => json(res, status, { ok: false }));
      const waits: number[] = [];
      const record = { pid: process.pid, port: fake.port, instanceId: "i".repeat(22), appOrigin: `http://127.0.0.1:${fake.port}`, mintSecret: "s".repeat(43) };
      const result = await requestLaunchCode(record, {}, { owner: () => Promise.resolve("me"), sleep: (ms) => { waits.push(ms); return Promise.resolve(); } });
      expect(result).toEqual({ kind: "retry" });
      expect(waits).toEqual([...LAUNCH_BACKOFF_MS]);
    }
  });

  it("a timeout is transient too", async () => {
    const fake = await fakeServer(() => undefined);
    const record = { pid: process.pid, port: fake.port, instanceId: "i".repeat(22), appOrigin: `http://127.0.0.1:${fake.port}`, mintSecret: "s".repeat(43) };
    expect(await requestLaunchCode(record, {}, { owner: () => Promise.resolve("me"), sleep: NO_SLEEP, timeoutMs: 100 })).toEqual({ kind: "retry" });
  });

  it("a 429 on the mint (a flood elsewhere) is retried, then reported as retry, never port-taken", async () => {
    const rig = await boot({ limits: { mintPerMinute: 1 } });
    const deps = { owner: () => Promise.resolve("me" as const), sleep: NO_SLEEP };
    expect((await requestLaunchCode(mintRecord(rig), {}, deps)).kind).toBe("code");
    expect(await requestLaunchCode(mintRecord(rig), {}, deps)).toEqual({ kind: "retry" });
  });
});

describe("openWebPanel (D6, T-SEC-A4)", () => {
  it("macOS: osascript - reads `open location` from stdin; no argv carries the code", async () => {
    const rig = await boot();
    const deps = panelDeps(rig);
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(deps.calls).toHaveLength(1);
    const [call] = deps.calls;
    expect(call?.command).toBe("osascript");
    expect(call?.args).toEqual(["-"]);
    const script = call?.stdin.join("") ?? "";
    const match = /^open location "(http:\/\/127\.0\.0\.1:\d+\/\?l=[A-Za-z0-9_-]{22}#k=([A-Za-z0-9_-]{43}))"\n$/u.exec(script);
    expect(match).not.toBeNull();
    const code = match?.[2] ?? "";
    expect(deps.lines.join("\n")).not.toContain(code);
    expect(deps.lines.join("\n")).toContain(`${rig.origin}/`);
    expect(deps.lines.join("\n")).toContain("freevibe web --code");
    expect((await exchange(rig, code)).status).toBe(200);
  });

  it.skipIf(process.platform === "win32")("Linux: a 0600 redirect file in a 0700 folder, opened by path, deleted after the exchange", async () => {
    const rig = await boot();
    const spy = spawnSpy();
    const deps = panelDeps(rig, { opener: { platform: "linux", spawn: spy.spawn, runDir: join(dir, "run") } });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    const files = await readdir(join(dir, "run"));
    expect(files).toHaveLength(1);
    const file = join(dir, "run", files[0] ?? "");
    expect(spy.calls.map((call) => [call.command, call.args])).toEqual([["xdg-open", [file]]]);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "run"))).mode & 0o777).toBe(0o700);
    const html = await readFile(file, "utf8");
    expect(html).not.toMatch(/<script/iu);
    const code = /#k=([A-Za-z0-9_-]{43})/u.exec(html)?.[1] ?? "";
    for (const call of spy.calls) for (const arg of call.args) expect(arg).not.toContain(code);
    expect((await exchange(rig, code)).status).toBe(200);
    expect(await readdir(join(dir, "run"))).toEqual([]);
  });

  it("Linux: an unused redirect file is deleted once its code expires (120 s)", async () => {
    const clock = fakeClock();
    const rig = await boot({ clock: clock.now });
    const spy = spawnSpy();
    const deps = panelDeps(rig, { opener: { platform: "linux", spawn: spy.spawn, runDir: join(dir, "run") } });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(await readdir(join(dir, "run"))).toHaveLength(1);
    clock.advance(119_000);
    await rig.plane.sweep();
    expect(await readdir(join(dir, "run"))).toHaveLength(1);
    clock.advance(2_000);
    await rig.plane.sweep();
    expect(await readdir(join(dir, "run"))).toEqual([]);
  });

  it("--code prints the code with {appOrigin}/?l=<nonce>#/entrar and opens nothing", async () => {
    const rig = await boot();
    const deps = panelDeps(rig);
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "code" }, deps)).toBe(0);
    expect(deps.calls).toEqual([]);
    const text = deps.lines.join("\n");
    expect(text).toMatch(new RegExp(`${rig.origin.replaceAll(".", "\\.")}/\\?l=[A-Za-z0-9_-]{22}#/entrar`, "u"));
    const code = /([A-Za-z0-9_-]{43})\s*$/u.exec(text)?.[1] ?? "";
    expect((await exchange(rig, code)).status).toBe(200);
  });

  it("a folder is bound to the code", async () => {
    const rig = await boot();
    const deps = panelDeps(rig);
    await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "code", folder: dir }, deps);
    const code = /([A-Za-z0-9_-]{43})\s*$/u.exec(deps.lines.join("\n"))?.[1] ?? "";
    const response = await exchange(rig, code);
    expect(jsonOf(response).ok).toBe(true);
    const sessions = (rig.plane.auth.debugState() as { sessions: { launchFolder?: string }[] }).sessions;
    expect(sessions.map((session) => session.launchFolder)).toContain(dir);
  });

  it("T-SEC-MINT: another user's listener on the port with no mint record prints launch.portTaken and opens nothing", async () => {
    const deps = panelDeps(undefined, { owner: () => Promise.resolve("other") });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: 4999 }, mode: "open" }, deps)).toBe(1);
    expect(deps.lines.join("\n")).toContain("Otro programa está usando el puerto 4999");
    expect(deps.lines.join("\n")).toContain("--port 5000");
    expect(deps.calls).toEqual([]);
  });

  it("starts the daemon when nothing listens, then signs in", async () => {
    const rig = await boot();
    let started = false;
    const deps = panelDeps(undefined, {
      owner: () => Promise.resolve(started ? "me" : "none"),
      ensureDaemon: () => { started = true; return Promise.resolve(true); },
      readMint: () => Promise.resolve(started ? mintRecord(rig) : undefined),
    });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(started).toBe(true);
    expect(deps.calls).toHaveLength(1);
  });

  it("right after a start the record may lag /health: owner `me` without a record waits for it", async () => {
    const rig = await boot();
    let reads = 0;
    const deps = panelDeps(undefined, { readMint: () => Promise.resolve(++reads >= 3 ? mintRecord(rig) : undefined) });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(deps.calls).toHaveLength(1);
  });

  it("the system owner check is not cached: `none` before the daemon starts does not stick", async () => {
    if (process.platform !== "darwin" && process.platform !== "linux") return;
    const { systemPanelDeps } = await import("../src/web/launch/system.js");
    const owner = systemPanelDeps({ ensureDaemon: () => Promise.resolve(true), answersAsFreevibe: () => Promise.resolve(false), lang: "es" }).owner;
    const server = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await owner("127.0.0.1", port)).toBe("none");
    const again = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => again.listen(port, "127.0.0.1", resolve));
    fakes = [...fakes, again];
    expect(await owner("127.0.0.1", port)).toBe("me");
  });

  it("a record for another port is ignored: the requested port is the one used", async () => {
    const rig = await boot();
    const deps = panelDeps(rig, { owner: () => Promise.resolve("other") });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port + 1 }, mode: "open" }, deps)).toBe(1);
    expect(deps.calls).toEqual([]);
  });

  it("S4-R1-07: a record whose pid now belongs to another process, with nothing listening, is dropped and the daemon starts", async () => {
    const rig = await boot();
    const stale: AppMint = { ...mintRecord(rig), port: rig.port, appOrigin: rig.origin };
    let started = false;
    const removed: AppMint[] = [];
    const deps = panelDeps(undefined, {
      readMint: () => Promise.resolve(started ? mintRecord(rig) : removed.length === 0 ? stale : undefined),
      removeMint: (record) => { removed.push(record); return Promise.resolve(); },
      owner: () => Promise.resolve(started ? "me" : "none"),
      ensureDaemon: () => { started = true; return Promise.resolve(true); },
    });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(removed).toEqual([stale]);
    expect(started).toBe(true);
    expect(deps.calls).toHaveLength(1);
    expect(deps.lines.join("\n")).not.toContain("no responde");
  });

  it("S4-R1-07: an owner check that cannot tell (`unknown`) keeps the record", async () => {
    const rig = await boot();
    const removed: AppMint[] = [];
    const deps = panelDeps(rig, { owner: () => Promise.resolve("unknown"), removeMint: (record) => { removed.push(record); return Promise.resolve(); } });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(removed).toEqual([]);
  });

  it("S4-R1-02: this user's freevibe on the port without a panel record is named as freevibe, not as another program", async () => {
    const deps = panelDeps(undefined, { owner: () => Promise.resolve("me"), answersAsFreevibe: () => Promise.resolve(true) });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: 4999 }, mode: "open" }, deps)).toBe(1);
    const text = deps.lines.join("\n");
    expect(text).toContain("freevibe ya está funcionando en el puerto 4999");
    expect(text).not.toContain("Otro programa");
    expect(deps.calls).toEqual([]);
  });

  it("S4-R1-02: another user's listener is never named freevibe, whatever /health says (T-SEC-MINT)", async () => {
    const deps = panelDeps(undefined, { owner: () => Promise.resolve("other"), answersAsFreevibe: () => Promise.resolve(true) });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: 4999 }, mode: "open" }, deps)).toBe(1);
    expect(deps.lines.join("\n")).toContain("Otro programa está usando el puerto 4999");
  });

  it("S4-R1-02: the record is read for the requested port", async () => {
    const rig = await boot();
    const asked: number[] = [];
    const deps = panelDeps(undefined, { readMint: (port) => { asked.push(port); return Promise.resolve(port === rig.port ? mintRecord(rig) : undefined); } });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "code" }, deps)).toBe(0);
    expect(asked).toEqual([rig.port]);
  });
});

describe("freevibe web says what it left running and how to get in (a6#3)", () => {
  const BACKGROUND_ES = "freevibe sigue funcionando en segundo plano. Páralo con: freevibe stop";
  const BACKGROUND_EN = "freevibe keeps running in the background. Stop it with: freevibe stop";

  function startingDeps(rig: PlaneRig, overrides: Partial<PanelDeps> = {}): ReturnType<typeof panelDeps> {
    let started = false;
    return panelDeps(undefined, {
      owner: () => Promise.resolve(started ? "me" : "none"),
      ensureDaemon: () => { started = true; return Promise.resolve(true); },
      readMint: () => Promise.resolve(started ? mintRecord(rig) : undefined),
      ...overrides,
    });
  }

  it("a launch that had to start the daemon says it keeps running and how to stop it", async () => {
    const rig = await boot();
    const deps = startingDeps(rig);
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(deps.lines).toContain(BACKGROUND_ES);
    const english = startingDeps(rig, { lang: () => "en" });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "code" }, english)).toBe(0);
    expect(english.lines).toContain(BACKGROUND_EN);
  });

  it("a daemon that was already running is not announced as started", async () => {
    const rig = await boot();
    const deps = panelDeps(rig);
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(deps.lines.join("\n")).not.toContain("segundo plano");
  });

  it("--no-open tells the user to open the address and how to sign in, not what to do if a browser fails to open", async () => {
    const rig = await boot();
    const deps = startingDeps(rig);
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "print" }, deps)).toBe(0);
    expect(deps.lines).toEqual([`Panel de freevibe: ${rig.origin}/`, "Abre esa dirección en tu navegador. Para entrar ejecuta: freevibe web --code", BACKGROUND_ES]);
    const english = panelDeps(rig, { lang: () => "en" });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "print" }, english)).toBe(0);
    expect(english.lines).toEqual([`freevibe panel: ${rig.origin}/`, "Open that address in your browser. To sign in run: freevibe web --code"]);
  });

  it("opening a browser keeps the hint for a browser that does not open", async () => {
    const rig = await boot();
    const deps = panelDeps(rig, { lang: () => "en" });
    expect(await openWebPanel({ config: { host: "127.0.0.1", port: rig.port }, mode: "open" }, deps)).toBe(0);
    expect(deps.lines).toEqual([`freevibe panel: ${rig.origin}/`, "If the browser does not open, run `freevibe web --code` and paste the code into the page."]);
  });
});
