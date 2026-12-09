/**
 * Reads what Full mode's closed grammar (full-grammar.ts) needs from the project on disk: package.json
 * script names, the literal targets of the Makefile make would read, where an operand really
 * points, whether it is a file with another hard link, what lstat finds there, and whether git works in
 * the project's own repository (full-grammar-git.ts). Each piece is read once, on first use. A missing,
 * unreadable, oversized or invalid file means no scripts or targets, so the task asks.
 */
import { lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { freevibeHome } from "../../lib/paths.js";
import { isInsideRoot } from "../fs/confine.js";
import type { EntryKind, GrammarProject } from "./full-grammar-paths.js";
import { ownsGitRepository, type Environment } from "./full-grammar-git.js";
import { MAKE_TARGET } from "./full-grammar-tasks.js";
import { readSmallFile } from "./small-file.js";

const packageScriptsSchema = z.object({ scripts: z.record(z.string(), z.string()).optional() });
/** GNU make reads the first of these that exists, following links. */
const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];
/** A rule line: targets, then `:` that does not start an assignment (`:=`, `::=`) or a double-colon rule. */
const RULE_LINE = /^([A-Za-z0-9_][\w.-]*(?:[ \t]+[A-Za-z0-9_][\w.-]*)*)[ \t]*:(?![:=])/u;

/** Something is at `target` (lstat: a link counts, even a dangling one). */
const exists = (target: string): boolean => {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
};

function readScripts(root: string): ReadonlySet<string> {
  const text = readSmallFile(path.join(root, "package.json"));
  if (text === undefined) return new Set();
  try {
    const parsed = packageScriptsSchema.safeParse(JSON.parse(text));
    return parsed.success ? new Set(Object.keys(parsed.data.scripts ?? {})) : new Set();
  } catch {
    return new Set();
  }
}

/**
 * The literal targets of the makefile make would read: the first of MAKEFILES that exists as anything
 * (a link, a folder, a dangling link). If that one is not a small regular file, there are none, so
 * `make TARGET` asks (review C-BYP-3: skipping a linked GNUmakefile read Makefile's targets while make
 * ran the linked file from outside the project).
 */
function readMakeTargets(root: string): ReadonlySet<string> {
  const makefile = MAKEFILES.map((name) => path.join(root, name)).find(exists);
  const text = makefile === undefined ? undefined : readSmallFile(makefile);
  if (text === undefined) return new Set();
  const targets = text.split("\n").flatMap((line) => RULE_LINE.exec(line)?.[1]?.split(/[ \t]+/u) ?? []);
  return new Set(targets.filter((target) => MAKE_TARGET.test(target)));
}

/**
 * The realpath of `relative` under `realRoot`, relative to it: the deepest existing ancestor is
 * resolved and the rest appended (those parts do not exist, so they are not links). A dangling link
 * anywhere on the way, or a result outside the root, is undefined.
 */
function realRelativeUnder(realRoot: string, relative: string): string | undefined {
  const target = path.resolve(realRoot, relative);
  if (!isInsideRoot(realRoot, target)) return undefined;
  const missing: string[] = [];
  for (let current = target; ; current = path.dirname(current)) {
    try {
      const real = path.join(realpathSync.native(current), ...[...missing].reverse());
      return isInsideRoot(realRoot, real) ? path.relative(realRoot, real).split(path.sep).join("/") || "." : undefined;
    } catch {
      if (exists(current) || current === path.dirname(current)) return undefined;
      missing.push(path.basename(current));
    }
  }
}

/** Nothing there: a new file, or a name under a file (`cp a b` checks the landing `b/a` too). */
const MISSING_CODES = new Set(["ENOENT", "ENOTDIR"]);

/**
 * A regular file with more than one hard link (review C-BYP-6): cp, eslint and prettier write it in
 * place, so the other names change too. Anything else unreadable counts as linked, so the writer asks.
 */
function hardLinkedUnder(realRoot: string, realRelative: string): boolean {
  try {
    const stats = statSync(path.join(realRoot, realRelative));
    return stats.isFile() && stats.nlink > 1;
  } catch (error: unknown) {
    return !(error instanceof Error && "code" in error && MISSING_CODES.has(String(error.code)));
  }
}

/**
 * What lstat finds at `relative` under `realRoot`, trailing slashes dropped first (`link/` would make
 * lstat follow the link). Nothing there is "missing"; any other error is "other", so the writer asks.
 */
function entryKindUnder(realRoot: string, relative: string): EntryKind {
  const trimmed = path.posix.normalize(relative).replace(/\/+$/u, "") || ".";
  try {
    const stats = lstatSync(path.join(realRoot, trimmed));
    return stats.isFile() ? "file" : stats.isDirectory() ? "directory" : "other";
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && MISSING_CODES.has(String(error.code)) ? "missing" : "other";
  }
}

function realOrSelf(target: string): string {
  try {
    return realpathSync.native(target);
  } catch {
    return target;
  }
}

/**
 * freevibe's home at or under `realRoot`: the active home (FREEVIBE_HOME or ~/.freevibe) and the default
 * ~/.freevibe, each as given and by realpath, compared folded when the file system ignores case.
 */
function holdsHomeUnder(realRoot: string, fold: boolean): boolean {
  const norm = (target: string): string => (fold ? target.toLowerCase() : target);
  const homes = [freevibeHome(), path.join(homedir(), ".freevibe")].flatMap((home) => [path.resolve(home), realOrSelf(home)]);
  return homes.some((home) => isInsideRoot(norm(realRoot), norm(home)));
}

/**
 * On Windows a `:` makes a drive path (`C:/x`, or `C:x`, relative to drive C's own current folder) or an
 * NTFS stream (`a.txt:s`), and `\` is a separator the folder checks here do not split on: such a word
 * has no project-relative realpath, so Full asks (Windows CI 2026-12-07, M5).
 */
const WIN32_UNREAD = /[:\\]/u;

function memo<T>(read: () => T): () => T {
  let value: { readonly read: T } | undefined;
  return () => (value ??= { read: read() }).read;
}

/**
 * The grammar's view of the project at `root` on this platform (case folded on macOS and Windows).
 * `env` is the environment freevibe's commands inherit (the host executor passes process.env on).
 */
export function diskGrammarProject(root: string, platform: NodeJS.Platform = process.platform, env: Environment = process.env): GrammarProject {
  const realRoot = memo(() => {
    try {
      return realpathSync.native(root);
    } catch {
      return undefined;
    }
  });
  const foldCase = platform === "darwin" || platform === "win32";
  const holdsHome = memo(() => {
    const base = realRoot();
    return base === undefined || holdsHomeUnder(base, foldCase);
  });
  const scripts = memo(() => readScripts(root));
  const targets = memo(() => readMakeTargets(root));
  const ownsGit = memo(() => {
    const base = realRoot();
    return base !== undefined && ownsGitRepository(base, env, platform);
  });
  return {
    hasScript: (name) => scripts().has(name),
    hasMakeTarget: (name) => targets().has(name),
    realRelative: (relative) => {
      const base = realRoot();
      if (base === undefined || (platform === "win32" && WIN32_UNREAD.test(relative))) return undefined;
      return realRelativeUnder(base, relative);
    },
    hardLinked: (realRelative) => {
      const base = realRoot();
      return base === undefined || hardLinkedUnder(base, realRelative);
    },
    entryKind: (relative) => {
      const base = realRoot();
      return base === undefined ? "other" : entryKindUnder(base, relative);
    },
    ownsGitRepository: ownsGit,
    foldCase,
    holdsFreevibeHome: holdsHome,
  };
}
