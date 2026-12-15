/**
 * `read_file` (spec §4.1, §4.7) and the pieces every file tool shares: confinement plus the deny check
 * for one path argument, and the hardened read (A13.3).
 *
 * Hardened read: `lstat` first (a FIFO, socket, device, folder or symlink is refused before any open),
 * then open with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`, then `fstat` must be a regular file with the same
 * dev/ino as the `lstat` (bigint stats: `sameFileIdentity`). A volume that reports ino 0 gives no way to
 * tell a swapped file, so nothing on it is read ("no-file-id", fail closed). On win32 (no O_NOFOLLOW /
 * O_NONBLOCK) a second `lstat` after the open must match as well. So a FIFO never hangs a tool, and a
 * file swapped for a symlink or another file between the check and the open is never read.
 */
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { z } from "zod";
import { confinePath } from "../fs/confine.js";
import { hasFileId, sameFileIdentity } from "../fs/identity.js";
import { PROTECTED_FILE_RESULT, checkDenied } from "../fs/deny.js";
import { REDACTED } from "../fs/secret-set.js";
import { parseToolArgs } from "./coerce.js";
import { fingerprintOf } from "./file-ledger.js";
import { READ_MAX_LINES, READ_MAX_LINE_CHARS, cutLine } from "./truncate.js";
/** Files larger than this are never read by a tool (8 MB). */
export const READ_MAX_BYTES = 8 * 1024 * 1024;
/** A NUL byte in this many leading bytes marks a binary file (§4.7). */
export const BINARY_SNIFF_BYTES = 8 * 1024;
export const ROOT_MISMATCH = "This tool was set up for another folder; nothing was read or written.";
/** Confines one path argument to the root and applies the deny list (§4.4, §4.5). */
export async function resolveTarget(deps, context, input) {
    if (deps.deny.root !== context.root)
        return { ok: false, message: ROOT_MISMATCH };
    const confined = await confinePath(context.root, input);
    if (!confined.ok)
        return { ok: false, message: confined.message };
    const denied = await checkDenied(deps.deny, confined);
    return denied === undefined ? { ok: true, target: confined } : { ok: false, message: PROTECTED_FILE_RESULT };
}
export const displayPath = (target) => (target.rel === "" ? "." : target.rel);
export function looksBinary(bytes) {
    return bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}
