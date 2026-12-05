/**
 * `list_files` (spec §4.1, §4.4, §4.5, §4.7) and the project walker `grep` shares.
 *
 * The walker is breadth-first from a confined folder and never follows a symlink: a symlinked folder is
 * reported as a link (no target, no descent, A13.11), and `.gitignore` files are read with the
 * hardened read, so a FIFO named `.gitignore` cannot hang it. `.git` is never shown; other denied names
 * (§4.5) are shown with the protected tag and never entered.
 */
import type { Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { join } from "node:path";
import { z } from "zod";
import { PROTECTED_TAG, deniedByName, foldName } from "../fs/deny.js";
import type { ConfinedPath } from "../fs/confine.js";
import { tr } from "../../lib/lang.js";
import type { Tool, ToolContext, ToolDef, ToolResult } from "../types.js";
import { parseToolArgs, type ToolArgSpec } from "./coerce.js";
import { compileGlob, invalidPatternMessage, type GlobMatcher } from "./glob.js";
import { ignoreBudgetAfter, ignoredEntry, parseIgnore, unreadIgnore, type IgnoreMatcher } from "./ignore.js";
import { displayPath, failure, readHardened, resolveTarget, type FileToolDeps } from "./read-file.js";
import { LIST_MAX_ENTRIES } from "./truncate.js";

/* ───────────────────────── Walker ───────────────────────── */

export type EntryKind = "file" | "dir" | "link" | "special" | "protected-file" | "protected-dir";

export interface WalkEntry {
  /** Relative to the project root, `/`-separated. */
  readonly rel: string;
  readonly abs: string;
  readonly kind: EntryKind;
}

export interface WalkOptions {
  readonly root: string;
  /** An existing folder from confinePath. */
  readonly start: ConfinedPath;
  /** Folded folder names never entered (besides `.git`). */
  readonly skipDirs: ReadonlySet<string>;
  readonly signal?: AbortSignal;
  /** Called once when MAX_WALK_ENTRIES stops the walk early. */
  readonly onLimit?: () => void;
  /** Called for each .gitignore that applies and had rules skipped (IgnoreMatcher.skipped). */
  readonly onIgnoreSkipped?: () => void;
}

/** .gitignore files larger than this are ignored. */
export const IGNORE_MAX_BYTES = 256 * 1024;
/** Added by list_files and grep when a .gitignore that applies had rules skipped (ignore.ts). */
export const IGNORE_SKIPPED_NOTE = "[some .gitignore rules were skipped (too long, too many wildcards or file too large); files they would hide are included]";
/** At most this many entries are looked at in one walk. */
export const MAX_WALK_ENTRIES = 50_000;
/** The walk gives the event loop a turn (so Esc is seen) every this many entries. */
const YIELD_EVERY = 256;

/** Read through a call, so a check after an `await` is not narrowed away by the one before it. */
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

const childRel = (parent: string, name: string): string => (parent === "" ? name : `${parent}/${name}`);

/** The folder's .gitignore, within what is left of the wildcard budget of the files above it. */
async function loadIgnore(dirAbs: string, rel: string, above: readonly IgnoreMatcher[]): Promise<IgnoreMatcher | undefined> {
  const read = await readHardened(join(dirAbs, ".gitignore"), IGNORE_MAX_BYTES);
  if (!read.ok) return read.error === "too-large" ? unreadIgnore(rel) : undefined;
  return parseIgnore(read.file.bytes.toString("utf8"), rel, ignoreBudgetAfter(above));
}

/** The .gitignore files of the folders above the start (root included), shallow first. */
async function ancestorIgnores(root: string, startRel: string): Promise<IgnoreMatcher[]> {
  const parts = startRel === "" ? [] : startRel.split("/");
  const matchers: IgnoreMatcher[] = [];
  for (let depth = 0; depth < parts.length; depth += 1) {
    const rel = parts.slice(0, depth).join("/");
    const found = await loadIgnore(join(root, ...parts.slice(0, depth)), rel, matchers);
    if (found !== undefined) matchers.push(found);
  }
  return matchers;
}

interface Pending {
  readonly abs: string;
  readonly rel: string;
  readonly matchers: readonly IgnoreMatcher[];
}

function classify(entry: Dirent, rel: string, matchers: readonly IgnoreMatcher[], skipDirs: ReadonlySet<string>): EntryKind | "skip" {
  const folded = foldName(entry.name);
  if (entry.isDirectory()) {
    if (folded === ".git" || skipDirs.has(folded) || ignoredEntry(matchers, rel, true)) return "skip";
    return deniedByName(rel) === undefined ? "dir" : "protected-dir";
  }
  if (ignoredEntry(matchers, rel, false)) return "skip";
  if (deniedByName(rel) !== undefined) return "protected-file";
  if (entry.isSymbolicLink()) return "link";
  return entry.isFile() ? "file" : "special";
}

/** Breadth-first walk of the project from `start` (module comment). Entries are sorted by name per folder. */
export async function* walkProject(options: WalkOptions): AsyncGenerator<WalkEntry> {
  const ancestors = await ancestorIgnores(options.root, options.start.rel);
  if (ancestors.some((matcher) => matcher.skipped > 0)) options.onIgnoreSkipped?.();
  const queue: Pending[] = [{ abs: options.start.real, rel: options.start.rel, matchers: ancestors }];
  let seen = 0;
  for (let next = 0; next < queue.length; next += 1) {
    const dir = queue[next];
    if (dir === undefined || options.signal?.aborted === true) return;
    const own = await loadIgnore(dir.abs, dir.rel, dir.matchers);
    if (own !== undefined && own.skipped > 0) options.onIgnoreSkipped?.();
    const matchers = own === undefined ? dir.matchers : [...dir.matchers, own];
    const entries = await readdir(dir.abs, { withFileTypes: true }).catch(() => []);
    for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if ((seen += 1) > MAX_WALK_ENTRIES) {
        options.onLimit?.();
        return;
      }
      if (seen % YIELD_EVERY === 0) {
        await nextTurn();
        if (isAborted(options.signal)) return;
      }
      const rel = childRel(dir.rel, entry.name);
      const kind = classify(entry, rel, matchers, options.skipDirs);
      if (kind === "skip") continue;
      const abs = join(dir.abs, entry.name);
      if (kind === "dir") queue.push({ abs, rel, matchers });
      yield { rel, abs, kind };
    }
  }
}

