/**
 * Opening a launch URL without putting the code in any argv (web spec SC-1, D6, T-SEC-A4).
 * - macOS: `osascript -` reads `open location "<url>"` from stdin.
 * - Linux and Windows: a `<runDir>/open-<random>.html` file (0600 in a 0700 folder) holding only a meta
 *   refresh to the URL; the opener gets the file path. The daemon deletes it after the exchange or when
 *   the code expires (the name travels in the mint body).
 * `lib/term.ts openUrl` is not used here: it passes the URL as an argument.
 */
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Writable } from "node:stream";
import { randomToken } from "../auth.js";

export interface SpawnedLike {
  readonly stdin: Writable | null;
  once(event: "spawn" | "error", listener: (error?: Error) => void): void;
  unref(): void;
}

export type SpawnLike = (command: string, args: readonly string[]) => SpawnedLike;

export interface Opener {
  readonly platform: NodeJS.Platform;
  readonly spawn: SpawnLike;
  /** `~/.freevibe/run`. */
  readonly runDir: string;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** Whether this platform opens through a redirect file (everything but macOS). */
export function usesRedirectFile(platform: NodeJS.Platform): boolean {
  return platform !== "darwin";
}

/** A fresh redirect file name, matching the daemon's `redirectFileSchema`. */
export function newRedirectName(): string {
  return `open-${randomToken(16)}.html`;
}

function appleScriptString(text: string): string {
  return `"${text.replace(/[\\"]/gu, (char) => `\\${char}`)}"`;
}

function htmlAttribute(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

/** Resolves once the program started; false when it could not be spawned. */
function started(child: SpawnedLike): Promise<boolean> {
  return new Promise((resolve) => {
    child.once("spawn", () => resolve(true));
    child.once("error", () => resolve(false));
  });
}

/** Ends the child's stdin with `data` and waits until it is flushed, so the CLI may exit right after. */
function endStdin(child: SpawnedLike, data: string): Promise<void> {
  const stdin = child.stdin;
  if (stdin === null) return Promise.resolve();
  return new Promise((resolve) => {
    stdin.once("error", () => resolve());
    stdin.end(data, () => resolve());
  });
}

async function openOnMac(opener: Opener, url: string): Promise<boolean> {
  const child = opener.spawn("osascript", ["-"]);
  child.unref();
  if (!(await started(child))) return false;
  await endStdin(child, `open location ${appleScriptString(url)}\n`);
  return true;
}

async function writeRedirectFile(runDir: string, name: string, url: string): Promise<string> {
  await mkdir(runDir, { recursive: true, mode: DIR_MODE });
  await chmod(runDir, DIR_MODE);
  const file = join(runDir, name);
  const html = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${htmlAttribute(url)}">\n`;
  await writeFile(file, html, { mode: FILE_MODE, flag: "wx" });
  return file;
}

/** Opens `url` in the default browser; the code never appears in an argument. */
export async function openLaunchUrl(opener: Opener, url: string, redirectName: string): Promise<boolean> {
  if (!usesRedirectFile(opener.platform)) return openOnMac(opener, url);
  const file = await writeRedirectFile(opener.runDir, redirectName, url);
  const child = opener.platform === "win32" ? opener.spawn("rundll32", ["url.dll,FileProtocolHandler", file]) : opener.spawn("xdg-open", [file]);
  child.unref();
  const ok = await started(child);
  await endStdin(child, "");
  return ok;
}
