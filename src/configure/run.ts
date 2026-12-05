import { homedir } from "node:os";
import { gatewayBaseUrl, type UserConfig } from "../lib/config.js";
import { readTextIfExists } from "../lib/fsx.js";
import type { DetectContext, FileSnapshot, ModelAlias, Plan, PlanContext, Target } from "./types.js";

/** The real machine: home, env and platform of this process. */
export function machineContext(): DetectContext {
  return { home: homedir(), env: process.env, platform: process.platform };
}

export function planContext(machine: DetectContext, config: Pick<UserConfig, "host" | "port" | "token">, alias: ModelAlias, makeDefault: boolean): PlanContext {
  return { ...machine, baseUrl: gatewayBaseUrl(config), token: config.token, alias, makeDefault };
}

export async function readSnapshot(paths: readonly string[]): Promise<FileSnapshot> {
  const entries = await Promise.all(paths.map(async (path) => [path, await readTextIfExists(path)] as const));
  return new Map(entries);
}

/** Reads the files the target needs, then plans (the planning itself is pure). */
export async function planTarget(target: Target, ctx: PlanContext): Promise<Plan> {
  return target.plan(ctx, await readSnapshot(target.inputs(ctx)));
}
