/**
 * SC-21: a FREEVIBE_HOME away from ~/.freevibe (whose name the classifier already protects) is a protected
 * path too. A command may name it in many equivalent spellings; each counts:
 *  - as given, realpath'd, `~`/`$HOME`-relative when under the user's folder, and the variable itself;
 *  - with `//` or `/./` in it, or `..` that comes back to it (every path-like word is resolved);
 *  - relative to the project root or to a folder an earlier `cd`/`pushd` (past its options, `cd` alone
 *    being the user's folder) or `env -C`/`--chdir` moved to (`../<home>/…`); more than 16 folder changes
 *    in one command count as naming it, so the work stays bounded;
 *  - behind another variable (`$H/<home name>/…`), which cannot be resolved, by the home's own name.
 * The home's own name (the folded last segment of the home and of its realpath) is also a protected name
 * piece, exactly like `.freevibe` in classify.ts (S1-R3-02): any piece of the command equal to it counts,
 * wherever it points, with no project exemption. That covers spellings this check cannot follow (other
 * tools' `-C`, `$'…'`, brace lists, `xargs {}`, cdable_vars, `env --ch`/`-S`); a same-named folder of
 * the project only makes its commands ask. The path resolution below stays as an extra check.
 * Fails closed (counts as naming it): any word naming HOME or CDPATH other than a plain `$HOME`/`${HOME}`
 * (assignments, `read`, `unset`, `export`, `printf -v`…) or cdable_vars, a folder change whose target
 * cannot be resolved here (`cd $X`, `cd ~other`, `cd -` before any other change), and a `~name/…` path
 * for another user. A `cd` is read past its redirections (`cd 2>/dev/null ~`, redirects.ts).
 * Only set when the override is set; cached per value of the variable.
 */
import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { foldName } from "../fs/deny.js";
import { expandBraces, segmentCouldBe } from "./name-glob.js";

interface MovedHome {
  readonly key: string;
  /** Folded literal spellings (as given, realpath, ~ and $HOME forms, the variable). */
  readonly spellings: readonly string[];
  /** Folded absolute folders: the home as given and its realpath. */
  readonly folders: readonly string[];
  /** The home's folded last segment, for the `$VAR/<name>` form. */
  readonly name: string;
  /** Protected name pieces (foldName): the last segment of the home and of its realpath. */
  readonly names: readonly string[];
}

/** File names compare case-insensitively on macOS and Windows. */
const foldPath = (text: string): string => (process.platform === "linux" ? text : text.toLowerCase());
const PATH_CHAR = /[\p{L}\p{N}._\-/\\~$]/u;
/** `//`, `/./`, `/.//./`…: the same folder as one separator. */
const REDUNDANT_SEPARATORS = /[\\/](?:\.?[\\/])+/gu;
/** Where a word holds a path after an option name or a list separator (`--dir=../x`, `a,b`). */
const WORD_PIECES = /[=,]/u;
const CHANGES_DIR = new Set(["cd", "pushd"]);
/** A plain `$HOME`/`${HOME}` expansion, which the spellings resolve; any other mention of HOME rebinds or edits it. */
const HOME_EXPANSION = /\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/gu;
/** A word that may change where `cd` and `~` go (HOME, CDPATH, cdable_vars): this check cannot follow it. */
const REBINDS_FOLDERS = /(?<![A-Za-z0-9_])(?:HOME|CDPATH|cdable_vars)(?![A-Za-z0-9_])/u;
/** Characters that cut a command into name pieces (classify.ts PIECE_SPLIT). */
const NAME_SPLIT = /[^\p{L}\p{N}._-]+/u;

