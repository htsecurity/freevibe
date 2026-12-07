/**
 * Files that run later on their own, outside freevibe (review 2026-12-07 M5): shell startup files,
 * login agents, the user's git config, and a repository's config, hooks and info files. Code planted
 * there runs under the user's own shell, login or git with no check, so a command that writes there,
 * or could (`cp x ~/`, `tar -C ~`), is not known: Full asks. Paths are matched on words after quote
 * removal, `~` and `$HOME` expanded; any other variable can't be resolved (a known limit).
 */
import path from "node:path";
import { foldName } from "../fs/deny.js";

/** Under the home folder: shell startup files, login agents, autostart entries, the global git config. */
const HOME_AUTORUN = [
  ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".zlogout",
  ".config/fish", "Library/LaunchAgents", ".config/autostart", ".gitconfig", ".config/git",
];
/** Inside a `.git` folder: what git reads to run programs (config, hooks, info/attributes). */
const GIT_AUTORUN = new Set(["config", "hooks", "info"]);
/** Commands that only read (or print) the words they are given; find only without its writing actions. `xxd -r` and `tree -o` write. */
const READ_ONLY = new Set([
  "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "ls", "dir", "stat", "file", "du", "diff", "cmp", "comm",
  "readlink", "realpath", "basename", "dirname", "test", "[", "jq", "od", "hexdump", "strings", "md5", "md5sum", "shasum",
  "sha1sum", "sha256sum", "sha512sum", "cksum", "find", "echo", "printf",
]);
const FIND_WRITES = /^-(fprint|fprint0|fprintf|fls|delete|exec|execdir|ok|okdir)$/u;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;

/** The absolute path a word names, `~` and `$HOME` expanded; undefined when bash would compute it otherwise. */
function resolveWord(word: string, root: string, home: string): string | undefined {
  const expanded = word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/u, home);
  if (expanded.includes("$") || expanded.startsWith("~")) return undefined;
  return path.resolve(root, expanded);
}

/** Folded segments, memoized: foldName is pure, and this runs for every segment of every word of every command (merge review F1). */
const FOLD_CACHE_LIMIT = 4096;
const foldedSegments = new Map<string, string>();

function foldSegment(segment: string): string {
  const known = foldedSegments.get(segment);
  if (known !== undefined) return known;
  if (foldedSegments.size >= FOLD_CACHE_LIMIT) foldedSegments.clear();
  const folded = foldName(segment);
  foldedSegments.set(segment, folded);
  return folded;
}

/** A path with every segment folded like the deny list (case, Unicode forms): macOS volumes ignore case. */
const foldPath = (target: string): string => target.split(path.sep).map(foldSegment).join(path.sep);

/** A folded folder and the prefix of everything inside it. */
interface Folder {
  readonly path: string;
  readonly inside: string;
}

const folderOf = (folded: string): Folder => ({ path: folded, inside: `${folded}${path.sep}` });
const within = (target: string, folder: Folder): boolean => target === folder.path || target.startsWith(folder.inside);

/** The folded home and HOME_AUTORUN as folded absolute paths, computed once per home folder. */
interface HomeAutorun {
  readonly home: string;
  readonly folded: Folder;
  readonly locations: readonly Folder[];
}

let cachedHome: HomeAutorun | undefined;
function homeAutorun(home: string): HomeAutorun {
  if (cachedHome?.home !== home) {
    const locations = HOME_AUTORUN.map((entry) => folderOf(foldPath(path.join(home, entry))));
    cachedHome = { home, folded: folderOf(foldPath(home)), locations };
  }
  return cachedHome;
}

/** A path that is, is inside, or is a folder above (inside home) one of the autorun locations. */
function isAutorunPath(target: string, home: string): boolean {
  const folded = foldPath(target);
  const segments = folded.split(path.sep);
  const git = segments.lastIndexOf(".git");
  if (git >= 0 && (git === segments.length - 1 || GIT_AUTORUN.has(segments[git + 1] ?? ""))) return true;
  const { folded: foldedHome, locations } = homeAutorun(home);
  const insideHome = within(folded, foldedHome);
  const asFolder = folderOf(folded);
  return locations.some((location) => within(folded, location) || (insideHome && within(location.path, asFolder)));
}

/**
 * A relative path that climbs out (`../../.zshrc`, `../..`): after an earlier `cd`, or with the project
 * anywhere under home, the climb can end in home, so a pure climb counts and the rest is read from home.
 */
function climbsToAutorun(word: string, home: string): boolean {
  const segments = path.normalize(word).split(/[\\/]/u).filter((segment) => segment !== "");
  const climbs = segments.findIndex((segment) => segment !== "..");
  if (segments[0] !== "..") return false;
  return climbs < 0 || isAutorunPath(path.join(home, ...segments.slice(climbs)), home);
}

/** Whether a word (or the value after `=` in `--opt=value` or `NAME=value`) names an autorun location. */
export function namesAutorunPath(word: string, root: string, home: string): boolean {
  const eq = word.indexOf("=");
  const candidates = eq > 0 && (word.startsWith("-") || ASSIGNMENT.test(word)) ? [word, word.slice(eq + 1)] : [word];
  return candidates.some((candidate) => {
    const resolved = resolveWord(candidate, root, home);
    return resolved !== undefined && (isAutorunPath(resolved, home) || climbsToAutorun(candidate, home));
  });
}

/**
 * Whether a simple command writes, or may write, to an autorun location: any redirect output, any
 * assignment value, and every argument of a command that is not a plain reader.
 */
export function touchesAutorunPath(name: string, words: readonly string[], outputs: readonly string[], root: string, home: string): boolean {
  const reader = READ_ONLY.has(name) && !(name === "find" && words.some((word) => FIND_WRITES.test(word)));
  // Each distinct word once: `git -c a=b -c a=b …` repeats words (merge review F1).
  const checked = new Set([...outputs, ...words.filter((word) => !reader || ASSIGNMENT.test(word))]);
  return [...checked].some((word) => namesAutorunPath(word, root, home));
}
