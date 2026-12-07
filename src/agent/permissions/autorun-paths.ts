/**
 * Files that run later on their own, outside freevibe (review 2026-12-07 M5): shell startup files,
 * login agents, the user's git config, and a repository's config, hooks and info files. Code planted
 * there runs under the user's own shell, login or git with no check, so a command that writes there,
 * or could (`cp x ~/`, `tar -C ~`), is not known: Full asks. Paths are matched on words after quote
 * removal, `~` and `$HOME` expanded; any other variable can't be resolved (a known limit). On Windows
 * (Git Bash) `$USERPROFILE` is home too, a target off the project by drive, root or share asks, and
 * the Startup folder counts wherever it sits, as does any folder named PowerShell or WindowsPowerShell
 * (Documents is often redirected, junctioned as `My Documents` or localized) and any 8.3 short name.
 */
import { homedir } from "node:os";
import path, { type PlatformPath } from "node:path";
import { isInsideRoot } from "../fs/confine.js";
import { foldName } from "../fs/deny.js";

/** Where the paths are read: the path rules, the home folder and the platform (tests pass Windows ones on every OS). */
export interface AutorunHost {
  readonly api: PlatformPath;
  readonly home: string;
  readonly platform: NodeJS.Platform;
}

/** This machine: its own path rules, home folder and platform. */
export const thisHost = (): AutorunHost => ({ api: path, home: homedir(), platform: process.platform });

/** Under the home folder: shell startup files, login agents, autostart entries, the global git config. */
const HOME_AUTORUN = [
  ".bashrc", ".bash_profile", ".bash_login", ".bash_logout", ".profile", ".zshrc", ".zprofile", ".zshenv", ".zlogin", ".zlogout",
  ".config/fish", "Library/LaunchAgents", ".config/autostart", ".gitconfig", ".config/git",
];
/** Windows adds the Startup folder (run at sign-in) and PowerShell's profile folders (profiles and autoloaded Modules). */
const HOME_AUTORUN_WIN32 = [
  ...HOME_AUTORUN,
  "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup", "Documents/PowerShell", "Documents/WindowsPowerShell",
];
/**
 * Folded names of PowerShell's profile folders (`PowerShell` for 6+, `WindowsPowerShell` for 5.1). They sit
 * under Documents, which may be redirected (`D:\Docs`), reached through the `My Documents` junction or
 * localized (`OneDrive\Documentos`), so a segment with either name anywhere in a target counts (review R2-2).
 */
const POWERSHELL_FOLDERS = new Set(["powershell", "windowspowershell"]);
/** The folded Startup chain, matched wherever it sits; a target ending in `start menu` or a Documents folder holds one. */
const STARTUP_CHAIN = ["start menu", "programs", "startup"];
/**
 * Folded names of a Documents folder as it appears on disk: English, plus the localized names OneDrive's
 * folder backup and older Windows versions create (`OneDrive\\Documentos`, `Mis documentos`, `Eigene Dateien`).
 */
const DOCUMENTS_NAMES = [
  "documents", "my documents", "mes documents",
  "documentos", "mis documentos", "meus documentos",
  "dokumente", "eigene dokumente", "eigene dateien",
  "documenti", "documenten", "mijn documenten", "dokumenty", "moje dokumenty", "dokument", "mina dokument",
];
/** Folded names of folders that hold an autostart folder: `programs` holds Startup, the others a Documents folder. */
const AUTOSTART_PARENTS = new Set(["start menu", "programs", "onedrive", ...DOCUMENTS_NAMES]);
/** A OneDrive for work or school folder (`OneDrive - Contoso`), which holds a redirected Documents. */
const ONEDRIVE_ORG = /^onedrive - ./u;
/**
 * An 8.3 short name in the word (`STARTM~1`, `DOCUME~1`): Windows maps it to a long name nothing here can
 * see. Checked on the word only, not the project root (a temp root may be spelled `RUNNER~1`).
 */
const SHORT_NAME = /~\d/u;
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

/** The home folder written at the start of a word. Git Bash also sets USERPROFILE, and takes `\` as a separator. */
const HOME_PREFIX = /^(~|\$HOME|\$\{HOME\})(?=\/|$)/u;
const HOME_PREFIX_WIN32 = /^(~|\$HOME|\$\{HOME\}|\$USERPROFILE|\$\{USERPROFILE\})(?=[\\/]|$)/u;

/** A word with the home folder expanded; undefined when bash would compute it otherwise (another variable). */
function expandHome(word: string, host: AutorunHost): string | undefined {
  const expanded = word.replace(host.platform === "win32" ? HOME_PREFIX_WIN32 : HOME_PREFIX, host.home);
  return expanded.includes("$") || expanded.startsWith("~") ? undefined : expanded;
}

/** Git Bash's null device (`2>/dev/null`): the one rooted name that is the same everywhere. */
const NULL_DEVICE = "/dev/null";
/** `C:foo`: relative to drive C's own current folder, which nothing here can know. */
const DRIVE_RELATIVE = /^[A-Za-z]:(?![\\/])/u;
/** `/c/Users`, `/etc`, `\Users`, `//srv/share`, `\\srv\share`: Git Bash's mounts, its own root, a drive's root or a share. */
const ROOTED = /^[\\/]/u;

/**
 * Windows under Git Bash (review 2026-12-07 M5, Windows CI): a target that is drive-relative or rooted
 * lands where Git Bash's mounts or a drive's current folder say, so it is never taken as known; one on
 * a drive (`C:/…`, `C:\…`, either separator) is known only inside the project. Fail closed: the rest of
 * the check only knows the startup files of one home folder.
 */
