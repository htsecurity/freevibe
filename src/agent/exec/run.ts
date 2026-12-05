/**
 * Starts one command on the user's computer (spec §5.4). Reached only through host-executor.ts
 * (A13.3, arch rule b), which checks the folder and builds the environment first. Together with
 * sandbox/host-spawn.ts this is the only file under src/agent that starts processes (arch rule e).
 *
 * - `stdio: ["ignore", "pipe", "pipe"]`, `windowsHide`, and on POSIX `detached`, so the command gets
 *   its own process group and kill-tree.ts can end everything it started.
 * - Output: stdout and stderr combined as received, each decoded on its own so UTF-8 split across
 *   chunks survives. Past the stream cap (50 MB) the head and the tail are kept and the middle is
 *   counted in `droppedBytes`.
 * - Live lines go to `onOutputLine`, split on `\n` and `\r` (a progress bar shows each state).
 * - Timeout, Esc and app exit kill the whole tree. When the command exits but something it left in
 *   the background still holds the pipes, the leftovers are killed after a short drain (T15). A
 *   leftover that let go of the pipes (`sleep 30 >/dev/null 2>&1 &`) is killed as soon as the command
 *   ends, while its process group still exists (POSIX; on Windows taskkill /T cannot find the
 *   children of a parent that has exited, a T15 residual).
 */
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { ExecResult } from "../sandbox/types.js";
import { groupAlive, killTree, killTreeNow, type KillTreeDeps } from "./kill-tree.js";
import { NOT_STARTED_PREFIX, markNotStarted, shellInvocation, type ShellSpec } from "./shell.js";

export const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
/** How long to wait for the pipes to close after the command itself exited. */
export const EXIT_DRAIN_MS = 2_000;
/** A live line longer than this is not shown (it is still in the output). */
export const MAX_LIVE_LINE_CHARS = 64 * 1024;

export interface RunProcessRequest {
  readonly command: string;
  /** realpath, already checked by host-executor.ts. */
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly onOutputLine?: (line: string) => void;
  readonly shell: ShellSpec;
  /** The scrubbed environment (child-env.ts). */
  readonly env: Readonly<Record<string, string>>;
  /** Tests only; defaults to MAX_OUTPUT_BYTES. */
  readonly maxOutputBytes?: number;
}

const killDeps = (): KillTreeDeps => ({
  platform: process.platform,
  signal: (pid, signal) => process.kill(pid, signal),
  execFile: (file, args, options, callback) => execFile(file, [...args], options, (error) => callback(error)),
  execFileSync: (file, args, options) => execFileSync(file, [...args], options),
  systemRoot: process.env.SystemRoot,
});

/* ───────────────────────── Running commands, for app exit ───────────────────────── */

let running: ReadonlySet<number> = new Set();
let exitHookInstalled = false;

/** Kills every command still running, synchronously. Installed on process exit; the app may call it too. */
export function killRunningCommands(): void {
  const deps = killDeps();
  for (const pid of running) killTreeNow(pid, deps);
}

function track(pid: number): void {
  running = new Set([...running, pid]);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", killRunningCommands);
  }
}

function untrack(pid: number): void {
  running = new Set([...running].filter((other) => other !== pid));
}

/* ───────────────────────── Output: capped buffer and live lines ───────────────────────── */

