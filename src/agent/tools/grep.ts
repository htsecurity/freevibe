/**
 * `grep` (spec §4.1, §4.5, §4.7). The main thread walks the project (list-files.ts walker: no symlinked
 * folder is entered, `.gitignore` respected, the §4.7 skip list), applies the deny list (names and the
 * hard-link inode check) and the include glob, and hands the file list to a worker that reads and
 * matches (grep-worker.ts). The worker is terminated after 10 s, so a catastrophic regex cannot hang
 * the app. A symlinked file is searched only if its realpath passes confinement and the deny list,
 * and its matches are reported under the link's own name.
 *
 * The worker only finds line numbers. The lines shown come from the main thread, which re-reads each
 * file with matches (hardened read) and redacts it whole with the session redactor before cutting it
 * into lines (§4.6): a secret spanning lines, such as a PEM block, is redacted as in read_file.
 */
import { stat } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { confinePath, type ConfinedPath } from "../fs/confine.js";
import { checkDenied } from "../fs/deny.js";
import type { Redactor, Tool, ToolContext, ToolDef, ToolResult } from "../types.js";
import { parseToolArgs, type ToolArgSpec } from "./coerce.js";
import { compileGlob, invalidPatternMessage, type GlobMatcher } from "./glob.js";
import { GREP_WORKER_SOURCE, type GrepWorkerData, type GrepWorkerFile, type GrepWorkerMessage } from "./grep-worker.js";
import { IGNORE_SKIPPED_NOTE, MAX_PATTERN_CHARS, skipsFor, walkProject, type WalkEntry } from "./list-files.js";
import { BINARY_SNIFF_BYTES, displayPath, failure, looksBinary, readHardened, redactedLines, resolveTarget, textLines, type FileToolDeps } from "./read-file.js";
import { GREP_MAX_LINE_CHARS, GREP_MAX_MATCHES, cutLine } from "./truncate.js";

export interface GrepDeps extends FileToolDeps {
  /** Worker deadline; 10 s unless a test passes a shorter one. */
  readonly timeoutMs?: number;
}

export const GREP_TIMEOUT_MS = 10_000;
/** Files over 1 MB are skipped (§4.7). */
export const GREP_MAX_FILE_BYTES = 1024 * 1024;
/** At most this many files are searched in one call. */
export const GREP_MAX_FILES = 20_000;
/** Line length the worker sends back (diagnostics only: shown lines come from the redacted re-read). */
const RAW_LINE_CHARS = GREP_MAX_LINE_CHARS;
const GREP_SKIP = ["node_modules", "dist", "build", ".next", "coverage", ".venv", "__pycache__"];

export interface GrepArgs {
  readonly pattern: string;
  readonly path?: string;
  readonly include?: string;
  readonly ignore_case?: boolean;
}

const schema = z.object({
  pattern: z.string().min(1).max(MAX_PATTERN_CHARS),
  path: z.string().optional(),
  include: z.string().max(MAX_PATTERN_CHARS).optional(),
  ignore_case: z.boolean().optional(),
});

const SPEC: ToolArgSpec = {
  tool: "grep",
  fields: { pattern: "string", path: "string", include: "string", ignore_case: "boolean" },
  repairable: true,
  expected: "{pattern: string, path?: string, include?: string, ignore_case?: boolean}",
  example: '{"pattern":"function \\\\w+","include":"*.ts"}',
};

export const GREP_DEF: ToolDef = {
  type: "function",
  function: {
    name: "grep",
    description: "Search file contents in the project with a JavaScript regular expression. Returns 'path:line: text'.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string" },
        include: { type: "string", description: "Glob filter, e.g. '*.css'" },
        ignore_case: { type: "boolean" },
      },
      required: ["pattern"],
    },
  },
};

/* ───────────────────────── Worker ───────────────────────── */

export interface GrepRun {
  readonly items: ReadonlyArray<readonly [string, number, string]>;
  readonly total: number;
  readonly unreadable: number;
  readonly binary: number;
  readonly timedOut: boolean;
  readonly finished: boolean;
}

/** Runs the worker over `data.files`; terminated at `timeoutMs` or when `signal` aborts. Never rejects. */
export function runGrepWorker(data: GrepWorkerData, timeoutMs: number, signal?: AbortSignal): Promise<GrepRun> {
  return new Promise((resolve) => {
    let items: ReadonlyArray<readonly [string, number, string]> = [];
    let done: Extract<GrepWorkerMessage, { type: "done" }> | undefined;
    let timedOut = false;
    let settled = false;
    const worker = new Worker(GREP_WORKER_SOURCE, { eval: true, workerData: data });
    const settle = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      void worker.terminate();
      resolve({ items, total: done?.total ?? items.length, unreadable: done?.unreadable ?? 0, binary: done?.binary ?? 0, timedOut, finished: done !== undefined });
    };
    const stop = (): void => settle();
    const timer = setTimeout(() => {
      timedOut = true;
      settle();
    }, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted === true) settle();
    worker.on("message", (message: GrepWorkerMessage) => {
      if (message.type === "matches") items = [...items, ...message.items];
      else {
        done = message;
        settle();
      }
    });
    worker.on("error", settle);
    worker.on("exit", settle);
  });
}

