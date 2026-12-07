/**
 * Path confinement (spec §4.4, T6). Every path a tool receives is resolved here and must end up
 * inside the project root: realpath'd for what exists, nearest existing ancestor for what doesn't.
 * Tools act on the returned `real` path, never on the raw input.
 *
 * The rules that depend only on the text (NUL, `~`, the Windows name rules) are pure and take the
 * platform as a parameter, so they are tested on every OS. The file-system checks use the host's
 * own `node:path` and `realpath.native`.
 */
import { realpath as realpathCallback } from "node:fs";
import { lstat, stat } from "node:fs/promises";
import path, { type PlatformPath } from "node:path";
import { promisify } from "node:util";
import { sameFileIdentity } from "./identity.js";

/** fs/promises has no realpath.native; the native one returns the on-disk case and resolves 8.3 names. */
const realpathNative = promisify(realpathCallback.native);

export type ConfineReason =
  | "nul"
  | "tilde"
  | "unc"
  | "device"
  | "drive-relative"
  | "stream"
  | "trailing-dot-space"
  | "reserved-name"
  | "short-name"
  | "outside"
  | "dotdot"
  | "dangling-symlink"
  | "unresolvable";

export interface ConfinedPath {
  readonly ok: true;
  /** Canonical absolute path: the target's realpath, or the nearest existing ancestor's realpath plus the new segments. */
  readonly real: string;
  /** The input resolved lexically against the root (what the model named). */
  readonly requested: string;
  /** `real` relative to the root with `/` separators; "" for the root itself. */
  readonly rel: string;
  readonly exists: boolean;
}

export interface ConfineRefusal {
  readonly ok: false;
  readonly reason: ConfineReason;
  /** One line for the model (tool results are English). */
  readonly message: string;
}

export type ConfineResult = ConfinedPath | ConfineRefusal;

const OUTSIDE = "Paths must stay inside the project folder.";

const MESSAGES: Readonly<Record<ConfineReason, string>> = {
  nul: "The path contains a NUL byte.",
  tilde: "Paths starting with '~' are not allowed. Use a path relative to the project folder.",
  unc: "Network (UNC) paths are not allowed. Use a path relative to the project folder.",
  device: "Device paths (\\\\?\\, \\\\.\\) are not allowed. Use a path relative to the project folder.",
  "drive-relative": "Drive-relative paths such as C:foo are not allowed. Use a path relative to the project folder.",
  stream: "A ':' is only allowed after the drive letter (no alternate data streams).",
  "trailing-dot-space": "File and folder names cannot end with a dot or a space on Windows.",
  "reserved-name": "That name is reserved by Windows (CON, NUL, PRN, AUX, COM1–9, LPT1–9).",
  "short-name": "Use the full name, not the 8.3 short name (with ~1).",
  outside: OUTSIDE,
  dotdot: "'..' is not allowed after a folder that does not exist yet.",
  "dangling-symlink": "That path is a symbolic link to something that does not exist.",
  unresolvable: "That path cannot be used (a part of it is a file, a link loop, or not accessible).",
};

const refuse = (reason: ConfineReason): ConfineRefusal => ({ ok: false, reason, message: MESSAGES[reason] });

const pathApiFor = (platform: NodeJS.Platform): PlatformPath => (platform === "win32" ? path.win32 : path.posix);
const caseInsensitive = (platform: NodeJS.Platform): boolean => platform === "win32" || platform === "darwin";

/** `\\?\C:\a` → `C:\a`, `\\?\UNC\srv\share` → `\\srv\share`. realpath.native can return these for long paths on Windows. */
export function stripLongPathPrefix(p: string): string {
  if (p.startsWith("\\\\?\\UNC\\")) return `\\\\${p.slice(8)}`;
  if (p.startsWith("\\\\?\\")) return p.slice(4);
  return p;
}

/* ───────────────────────── Pure input rules ───────────────────────── */

const DEVICE_PREFIX = /^[\\/]{2}[?.][\\/]/;
const UNC_PREFIX = /^[\\/]{2}/;
const DRIVE = /^[A-Za-z]:/;
const SEPARATORS = /[\\/]/;
const TRAILING_DOT_SPACE = /[. ]$/;
const SHORT_NAME = /~\d/;
/** Windows reserves these device names with any extension, case-insensitively (superscript digits included). */
const RESERVED = new Set([
  "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$",
  ...["1", "2", "3", "4", "5", "6", "7", "8", "9", "\u00b9", "\u00b2", "\u00b3"].flatMap((d) => [`COM${d}`, `LPT${d}`]),
]);

function isReservedSegment(segment: string): boolean {
  const stem = (segment.split(".")[0] ?? "").trimEnd().toUpperCase();
  return RESERVED.has(stem);
}