/** Skip names apply unless the searched folder is already inside one of them (§4.7). */
export function skipsFor(start: ConfinedPath, names: readonly string[]): ReadonlySet<string> {
  const inside = start.rel.split("/").some((part) => names.includes(foldName(part)));
  return new Set(inside ? [] : names);
}

/* ───────────────────────── list_files ───────────────────────── */

export interface ListFilesArgs {
  readonly path?: string;
  readonly pattern?: string;
}

/** Longest accepted glob pattern. */
export const MAX_PATTERN_CHARS = 200;
const LIST_SKIP = ["node_modules"];

const schema = z.object({ path: z.string().optional(), pattern: z.string().max(MAX_PATTERN_CHARS).optional() });

const SPEC: ToolArgSpec = {
  tool: "list_files",
  fields: { path: "string", pattern: "string" },
  repairable: true,
  expected: "{path?: string, pattern?: string}",
  example: '{"path":".","pattern":"src/**/*.ts"}',
};

export const LIST_FILES_DEF: ToolDef = {
  type: "function",
  function: {
    name: "list_files",
    description:
      "List files and folders in the project (folders end with '/'). pattern is a glob like 'src/**/*.ts'. Skips .git, node_modules and .gitignore'd files.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Folder, default '.'" },
        pattern: { type: "string" },
      },
    },
  },
};

function entryLine(entry: WalkEntry): string {
  switch (entry.kind) {
    case "dir":
      return `${entry.rel}/`;
    case "link":
      return `${entry.rel}  (link)`;
    case "special":
      return `${entry.rel}  (not a regular file)`;
    case "protected-file":
      return `${entry.rel}  ${tr(PROTECTED_TAG)}`;
    case "protected-dir":
      return `${entry.rel}/  ${tr(PROTECTED_TAG)}`;
    default:
      return entry.rel;
  }
}

const fromStart = (start: ConfinedPath, rel: string): string => (start.rel === "" ? rel : rel.slice(start.rel.length + 1));

interface Collected {
  readonly lines: string[];
  readonly total: number;
  readonly truncated: boolean;
  readonly ignoreSkipped: boolean;
}

async function collect(context: ToolContext, start: ConfinedPath, glob: GlobMatcher | undefined): Promise<Collected> {
  const lines: string[] = [];
  let total = 0;
  let truncated = false;
  let ignoreSkipped = false;
  const onLimit = (): void => {
    truncated = true;
  };
  const onIgnoreSkipped = (): void => {
    ignoreSkipped = true;
  };
  const walk = walkProject({ root: context.root, start, skipDirs: skipsFor(start, LIST_SKIP), signal: context.signal, onLimit, onIgnoreSkipped });
  for await (const entry of walk) {
    if (glob !== undefined && !glob.matches(fromStart(start, entry.rel))) continue;
    total += 1;
    if (lines.length < LIST_MAX_ENTRIES) lines.push(entryLine(entry));
  }
  return { lines: lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), total, truncated, ignoreSkipped };
}

async function executeList(deps: FileToolDeps, args: ListFilesArgs, context: ToolContext): Promise<ToolResult> {
  const resolved = await resolveTarget(deps, context, args.path ?? ".");
  if (!resolved.ok) return failure(resolved.message);
  const start = resolved.target;
  const shown = displayPath(start);
  const info = start.exists ? await stat(start.real).catch(() => undefined) : undefined;
  if (info === undefined) return failure(`Folder not found: ${shown}`);
  if (!info.isDirectory()) return failure(`${shown} is a file; use read_file.`);
  const glob = args.pattern !== undefined && args.pattern.trim() !== "" ? compileGlob(args.pattern) : undefined;
  if (glob !== undefined && !glob.valid) return failure(invalidPatternMessage(args.pattern ?? ""));
  const { lines, total, truncated, ignoreSkipped } = await collect(context, start, glob);
  const empty = glob === undefined ? "(empty folder)" : `No files match ${args.pattern ?? ""}.`;
  const more = total > lines.length ? [`[+${total - lines.length} more; use a pattern]`] : [];
  const stopped = truncated ? [`[stopped after looking at ${MAX_WALK_ENTRIES} entries; list a smaller folder]`] : [];
  const skipped = ignoreSkipped ? [IGNORE_SKIPPED_NOTE] : [];
  const content = [...(lines.length === 0 && !truncated ? [empty] : [...lines, ...more, ...stopped]), ...skipped].join("\n");
  return { content: context.redactor.redact(content), ok: true, summary: { es: `${total} entradas`, en: `${total} entries` } };
}

export function createListFilesTool(deps: FileToolDeps): Tool<ListFilesArgs> {
  return {
    name: "list_files",
    kind: "read",
    def: LIST_FILES_DEF,
    parse: (raw) => parseToolArgs(SPEC, schema, raw),
    prepare: async (args, context) => {
      const resolved = await resolveTarget(deps, context, args.path ?? ".");
      return resolved.ok ? { name: "list_files", args } : { name: "list_files", args, refusal: resolved.message };
    },
    execute: (args, context) => executeList(deps, args, context),
  };
}