/* ───────────────────────── Files to search ───────────────────────── */

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\/-]/g;

/** The pattern as a regex source; an invalid regex falls back to a literal search (§4.7). */
export function compilePattern(pattern: string, ignoreCase: boolean): { readonly source: string; readonly flags: string; readonly literal: boolean } {
  const flags = ignoreCase ? "i" : "";
  try {
    new RegExp(pattern, flags);
    return { source: pattern, flags, literal: false };
  } catch {
    return { source: pattern.replace(REGEX_SPECIAL, "\\$&"), flags, literal: true };
  }
}

interface Candidates {
  readonly files: GrepWorkerFile[];
  readonly denied: number;
  /** The walk or the file cap stopped before the whole folder was looked at. */
  readonly truncated: boolean;
  /** A .gitignore that applies had rules skipped (IGNORE_SKIPPED_NOTE). */
  readonly ignoreSkipped: boolean;
}

const fromStart = (start: ConfinedPath, rel: string): string => (start.rel === "" ? rel : rel.slice(start.rel.length + 1));

/** A walk entry → a file to search, "denied", or nothing. Links are followed only to a confined, allowed file. */
async function candidate(deps: GrepDeps, context: ToolContext, entry: WalkEntry): Promise<GrepWorkerFile | "denied" | undefined> {
  if (entry.kind === "protected-file" || entry.kind === "protected-dir") return "denied";
  if (entry.kind === "file") return (await checkDenied(deps.deny, { real: entry.abs })) === undefined ? { abs: entry.abs, rel: entry.rel } : "denied";
  if (entry.kind !== "link") return undefined;
  const confined = await confinePath(context.root, entry.rel);
  if (!confined.ok || !confined.exists) return undefined;
  return (await checkDenied(deps.deny, confined)) === undefined ? { abs: confined.real, rel: entry.rel } : "denied";
}

async function candidates(deps: GrepDeps, context: ToolContext, start: ConfinedPath, include: GlobMatcher | undefined): Promise<Candidates> {
  const files: GrepWorkerFile[] = [];
  let denied = 0;
  let truncated = false;
  let ignoreSkipped = false;
  const onLimit = (): void => {
    truncated = true;
  };
  const onIgnoreSkipped = (): void => {
    ignoreSkipped = true;
  };
  const walk = walkProject({ root: context.root, start, skipDirs: skipsFor(start, GREP_SKIP), signal: context.signal, onLimit, onIgnoreSkipped });
  for await (const entry of walk) {
    if (files.length >= GREP_MAX_FILES) {
      truncated = true;
      break;
    }
    if (entry.kind === "dir" || entry.kind === "special") continue;
    if (include !== undefined && entry.kind !== "protected-dir" && !include.matches(fromStart(start, entry.rel))) continue;
    const found = await candidate(deps, context, entry);
    if (found === "denied") denied += 1;
    else if (found !== undefined) files.push(found);
  }
  return { files, denied, truncated, ignoreSkipped };
}

/* ───────────────────────── Shown lines ───────────────────────── */

interface Shown {
  readonly lines: readonly string[];
  /** Matches whose file could no longer be read as it was searched. */
  readonly dropped: number;
  /**
   * Matches on lines that redaction changed. They are never shown, counted or noted: the worker matched
   * the raw line, so showing one would confirm a guess about the hidden text (§4.6).
   */
  readonly hidden: number;
}

/**
 * The matches as `path:line: text`, each file re-read and redacted whole before it is cut (module
 * comment). A match on a line that holds redacted text is left out (Shown.hidden).
 */
async function shownMatches(items: GrepRun["items"], files: readonly GrepWorkerFile[], redactor: Redactor): Promise<Shown> {
  const absOf = new Map(files.map((file) => [file.rel, file.abs]));
  const byFile = new Map<string, number[]>();
  for (const [rel, line] of items) byFile.set(rel, [...(byFile.get(rel) ?? []), line]);
  const lines: string[] = [];
  let dropped = 0;
  let hidden = 0;
  for (const [rel, numbers] of byFile) {
    const abs = absOf.get(rel);
    const read = abs === undefined ? undefined : await readHardened(abs, GREP_MAX_FILE_BYTES);
    if (read === undefined || !read.ok || looksBinary(read.file.bytes)) {
      dropped += numbers.length;
      continue;
    }
    const raw = read.file.bytes.toString("utf8");
    const plain = textLines(raw);
    const redacted = redactedLines(raw, redactor);
    for (const number of numbers) {
      const text = redacted[number - 1];
      if (text === undefined) dropped += 1;
      else if (text !== plain[number - 1]) hidden += 1;
      else lines.push(`${rel}:${number}: ${cutLine(text, GREP_MAX_LINE_CHARS)}`);
    }
  }
  return { lines, dropped, hidden };
}

