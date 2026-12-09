/**
 * lefthook settings that name other files (S9 sec round 4, R1-05/12), read from the parsed config, never
 * by regex: `extends` and `remotes` pull hooks from elsewhere (unreadable); `source_dir` and
 * `source_dir_local` are folders whose scripts lefthook runs (hook folders, joined to the root as lefthook
 * does: a leading `/` is the root's, one leaving the root is unreadable); `rc` is a file every hook
 * sources (read as a shell hook file). Paths are relative to the root, and over-matched from the config's
 * own folder too. A config the parser rejects, or a TOML one (no TOML parser here), is unmodelled by the
 * command reader (review-hook-commands.ts) already, so it is skipped here.
 */
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { YAML_AS_TOOLS } from "./yaml-as-tools.js";
import { foldName } from "../../fs/deny.js";
import { objectAt } from "./flags-hooks.js";
import { projectRel } from "./flags-hook-targets.js";
import { GIT_HOOK_NAMES } from "./flags-shape.js";

export const LEFTHOOK_CONFIG = /^\.?lefthook(-local)?\.(ya?ml|toml|jsonc?)$/u;

export interface LefthookSettings {
  /** Folded folders, relative to the root. */
  readonly hookDirs: readonly string[];
  /** Files every hook sources, relative to the root. */
  readonly rcFiles: readonly string[];
  readonly unreadable: readonly string[];
}

const EMPTY: LefthookSettings = { hookDirs: [], rcFiles: [], unreadable: [] };

function parsedObject(rel: string, text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = rel.endsWith(".json") || rel.endsWith(".jsonc") ? JSON.parse(text) : parseYaml(text, YAML_AS_TOOLS);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? objectAt(value) : undefined;
  } catch {
    return undefined;
  }
}

const folderOf = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

/** In-root paths a setting's string value may name, from the root and from the config's folder. */
function placed(rel: string, value: unknown, root: string): string[] {
  if (typeof value !== "string") return [];
  const folder = folderOf(rel);
  return [...new Set([value, folder === "" ? value : `${folder}/${value}`])].flatMap((raw) => {
    const target = projectRel(raw, root);
    return target === undefined || target === "" ? [] : [target];
  });
}

/** A relative value that leaves the root through `..`, from the root or from the config's folder. */
function leavesRoot(rel: string, value: string): boolean {
  const folder = folderOf(rel);
  const leaves = (joined: string): boolean => {
    const normal = path.posix.normalize(joined);
    return normal === ".." || normal.startsWith("../");
  };
  return leaves(value) || (folder !== "" && leaves(`${folder}/${value}`));
}

/**
 * An `rc` lefthook sources from outside the root (J30): absolute, or leaving the root through `..` from the
 * root or from the config's folder (a `\` read as `/` first). One holding `$`, a backquote, `\`, `%` or `~`
 * anywhere is expanded by a shell or by nobody here (J31), so its real target is unknown. What it holds is
 * not read, so the config is unreadable.
 */
function rcOutside(rel: string, value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (/[$`\\%~]/u.test(value) || path.posix.isAbsolute(value) || path.win32.isAbsolute(value)) return true;
  return leavesRoot(rel, value.replaceAll("\\", "/"));
}

/**
 * `source_dir` / `source_dir_local` as lefthook reads them (SEC-R2-01): it joins the value to the root
 * (`filepath.Join(root, dir)`), so a leading `/` names a folder of the root, not of the disk.
 */
const rootJoined = (value: unknown): unknown => (typeof value === "string" ? value.replace(/^\/+/u, "") : value);

/**
 * A folder setting that is the root itself (`/`, `.`, `./`): lefthook runs `<root>/<hook>/<script>`, so each
 * git hook's folder at the root is a hook folder (the root as a whole is not: every file would be one).
 */
function rootHookDirs(value: unknown, root: string): readonly string[] {
  return isRoot(value, root) ? [...GIT_HOOK_NAMES] : [];
}

/** A folder setting that resolves to the root itself (`/`, `.`, `./`, ``). */
function isRoot(value: unknown, root: string): boolean {
  const joined = rootJoined(value);
  return typeof joined === "string" && projectRel(joined, root) === "";
}

/**
 * A hook folder freevibe cannot place in the root: `~`, a `$` or backquote (expanded by nobody here, so
 * unknown), a drive path, or leaving the root through `..` once joined. Its scripts are not read: unreadable.
 */
function dirOutside(rel: string, value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (value.startsWith("~") || /[$`]/u.test(value) || (!value.startsWith("/") && path.win32.isAbsolute(value))) return true;
  return leavesRoot(rel, value.replace(/^\/+/u, ""));
}

/** The settings of one lefthook config text (module comment). */
export function lefthookSettings(root: string, rel: string, text: string): LefthookSettings {
  if (!LEFTHOOK_CONFIG.test(foldName(rel.slice(rel.lastIndexOf("/") + 1))) || rel.endsWith(".toml")) return EMPTY;
  const config = parsedObject(rel, text.replace(/^\uFEFF/u, ""));
  if (config === undefined) return EMPTY;
  const elsewhere = "extends" in config || "remotes" in config;
  // A non-string setting naming files is not modelled either.
  const odd = ["source_dir", "source_dir_local", "rc"].some((key) => key in config && typeof config[key] !== "string");
  const dirs = [config["source_dir"], config["source_dir_local"]];
  // J32: a hook folder that is the root itself: which root scripts lefthook runs is not modelled whole.
  const rootDir = dirs.some((dir) => isRoot(dir, root));
  return {
    hookDirs: dirs.flatMap((dir) => [...placed(rel, rootJoined(dir), root), ...rootHookDirs(dir, root)]).map((dir) => dir.split("/").map(foldName).join("/")),
    rcFiles: placed(rel, config["rc"], root),
    unreadable: elsewhere || odd || rootDir || rcOutside(rel, config["rc"]) || dirs.some((dir) => dirOutside(rel, dir)) ? [rel] : [],
  };
}
