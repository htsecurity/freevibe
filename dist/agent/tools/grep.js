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
import { confinePath } from "../fs/confine.js";
import { checkDenied } from "../fs/deny.js";
import { parseToolArgs } from "./coerce.js";
import { compileGlob, invalidPatternMessage } from "./glob.js";
import { GREP_WORKER_SOURCE } from "./grep-worker.js";
import { IGNORE_SKIPPED_NOTE, MAX_PATTERN_CHARS, skipsFor, walkProject } from "./list-files.js";
import { BINARY_SNIFF_BYTES, displayPath, failure, looksBinary, readHardened, redactedLines, resolveTarget, textLines } from "./read-file.js";
import { GREP_MAX_LINE_CHARS, GREP_MAX_MATCHES, cutLine } from "./truncate.js";
export const GREP_TIMEOUT_MS = 10_000;
/** Files over 1 MB are skipped (§4.7). */
export const GREP_MAX_FILE_BYTES = 1024 * 1024;
/** At most this many files are searched in one call. */
export const GREP_MAX_FILES = 20_000;
/** Line length the worker sends back (diagnostics only: shown lines come from the redacted re-read). */
const RAW_LINE_CHARS = GREP_MAX_LINE_CHARS;
const GREP_SKIP = ["node_modules", "dist", "build", ".next", "coverage", ".venv", "__pycache__"];
const schema = z.object({
    pattern: z.string().min(1).max(MAX_PATTERN_CHARS),
    path: z.string().optional(),
    include: z.string().max(MAX_PATTERN_CHARS).optional(),
    ignore_case: z.boolean().optional(),
});
const SPEC = {
    tool: "grep",
    fields: { pattern: "string", path: "string", include: "string", ignore_case: "boolean" },
    repairable: true,
    expected: "{pattern: string, path?: string, include?: string, ignore_case?: boolean}",
    example: '{"pattern":"function \\\\w+","include":"*.ts"}',
};
export const GREP_DEF = {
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
/** Runs the worker over `data.files`; terminated at `timeoutMs` or when `signal` aborts. Never rejects. */
export function runGrepWorker(data, timeoutMs, signal) {
    return new Promise((resolve) => {
        let items = [];
        let done;
        let timedOut = false;
        let settled = false;
        const worker = new Worker(GREP_WORKER_SOURCE, { eval: true, workerData: data });
        const settle = () => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", stop);
            void worker.terminate();
            resolve({ items, total: done?.total ?? items.length, unreadable: done?.unreadable ?? 0, binary: done?.binary ?? 0, timedOut, finished: done !== undefined });
        };
        const stop = () => settle();
        const timer = setTimeout(() => {
            timedOut = true;
            settle();
        }, timeoutMs);
        signal?.addEventListener("abort", stop, { once: true });
        if (signal?.aborted === true)
            settle();
        worker.on("message", (message) => {
            if (message.type === "matches")
                items = [...items, ...message.items];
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
export function compilePattern(pattern, ignoreCase) {
    const flags = ignoreCase ? "i" : "";
    try {
        new RegExp(pattern, flags);
        return { source: pattern, flags, literal: false };
    }
    catch {
        return { source: pattern.replace(REGEX_SPECIAL, "\\$&"), flags, literal: true };
    }
}
const fromStart = (start, rel) => (start.rel === "" ? rel : rel.slice(start.rel.length + 1));
/** A walk entry → a file to search, "denied", or nothing. Links are followed only to a confined, allowed file. */
async function candidate(deps, context, entry) {
    if (entry.kind === "protected-file" || entry.kind === "protected-dir")
        return "denied";
    if (entry.kind === "file")
        return (await checkDenied(deps.deny, { real: entry.abs })) === undefined ? { abs: entry.abs, rel: entry.rel } : "denied";
    if (entry.kind !== "link")
        return undefined;
    const confined = await confinePath(context.root, entry.rel);
    if (!confined.ok || !confined.exists)
        return undefined;
    return (await checkDenied(deps.deny, confined)) === undefined ? { abs: confined.real, rel: entry.rel } : "denied";
}
async function candidates(deps, context, start, include) {
    const files = [];
    let denied = 0;
    let truncated = false;
    let ignoreSkipped = false;
    const onLimit = () => {
        truncated = true;
    };
    const onIgnoreSkipped = () => {
        ignoreSkipped = true;
    };
    const walk = walkProject({ root: context.root, start, skipDirs: skipsFor(start, GREP_SKIP), signal: context.signal, onLimit, onIgnoreSkipped });
    for await (const entry of walk) {
        if (files.length >= GREP_MAX_FILES) {
            truncated = true;
            break;
        }
        if (entry.kind === "dir" || entry.kind === "special")
            continue;
        if (include !== undefined && entry.kind !== "protected-dir" && !include.matches(fromStart(start, entry.rel)))
            continue;
        const found = await candidate(deps, context, entry);
        if (found === "denied")
            denied += 1;
        else if (found !== undefined)
            files.push(found);
    }
    return { files, denied, truncated, ignoreSkipped };
}
/**
 * The matches as `path:line: text`, each file re-read and redacted whole before it is cut (module
 * comment). A match on a line that holds redacted text is left out (Shown.hidden).
 */
async function shownMatches(items, files, redactor) {
    const absOf = new Map(files.map((file) => [file.rel, file.abs]));
    const byFile = new Map();
    for (const [rel, line] of items)
        byFile.set(rel, [...(byFile.get(rel) ?? []), line]);
    const lines = [];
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
            if (text === undefined)
                dropped += 1;
            else if (text !== plain[number - 1])
                hidden += 1;
            else
                lines.push(`${rel}:${number}: ${cutLine(text, GREP_MAX_LINE_CHARS)}`);
        }
    }
    return { lines, dropped, hidden };
}
function notes({ run, shown, found, literal, timeoutMs }) {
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
async function findFiles(deps, context, start, glob) {
    const isDir = (await stat(start.real).catch(() => undefined))?.isDirectory() === true;
    return isDir ? candidates(deps, context, start, glob) : { files: [{ abs: start.real, rel: start.rel }], denied: 0, truncated: false, ignoreSkipped: false };
}
async function executeGrep(deps, args, context) {
    const resolved = await resolveTarget(deps, context, args.path ?? ".");
    if (!resolved.ok)
        return failure(resolved.message);
    const start = resolved.target;
    if (!start.exists)
        return failure(`Path not found: ${displayPath(start)}`);
    const glob = args.include !== undefined && args.include.trim() !== "" ? compileGlob(args.include) : undefined;
    if (glob !== undefined && !glob.valid)
        return failure(invalidPatternMessage(args.include ?? ""));
    const found = await findFiles(deps, context, start, glob);
    const pattern = compilePattern(args.pattern, args.ignore_case === true);
    const timeoutMs = deps.timeoutMs ?? GREP_TIMEOUT_MS;
    const run = await runGrepWorker({ files: found.files, source: pattern.source, flags: pattern.flags, maxStored: GREP_MAX_MATCHES, rawLineChars: RAW_LINE_CHARS, maxBytes: GREP_MAX_FILE_BYTES, sniffBytes: BINARY_SNIFF_BYTES }, timeoutMs, context.signal);
    if (!run.finished && !run.timedOut)
        return failure(context.signal.aborted ? GREP_CANCELLED : GREP_FAILED);
    const shown = await shownMatches(run.items, found.files, context.redactor);
    const extra = notes({ run, shown, found, literal: pattern.literal, timeoutMs });
    const content = [...(shown.lines.length === 0 ? ["No matches."] : shown.lines), ...extra].join("\n");
    return { content: context.redactor.redact(content), ok: !run.timedOut, summary: { es: `${run.total - shown.hidden} coincidencias`, en: `${run.total - shown.hidden} matches` } };
}
export function createGrepTool(deps) {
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
