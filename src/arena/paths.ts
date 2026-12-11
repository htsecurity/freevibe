/**
 * Where an arena keeps things. Metadata (run.json, the raw events, the diffs and the starting snapshot)
 * lives in FREEVIBE_HOME/arena/<runId>/. The working copies cannot live under FREEVIBE_HOME or the work
 * root (the file tools, the host executor and trust refuse them), so they go in a visible folder,
 * ~/freevibe-arena/<runId>/<n>-<model>/ (override: FREEVIBE_ARENA_DIR).
 */
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { freevibeHome } from "../lib/paths.js";
import { RUN_ID_PATTERN } from "./types.js";

export function arenaMetaRoot(): string {
  return path.join(freevibeHome(), "arena");
}

export function arenaCopiesRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.FREEVIBE_ARENA_DIR;
  return override !== undefined && override.length > 0 ? path.resolve(override) : path.join(homedir(), "freevibe-arena");
}

export function isRunId(value: string): boolean {
  return RUN_ID_PATTERN.test(value);
}

/** Throws on anything but a well-formed run id, so no caller can build a path out of one. */
export function runMetaDir(runId: string): string {
  if (!isRunId(runId)) throw new Error("Invalid arena run id.");
  return path.join(arenaMetaRoot(), runId);
}

const pad = (value: number, width = 2): string => String(value).padStart(width, "0");

export function newRunId(now: number = Date.now()): string {
  const d = new Date(now);
  const day = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  const time = `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  return `${day}-${time}-${randomBytes(3).toString("hex")}`;
}

/** `2-openrouter-qwen-qwen3-coder-free`: the lane number, then the model ref folded to a safe name. */
export function laneFolderName(lane: number, model: string): string {
  const slug = model.toLowerCase().replace(/[^a-z0-9.]+/gu, "-").replace(/^[-.]+|[-.]+$/gu, "").slice(0, 60);
  return `${lane}-${slug.length > 0 ? slug : "model"}`;
}

export const LANE_FOLDER_PATTERN = /^[1-9][0-9]?-[a-z0-9][a-z0-9.-]*$/u;