export function failure(content, summary = { es: "error", en: "error" }) {
    return { content, ok: false, summary };
}
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const IS_WIN32 = process.platform === "win32";
const codeOf = (error) => typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
const fail = (error) => ({ ok: false, error });
const lstatBig = (file) => lstat(file, { bigint: true });
function kindError(info) {
    if (info.isSymbolicLink())
        return "changed"; // tools read realpaths, so a link here was swapped in
    if (info.isDirectory())
        return "directory";
    return info.isFile() ? undefined : "not-a-file";
}
/** Reads a regular file the hardened way (module comment). Never follows a final symlink, never blocks. */
export async function readHardened(file, maxBytes = READ_MAX_BYTES) {
    let before;
    try {
        before = await lstatBig(file);
    }
    catch (error) {
        return fail(codeOf(error) === "ENOENT" ? "missing" : "unreadable");
    }
    const kind = kindError(before);
    if (kind !== undefined)
        return fail(kind);
    if (!hasFileId(before))
        return fail("no-file-id");
    if (before.size > BigInt(maxBytes))
        return fail("too-large");
    let handle;
    try {
        handle = await open(file, READ_FLAGS);
    }
    catch (error) {
        const code = codeOf(error);
        return fail(code === "ELOOP" || code === "ENOENT" || code === "EMLINK" ? "changed" : "unreadable");
    }
    try {
        const info = await handle.stat({ bigint: true });
        if (!info.isFile() || !sameFileIdentity(info, before))
            return fail("changed");
        if (IS_WIN32) {
            const after = await lstatBig(file);
            if (!after.isFile() || !sameFileIdentity(after, before))
                return fail("changed");
        }
        if (info.size > BigInt(maxBytes))
            return fail("too-large");
        const bytes = await handle.readFile();
        if (bytes.byteLength > maxBytes)
            return fail("too-large");
        return { ok: true, file: { bytes, dev: info.dev, ino: info.ino, mtimeMs: Number(info.mtimeMs), mode: Number(info.mode) & 0o7777 } };
    }
    catch {
        return fail("unreadable");
    }
    finally {
        await handle.close().catch(() => undefined);
    }
}
/** One line for the model about a failed hardened read. */
export function hardenedReadMessage(error, path) {
    const messages = {
        missing: `File not found: ${path}`,
        directory: `${path} is a folder; use list_files.`,
        "not-a-file": `${path} is not a regular file (a pipe, socket or device); it was not read.`,
        changed: `${path} changed while it was being read; nothing was read. Try again.`,
        "no-file-id": `${path} is on a drive that gives files no ID, so freevibe cannot check it is the file it was asked for; it was not read.`,
        "too-large": `${path} is larger than ${READ_MAX_BYTES / 1024 / 1024} MB; it was not read.`,
        unreadable: `${path} could not be read.`,
    };
    return messages[error];
}
const schema = z.object({
    path: z.string().min(1),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).optional(),
});
const SPEC = {
    tool: "read_file",
    fields: { path: "string", offset: "integer", limit: "integer" },
    repairable: true,
    expected: "{path: string, offset?: integer, limit?: integer}",
    example: '{"path":"src/index.ts"}',
};
export const READ_FILE_DEF = {
    type: "function",
    function: {
        name: "read_file",
        description: "Read a project file as 'N: text' (never copy the 'N: ' prefix). Use offset/limit for long files. Read before editing.",
        parameters: {
            type: "object",
            properties: {
                path: { type: "string", description: "Path relative to the project folder" },
                offset: { type: "integer", description: "First line, 1-based" },
                limit: { type: "integer", description: "Max lines" },
            },
            required: ["path"],
        },
    },
};
/**
 * The gaps of `original` that `redacted` (= redact(original)) hid, in order. The first segment is
 * pinned to the start and the last to the end; the middle ones are found left to right (O(n)). When a
 * middle segment also occurs inside hidden text it is placed there, the earliest place: the masked text
 * is still `redacted`, so this is right for display, but not for deciding what is hidden (`guardGaps`).
 * Undefined when the segments cannot be placed (a redactor that does more than replace substrings).
 */
export function hiddenGaps(original, redacted) {
    const segments = redacted.split(REDACTED);
    const first = segments[0] ?? "";
    if (segments.length === 1)
        return first === original ? [] : undefined;
    const last = segments[segments.length - 1] ?? "";
    const limit = original.length - last.length;
    if (!original.startsWith(first) || !original.endsWith(last) || first.length > limit)
        return undefined;
    const gaps = [];
    let cursor = first.length;
    for (const segment of segments.slice(1, -1)) {
        const at = original.indexOf(segment, cursor);
        if (at < 0 || at + segment.length > limit)
            return undefined;
        gaps.push({ start: cursor, end: at });
        cursor = at + segment.length;
    }
    return [...gaps, { start: cursor, end: limit }];
}
/** The latest start of each middle segment of `redacted`, placed right to left above `low`. */
function latestStarts(original, segments, low, limit) {
    const starts = [];
    let cursor = limit;
    for (let i = segments.length - 2; i >= 1; i -= 1) {
        const segment = segments[i] ?? "";
        const at = cursor - segment.length < low ? -1 : original.lastIndexOf(segment, cursor - segment.length);
        if (at < low)
            return undefined;
        starts.push(at);
        cursor = at;
    }
    return starts.reverse();
}
/** Sorted gaps with overlapping or touching ones joined. */
function mergeGaps(gaps) {
    const merged = [];
    for (const gap of gaps) {
        const last = merged[merged.length - 1];
        if (last === undefined || gap.start > last.end)
            merged.push(gap);
        else
            merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, gap.end) };
    }
    return merged;
}
function placements(original, redacted) {
    const earliest = hiddenGaps(original, redacted);
    if (earliest === undefined)
        return undefined;
    const segments = redacted.split(REDACTED);
    const limit = earliest[earliest.length - 1]?.end ?? original.length;
    const latest = latestStarts(original, segments, (segments[0] ?? "").length, limit);
    return latest === undefined ? undefined : { segments, earliest, latest };
}
/**
 * Every place text that `redacted` hid can lie in `original`, for the secret-line rule (§4.6):
 * gap i runs from the earliest end of segment i to the latest start of segment i + 1, so it holds the
 * true gap whichever way the segments are placed. Equal to `hiddenGaps` when the placement is unique;
 * wider (fail closed) when shown text between two hidden stretches also occurs inside one.
 */