function windowsOutside(expanded: string, root: string, host: AutorunHost): boolean {
  if (expanded === NULL_DEVICE) return false;
  if (DRIVE_RELATIVE.test(expanded) || ROOTED.test(expanded)) return true;
  return host.api.isAbsolute(expanded) && !isInsideRoot(root, host.api.resolve(root, expanded), host.platform);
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
const foldPath = (target: string, sep: string): string => target.split(sep).map(foldSegment).join(sep);

/** A folded folder and the prefix of everything inside it. */
interface Folder {
  readonly path: string;
  readonly inside: string;
}

const folderOf = (folded: string, sep: string): Folder => ({ path: folded, inside: `${folded}${sep}` });
const within = (target: string, folder: Folder): boolean => target === folder.path || target.startsWith(folder.inside);

/** The folded home and HOME_AUTORUN as folded absolute paths, computed once per home folder. */
interface HomeAutorun {
  readonly key: string;
  readonly folded: Folder;
  readonly locations: readonly Folder[];
}

let cachedHome: HomeAutorun | undefined;
function homeAutorun({ api, home, platform }: AutorunHost): HomeAutorun {
  const key = `${platform}\0${home}`;
  if (cachedHome?.key !== key) {
    const entries = platform === "win32" ? HOME_AUTORUN_WIN32 : HOME_AUTORUN;
    const locations = entries.map((entry) => folderOf(foldPath(api.join(home, entry), api.sep), api.sep));
    cachedHome = { key, folded: folderOf(foldPath(api.normalize(home), api.sep), api.sep), locations };
  }
  return cachedHome;
}

/**
 * Windows (reviews W1, R2-2), on folded segments of a resolved path, wherever they sit: the Startup chain
 * or anything in it; a `PowerShell` or `WindowsPowerShell` folder or anything in it, whatever is above it
 * (the folder holds profiles and autoloaded Modules); a target named like a Documents folder (any of
 * DOCUMENTS_NAMES), `start menu`, `programs`, `onedrive` or `onedrive - <org>` (a folder above one). Fail
 * closed: a project's own `PowerShell` folder asks too, and so does every writer in a project whose own path
 * runs through one.
 */
function isWindowsAutostart(segments: readonly string[]): boolean {
  const last = segments.at(-1) ?? "";
  if (AUTOSTART_PARENTS.has(last) || ONEDRIVE_ORG.test(last)) return true;
  return segments.some((segment, i) => POWERSHELL_FOLDERS.has(segment) || STARTUP_CHAIN.every((name, k) => segments[i + k] === name));
}

/** A path that is, is inside, or is a folder above (inside home) one of the autorun locations. */
function isAutorunPath(target: string, host: AutorunHost): boolean {
  const { sep } = host.api;
  const folded = foldPath(target, sep);
  const segments = folded.split(sep);
  const git = segments.lastIndexOf(".git");
  if (git >= 0 && (git === segments.length - 1 || GIT_AUTORUN.has(segments[git + 1] ?? ""))) return true;
  if (host.platform === "win32" && isWindowsAutostart(segments)) return true;
  const { folded: foldedHome, locations } = homeAutorun(host);
  const insideHome = within(folded, foldedHome);
  const asFolder = folderOf(folded, sep);
  return locations.some((location) => within(folded, location) || (insideHome && within(location.path, asFolder)));
}

/**
 * A relative path that climbs out (`../../.zshrc`, `../..`): after an earlier `cd`, or with the project
 * anywhere under home, the climb can end in home, so a pure climb counts and the rest is read from home.
 */
function climbsToAutorun(word: string, host: AutorunHost): boolean {
  const segments = host.api.normalize(word).split(/[\\/]/u).filter((segment) => segment !== "");
  const climbs = segments.findIndex((segment) => segment !== "..");
  if (segments[0] !== "..") return false;
  return climbs < 0 || isAutorunPath(host.api.join(host.home, ...segments.slice(climbs)), host);
}

/** Whether a word (or the value after `=` in `--opt=value` or `NAME=value`) names an autorun location. */
export function namesAutorunPath(word: string, root: string, host: AutorunHost = thisHost()): boolean {
  const eq = word.indexOf("=");
  const candidates = eq > 0 && (word.startsWith("-") || ASSIGNMENT.test(word)) ? [word, word.slice(eq + 1)] : [word];
  return candidates.some((candidate) => {
    const expanded = expandHome(candidate, host);
    if (expanded === undefined) return false;
    if (host.platform === "win32" && (windowsOutside(expanded, root, host) || SHORT_NAME.test(expanded))) return true;
    return isAutorunPath(host.api.resolve(root, expanded), host) || climbsToAutorun(candidate, host);
  });
}

/**
 * Whether a simple command writes, or may write, to an autorun location: any redirect output, any
 * assignment value, and every argument of a command that is not a plain reader.
 */
export function touchesAutorunPath(
  name: string, words: readonly string[], outputs: readonly string[], root: string, host: AutorunHost = thisHost(),
): boolean {
  const reader = READ_ONLY.has(name) && !(name === "find" && words.some((word) => FIND_WRITES.test(word)));
  // Each distinct word once: `git -c a=b -c a=b …` repeats words (merge review F1).
  const checked = new Set([...outputs, ...words.filter((word) => !reader || ASSIGNMENT.test(word))]);
  return [...checked].some((word) => namesAutorunPath(word, root, host));
}
