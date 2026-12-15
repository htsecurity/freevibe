/**
 * Redaction sets (spec §4.6, T3, T13).
 *
 * - Global set (`redact`): every resolved provider key, config.token and the ephemeral token, plus the
 *   pattern rules. Applied to all tool output, sessions and input history.
 * - Command set (`redactCommandOutput`): the global set plus values harvested from the project's own
 *   .env* files. Applied only to run_command and !cmd output, because redacting ordinary values inside
 *   source files would corrupt edits.
 *
 * The command set follows the .env* files in two synchronous checks. On every call, a few lstats: a
 * known .env* file that changed is re-read, and the root or a folder holding a .env* file that changed
 * is re-listed, so `vercel env pull && cat .env.local` is caught at once. At most once per
 * RECHECK_INTERVAL_MS, the full walk (up to 2,000 folders) is re-stamped and redone if anything changed;
 * only a .env in a folder that had none waits for it. `refresh()` runs the walk check at once.
 * The files are always read from the real project (A13.5), even in a sandbox session.
 */
import { type BigIntStats, closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { redactSecrets, type ResolvedKey } from "../../lib/keys.js";
import type { Redactor } from "../types.js";
import { envFilesIn, scanProjectEnvFiles } from "./deny.js";
import { MIN_GLOBAL_SECRET, harvestEnvSecrets } from "./env-harvest.js";

export {
  MAX_EXTRA_USERINFOS,
  MAX_USERINFO_LENGTH,
  MIN_ENV_SECRET,
  MIN_GLOBAL_SECRET,
  envFileValues,
  harvestEnvSecrets,
  keptSecrets,
} from "./env-harvest.js";

export const REDACTED = "[redacted]";

export const REDACTED_MARKER_ERROR =
  'Your content contains "[redacted]", a placeholder for a secret. Keep the original text or ask the user for the value.';

/** Bytes read from each .env* file. */
export const MAX_ENV_FILE_BYTES = 64 * 1024;
/**
 * The streaming hold-back also covers pattern secrets (sk-…, github_pat_… up to ~93 characters), which
 * have no fixed length; private-key blocks are longer and are caught only in the final text.
 */
export const PATTERN_HOLD_BACK = 100;

/**
 * What may come right before an `sk-` secret (§4.6 deviation: `sk-` also ends ordinary words such as
 * `task-` and `disk-`, so it keeps a left boundary). Each entry ends in a letter or digit and would
 * otherwise hide the boundary. Keys glued to anything else are left to GLUED_SK_PATTERN.
 */
const SK_LEFT = [
  /^|[^A-Za-z0-9_-]/.source,
  /\\[A-Za-z]|\\u[0-9A-Fa-f]{4}|\\x[0-9A-Fa-f]{2}/.source, // a backslash escape written as text
  /%(?:25)?[0-9A-Fa-f]{2}/.source, // a URL escape, once or twice encoded
  // eslint-disable-next-line no-control-regex -- the ESC of an ANSI sequence is matched on purpose
  /(?:\x1b|\\u001[bB]|\\x1[bB]|\\033|\\e|\^\[)\[[0-9;?]*[A-Za-z]/.source, // ANSI, raw or written as text
].join("|");

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const GH_PATTERN = /gh[pousr]_[A-Za-z0-9]{16,}/g;
const GITHUB_PAT_PATTERN = /github_pat_[A-Za-z0-9_]{16,}/g;

/**
 * Pattern rules (§4.6). The other prefixes do not occur in prose, so they match anywhere, as in the spec.
 * The private-key rule runs first, so a token glued right before a block (an `xoxb-` body takes `-`) cannot
 * eat its "-----BEGIN" (J34 review 4).
 */
const XOX_PATTERN = /xox[abp]-[A-Za-z0-9-]{8,}/g;
export const SECRET_PATTERNS: readonly RegExp[] = [
  PRIVATE_KEY_PATTERN,
  new RegExp(`(?<=${SK_LEFT})sk-[A-Za-z0-9_-]{16,}`, "g"),
  GH_PATTERN,
  GITHUB_PAT_PATTERN,
  /AKIA[0-9A-Z]{16}/g,
  XOX_PATTERN,
];

/**
 * A key glued straight after a gh*_ or github_pat_ token: the token's greedy body ends with the key's prefix
 * ("sk", "xoxb", "github", "ghs") and leaves the rest of the key without it. The full key shape must follow.
 */
const GLUED_AFTER: readonly { readonly tail: RegExp; readonly follow: RegExp }[] = [
  { tail: /sk$/, follow: /^-[A-Za-z0-9_-]{16}/ },
  { tail: /xox[abp]$/, follow: /^-[A-Za-z0-9-]{8}/ },
  { tail: /github$/, follow: /^_pat_[A-Za-z0-9_]{16}/ },
  { tail: /gh[pousr]$/, follow: /^_[A-Za-z0-9]{16}/ },
];
/** How far past a match GLUED_AFTER looks. */
const GLUED_LOOK = 32;
/** The rules whose greedy body can swallow the prefix of a key glued after them. */
const GIVES_BACK: ReadonlySet<RegExp> = new Set([GH_PATTERN, GITHUB_PAT_PATTERN]);

/** The marker for a match, with the prefix of a key glued after it given back so a later round sees that key. */
function markerFor(match: string, after: string): string {
  const glued = GLUED_AFTER.find((rule) => rule.tail.test(match) && rule.follow.test(after));
  const back = glued === undefined ? "" : (match.match(glued.tail)?.[0] ?? "");
  return REDACTED + back;
}

/**
 * An `sk-` key with no left boundary (glued to a word, `_`, a digit, an ANSI code whose ESC was
 * stripped, `=3D`…). Instead of a boundary it needs a long tail (32+ characters) holding a run of 16+
 * letters and digits with both in it: almost every real `sk-` key has one, while words joined by `-` or `_`
 * (`task-runner-…`, a UUID) do not. The regex has no lookaround; `isKeyTail` checks the run in one pass.
 */
export const GLUED_SK_PATTERN = /sk-[A-Za-z0-9_-]{32,}/g;
const KEY_RUN = /[A-Za-z0-9]{16,}/g;
const DIGIT = /\d/;
const ASCII_LETTER = /[A-Za-z]/;

/** Does this `sk-…` match carry a key-like run (16+ letters and digits, both present)? */
export function isKeyTail(match: string): boolean {
  return (match.slice(3).match(KEY_RUN) ?? []).some((run) => DIGIT.test(run) && ASCII_LETTER.test(run));
}

/* ───────────────────────── Redaction ───────────────────────── */

const byLengthDesc = (secrets: readonly string[]): readonly string[] =>
  [...new Set(secrets)].filter((secret) => secret.length > 0).sort((a, b) => b.length - a.length);

/**
 * Replaces each literal with lib/keys.ts `redactSecrets` (secrets of 8 characters or more, §4.6),
 * longest first so a secret that contains another is replaced whole, then the patterns, then glued
 * `sk-` keys.
 */
export function redactWith(text: string, literals: readonly string[]): string {
  return redactSorted(text, byLengthDesc(literals));
}

/** At most this many rounds of the pattern rules (a clean text takes one, a text with secrets two). */
const MAX_PATTERN_ROUNDS = 4;

/** The glued `sk-` rule. */
const gluedSk = (text: string): string => text.replace(GLUED_SK_PATTERN, (match) => (isKeyTail(match) ? REDACTED : match));

/** One pattern rule; a gh*_ or github_pat_ match gives back the prefix of a key glued after it. */
function applyPattern(text: string, pattern: RegExp): string {
  if (!GIVES_BACK.has(pattern)) return text.replace(pattern, REDACTED);
  return text.replace(pattern, (match: string, offset: number, whole: string) =>
    markerFor(match, whole.slice(offset + match.length, offset + match.length + GLUED_LOOK)),
  );
}

/**
 * One round of the pattern rules and the glued `sk-` rule. When the text holds "xox", the glued rule also
 * runs right before the xox rule: an `xoxb-` body takes `-` but not `_`, so a glued `sk-…_…` key would lose
 * its prefix to it and show its tail (J34 review 5).
 */
function patternRound(text: string): string {
  const patterned = SECRET_PATTERNS.reduce(
    (out, pattern) => applyPattern(pattern === XOX_PATTERN && out.includes("xox") ? gluedSk(out) : out, pattern),
    text,
  );
  return gluedSk(patterned);
}

/**
 * redactWith with the literals already sorted longest first. The pattern rules run until nothing changes
 * (J34 review 4): a marker one round wrote is a left boundary for the `sk-` rule in the next, and a key a
 * token's body gave back its prefix to is matched whole there.
 */
function redactSorted(text: string, sorted: readonly string[]): string {
  let out = redactSecrets(text, sorted);
  for (let round = 0; round < MAX_PATTERN_ROUNDS; round += 1) {
    const next = patternRound(out);
    if (next === out) break;
    out = next;
  }
  return out;
}

const countMarkers = (text: string): number => text.split(REDACTED).length - 1;

/**
 * Write guard (§4.6): `write_file` and `edit_file` refuse content that adds a `[redacted]` marker not
 * already in the file. `current` is the file's content before the change (undefined for a new file).
 */
export function redactedMarkerError(current: string | undefined, next: string): string | undefined {
  return countMarkers(next) > countMarkers(current ?? "") ? REDACTED_MARKER_ERROR : undefined;
}

/* ───────────────────────── Reading the project's .env* files ───────────────────────── */

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * Reads at most MAX_ENV_FILE_BYTES of a regular file, opened without following a symlink and without
 * blocking on a FIFO; the opened file must be the one lstat saw (dev/ino), as in A13.3.
 */
export function readEnvFile(file: string): string | undefined {
  let fd: number | undefined;
  try {
    const before = lstatSync(file, { bigint: true });
    if (!before.isFile()) return undefined;
    fd = openSync(file, READ_FLAGS);
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return undefined;
    const buffer = Buffer.alloc(Math.min(Number(opened.size), MAX_ENV_FILE_BYTES));
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, read);
      if (n === 0) break;
      read += n;
    }
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * On Windows, Node 24's libuv (1.49+) answers stat and lstat by path from the copy of a folder's times kept
 * in its parent's index, which NTFS updates late: a folder can keep its old mtime after a file is added,
 * so a new .env* beside nothing known would never be noticed, and a file's copy can lag too. A handle reads
 * the item itself, as stat did before (libuv opens with backup semantics, so folders open). Fail closed: a
 * regular file is opened as well as a folder, so an edited .env is never missed. The open shares read, write
 * and delete and lasts one fstat, so only a program that demands exclusive access in that instant can see a
 * sharing violation. Never a FIFO or a link; if the open fails, the by-path answer stands.
 */
export function exactStats(p: string, byPath: BigIntStats, throughHandle: boolean = process.platform === "win32"): BigIntStats {
  if (!throughHandle || !(byPath.isDirectory() || byPath.isFile())) return byPath;
  let fd: number | undefined;
  try {
    fd = openSync(p, constants.O_RDONLY);
    return fstatSync(fd, { bigint: true });
  } catch {
    return byPath;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function fingerprint(paths: readonly string[]): string {
  return paths
    .map((p) => {
      try {
        const info = exactStats(p, statSync(p, { bigint: true }));
        return `${p}\0${info.mtimeNs}\0${info.size}\0${info.ino}`;
      } catch {
        return `${p}\0gone`;
      }
    })
    .join("\n");
}

interface Stamped {
  readonly path: string;
  /** Kind, mtime, size and inode from lstat (so a folder swapped for a symlink reads as changed), or "gone". */
  readonly stamp: string;
}

interface EnvFileSecrets extends Stamped {
  readonly secrets: readonly string[];
}

interface CommandSet {
  /** Every folder and file the walk saw, re-stamped at most once per RECHECK_INTERVAL_MS. */
  readonly walked: readonly string[];
  readonly walkStamp: string;
  /** The root and the folders that hold a .env* file, re-stamped on every call. */
  readonly hotDirs: readonly Stamped[];
  /** The known .env* files, re-stamped on every call. */
  readonly files: readonly EnvFileSecrets[];
  readonly secrets: readonly string[];
}

function stampOf(p: string): string {
  try {
    const info = exactStats(p, lstatSync(p, { bigint: true }));
    const kind = info.isDirectory() ? "d" : info.isFile() ? "f" : "o";
    return `${kind}\0${info.mtimeNs}\0${info.size}\0${info.ino}`;
  } catch {
    return "gone";
  }
}

const isDirStamp = (stamp: string): boolean => stamp.startsWith("d");

/** Stamps the file before reading it, so a write after the stamp is seen at the next check. */
function harvestFile(file: string): EnvFileSecrets {
  const stamp = stampOf(file);
  return { path: file, stamp, secrets: harvestEnvSecrets(readEnvFile(file) ?? "") };
}

const withFiles = (set: Omit<CommandSet, "files" | "secrets">, files: readonly EnvFileSecrets[]): CommandSet => ({
  ...set,
  files,
  secrets: files.flatMap((file) => file.secrets),
});

function loadCommandSet(projectRoot: string): CommandSet {
  const rootStamp = stampOf(projectRoot);
  const scan = scanProjectEnvFiles(projectRoot);
  const walked = [...scan.dirs, ...scan.files];
  const holders = [...new Set(scan.files.slice(0, MAX_HOT_FILES).map((file) => path.dirname(file)))].filter((dir) => dir !== projectRoot);
  const hotDirs = [{ path: projectRoot, stamp: rootStamp }, ...holders.map((dir) => ({ path: dir, stamp: stampOf(dir) }))];
  return withFiles({ walked, walkStamp: fingerprint(walked), hotDirs }, scan.files.map(harvestFile));
}

/** New .env* files in the watched folders whose stamp changed (only real folders are listed). */
function addedFiles(set: CommandSet, changed: readonly Stamped[]): readonly EnvFileSecrets[] {
  const listed = changed.filter((dir) => isDirStamp(dir.stamp)).flatMap((dir) => envFilesIn(dir.path));
  if (listed.length === 0) return [];
  const known = new Set(set.files.map((file) => file.path));
  return listed.filter((file) => !known.has(file)).map(harvestFile);
}

/**
 * The per-call check (a few hundred lstats at most): re-reads one of the first MAX_HOT_FILES known
 * .env* files whose stamp changed, and re-lists a watched folder whose stamp changed for new .env*
 * files. A folder that is no longer a real folder is neither listed nor read through; the next walk
 * decides.
 */
function hotChecked(set: CommandSet): CommandSet {
  const hotDirs = set.hotDirs.map((dir) => {
    const stamp = stampOf(dir.path);
    return stamp === dir.stamp ? dir : { path: dir.path, stamp };
  });
  const changed = hotDirs.filter((dir, i) => dir !== set.hotDirs[i]);
  const gone = new Set(hotDirs.filter((dir) => !isDirStamp(dir.stamp)).map((dir) => dir.path));
  const hot = set.files.slice(0, MAX_HOT_FILES);
  const checked = hot.map((file) => (gone.has(path.dirname(file.path)) || stampOf(file.path) === file.stamp ? file : harvestFile(file.path)));
  const added = addedFiles(set, changed);
  const same = changed.length === 0 && added.length === 0 && checked.every((file, i) => file === hot[i]);
  return same ? set : withFiles({ ...set, hotDirs }, [...checked, ...set.files.slice(MAX_HOT_FILES), ...added]);
}

/* ───────────────────────── The set ───────────────────────── */

/** The full .env* walk is re-checked at most this often (milliseconds). */
export const RECHECK_INTERVAL_MS = 1_000;
/** At most this many .env* files (the first the walk found, shallow first) are re-stamped on every call. */
export const MAX_HOT_FILES = 256;

export interface SecretSetOptions {
  /** The real project (never the sandbox copy, A13.5): where the .env* files are read. */
  readonly projectRoot: string;
  /** Resolved provider keys, config.token and the ephemeral token (see globalSecretsFrom). */
  readonly globalSecrets: readonly string[];
  /** A monotonic clock in milliseconds (tests pass a fake one). Defaults to performance.now. */
  readonly now?: () => number;
}

/** The session's Redactor, plus `refresh()`. */
export interface SecretSet extends Redactor {
  /** Re-checks the .env* files now (call it after a command ends, before redacting its final output). */
  refresh(): void;
}

/**
 * The global set is fixed; the command set follows the .env* files. Only `redactCommandOutput`,
 * `longestSecret` and `refresh()` touch the file system (see the module comment for the two checks).
 */
export function createSecretSet(options: SecretSetOptions): SecretSet {
  const now = options.now ?? (() => performance.now());
  const global = byLengthDesc(options.globalSecrets.filter((secret) => secret.length >= MIN_GLOBAL_SECRET));
  let command = loadCommandSet(options.projectRoot);
  let checkedAt = now();
  const refresh = (): void => {
    checkedAt = now();
    command = fingerprint(command.walked) === command.walkStamp ? hotChecked(command) : loadCommandSet(options.projectRoot);
  };
  const current = (): CommandSet => {
    if (now() - checkedAt >= RECHECK_INTERVAL_MS) refresh();
    else command = hotChecked(command);
    return command;
  };
  const longest = (secrets: readonly string[]): number => secrets.reduce((max, secret) => Math.max(max, secret.length), 0);
  return {
    redact: (text) => redactWith(text, global),
    redactCommandOutput: (text) => redactWith(text, [...global, ...current().secrets]),
    commandOutputSnapshot: () => {
      const sorted = byLengthDesc([...global, ...current().secrets]);
      return (text) => redactSorted(text, sorted);
    },
    canEndLine(text) {
      // At a tool boundary, either the text already ends in LF or the adapter
      // inserts one before the next message. Check literals on both sides.
      for (const secret of [...global, ...current().secrets]) {
        for (let i=secret.indexOf("\n"); i>=0; i=secret.indexOf("\n",i+1)) {
          if (i>0 && text.endsWith(secret.slice(0,i))) return false;
          if (text.endsWith(secret.slice(0,i+1))) return false;
        }
      }
      return true;
    },
    get longestSecret() {
      return Math.max(PATTERN_HOLD_BACK, longest(global), longest(current().secrets));
    },
    refresh,
  };
}

export interface GlobalSecretSources {
  /** From resolveKeys(): keys from the environment and from keys.env. */
  readonly keys: Readonly<Record<string, ResolvedKey>>;
  readonly configToken?: string;
  readonly ephemeralToken?: string;
}

/** The global set's literal secrets (§4.6), in a stable order. */
export function globalSecretsFrom(sources: GlobalSecretSources): readonly string[] {
  const tokens = [sources.configToken, sources.ephemeralToken].filter((token): token is string => token !== undefined && token.length > 0);
  return [...Object.values(sources.keys).map((key) => key.value), ...tokens];
}