export function guardGaps(original, redacted) {
    const placed = placements(original, redacted);
    if (placed === undefined)
        return undefined;
    return mergeGaps(placed.earliest.map((gap, i) => ({ start: gap.start, end: placed.latest[i] ?? gap.end })));
}
/** The masked text (`maskGaps`) and its markers. */
function masked(original, gaps) {
    const parts = [];
    const markers = [];
    let cursor = 0;
    let length = 0;
    for (const gap of gaps) {
        const breaks = original.slice(gap.start, gap.end).split("\n").length - 1;
        const marker = REDACTED + `\n${REDACTED}`.repeat(breaks);
        const before = original.slice(cursor, gap.start);
        parts.push(before, marker);
        markers.push({ start: length + before.length, end: length + before.length + marker.length, gap });
        length += before.length + marker.length;
        cursor = gap.end;
    }
    parts.push(original.slice(cursor));
    return { shown: parts.join(""), markers };
}
/**
 * `original` with each gap replaced by `[redacted]`, keeping the gap's line breaks: each line a gap
 * covers shows `[redacted]`, so line numbers stay those of the original.
 */
export function maskGaps(original, gaps) {
    return masked(original, gaps).shown;
}
/**
 * The redacted view of `text`. When the redactor's output cannot be placed in the text, all of it
 * (but a final newline) is one hidden stretch: fail closed.
 */
export function redactedView(text, redactor) {
    const redacted = redactor.redact(text);
    if (redacted === text)
        return { shown: text, markers: [], guard: [] };
    const gaps = hiddenGaps(text, redacted);
    const guard = gaps === undefined ? undefined : guardGaps(text, redacted);
    const placed = gaps !== undefined && guard !== undefined ? { gaps, guard } : undefined;
    const all = [{ start: 0, end: text.endsWith("\n") ? text.length - 1 : text.length }];
    const { shown, markers } = masked(text, placed?.gaps ?? all);
    return { shown, markers, guard: placed?.guard ?? all };
}
/** The last marker that starts at or before `at` (`inclusive`) or strictly before it. */
function markerBefore(markers, at, inclusive) {
    let low = 0;
    let high = markers.length - 1;
    let found;
    while (low <= high) {
        const mid = (low + high) >> 1;
        const marker = markers[mid];
        if (marker !== undefined && (inclusive ? marker.start <= at : marker.start < at)) {
            found = marker;
            low = mid + 1;
        }
        else
            high = mid - 1;
    }
    return found;
}
/** Offset in the text of a range edge at `at` in the view; undefined strictly inside a marker. */
function rawEdge(markers, at, isEnd) {
    const marker = markerBefore(markers, at, !isEnd);
    if (marker === undefined)
        return at;
    if (isEnd ? at === marker.end : at === marker.start)
        return isEnd ? marker.gap.end : marker.gap.start;
    if (at < marker.end)
        return undefined;
    return at - (marker.end - marker.gap.end);
}
/**
 * Maps a range [start, end) of `view.shown` to the text. Shown text maps one to one, shifted. A whole
 * marker maps to its whole gap; a range that starts or ends strictly inside a marker has no mapping
 * (undefined): it would change part of a hidden stretch.
 */