function win32Rejection(input: string): ConfineReason | undefined {
  if (DEVICE_PREFIX.test(input)) return "device";
  if (UNC_PREFIX.test(input)) return "unc";
  const hasDrive = DRIVE.test(input);
  if (hasDrive && !SEPARATORS.test(input.charAt(2))) return "drive-relative";
  const rest = hasDrive ? input.slice(2) : input;
  if (rest.includes(":")) return "stream";
  for (const segment of rest.split(SEPARATORS)) {
    if (segment === "" || segment === "." || segment === "..") continue;
    if (TRAILING_DOT_SPACE.test(segment)) return "trailing-dot-space";
    if (isReservedSegment(segment)) return "reserved-name";
  }
  return undefined;
}

/** The rules that need no file system: NUL and `~` everywhere, plus the Windows name rules on win32. */
export function inputRejection(input: string, platform: NodeJS.Platform = process.platform): ConfineReason | undefined {
  if (input.includes("\0")) return "nul";
  if (input.startsWith("~")) return "tilde";
  return platform === "win32" ? win32Rejection(input) : undefined;
}

/** An 8.3-looking segment (`PROGRA~1`) whose real name is different: refused rather than resolved. */
export function shortNameChanged(segment: string, realName: string): boolean {
  return SHORT_NAME.test(segment) && segment.toLowerCase() !== realName.toLowerCase();
}

/* ───────────────────────── Inside checks ───────────────────────── */

