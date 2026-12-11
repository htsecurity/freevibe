/**
 * What a lane left behind: the files that differ from the copy's starting snapshot (with a line diff),
 * the optional check command's result, and the page to preview. The end-of-lane scan skips only `.git`
 * and `node_modules` (not the copy-in's build-output and .gitignore rules), so a model that builds
 * `dist/index.html` shows that file as changed.
 */
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { buildFileDiff, splitLines } from "../agent/diff.js";
import { deniedByName } from "../agent/fs/deny.js";
import { redactWith } from "../agent/fs/secret-set.js";
import { MAX_COPY_BYTES, MAX_COPY_FILES } from "../agent/sandbox/workspace/manifest.js";
import { stripTerminal } from "../lib/sanitize.js";
import { cleanText } from "./activity.js";
import { sha256 } from "./copy.js";
const SCAN_SKIP = new Set([".git", "node_modules"]);
/** The copy-in's own limits, so a project that could be copied is never reported as truncated. */
const MAX_SCAN_FILES = MAX_COPY_FILES;
const MAX_SCAN_BYTES = MAX_COPY_BYTES;
/** Files above this size (or with a NUL byte) are compared by hash only: no line diff. */
const MAX_DIFF_FILE_BYTES = 1024 * 1024;
/** Lines kept per file diff in diff-<n>.json. */
const MAX_DIFF_LINES = 2_000;
/** Characters of a check's output kept: its last part, so it may start inside a line (judge-input.ts drops that line). */
export const CHECK_TAIL_CHARS = 4_000;
const PREVIEW_ENTRIES = ["index.html", "dist/index.html", "public/index.html", "build/index.html"];
/** Every regular file of the copy (symlinks and special files skipped), within the scan limits. */
export async function scanCopy(root) {
    const files = new Map();
    const folders = [""];
    let bytes = 0;
    let truncated = false;
    for (let folder = folders.shift(); folder !== undefined && !truncated; folder = folders.shift()) {
        const entries = await readdir(path.join(root, ...folder.split("/").filter(Boolean)), { withFileTypes: true });
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
            const relative = folder === "" ? entry.name : `${folder}/${entry.name}`;
            if (entry.isDirectory()) {
                if (!SCAN_SKIP.has(entry.name))
                    folders.push(relative);
                continue;
            }
            if (!entry.isFile())
                continue;
            const file = path.join(root, ...relative.split("/"));
            // The size first, so a huge file past the limit is never read into memory.
            const size = (await lstat(file)).size;
            if (files.size >= MAX_SCAN_FILES || bytes + size > MAX_SCAN_BYTES) {
                truncated = true;
                break;
            }
            const content = await readFile(file);
            bytes += content.length;
            files.set(relative, sha256(content));
        }
    }
    return { files, truncated };
}
const isText = (bytes) => bytes.length <= MAX_DIFF_FILE_BYTES && !bytes.includes(0);
function lineDiff(relative, before, after) {
    if ((before !== undefined && !isText(before)) || (after !== undefined && !isText(after)))
        return undefined;
    if (after === undefined) {
        // A deleted file: every line removed (buildFileDiff would also count the lost final newline).
        const lines = splitLines(before?.toString("utf8") ?? "");
        return { path: relative, added: 0, removed: lines.length, isNewFile: false, lines: lines.slice(0, MAX_DIFF_LINES).map((text, index) => ({ kind: "remove", line: index + 1, text })) };
    }
    const diff = buildFileDiff(relative, before?.toString("utf8"), after.toString("utf8"));
    return { ...diff, lines: diff.lines.slice(0, MAX_DIFF_LINES) };
}
/** Compares the copy at `copy` with the starting snapshot kept in `base`. */
export async function copyChanges(copy, base, snapshot) {
    const scan = await scanCopy(copy);
    const files = [];
    const diffs = [];
    const record = (relative, change, before, after) => {
        const diff = lineDiff(relative, before, after);
        // The hash of the text the diff was built from: the AI judge reads the copy whole only while it still has it.
        const hash = diff !== undefined && after !== undefined && deniedByName(relative) === undefined ? { sha256: sha256(after) } : {};
        files.push({ path: relative, change, added: diff?.added ?? 0, removed: diff?.removed ?? 0, binary: diff === undefined, ...hash });
        if (diff !== undefined && deniedByName(relative) === undefined)
            diffs.push(diff);
    };
    const read = (root, relative) => readFile(path.join(root, ...relative.split("/")));
    for (const [relative, hash] of scan.files) {
        const start = snapshot.get(relative);
        if (start === undefined)
            record(relative, "added", undefined, await read(copy, relative));
        else if (start.sha256 !== hash)
            record(relative, "modified", await read(base, relative), await read(copy, relative));
    }
    if (!scan.truncated) {
        for (const [relative] of snapshot) {
            if (!scan.files.has(relative))
                record(relative, "deleted", await read(base, relative), undefined);
        }
    }
    files.sort((a, b) => (a.path < b.path ? -1 : 1));
    return { files, diffs, truncated: scan.truncated };
}
/** The first entry page a browser can open, as a copy-relative path. */
export async function findPreview(root) {
    for (const entry of PREVIEW_ENTRIES) {
        const info = await lstat(path.join(root, ...entry.split("/"))).catch(() => undefined);
        if (info?.isFile())
            return entry;
    }
    return undefined;
}
/** Runs the check command in the copy through the host executor (scrubbed environment, timeout). */
export async function runCheck(input) {
    const outcome = await input.executor.run({ command: input.command, cwd: input.root, timeoutMs: input.timeoutMs, signal: input.signal });
    const command = cleanText(input.command, input.secrets, 200);
    // Stopped by the user while it ran: the check said nothing about the lane's work.
    if (input.signal.aborted)
        return { command, status: "skipped", exitCode: null, ms: outcome.kind === "ran" ? outcome.result.ms : 0, outputTail: "" };
    if (outcome.kind !== "ran")
        return { command, status: "failed", exitCode: null, ms: 0, outputTail: "" };
    const { result } = outcome;
    const tail = redactWith(stripTerminal(result.output), input.secrets).slice(-CHECK_TAIL_CHARS);
    const status = result.timedOut ? "timeout" : result.exitCode === 0 ? "passed" : "failed";
    return { command, status, exitCode: result.exitCode, ms: result.ms, outputTail: tail };
}
