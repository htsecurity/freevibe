/**
 * What the apply card says under "Código y otros archivos" (J0-decision.md §4.2): which sources the review
 * could not read or model, and whether the project runs code on its own when git is used or dependencies
 * are installed. Wording only: these facts never move an entry between groups (I2). Built from facts the
 * review already gathers (RealProjectFiles and the hook model). Pure.
 */
import { foldName } from "../../fs/deny.js";
import { hookModel, HOOK_CONFIG_KEYS, INSTALL_SCRIPTS, objectAt, parseObject, stringsIn, type JsonObject, type RealProjectFiles } from "./flags-hooks.js";

export interface ProjectRuns {
  /** Sources that exist but could not be read or modelled (unreadableHookFiles ∪ the model's unmodelled). */
  readonly unreadable: readonly string[];
  /** The first git mechanism found (a hook folder, hook file, hook-runner config or manifest key). */
  readonly git: string | undefined;
  /** The first install mechanism found (an install script name, or binding.gyp). */
  readonly install: string | undefined;
}

export const NO_PROJECT_RUNS: ProjectRuns = { unreadable: [], git: undefined, install: undefined };

/** HOOK_CONFIG_KEYS that are git hooks (prisma and pnpm patches run on install or by hand). */
const GIT_KEYS = HOOK_CONFIG_KEYS.filter((key) => key !== "prisma" && key !== "pnpm.patchedDependencies");
const GIT_HOOK_FILE = /(?:^|\/)(?:\.git\/hooks\/[^/]+|\.husky\/[^_/][^/]*|\.githooks\/[^/]+)$/u;
const GIT_RUNNER_CONFIG = /(?:^|\/)(?:\.lintstagedrc(?:\..*)?|lint-staged\.config\..*|\.huskyrc(?:\..*)?|husky\.config\..*|\.?simple-git-hooks\..*|\.pre-commit-config\.ya?ml|\.?lefthook(?:-local)?\.(?:ya?ml|toml|jsonc?))$/iu;

function manifests(files: RealProjectFiles): readonly { readonly path: string; readonly json: JsonObject }[] {
  const root = files.packageJson === null ? [] : [{ path: "package.json", text: files.packageJson }];
  return [...root, ...files.workspaceManifests, ...(files.ancestorManifests ?? [])].flatMap((file) => {
    const json = parseObject(file.text);
    return json === undefined ? [] : [{ path: file.path, json }];
  });
}

const valueAt = (manifest: JsonObject, dotted: string): unknown => dotted.split(".").reduce<unknown>((value, key) => objectAt(value)[key], manifest);

/**
 * A hook folder git runs from: a configured one (`core.hooksPath`, husky, lefthook's `source_dir`) always, the
 * default `.git/hooks` only when it holds a hook that is not a `*.sample` (git never runs those).
 */
function runsHooks(folder: string, files: RealProjectFiles): boolean {
  if (folder === "") return false;
  if (folder !== ".git/hooks" && !folder.endsWith("/.git/hooks")) return true;
  return files.hookFiles.some((file) => {
    const folded = file.path.split("/").map(foldName).join("/");
    return folded.startsWith(`${folder}/`) && !folded.endsWith(".sample");
  });
}

/** A hook folder the real listing holds files in (a lefthook root `source_dir` names every git hook's folder). */
function present(folder: string, files: RealProjectFiles): boolean {
  const listed = [...(files.files ?? []), ...files.hookFiles.map((file) => file.path)];
  return listed.some((rel) => rel.split("/").map(foldName).join("/").startsWith(`${folder}/`));
}

/** What the card names as why code runs at git time: a hook folder that exists, a hook file or runner config, then any hook folder (SEC-03). */
function gitSource(files: RealProjectFiles): string | undefined {
  const folders = (files.hookFolders ?? []).filter((name) => runsHooks(name, files));
  const existing = folders.find((name) => present(name, files));
  if (existing !== undefined) return existing;
  const hookFile = files.hookFiles.find((file) => (GIT_HOOK_FILE.test(file.path) && !file.path.endsWith(".sample")) || GIT_RUNNER_CONFIG.test(file.path));
  if (hookFile !== undefined) return hookFile.path;
  if (folders[0] !== undefined) return folders[0];
  for (const manifest of manifests(files)) {
    const key = GIT_KEYS.find((name) => stringsIn(valueAt(manifest.json, name)).length > 0);
    if (key !== undefined) return key;
  }
  return undefined;
}

function installSource(files: RealProjectFiles): string | undefined {
  for (const manifest of manifests(files)) {
    const scripts = objectAt(manifest.json["scripts"]);
    const script = INSTALL_SCRIPTS.find((name) => stringsIn(scripts[name]).length > 0);
    if (script !== undefined) return script;
  }
  const gyp = (path: string): boolean => path === "binding.gyp" || path.endsWith("/binding.gyp");
  return [...(files.files ?? []), ...files.hookFiles.map((file) => file.path)].find(gyp);
}

/** The card's facts for this project (J0 §4.2). */
export function projectRuns(files: RealProjectFiles, platform: NodeJS.Platform = process.platform): ProjectRuns {
  const model = hookModel(files, platform);
  return {
    unreadable: [...new Set([...(files.unreadableHookFiles ?? []), ...model.unmodelled])],
    git: gitSource(files),
    install: installSource(files),
  };
}
