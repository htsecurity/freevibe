/**
 * Whether git, run at the project root, works in the project's own repository (polish 2026-12-07, after
 * recheck C-R1-3's planted-state limit). Full mode runs a git command unasked only then. Fail closed:
 * this checks a few facts about the layout and does not emulate git; anything else asks.
 *
 * - `.git` is a real folder (lstat: not a link, not a worktree's or submodule's gitfile, whose `gitdir:`
 *   may point anywhere), holding a regular HEAD file that names `ref: refs/…` or a full object id, and
 *   objects/ and refs/ folders git can search (git's own is_git_directory test). Otherwise git does not
 *   stop there: an empty or invalid `.git` makes it climb to a parent repository, outside the project.
 * - No `commondir` entry: git would read config, hooks and objects from the folder it names.
 * - No variable in the agent's environment that moves git's repository, work tree, index, objects or
 *   config, or its programs (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_COMMON_DIR,
 *   GIT_CEILING_DIRECTORIES, GIT_EXEC_PATH and every GIT_CONFIG* name), set to anything, even empty.
 *   Read from the environment freevibe itself got (the host executor passes it on), never from a child
 *   environment, which always carries freevibe's own GIT_CONFIG_COUNT hardening (child-env.ts).
 * - `.git/config` is a small regular file whose text, lowercased, names none of CONFIG_WORDS anywhere
 *   (a plain text scan, comments and values included: it over-matches on purpose, so a remote URL with
 *   `filter` in it asks). Any read error, a NUL byte or invalid UTF-8 asks.
 */
import { accessSync, constants, lstatSync } from "node:fs";
import path from "node:path";
import { readSmallFile } from "./small-file.js";

export type Environment = Readonly<Record<string, string | undefined>>;

const GIT_ENV_NAMES = new Set([
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_CEILING_DIRECTORIES", "GIT_EXEC_PATH",
]);
/** GIT_CONFIG, GIT_CONFIG_GLOBAL, GIT_CONFIG_SYSTEM, GIT_CONFIG_COUNT, GIT_CONFIG_KEY_n, GIT_CONFIG_VALUE_n, GIT_CONFIG_PARAMETERS… */
const GIT_CONFIG_PREFIX = "GIT_CONFIG";

/**
 * Config names that move the work tree (core.worktree, extensions.worktreeConfig), pull in other config
 * (include.path, includeIf), or name a program git runs for status, diff, log, add or commit (hooksPath
 * and config hooks, fsmonitor, sshCommand, editor, pager, alias, clean/smudge filters, textconv,
 * credential helpers, diff.external and a diff driver's command, gpg signing, askPass).
 */
const CONFIG_WORDS = [
  "worktree", "hookspath", "fsmonitor", "sshcommand", "editor", "pager", "include", "alias", "filter", "textconv", "credential",
  "external", "command", "gpg", "hook", "askpass",
];
/** What a valid HEAD holds: a symbolic ref under refs/, or a full SHA-1 or SHA-256 object id. */
const HEAD_CONTENT = /^(?:ref: refs\/[\x21-\x7e]+|[0-9a-f]{40}|[0-9a-f]{64})\n?$/u;
const MAX_HEAD_BYTES = 512;

/** A git location or config variable is set (any value). Names are folded on Windows, where case does not matter. */
function gitEnvironmentSet(env: Environment, platform: NodeJS.Platform): boolean {
  const fold = platform === "win32" ? (name: string) => name.toUpperCase() : (name: string) => name;
  return Object.entries(env).some(([raw, value]) => {
    if (value === undefined) return false;
    const name = fold(raw);
    return GIT_ENV_NAMES.has(name) || name.startsWith(GIT_CONFIG_PREFIX);
  });
}

/** A real folder by lstat that this process may search (git checks objects/ and refs/ with access X_OK). */
function searchableFolder(target: string): boolean {
  try {
    if (!lstatSync(target).isDirectory()) return false;
    accessSync(target, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Nothing at all at `target` (lstat); any other error counts as something there. */
function absent(target: string): boolean {
  try {
    lstatSync(target);
    return false;
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
  }
}

function headValid(gitDir: string): boolean {
  const head = readSmallFile(path.join(gitDir, "HEAD"), MAX_HEAD_BYTES);
  return head !== undefined && HEAD_CONTENT.test(head);
}

function configPlain(gitDir: string): boolean {
  const text = readSmallFile(path.join(gitDir, "config"));
  if (text === undefined || text.includes("\0") || text.includes("�")) return false;
  const lower = text.toLowerCase();
  return !CONFIG_WORDS.some((word) => lower.includes(word));
}

function ownGitDirectory(gitDir: string): boolean {
  if (!searchableFolder(gitDir)) return false;
  return headValid(gitDir) && searchableFolder(path.join(gitDir, "objects")) && searchableFolder(path.join(gitDir, "refs"))
    && absent(path.join(gitDir, "commondir")) && configPlain(gitDir);
}

/** git run at `realRoot` works in the project's own repository and nothing redirects it (see the header). */
export function ownsGitRepository(realRoot: string, env: Environment, platform: NodeJS.Platform): boolean {
  return !gitEnvironmentSet(env, platform) && ownGitDirectory(path.join(realRoot, ".git"));
}
