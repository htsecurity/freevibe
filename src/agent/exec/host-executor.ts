/**
 * The executor of a normal session (spec §5.4, §15.3, A13.3): commands run on the user's computer,
 * through run.ts, which no other file imports (arch rule b). Never constructed in a sandbox session,
 * and no sandbox, unattended or headless-sandbox file reaches it (arch rule d).
 *
 * Before anything starts, run() takes the realpath of the working folder and refuses it when it is
 * inside freevibeWorkRoot() or freevibePaths().sandboxes, decided on both the spelled and the real
 * path: a copy written by an AI never meets a host shell. A folder that is missing or outside this
 * executor's root never starts anything either.
 */
import { realpath } from "node:fs/promises";
import path from "node:path";
import { freevibePaths, freevibeWorkRoot } from "../../lib/paths.js";
import { canonicalPath, isInsideRoot, projectRoot } from "../fs/confine.js";
import type { ExecOutcome, ExecRequest, ExecResult, FolderRefusal, HostExecutor } from "../sandbox/types.js";
import { buildChildEnv } from "./child-env.js";
import { runProcess, type RunProcessRequest } from "./run.js";
import { NOT_STARTED_PREFIX, markNotStarted, resolveShell, type ShellSpec } from "./shell.js";

export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 600_000;

export interface HostExecutorOptions {
  /** The project folder; the executor's root is its realpath. */
  readonly root: string;
  /** Default: resolveShell() for this machine. */
  readonly shell?: ShellSpec;
  /** allProviderEnvNames(catalog), scrubbed from the child environment. */
  readonly providerEnvNames: readonly string[];
  /** Resolved keys and tokens: any variable holding one is scrubbed too. */
  readonly secretValues: readonly string[];
  /** Tests only: replaces run.ts so a test can count spawns. */
  readonly runner?: (request: RunProcessRequest) => Promise<ExecResult>;
}

/** Clamped to 1 ms … 600 s; anything that is not a positive finite number becomes the 120 s default. */
export function clampTimeout(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(timeoutMs), 1), MAX_TIMEOUT_MS);
}

const notRun = (output: string): ExecOutcome => ({
  kind: "ran",
  result: markNotStarted({ exitCode: null, timedOut: false, interrupted: false, output, droppedBytes: 0, ms: 0 }),
});

/** Which freevibe folder, if any, holds this path: the work root, or the sandboxes folder inside the home. */
async function forbiddenFolder(spelled: string, real: string | undefined): Promise<FolderRefusal | undefined> {
  const paths = freevibePaths();
  const zones: readonly (readonly [string, FolderRefusal])[] = [
    [freevibeWorkRoot(), "inside-work-root"],
    [paths.sandboxes, "inside-freevibe-home"],
  ];
  for (const [zone, reason] of zones) {
    const canonical = await canonicalPath(zone);
    const candidates = [spelled, ...(real === undefined ? [] : [real])];
    if (candidates.some((candidate) => isInsideRoot(zone, candidate) || isInsideRoot(canonical, candidate))) return reason;
  }
  return undefined;
}

async function realOrUndefined(p: string): Promise<string | undefined> {
  try {
    return await realpath(p);
  } catch {
    return undefined;
  }
}

export async function createHostExecutor(options: HostExecutorOptions): Promise<HostExecutor> {
  const root = await projectRoot(options.root);
  const shell = options.shell ?? resolveShell();
  const runner = options.runner ?? runProcess;
  const run = async (request: ExecRequest): Promise<ExecOutcome> => {
    const spelled = path.resolve(request.cwd);
    const real = await realOrUndefined(spelled);
    const refusal = await forbiddenFolder(spelled, real);
    if (refusal !== undefined) return { kind: "refused", failure: { kind: "folder", reason: refusal } };
    if (real === undefined) return notRun(`${NOT_STARTED_PREFIX}the folder ${spelled} is not available.`);
    if (!isInsideRoot(root, real)) return notRun(`${NOT_STARTED_PREFIX}${spelled} is outside the project.`);
    const env = buildChildEnv({ base: process.env, providerEnvNames: options.providerEnvNames, secretValues: options.secretValues });
    const result = await runner({
      command: request.command,
      cwd: real,
      timeoutMs: clampTimeout(request.timeoutMs),
      signal: request.signal,
      onOutputLine: request.onOutputLine,
      shell,
      env,
    });
    return { kind: "ran", result };
  };
  return Object.freeze({ kind: "host", root, shellLabel: shell.label, run });
}