/** The longest prefix of `text` that fits in `maxBytes` of UTF-8, cut at a character boundary. */
function utf8Head(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  let cut = maxBytes;
  while (cut > 0 && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut -= 1;
  return bytes.subarray(0, cut).toString("utf8");
}

/** The longest suffix of `text` that fits in `maxBytes` of UTF-8, cut at a character boundary. */
function utf8Tail(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  let cut = bytes.length - maxBytes;
  while (cut < bytes.length && ((bytes[cut] ?? 0) & 0xc0) === 0x80) cut += 1;
  return bytes.subarray(cut).toString("utf8");
}

interface CappedOutput {
  push(text: string): void;
  result(): { readonly output: string; readonly droppedBytes: number };
}

function cappedOutput(maxBytes: number): CappedOutput {
  const half = Math.floor(maxBytes / 2);
  let head = "";
  let headBytes = 0;
  let tail = "";
  let total = 0;
  return {
    push(text) {
      total += Buffer.byteLength(text, "utf8");
      const intoHead = headBytes < half ? utf8Head(text, half - headBytes) : "";
      head += intoHead;
      headBytes += Buffer.byteLength(intoHead, "utf8");
      const rest = text.slice(intoHead.length);
      if (rest.length > 0) tail = utf8Tail(tail + rest, half);
    },
    result() {
      const dropped = total - headBytes - Buffer.byteLength(tail, "utf8");
      const marker = dropped > 0 ? `\n[… ${dropped} bytes dropped …]\n` : "";
      return { output: `${head}${marker}${tail}`, droppedBytes: dropped };
    },
  };
}

interface LineSplitter {
  push(text: string): void;
  end(): void;
}

/** Complete lines only, split on `\n` and `\r` (CRLF counts once). Overlong lines are replaced by a marker. */
function lineSplitter(emit: (line: string) => void): LineSplitter {
  let pending = "";
  let skipping = false;
  let afterCr = false;
  const flush = (): void => {
    emit(skipping ? "[…]" : pending);
    pending = "";
    skipping = false;
  };
  return {
    push(text) {
      for (const char of text) {
        if (char === "\n" && afterCr) {
          afterCr = false;
          continue;
        }
        afterCr = char === "\r";
        if (char === "\n" || char === "\r") flush();
        else if (!skipping) {
          pending += char;
          if (pending.length > MAX_LIVE_LINE_CHARS) {
            pending = "";
            skipping = true;
          }
        }
      }
    },
    end() {
      if (pending.length > 0 || skipping) flush();
    },
  };
}

/* ───────────────────────── One process ───────────────────────── */

interface Outcome {
  code: number | null;
  timedOut: boolean;
  interrupted: boolean;
  startError?: string;
}

const notStarted = (message: string, started: number, interrupted = false): ExecResult =>
  markNotStarted({
    exitCode: null,
    timedOut: false,
    interrupted,
    output: message,
    droppedBytes: 0,
    ms: Date.now() - started,
  });

function startChild(request: RunProcessRequest): ChildProcess {
  const invocation = shellInvocation(request.shell, request.command);
  return spawn(invocation.file, [...invocation.args], {
    cwd: request.cwd,
    env: { ...request.env, ...invocation.env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
}

/** Feeds both streams into the capped buffer and the live lines, each with its own decoder and line state. */
function collect(child: ChildProcess, request: RunProcessRequest, output: CappedOutput): () => void {
  const enders = [child.stdout, child.stderr].map((stream) => {
    const decoder = new StringDecoder("utf8");
    const lines = request.onOutputLine ? lineSplitter(request.onOutputLine) : undefined;
    const take = (text: string): void => {
      if (text.length === 0) return;
      output.push(text);
      lines?.push(text);
    };
    stream?.on("data", (chunk: Buffer) => take(decoder.write(chunk)));
    return () => {
      take(decoder.end());
      lines?.end();
    };
  });
  return () => enders.forEach((end) => end());
}

/** Runs a command to the end. Never throws: a command that cannot start comes back as a result. */
export function runProcess(request: RunProcessRequest): Promise<ExecResult> {
  const started = Date.now();
  if (request.signal.aborted) return Promise.resolve(notStarted("Stopped before it started.", started, true));
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = startChild(request);
    } catch (error) {
      resolve(notStarted(`${NOT_STARTED_PREFIX}${error instanceof Error ? error.message : String(error)}`, started));
      return;
    }
    supervise(child, request, started, resolve);
  });
}

function supervise(child: ChildProcess, request: RunProcessRequest, started: number, resolve: (result: ExecResult) => void): void {
  const deps = killDeps();
  const pid = child.pid;
  const outcome: Outcome = { code: null, timedOut: false, interrupted: false };
  const output = cappedOutput(request.maxOutputBytes ?? MAX_OUTPUT_BYTES);
  const endStreams = collect(child, request, output);
  let killing = false;
  const kill = (): void => {
    killing = true;
    if (pid !== undefined) void killTree(pid, deps);
  };
  /** Background leftovers that no longer hold the pipes: the group outlives the command. */
  const killLeftovers = (): void => {
    if (!killing && pid !== undefined && deps.platform !== "win32" && groupAlive(deps, pid)) kill();
  };
  const onAbort = (): void => {
    outcome.interrupted = true;
    kill();
  };
  const timer = setTimeout(() => {
    outcome.timedOut = true;
    kill();
  }, request.timeoutMs);
  let drain: NodeJS.Timeout | undefined;
  let done = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (drain) clearTimeout(drain);
    request.signal.removeEventListener("abort", onAbort);
    if (pid !== undefined) untrack(pid);
    killLeftovers();
    endStreams();
    resolve(buildResult(outcome, output, started));
  };
  if (pid !== undefined) track(pid);
  request.signal.addEventListener("abort", onAbort, { once: true });
  child.once("error", (error) => {
    outcome.startError = `${NOT_STARTED_PREFIX}${error.message}`;
    finish();
  });
  child.once("exit", (code) => {
    outcome.code = code;
    // The command ended in time: a timeout during the drain must not turn its exit code into a kill.
    clearTimeout(timer);
    drain = setTimeout(() => {
      kill();
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish();
    }, EXIT_DRAIN_MS);
  });
  child.once("close", finish);
}

function buildResult(outcome: Outcome, output: CappedOutput, started: number): ExecResult {
  const ms = Date.now() - started;
  if (outcome.startError !== undefined) return notStarted(outcome.startError, started);
  const { output: text, droppedBytes } = output.result();
  const killed = outcome.timedOut || outcome.interrupted;
  return { exitCode: killed ? null : outcome.code, timedOut: outcome.timedOut, interrupted: outcome.interrupted, output: text, droppedBytes, ms };
}