function relativeInside(api: PlatformPath, root: string, target: string): boolean {
  const rel = api.relative(root, target);
  if (rel === "") return true;
  return !api.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${api.sep}`);
}

/**
 * Pure: is `target` the root or inside it? Uses path.relative (never a string prefix), case-insensitive
 * on win32 and darwin, with Windows long-path prefixes removed. Over-matches on a case-sensitive darwin
 * volume, so file-system callers confirm with `insideOnDisk`.
 */
export function isInsideRoot(root: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const api = pathApiFor(platform);
  const clean = (p: string): string => {
    const stripped = platform === "win32" ? stripLongPathPrefix(p) : p;
    return caseInsensitive(platform) ? stripped.toLowerCase() : stripped;
  };
  return relativeInside(api, clean(root), clean(target));
}

/**
 * Is `target` the root or inside it, spelled with exactly the same case? path.win32.relative ignores
 * case, so this compares the normalized strings instead, a separator after the root (`C:\a\Proj` never
 * holds `C:\a\Project`). Anything that needs case folding to match fails here, and insideOnDisk confirms
 * it with dev/ino.
 */
function exactlyInside(api: PlatformPath, platform: NodeJS.Platform, root: string, target: string): boolean {
  const clean = (p: string): string => api.normalize(platform === "win32" ? stripLongPathPrefix(p) : p);
  const base = clean(root);
  const full = clean(target);
  if (full === base) return true;
  return full.startsWith(base.endsWith(api.sep) ? base : `${base}${api.sep}`);
}

/** Do two paths name the same file or folder (sameFileIdentity, symlinks followed)? False if either is missing. */
export async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [sa, sb] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
    return sameFileIdentity(sa, sb);
  } catch {
    return false;
  }
}

/**
 * File-system inside check for two realpaths. An exact match (same case, on Windows too) passes. A match
 * that needs case folding passes only if the ancestor at the root's depth is the root itself (same
 * dev/ino), so a sibling that differs only in case on a case-sensitive volume (APFS, or an NTFS folder
 * with case sensitivity on) is never "inside". `isSameFile` and `platform` are replaceable only so tests
 * can stand in for a case-sensitive volume and for Windows paths.
 */
export async function insideOnDisk(
  root: string,
  real: string,
  isSameFile: (a: string, b: string) => Promise<boolean> = sameFile,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const api = pathApiFor(platform);
  if (exactlyInside(api, platform, root, real)) return true;
  if (!isInsideRoot(root, real, platform)) return false;
  const depth = segmentsOf(root).length;
  const extra = segmentsOf(real).length - depth;
  let ancestor = real;
  for (let i = 0; i < extra; i += 1) ancestor = api.dirname(ancestor);
  return isSameFile(ancestor, root);
}

function segmentsOf(p: string): string[] {
  return p.split(SEPARATORS).filter((part) => part.length > 0);
}

/** `real` relative to `root`, `/`-separated. Counts segments so it also works after a case-folded match. */
function relFrom(root: string, real: string): string {
  return segmentsOf(real).slice(segmentsOf(root).length).join("/");
}

/* ───────────────────────── Resolution ───────────────────────── */

type Probe =
  | { readonly kind: "real"; readonly real: string }
  | { readonly kind: "missing" }
  | { readonly kind: "dangling" }
  | { readonly kind: "error" };

const errorCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;

async function probe(candidate: string): Promise<Probe> {
  try {
    return { kind: "real", real: stripLongPathPrefix(await realpathNative(candidate)) };
  } catch (error) {
    if (errorCode(error) !== "ENOENT") return { kind: "error" };
  }
  try {
    await lstat(candidate);
    return { kind: "dangling" };
  } catch {
    return { kind: "missing" };
  }
}

interface Ancestor {
  /** The longest prefix of the raw path that exists, as spelled. */
  readonly spelled: string;
  readonly real: string;
  /** The segments after it, as spelled. */
  readonly remaining: readonly string[];
}

/** Walks up the raw (unnormalized) path until realpath succeeds; `..` is resolved by the OS, physically. */
async function nearestExisting(raw: string): Promise<Ancestor | ConfineReason> {
  let candidate = raw;
  let remaining: readonly string[] = [];
  for (;;) {
    const found = await probe(candidate);
    if (found.kind === "real") return { spelled: candidate, real: found.real, remaining };
    if (found.kind === "dangling") return "dangling-symlink";
    if (found.kind === "error") return "unresolvable";
    const parent = path.dirname(candidate);
    if (parent === candidate) return "unresolvable";
    remaining = [path.basename(candidate), ...remaining];
    candidate = parent;
  }
}

/** Win32 only: any `~N` segment in the existing part must keep its name through realpath. */
async function hasChangedShortName(spelled: string): Promise<boolean> {
  if (!SHORT_NAME.test(spelled)) return false;
  for (let current = spelled; path.dirname(current) !== current; current = path.dirname(current)) {
    const segment = path.basename(current);
    if (!SHORT_NAME.test(segment)) continue;
    const real = await probe(current);
    if (real.kind !== "real" || shortNameChanged(segment, path.basename(real.real))) return true;
  }
  return false;
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Resolves a tool's path argument against the project root (a realpath, see `projectRoot`).
 * Existing target: its realpath must be inside the root. New target: the nearest existing ancestor's
 * realpath must be inside the root, and the segments after it may not contain `..`.
 */
export async function confinePath(root: string, input: string): Promise<ConfineResult> {
  const rejection = inputRejection(input);
  if (rejection !== undefined) return refuse(rejection);
  const raw = input === "" ? root : path.isAbsolute(input) ? input : `${root}${path.sep}${input}`;
  const ancestor = await nearestExisting(raw);
  if (typeof ancestor === "string") return refuse(ancestor);
  if (!(await insideOnDisk(root, ancestor.real))) return refuse("outside");
  const remaining = ancestor.remaining.filter((segment) => segment !== "." && segment !== "");
  if (remaining.includes("..")) return refuse("dotdot");
  if (remaining.length > 0 && !(await isDirectory(ancestor.real))) return refuse("unresolvable");
  if (process.platform === "win32" && (await hasChangedShortName(ancestor.spelled))) return refuse("short-name");
  const real = remaining.length > 0 ? path.join(ancestor.real, ...remaining) : ancestor.real;
  return { ok: true, real, requested: path.resolve(root, input), rel: relFrom(root, real), exists: remaining.length === 0 };
}

/**
 * After `mkdir -p`, re-resolve the parent of a confined new file right before writing (§4.4). `file`
 * must be `confined.real`. The parent must still resolve to exactly `path.dirname(file)`, so a folder
 * swapped for a symlink between the check and the write is caught, even one pointing at a folder inside
 * the root that the deny list protects (`.git/hooks`).
 */
export async function confirmParentInside(root: string, file: string): Promise<boolean> {
  try {
    const expected = path.dirname(file);
    const parent = stripLongPathPrefix(await realpathNative(expected));
    return parent === expected && (await insideOnDisk(root, parent));
  } catch {
    return false;
  }
}

/** The project root: `realpath.native(cwd)` (§4.4). */
export async function projectRoot(cwd: string): Promise<string> {
  return stripLongPathPrefix(await realpathNative(cwd));
}

/**
 * Canonical spelling of a path that may not exist yet: realpath of its nearest existing ancestor plus
 * the rest, normalized. Used for folders such as the freevibe home that are compared against realpaths.
 */
export async function canonicalPath(p: string): Promise<string> {
  const absolute = path.resolve(p);
  let current = absolute;
  let rest: readonly string[] = [];
  for (;;) {
    try {
      const real = stripLongPathPrefix(await realpathNative(current));
      return rest.length > 0 ? path.join(real, ...rest) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      rest = [path.basename(current), ...rest];
      current = parent;
    }
  }
}
