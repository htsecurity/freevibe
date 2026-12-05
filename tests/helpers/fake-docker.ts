/**
 * A fake `docker` (or `colima`, `limactl`, `lsof`, `ps`) binary for the sandbox engine tests (S19; reused
 * by S20, S21 and S24). Never runs the real docker or colima.
 *
 * `createFakeBin()` writes an executable Node script into a scratch folder. host-spawn.ts gives every
 * child a scrubbed env, so the script cannot learn anything from its environment: its log file and its
 * replies are baked into the script text. Each call appends one JSON line to the log with argv, env,
 * cwd, pid and process group, then answers from the first reply rule whose `match` words all appear in
 * argv (in order of the rules), or from `fallback`.
 */
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SPAWN_BINARIES, type SpawnBinary } from "../../src/agent/sandbox/host-spawn.js";

export interface FakeReply {
  /** Every word must be one of argv's elements. Empty matches every call. */
  readonly match: readonly string[];
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exitCode?: number;
  /** Sleep before answering. */
  readonly delayMs?: number;
  /** Answer at this wall-clock time (epoch ms) instead, whatever node's start-up took (for tests near a deadline). */
  readonly exitAtMs?: number;
  /** Never exit on its own (for deadline tests). */
  readonly hang?: boolean;
  /** Start a grandchild that inherits stdout and sleeps 60 s; its pid goes to the log. */
  readonly grandchild?: boolean;
}

export interface FakeCall {
  readonly bin: string;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
  readonly pid: number;
  readonly grandchildPid?: number;
}

/** Resolves once the fake log holds at least `count` calls (or rejects after `timeoutMs`). */
export async function waitForCalls(folder: FakeBinFolder, count: number, timeoutMs = 10_000): Promise<readonly FakeCall[]> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const calls = await folder.calls();
    if (calls.length >= count) return calls;
    if (Date.now() > until) throw new Error(`fake binary logged ${calls.length} of ${count} calls`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export interface FakeBinFolder {
  /** realpath of the folder holding the fake binaries. */
  readonly dir: string;
  /** Writes (or rewrites) `<dir>/<name>` with these replies. Returns its absolute path. */
  write(name: string, replies: readonly FakeReply[], fallback?: FakeReply): Promise<string>;
  calls(): Promise<readonly FakeCall[]>;
  cleanup(): Promise<void>;
}

const script = (bin: string, logFile: string, replies: readonly FakeReply[], fallback: FakeReply): string => `#!${process.execPath}
"use strict";
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const replies = ${JSON.stringify(replies)};
const fallback = ${JSON.stringify(fallback)};
const argv = process.argv.slice(2);
const rule = replies.find((r) => r.match.every((word) => argv.includes(word))) || fallback;
let grandchildPid;
if (rule.grandchild) {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: ["ignore", "inherit", "inherit"] });
  grandchildPid = child.pid;
  child.unref();
}
// macOS CoreFoundation sets __CF_USER_TEXT_ENCODING inside every process it starts in, after exec:
// the child adds it itself, so it says nothing about the env freevibe passed. Everything else is kept.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "__CF_USER_TEXT_ENCODING"));
const entry = { bin: ${JSON.stringify(bin)}, argv, env, cwd: process.cwd(), pid: process.pid, grandchildPid };
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(entry) + "\\n");
const answer = () => {
  if (rule.stdout) process.stdout.write(rule.stdout);
  if (rule.stderr) process.stderr.write(rule.stderr);
  if (rule.hang) { setInterval(() => {}, 1000); return; }
  process.exitCode = rule.exitCode || 0;
};
setTimeout(answer, rule.exitAtMs ? Math.max(0, rule.exitAtMs - Date.now()) : rule.delayMs || 0);
`;

/** A scratch folder for fake binaries and their call log. */
export async function createFakeBin(): Promise<FakeBinFolder> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "fv-fakebin-")));
  const dir = join(base, "bin");
  await mkdir(dir);
  const logFile = join(base, "calls.jsonl");
  await writeFile(logFile, "");
  return {
    dir,
    async write(name, replies, fallback = { match: [] }) {
      const file = join(dir, name);
      await writeFile(file, script(name, logFile, replies, fallback));
      await chmod(file, 0o755);
      return file;
    },
    async calls() {
      const text = await readFile(logFile, "utf8");
      return text
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as FakeCall);
    },
    cleanup: () => rm(base, { recursive: true, force: true }),
  };
}

/** Whether a pid is alive (signal 0). Pid 0 or 1 is never "alive" here: kill(0, 0) would signal the test's own group. */
export function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** host-spawn `binaryFolders` that point every allowlisted binary at one scratch folder. */
export function allBinariesIn(dir: string): Partial<Readonly<Record<SpawnBinary, readonly string[]>>> {
  return Object.fromEntries(SPAWN_BINARIES.map((binary) => [binary, [dir]]));
}
