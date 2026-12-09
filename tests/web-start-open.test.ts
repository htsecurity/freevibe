/**
 * S4-R1-04, P91: `freevibe start --open` runs the real startCommand in both branches, against a temp
 * FREEVIBE_HOME, with a spawn spy for the browser opener (T-SEC-A4: the code only reaches osascript's
 * stdin) and a stub in place of the background spawn:
 * - fresh: nothing answers, the daemon is started, then the panel opens signed in;
 * - already running: no daemon is started, the panel opens signed in.
 */
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCommandWith } from "../src/commands/gateway.js";
import { writeAppMint } from "../src/lib/app-mint.js";
import type { Opener, SpawnLike } from "../src/web/launch/open.js";
import { bootPlane, exchange, type PlaneRig } from "./helpers/app-plane.js";
import { testConfig } from "./helpers/fixtures.js";
import { jsonOf } from "./helpers/raw-http.js";

let home: string;
let rig: PlaneRig | undefined;
let previousHome: string | undefined;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "fv-start-open-"));
  previousHome = process.env.FREEVIBE_HOME;
  process.env.FREEVIBE_HOME = home;
});
afterEach(async () => {
  await rig?.close();
  rig = undefined;
  if (previousHome === undefined) delete process.env.FREEVIBE_HOME;
  else process.env.FREEVIBE_HOME = previousHome;
  await rm(home, { recursive: true, force: true });
});

interface Spy {
  readonly opener: Opener;
  readonly calls: { readonly command: string; readonly args: readonly string[] }[];
  stdin(): string;
}

function spyOpener(): Spy {
  const calls: { command: string; args: readonly string[] }[] = [];
  const chunks: string[] = [];
  const spawn: SpawnLike = (command, args) => {
    const stdin = new PassThrough();
    stdin.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
    calls.push({ command, args: [...args] });
    const listeners = new Map<string, () => void>();
    setImmediate(() => listeners.get("spawn")?.());
    return { stdin, once: (event, listener) => { listeners.set(event, listener as () => void); }, unref: () => undefined };
  };
  return { opener: { platform: "darwin", spawn, runDir: join(home, "run") }, calls, stdin: () => chunks.join("") };
}

/** A daemon as serve runs it: the plane on a port, and its app-mint-<port>.json in the temp home. */
async function daemon(): Promise<PlaneRig> {
  const started = await bootPlane(join(home, "app-audit.jsonl"));
  const port = (started.gateway.server.address() as AddressInfo).port;
  await writeAppMint({ pid: process.pid, port, instanceId: started.plane.instanceId, appOrigin: started.origin, mintSecret: started.plane.auth.mintSecret });
  return started;
}

async function writeConfig(port: number): Promise<void> {
  await writeFile(join(home, "config.json"), `${JSON.stringify({ token: "fv-local-start-open-test-0123456789", port })}\n`, { mode: 0o600 });
}

/** The launch code in the URL osascript was told to open, and that URL signs in. */
async function expectSignedIn(spy: Spy, target: PlaneRig): Promise<void> {
  expect(spy.calls).toHaveLength(1);
  expect(spy.calls[0]?.command).toBe("osascript");
  expect(spy.calls[0]?.args).toEqual(["-"]);
  const url = /open location "([^"]+)"/u.exec(spy.stdin())?.[1] ?? "";
  expect(url.startsWith(`${target.origin}/?l=`)).toBe(true);
  const code = /#k=([A-Za-z0-9_-]{43})$/u.exec(url)?.[1] ?? "";
  expect(jsonOf(await exchange(target, code)).ok).toBe(true);
}

describe("freevibe start --open (P91)", () => {
  it("fresh: starts the daemon, then opens the panel signed in", async () => {
    const spy = spyOpener();
    let spawned = 0;
    let target: PlaneRig | undefined;
    const reserved = await bootPlane(join(home, "probe-audit.jsonl"));
    const port = reserved.port;
    await reserved.close();
    await writeConfig(port);
    const command = startCommandWith({
      probe: () => Promise.resolve(target === undefined ? undefined : "test"),
      spawnDaemon: async () => {
        spawned += 1;
        target = await bootPlane(join(home, "app-audit.jsonl"), {}, { config: testConfig({ port }) });
        rig = target;
        await writeAppMint({ pid: process.pid, port, instanceId: target.plane.instanceId, appOrigin: target.origin, mintSecret: target.plane.auth.mintSecret });
        return true;
      },
      opener: () => spy.opener,
    });
    expect(await command.run({ args: [], flags: { open: true } })).toBe(0);
    expect(spawned).toBe(1);
    if (target === undefined) throw new Error("no daemon");
    await expectSignedIn(spy, target);
  });

  it("already running: starts nothing and opens the panel signed in", async () => {
    rig = await daemon();
    await writeConfig(rig.port);
    const spy = spyOpener();
    let spawned = 0;
    const command = startCommandWith({
      probe: () => Promise.resolve("test"),
      spawnDaemon: () => {
        spawned += 1;
        return Promise.resolve(false);
      },
      opener: () => spy.opener,
    });
    expect(await command.run({ args: [], flags: { open: true } })).toBe(0);
    expect(spawned).toBe(0);
    await expectSignedIn(spy, rig);
  });

  it("without --open nothing is opened", async () => {
    rig = await daemon();
    await writeConfig(rig.port);
    const spy = spyOpener();
    const command = startCommandWith({ probe: () => Promise.resolve("test"), spawnDaemon: () => Promise.resolve(false), opener: () => spy.opener });
    expect(await command.run({ args: [], flags: {} })).toBe(0);
    expect(spy.calls).toEqual([]);
  });
});
