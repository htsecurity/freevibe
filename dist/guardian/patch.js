import { changedChecks, addedChecks, hasAssertion, TEST_FILE, MatchingTests } from "./protocol.js";
export const MAX_PASTE = 240_000;
const LIMIT = 80;
const MAX_LINES = 6000;
const SGR = new RegExp(String.fromCharCode(27) + "\\[[\\d;]*m", "gu");
const HEADER = /^@@ -(\d{1,8})(?:,(\d{1,8}))? \+(\d{1,8})(?:,(\d{1,8}))? @@(?:\s.*)?$/u;
const gitStart = (line) => line.startsWith("diff --git ");
const binary = (line) => line === "GIT binary patch" || /^Binary files /u.test(line);
const pair = (a, b) => a.startsWith("--- ") && !!b?.startsWith("+++ ");
/** Git quotes non-ASCII names as UTF-8 bytes in octal. Preserve a literal escaped backslash. */
function unquoteLabel(path) {
    const clean = path.replace(/\\\\|(?:\\[0-3][0-7]{2})+/gu, part => {
        if (part === "\\\\")
            return part;
        const bytes = Uint8Array.from(part.slice(1).split("\\"), s => Number.parseInt(s, 8));
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        return JSON.stringify(text).slice(1, -1);
    });
    const result = JSON.parse(clean);
    if (typeof result !== "string")
        throw new Error("invalid path");
    return result;
}
/**
 * Parse a unified diff as plain data. Paths are labels, never local file names to open.
 * Only hunk bodies are code. A short -/+ example without headers also works.
 * Do not turn a truncated statement, mail signature or binary payload into evidence.
 */
export function checkPatch(raw) {
    const result = { files: 0, added: 0, removed: 0, issues: [], partial: false, gaps: [] };
    function skip(reason) {
        result.partial = true;
        if (!result.gaps.includes(reason))
            result.gaps.push(reason);
    }
    if (raw.length > MAX_PASTE) {
        skip("size");
        return result;
    }
    if (raw.includes("\0")) {
        skip("binary");
        return result;
    }
    const input = raw.replace(SGR, "").replace(/\r?\n$/u, "").split(/\r?\n/u, MAX_LINES + 1);
    if (input.length > MAX_LINES) {
        skip("lines");
        input.length = MAX_LINES;
    }
    const unified = input.some((s, i) => gitStart(s) || s.startsWith("@@") || pair(s, input[i + 1]) || binary(s) || s.startsWith("diff --"));
    const labels = new Set();
    const assertionsByFile = new Map();
    const seen = new Set();
    const matches = new MatchingTests();
    let file = "";
    let start = 1;
    let deleted = false;
    let header = false;
    let ignore = false;
    // A second file can be cut off before its first hunk even when the first is complete.
    let pending;
    let hunk;
    let edits = [];
    function label(name) {
        let path = (name.split("\t")[0] ?? "").trim();
        if (path.startsWith('"')) {
            try {
                path = unquoteLabel(path);
            }
            catch {
                skip("format");
            }
        }
        if (/[\p{Cc}\p{Bidi_Control}]/u.test(path)) {
            skip("format");
            path = path.replace(/[\p{Cc}\p{Bidi_Control}]/gu, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
        }
        const short = path.replace(/^[ab]\//u, "");
        if (short.length > 250 || !short)
            skip("format");
        return short.slice(0, 250);
    }
    const flag = (rule, line, proof) => {
        const key = JSON.stringify([file, rule, line]);
        if (seen.has(key))
            return;
        if (result.issues.length >= LIMIT) {
            skip("findings");
            return;
        }
        seen.add(key);
        result.issues.push({ path: file, rule, severity: rule === "conflict" ? "error" : "warning",
            ...(line === undefined ? {} : { line }), ...(proof ? { proof } : {}) });
    };
    function flush() {
        if (hunk && (hunk.old || hunk.now))
            skip("incomplete");
        hunk = undefined;
        if (!edits.some(op => op.kind !== "equal")) {
            edits = [];
            return;
        }
        pending = undefined;
        labels.add(file);
        const test = TEST_FILE.test(file) || (!file && edits.some(op => hasAssertion(op.text)));
        if (deleted)
            flag(test ? "test-deleted" : "file-deleted");
        changedChecks(edits, test, flag, start, matches.forFile(file));
        let line = start;
        let assertions = 0;
        for (const op of edits) {
            if (op.kind !== "equal" && hasAssertion(op.text))
                assertions += op.kind === "insert" ? 1 : -1;
            if (op.kind === "insert") {
                result.added++;
                addedChecks(op.text, line, flag);
            }
            if (op.kind === "delete")
                result.removed++;
            else
                line++;
        }
        if (test && !deleted)
            assertionsByFile.set(file, (assertionsByFile.get(file) ?? 0) + assertions);
        edits = [];
    }
    for (let i = 0; i < input.length; i++) {
        const row = input[i] ?? "";
        if (gitStart(row)) {
            flush();
            if (pending)
                skip("incomplete");
            pending = "file";
            file = "";
            deleted = header = ignore = false;
            continue;
        }
        if (ignore)
            continue;
        if (binary(row) || row.startsWith("diff --") || row.startsWith("@@@")) {
            flush();
            skip(binary(row) ? "binary" : "format");
            pending = undefined;
            ignore = true;
            continue;
        }
        if (row === "\\ No newline at end of file")
            continue;
        if (!hunk?.old && !hunk?.now && pair(row, input[i + 1])) {
            flush();
            if (pending === "names")
                skip("incomplete");
            pending = "names";
            const old = label(row.slice(4));
            const current = label(input[++i]?.slice(4) ?? "");
            deleted = current === "/dev/null";
            file = deleted ? old : current;
            header = true;
            continue;
        }
        if (row.startsWith("@@")) {
            flush();
            if (pending === "file")
                skip("format");
            const match = HEADER.exec(row);
            if (!match) {
                skip("format");
                continue;
            }
            start = Number(match[3]);
            hunk = { old: Number(match[2] ?? "1"), now: Number(match[4] ?? "1") };
            if ((!start && hunk.now) || (!Number(match[1]) && hunk.old)) {
                skip("format");
                hunk = undefined;
            }
            continue;
        }
        if (unified && !hunk) {
            if (header && /^[+-]/u.test(row))
                skip("format");
            continue;
        }
        if (unified && hunk && !hunk.old && !hunk.now) {
            flush();
            if (/^[+-]/u.test(row) && row !== "-- ")
                skip("incomplete");
            continue;
        }
        if (!row || !/^[ +-]/u.test(row)) {
            if (hunk || row) {
                flush();
                skip("format");
            }
            continue;
        }
        const kind = row[0] === "+" ? "insert" : row[0] === "-" ? "delete" : "equal";
        if (hunk) {
            if (kind !== "insert")
                hunk.old--;
            if (kind !== "delete")
                hunk.now--;
            if (hunk.old < 0 || hunk.now < 0) {
                flush();
                skip("format");
                continue;
            }
        }
        const text = row.slice(1);
        if (text.length > 2048)
            skip("long");
        // Retain the line number and +/- count, never inspect a prefix as a complete statement.
        edits.push({ kind, text: text.length > 2048 ? "" : text });
    }
    flush();
    if (pending)
        skip("incomplete");
    for (const [path, delta] of assertionsByFile) {
        if (delta < 0) {
            file = path;
            flag("assertions-down");
        }
    }
    result.files = labels.size;
    if (unified && !result.files && !result.partial)
        skip("format");
    result.issues = matches.link(result.issues);
    return result;
}