export function rawRange(view, start, end) {
    const rawStart = rawEdge(view.markers, start, false);
    const rawEnd = rawEdge(view.markers, end, true);
    return rawStart === undefined || rawEnd === undefined ? undefined : { start: rawStart, end: rawEnd };
}
/** Text split into lines for numbering: `\r` dropped, no empty line after a final newline. */
export function textLines(text) {
    const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
    if (lines.length > 0 && lines[lines.length - 1] === "")
        lines.pop();
    return lines;
}
/**
 * The lines of `text` (as `textLines` splits them) after redaction (§4.6), one per original line, so
 * line numbers stay true. The whole text is redacted at once, so a secret spanning lines (a PEM block)
 * is caught; each line it covered shows `[redacted]` (`redactedView`). Every string returned comes from
 * the redacted text or is the marker, so cutting the lines afterwards cannot expose a secret.
 */
export function redactedLines(text, redactor) {
    const count = textLines(text).length;
    return redactedView(text, redactor)
        .shown.split("\n")
        .slice(0, count)
        .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}
/** `N: text` lines from `offset`, capped by `limit`, 2,000 lines and the character budget (§4.7). */
export function numberedWindow(lines, offset, limit, budgetChars) {
    if (lines.length === 0)
        return { content: "(empty file)", shown: 0 };
    const start = Math.max(1, offset) - 1;
    if (start >= lines.length)
        return { content: `offset ${offset} is past the end of the file (${lines.length} lines).`, shown: 0 };
    const maxLines = Math.min(limit ?? READ_MAX_LINES, READ_MAX_LINES);
    const out = [];
    let used = 0;
    for (let i = start; i < lines.length && out.length < maxLines; i += 1) {
        const line = `${i + 1}: ${cutLine(lines[i] ?? "", READ_MAX_LINE_CHARS)}`;
        if (out.length > 0 && used + line.length + 1 > budgetChars)
            break;
        out.push(line);
        used += line.length + 1;
    }
    const end = start + out.length;
    const rest = lines.length - end;
    const note = rest > 0 ? [`[truncated: ${rest} more lines — continue with offset: ${end + 1}]`] : [];
    return { content: [...out, ...note].join("\n"), shown: out.length };
}
async function executeRead(deps, args, context) {
    const resolved = await resolveTarget(deps, context, args.path);
    if (!resolved.ok)
        return failure(resolved.message);
    const shownPath = displayPath(resolved.target);
    const read = await readHardened(resolved.target.real);
    if (!read.ok)
        return failure(hardenedReadMessage(read.error, shownPath));
    if (looksBinary(read.file.bytes))
        return failure(`${shownPath} looks like a binary file; it was not read.`);
    deps.ledger.record(resolved.target.real, fingerprintOf(read.file.bytes, read.file.mtimeMs));
    const lines = redactedLines(read.file.bytes.toString("utf8"), context.redactor);
    const window = numberedWindow(lines, args.offset ?? 1, args.limit, context.outBudgetChars);
    return { content: window.content, ok: true, summary: window.shown === 1 ? { es: "1 línea", en: "1 line" } : { es: `${window.shown} líneas`, en: `${window.shown} lines` } };
}
export function createReadFileTool(deps) {
    return {
        name: "read_file",
        kind: "read",
        def: READ_FILE_DEF,
        parse: (raw) => parseToolArgs(SPEC, schema, raw),
        prepare: async (args, context) => {
            const resolved = await resolveTarget(deps, context, args.path);
            return resolved.ok ? { name: "read_file", args } : { name: "read_file", args, refusal: resolved.message };
        },
        execute: (args, context) => executeRead(deps, args, context),
    };
}