function realOrSelf(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

let cache: MovedHome | undefined;

/** `~<this user><rest>`, when the system can tell the user's login name. */
const userTilde = (rest: string): readonly string[] => {
  const user = currentUserName();
  return user === null ? [] : [`~${user}${rest}`];
};

function movedHome(): MovedHome | undefined {
  const override = process.env.FREEVIBE_HOME;
  if (!override) return undefined;
  if (cache?.key === override) return cache;
  const home = path.resolve(override);
  const real = realOrSelf(home);
  const user = homedir();
  const underUser = (dir: string): readonly string[] => {
    const rest = dir.slice(user.length);
    return user.length > 1 && dir.startsWith(user) && (rest.startsWith("/") || rest.startsWith("\\"))
      ? [`~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`, ...userTilde(rest)]
      : [];
  };
  const all = [home, real, ...underUser(home), ...underUser(real), "$FREEVIBE_HOME", "${FREEVIBE_HOME}"]
    .map((spelling) => spelling.replace(/[\\/]+$/u, ""))
    .filter((spelling) => spelling.length > 1);
  cache = {
    key: override,
    spellings: [...new Set(all.map(foldPath))],
    folders: [...new Set([home, real].map(foldPath))],
    name: foldPath(path.basename(home)),
    names: [...new Set([home, real].map((dir) => foldName(path.basename(dir))))].filter((name) => name !== "" && name !== "." && name !== ".."),
  };
  return cache;
}

/** `spelling` appears as a whole path prefix: nothing path-like before it, a separator or the end after it. */
function containsPathPrefix(text: string, spelling: string): boolean {
  for (let at = text.indexOf(spelling); at >= 0; at = text.indexOf(spelling, at + 1)) {
    const before = at === 0 ? "" : text.charAt(at - 1);
    const after = text.charAt(at + spelling.length);
    const startsPath = before === "" || !PATH_CHAR.test(before) || (spelling.startsWith("/") && before === "=");
    if (startsPath && (after === "" || after === "/" || after === "\\" || !PATH_CHAR.test(after))) return true;
  }
  return false;
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** The moved home's protected name pieces (empty when FREEVIBE_HOME is unset), compared with foldName. */
export function movedHomeNames(): readonly string[] {
  return movedHome()?.names ?? [];
}

/** A name that cannot be one piece (it holds a space, `+`…) is matched as a folded substring instead. */
function mentionsName(texts: readonly string[], names: readonly string[]): boolean {
  const unsplittable = names.filter((name) => NAME_SPLIT.test(name));
  return unsplittable.length > 0 && texts.some((text) => unsplittable.some((name) => foldName(text).includes(name)));
}

/** Any mention of HOME (other than a plain expansion), CDPATH or cdable_vars. */
const rebindsFolders = (text: string): boolean => REBINDS_FOLDERS.test(text.replace(HOME_EXPANSION, ""));

let userName: string | null | undefined;

/** The current user's login name, or `null` when the system cannot tell (then every `~name` is unresolvable). */
function currentUserName(): string | null {
  if (userName === undefined) {
    try {
      userName = userInfo().username;
    } catch {
      userName = null;
    }
  }
  return userName;
}

/**
 * `~`, `~/x`, `~<this user>` and `~<this user>/x` as the user's folder; `undefined` for anything that cannot
 * be resolved here (`~other`, `~+`, `$X`, a command substitution).
 */
function absoluteFrom(piece: string, cwd: string): string | undefined {
  if (piece.includes("$") || piece.includes("`")) return undefined;
  if (!piece.startsWith("~")) return path.resolve(cwd, piece);
  const slash = piece.search(/[\\/]/u);
  const name = slash < 0 ? piece.slice(1) : piece.slice(1, slash);
  const user = currentUserName();
  if (name !== "" && (user === null || foldPath(name) !== foldPath(user))) return undefined;
  return path.join(homedir(), slash < 0 ? "" : piece.slice(slash));
}

/** More `cd`s than this in one command and it counts as naming the home (fail closed, bounded work). */
const MAX_FOLDER_CHANGES = 16;

/** The word `cd`/`pushd` at `index` moves to, past its options (`--`, `-P`, `-L`, `-e`, `-@`); alone, `~`. */
function changeDirTarget(words: readonly string[], index: number): string {
  for (let at = index + 1; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (word === "--") return words[at + 1] ?? "~";
    if (word.length > 1 && word.startsWith("-")) continue;
    return word;
  }
  return "~";
}

/** env's short options that take a value (the next word when not attached). */
const ENV_VALUE_LETTERS = new Set(["u", "S"]);
const ENV_LONG_WITH_VALUE = new Set(["--unset", "--split-string"]);

/**
 * The folder `env` at `index` runs its command in (`-C X`, `-CX`, `-iC X`, `--chdir X`, `--chdir=X`):
 * `undefined` when it does not change folder, `""` when the folder word is missing.
 */
function envFolder(words: readonly string[], index: number): string | undefined {
  for (let at = index + 1; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (word === "--chdir") return words[at + 1] ?? "";
    if (word.startsWith("--chdir=")) return word.slice("--chdir=".length);
    if (ENV_LONG_WITH_VALUE.has(word)) at += 1;
    else if (word.startsWith("-") && !word.startsWith("--")) {
      const cluster = shortCluster(word);
      if (cluster.folder !== undefined) return cluster.folder === "" ? (words[at + 1] ?? "") : cluster.folder;
      if (cluster.takesNext) at += 1;
    } else if (!word.startsWith("--") && !word.includes("=")) return undefined;
  }
  return undefined;
}

/** One short-option word of env: the `-C` folder (`""` = the next word), or whether a value letter takes the next word. */
function shortCluster(word: string): { readonly folder?: string; readonly takesNext: boolean } {
  for (let letter = 1; letter < word.length; letter += 1) {
    const char = word.charAt(letter);
    const rest = word.slice(letter + 1);
    if (char === "C") return { folder: rest, takesNext: false };
    if (ENV_VALUE_LETTERS.has(char)) return { takesNext: rest === "" };
  }
  return { takesNext: false };
}

/** The folder a `cd`/`pushd`/`env` word moves to: `null` when it does not move, `undefined` when it cannot be resolved. */
function folderChange(words: readonly string[], index: number, folders: readonly string[]): string | null | undefined {
  const command = path.basename(words[index] ?? "");
  const current = folders[folders.length - 1] ?? "";
  if (CHANGES_DIR.has(command)) {
    const target = changeDirTarget(words, index);
    // `cd -` returns to a folder this command already visited, else to one this check cannot know.
    if (target === "-") return folders.length > 1 ? null : undefined;
    return absoluteFrom(target, current);
  }
  if (command !== "env") return null;
  const folder = envFolder(words, index);
  if (folder === undefined) return null;
  return folder === "" ? undefined : absoluteFrom(folder, current);
}

/**
 * The folders the command may run in: the root, then each `cd`/`pushd`/`env -C` target resolved against the
 * folder before it (as a `&&` chain moves). `undefined` (count as naming the home) past
 * MAX_FOLDER_CHANGES, or on a folder change that cannot be resolved.
 */
function workingFolders(segments: readonly (readonly string[])[], root: string): readonly string[] | undefined {
  const folders = [root];
  for (const words of segments) {
    for (const index of words.keys()) {
      const moved = folderChange(words, index, folders);
      if (moved === null) continue;
      if (moved === undefined || folders.length > MAX_FOLDER_CHANGES) return undefined;
      folders.push(moved);
    }
  }
  return folders;
}

/** `$H/<home name>/…` (any variable in an earlier segment): the home behind a variable this check cannot read. */
function namesHomeBehindVariable(piece: string, name: string): boolean {
  const segments = foldPath(piece).split(/[\\/]+/u);
  const firstVariable = segments.findIndex((segment) => segment.includes("$") || segment.includes("`"));
  return firstVariable >= 0 && segments.slice(firstVariable + 1).some((segment) => segment === name);
}

/** Shell glob characters in a path segment (expanded by the shell, S2-R1-02). */
const GLOB_SEGMENT = /[*?[\]{}]/u;
/** A glob path this check can resolve (no variable or command substitution before or in it). */
const isGlobPiece = (piece: string): boolean => GLOB_SEGMENT.test(piece) && !piece.includes("$") && !piece.includes("`");

/** The path pieces of a word, after brace expansion (`{..,}/x` → `../x`, `/x`); undefined past the expansion limit. */
function pathPieces(word: string): readonly string[] | undefined {
  const words = expandBraces(word);
  return words?.flatMap((expanded) => expanded.split(WORD_PIECES));
}

/** Does any piece of a word land in the home? Too many brace words count as landing there (fail closed). */
function wordInHome(word: string, inHome: (piece: string) => boolean): boolean {
  const pieces = pathPieces(word);
  return pieces === undefined || pieces.some(inHome);
}

let defaultHomeCache: MovedHome | undefined;

/**
 * The default ~/.freevibe, for glob paths only (a `~/.*` folder before `config.json` and the like): its name is
 * a protected piece in classify.ts, and its literal spellings are matched there.
 */
function defaultHome(): MovedHome {
  if (defaultHomeCache) return defaultHomeCache;
  const home = path.join(homedir(), ".freevibe");
  const folders = [...new Set([home, realOrSelf(home)].map(foldPath))];
  defaultHomeCache = { key: home, spellings: [], folders, name: ".freevibe", names: [".freevibe"] };
  return defaultHomeCache;
}

/** With FREEVIBE_HOME unset: does a glob path of the command expand into ~/.freevibe? */
function globNamesDefaultHome(segments: readonly (readonly string[])[], root: string, commands: readonly (readonly string[])[]): boolean {
  const home = defaultHome();
  const resolved = path.resolve(root);
  const folders = workingFolders(commands, resolved) ?? [resolved];
  return segments.some((words) => words.some((word) => wordInHome(word, (piece) => isGlobPiece(piece) && globInHome(piece, home, resolved, folders))));
}

/** Could the glob segments `rest`, expanded below `base`, reach the home (or does `base` sit in it already)? */
function globFromBase(rest: readonly string[], base: string, home: MovedHome): boolean {
  const folded = foldPath(base);
  if (home.folders.some((folder) => isInside(folder, folded))) return true;
  return home.folders.some((folder) => {
    const relative = path.relative(folded, folder);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return false;
    const below = relative.split(path.sep);
    for (const [index, name] of below.entries()) {
      const segment = rest[index];
      if (segment === undefined) return false;
      if (segment.includes("**")) return true;
      if (!segmentCouldBe(segment, name)) return false;
    }
    return true;
  });
}

/**
 * A glob path (`../fv*`, `~/.*`, a `*` segment before `config.json`): the literal folder before the first glob segment
 * is resolved like any path, and each glob segment after it is matched against the home's own path below
 * that folder. The shell's leading-dot rule is not applied: dotglob, GLOBIGNORE or zsh's globdots turn it off
 * (S2-R2-02), so `~/*` counts as reaching ~/.freevibe. A `..` after a glob segment fails closed.
 */
function globInHome(piece: string, home: MovedHome, root: string, folders: readonly string[]): boolean {
  const segments = piece.split(/[\\/]+/u);
  const first = segments.findIndex((segment) => GLOB_SEGMENT.test(segment));
  const prefix = segments.slice(0, first).join("/");
  const rest = segments.slice(first).filter((segment) => segment !== "" && segment !== ".");
  if (rest.includes("..")) return true;
  const literal = prefix !== "" ? prefix : /^[\\/]/u.test(piece) ? "/" : ".";
  const absolute = path.isAbsolute(literal) || literal.startsWith("~");
  const bases = (absolute ? [absoluteFrom(literal, root)] : folders.map((cwd) => absoluteFrom(literal, cwd)));
  if (absolute && bases[0] === undefined) return literal.startsWith("~");
  return bases.some((base) => base !== undefined && globFromBase(rest, base, home));
}

/** Does a path-like piece of a word land in the home, from any folder the command may run in? */
function pieceInHome(piece: string, home: MovedHome, root: string, folders: readonly string[]): boolean {
  if (piece.length === 0) return false;
  if (namesHomeBehindVariable(piece, home.name)) return true;
  if (isGlobPiece(piece)) return globInHome(piece, home, root, folders);
  const inHome = (target: string): boolean => home.folders.some((folder) => isInside(folder, foldPath(target)));
  const absolute = path.isAbsolute(piece) || piece.startsWith("~");
  if (absolute) {
    const target = absoluteFrom(piece, root);
    // `~other/…` (another user's folder, `~+`, `~-`) cannot be resolved here: count it (fail closed).
    if (target === undefined) return piece.startsWith("~");
    return inHome(target);
  }
  // No project exemption (S1-R3-01): a home inside the project is protected there too.
  return folders.some((cwd) => {
    const target = absoluteFrom(piece, cwd);
    return target !== undefined && inHome(target);
  });
}

/**
 * Does the command name the moved freevibe home? `texts` are matched for the literal spellings (after
 * collapsing `//` and `/./`), for an unsplittable home name and for words that rebind HOME or CDPATH;
 * each word of `segments` is also resolved against the root and every folder change in `commands` (the
 * simple commands with their redirections removed; the segments when the shell gives no tokens).
 * Single-piece home names are matched in classify.ts with the other protected names.
 */
export function namesMovedHome(
  texts: readonly string[],
  segments: readonly (readonly string[])[],
  root: string,
  commands: readonly (readonly string[])[] = segments,
): boolean {
  const home = movedHome();
  if (!home) return globNamesDefaultHome(segments, root, commands);
  if (mentionsName(texts, home.names) || texts.some(rebindsFolders)) return true;
  const literal = texts.some((text) => {
    const folded = foldPath(text).replace(REDUNDANT_SEPARATORS, "/");
    return home.spellings.some((spelling) => containsPathPrefix(folded, spelling));
  });
  if (literal) return true;
  const folders = workingFolders(commands, path.resolve(root));
  if (folders === undefined) return true;
  return segments.some((words) => words.some((word) => wordInHome(word, (piece) => pieceInHome(piece, home, path.resolve(root), folders))));
}