/* ───────────────────────── grep ───────────────────────── */

interface NoteInput {
  readonly run: GrepRun;
  readonly shown: Shown;
  readonly found: Candidates;
  readonly literal: boolean;
  readonly timeoutMs: number;
}

function notes({ run, shown, found, literal, timeoutMs }: NoteInput): string[] {
  const listed = shown.lines.length + shown.dropped + shown.hidden;
  return [
    ...(run.total > listed ? [`[+${run.total - listed} more matches; narrow the pattern]`] : []),
    ...(shown.dropped > 0 ? [`[${shown.dropped} matches not shown: the file changed during the search]`] : []),
    ...(run.timedOut ? [`[stopped after ${timeoutMs / 1000} s: the pattern is too slow; simplify it]`] : []),
    ...(found.truncated ? [`[searched only the first ${found.files.length} files; narrow path or include]`] : []),
    ...(found.denied > 0 ? [`[skipped ${found.denied} protected file${found.denied === 1 ? "" : "s"}]`] : []),
    ...(literal ? ["[not a valid regular expression; searched for it as plain text]"] : []),
    ...(found.ignoreSkipped ? [IGNORE_SKIPPED_NOTE] : []),
  ];
}

export const GREP_CANCELLED = "grep was cancelled before it finished.";
export const GREP_FAILED = "grep stopped unexpectedly (the search worker failed); try again with a simpler pattern.";

async function findFiles(deps: GrepDeps, context: ToolContext, start: ConfinedPath, glob: GlobMatcher | undefined): Promise<Candidates> {
  const isDir = (await stat(start.real).catch(() => undefined))?.isDirectory() === true;
  return isDir ? candidates(deps, context, start, glob) : { files: [{ abs: start.real, rel: start.rel }], denied: 0, truncated: false, ignoreSkipped: false };
}

async function executeGrep(deps: GrepDeps, args: GrepArgs, context: ToolContext): Promise<ToolResult> {
  const resolved = await resolveTarget(deps, context, args.path ?? ".");
  if (!resolved.ok) return failure(resolved.message);
  const start = resolved.target;
  if (!start.exists) return failure(`Path not found: ${displayPath(start)}`);
  const glob = args.include !== undefined && args.include.trim() !== "" ? compileGlob(args.include) : undefined;
  if (glob !== undefined && !glob.valid) return failure(invalidPatternMessage(args.include ?? ""));
  const found = await findFiles(deps, context, start, glob);
  const pattern = compilePattern(args.pattern, args.ignore_case === true);
  const timeoutMs = deps.timeoutMs ?? GREP_TIMEOUT_MS;
  const run = await runGrepWorker(
    { files: found.files, source: pattern.source, flags: pattern.flags, maxStored: GREP_MAX_MATCHES, rawLineChars: RAW_LINE_CHARS, maxBytes: GREP_MAX_FILE_BYTES, sniffBytes: BINARY_SNIFF_BYTES },
    timeoutMs,
    context.signal,
  );
  if (!run.finished && !run.timedOut) return failure(context.signal.aborted ? GREP_CANCELLED : GREP_FAILED);
  const shown = await shownMatches(run.items, found.files, context.redactor);
  const extra = notes({ run, shown, found, literal: pattern.literal, timeoutMs });
  const content = [...(shown.lines.length === 0 ? ["No matches."] : shown.lines), ...extra].join("\n");
  return { content: context.redactor.redact(content), ok: !run.timedOut, summary: { es: `${run.total - shown.hidden} coincidencias`, en: `${run.total - shown.hidden} matches` } };
}

export function createGrepTool(deps: GrepDeps): Tool<GrepArgs> {
  return {
    name: "grep",
    kind: "read",
    def: GREP_DEF,
    parse: (raw) => parseToolArgs(SPEC, schema, raw),
    prepare: async (args, context) => {
      const resolved = await resolveTarget(deps, context, args.path ?? ".");
      return resolved.ok ? { name: "grep", args } : { name: "grep", args, refusal: resolved.message };
    },
    execute: (args, context) => executeGrep(deps, args, context),
  };
}
