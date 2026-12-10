/**
 * The CLI's launch flow run against a harness rig (web spec §11 S4 T-AUTH-1: "launch URL captured from the
 * harness"). `launchWithCli` is `freevibe web` / `start --open`: the real `openWebPanel` reading the rig's
 * app-mint-<port>.json from the temp home, the real listener-owner check and challenge; `launchFromDaemon` is
 * `serve --open`. The opener is macOS's (`osascript -`), with a spawn spy that keeps argv and stdin.
 */
import { join } from "node:path";
import { Writable } from "node:stream";
import { readAppMint, removeAppMint, writeAppMint } from "../../src/lib/app-mint.js";
import { createOwnerCheck } from "../../src/lib/loopback-owner.js";
import { openFromDaemon } from "../../src/web/launch/local.js";
import { openWebPanel, type PanelMode } from "../../src/web/launch/panel.js";
import type { Opener, SpawnLike } from "../../src/web/launch/open.js";
import type { AppRig } from "./harness.js";

/** What the launch flow needs from a rig: its temp home, its port, its plane and origin (an S4 or an S8 admin rig). */
export type LaunchTarget = Pick<AppRig, "home" | "port" | "plane" | "origin">;

export interface Spawned {
  readonly command: string;
  readonly args: readonly string[];
}

export interface Launch {
  readonly exit: number;
  readonly printed: readonly string[];
  readonly spawned: readonly Spawned[];
  /** The URL the opener got (from `open location "<url>"` on osascript's stdin). */
  readonly url: string | undefined;
}

interface SpyOpener {
  readonly opener: Opener;
  readonly spawned: Spawned[];
  stdin(): string;
}

function spyOpener(runDir: string): SpyOpener {
  const spawned: Spawned[] = [];
  const chunks: string[] = [];
  const spawn: SpawnLike = (command, args) => {
    spawned.push({ command, args: [...args] });
    const stdin = new Writable({
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk.toString("utf8"));
        done();
      },
    });
    return {
      stdin,
      once: (event, listener) => {
        if (event === "spawn") setImmediate(() => listener());
      },
      unref: () => undefined,
    };
  };
  return { opener: { platform: "darwin", spawn, runDir }, spawned, stdin: () => chunks.join("") };
}

/** The URL inside `open location "<url>"`, with AppleScript's escapes undone. */
function openedUrl(script: string): string | undefined {
  const match = /^open location "((?:[^"\\]|\\.)*)"\n$/u.exec(script);
  return match?.[1]?.replace(/\\(.)/gu, "$1");
}

function mintFile(rig: LaunchTarget): string {
  return join(rig.home, `app-mint-${rig.port}.json`);
}

/** Writes the daemon's app-mint-<port>.json into the rig's home, as `serve` does after it binds. */
async function publishMint(rig: LaunchTarget): Promise<void> {
  await writeAppMint({ pid: process.pid, port: rig.port, instanceId: rig.plane.instanceId, appOrigin: rig.origin, mintSecret: rig.plane.auth.mintSecret }, mintFile(rig));
}

/** `panelLang` is what `freevibe web --lang es|en` passes (webPanelLang). */
export async function launchWithCli(rig: LaunchTarget, mode: PanelMode, folder?: string, panelLang?: "es" | "en"): Promise<Launch> {
  await publishMint(rig);
  const spy = spyOpener(join(rig.home, "run"));
  const printed: string[] = [];
  const exit = await openWebPanel(
    { config: { host: "127.0.0.1", port: rig.port }, mode, ...(folder !== undefined ? { folder } : {}), ...(panelLang !== undefined ? { panelLang } : {}) },
    {
      readMint: (port) => readAppMint(mintFile(rig), port),
      removeMint: (record) => removeAppMint(record.pid, mintFile(rig)),
      answersAsFreevibe: () => Promise.resolve(false),
      ensureDaemon: () => Promise.resolve(false),
      owner: (host, port) => createOwnerCheck()(host, port),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      print: (line) => printed.push(line),
      opener: spy.opener,
      lang: () => "es",
    },
  );
  return { exit, printed, spawned: spy.spawned, url: openedUrl(spy.stdin()) };
}

export async function launchFromDaemon(rig: AppRig): Promise<Launch> {
  const spy = spyOpener(join(rig.home, "run"));
  const printed: string[] = [];
  const opened = await openFromDaemon(rig.plane, rig.origin, { opener: spy.opener, print: (line) => printed.push(line), lang: "es" });
  return { exit: opened ? 0 : 1, printed, spawned: spy.spawned, url: openedUrl(spy.stdin()) };
}
