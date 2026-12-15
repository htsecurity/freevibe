/**
 * Agent sessions on disk (spec §9 /nuevo, /reanudar, -c; §11 T10; A6; sandbox §15.10.5).
 *
 * One JSONL file per session in `freevibePaths().sessions` (folder 0700, files 0600, home 0700):
 *   line 1        {"type":"meta","v":1,"id","projectRoot","rootHash","createdAt"}
 *   then          {"type":"entry","entry":<HistoryEntry>}   one per history entry (§6.5)
 *                 {"type":"turn","at","requests","byProvider","stoppedBy"?}   one per finished turn
 *                 {"type":"handoff","at","objective","files","failing"?,"ended"}   written by the app at each
 *                 turn end; the last one is what a resume shows (older builds skip it as an unknown line)
 *
 * - Every string of a record (keys too) goes through the global secret set (`Redactor.redact`, §4.6)
 *   before JSON.stringify, so multi-line secrets such as PEM blocks are caught before escaping. The
 *   meta `id` (already limited to ID_PATTERN) and `rootHash` are the only strings kept as they are;
 *   projects are matched by `rootHash` (sha256 of the real root), so the stored root is display only.
 * - Append-only: each record is one write of one line through O_APPEND, so concurrent writers
 *   (another app or a resumed copy of the same session) interleave whole lines only. A store's own
 *   appends are serialized on a promise chain to keep their order. Nothing is ever cut: when the file
 *   does not end in a newline (another process crashed mid-write), the next record starts with one,
 *   so the fragment becomes one skipped line.
 * - Symlinks: O_NOFOLLOW where the OS has it; on win32 an lstat before and after the open that must
 *   match the handle (A13.3). O_NONBLOCK keeps a FIFO from blocking; anything but a regular file with
 *   a single name (no other hard links) is refused.
 * - Reads are zod-validated, line by line, without collecting the lines. Invalid lines are skipped and
 *   counted; an unterminated last line is dropped. A file over MAX_SESSION_BYTES or MAX_SESSION_LINES,
 *   or one that fails to read, is "unreadable".
 * - Retention: files whose mtime is older than 30 days are deleted by `prune()` (A6); `resume` refreshes
 *   the mtime so a session in use is never pruned under its writer.
 * - `resume` calls `markLedgerStale` once, so no edit is accepted until the file is read again (§4.3).
 */
import { constants } from "node:fs";
import { lstat, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { ensureDir, isNotFound } from "../lib/fsx.js";
import { freevibePaths } from "../lib/paths.js";
import { REDACTED } from "./fs/secret-set.js";
import { acquireSessionLock } from "./session-lock.js";
export const SESSION_RETENTION_DAYS = 30;
export const SESSION_RETENTION_MS = SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1_000;
export const SESSION_DIR_MODE = 0o700;
export const SESSION_FILE_MODE = 0o600;
/** Longest first prompt the picker gets (code points, ellipsis included). */
export const FIRST_PROMPT_CHARS = 80;
/** Tool result for a call that has none after a crash (sandbox §15.10.5); §6.6 uses its own text. */
export const INTERRUPTED_RESULT = "interrupted: freevibe stopped before this finished";
/**
 * Larger session files are "unreadable" and never read into memory (writes are not capped). JSON as
 * dense as `[{},{},…]` costs about 22 bytes of heap per byte parsed, so 64 MiB (measured: 1–1.5 GB of
 * heap) is what still fits a default heap; far more than any context window can take back anyway.
 */
export const MAX_SESSION_BYTES = 64 * 1024 * 1024;
/** Files with more lines (meta and empty lines included) are "unreadable": parsing stops there. */
export const MAX_SESSION_LINES = 1_000_000;
const SESSION_SUFFIX = ".jsonl";
/** Letters, digits, `_` and `-`; never a Windows device name (CON.jsonl opens the console there). */
const ID_PATTERN = /^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$)[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/i;
const ROOT_HASH_PATTERN = /^[0-9a-f]{64}$/;
/**
 * The meta line is read alone (list) from at most this many leading bytes: room for the longest win32
 * path (32,767 UTF-16 units at up to 6 bytes each once JSON-escaped) plus the other fields.
 */
const META_HEAD_BYTES = 256 * 1024;
/** Session files read at once by list(). */
const LIST_CONCURRENCY = 4;
const NEWLINE = 0x0a;
/** Where the OS has no O_NOFOLLOW (win32), symlinks are refused by lstat before and after the open. */
const LSTAT_GUARD = constants.O_NOFOLLOW === undefined;
const NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const NONBLOCK = constants.O_NONBLOCK ?? 0;
const READ_FLAGS = constants.O_RDONLY | NOFOLLOW | NONBLOCK;
/** Read access too: the last byte is checked before each append. */
const APPEND_FLAGS = constants.O_RDWR | constants.O_APPEND | NOFOLLOW | NONBLOCK;
const CREATE_FLAGS = APPEND_FLAGS | constants.O_CREAT | constants.O_EXCL;
/* ───────────────────────── Schemas ───────────────────────── */
const toolCallSchema = z.object({ id: z.string(), name: z.string(), args: z.string() }).readonly();
const originSchema = z.object({ provider: z.string(), model: z.string(), served: z.string().optional() }).readonly();
const vendorSchema = z.object({ reasoning_details: z.unknown().optional(), extra_content: z.unknown().optional() }).readonly();
export const historyEntrySchema = z.discriminatedUnion("role", [
    z.object({ role: z.literal("user"), text: z.string(), during: z.enum(["sent", "received"]).optional(),
        after: z.number().int().min(0).optional() }).readonly(),
    z
        .object({
        role: z.literal("assistant"),
        text: z.string(),
        toolCalls: z.array(toolCallSchema).readonly(),
        origin: originSchema,
        vendor: vendorSchema.optional(),
    })
        .readonly(),
    z.object({ role: z.literal("tool"), callId: z.string(), name: z.string(), content: z.string() }).readonly(),
    z.object({ role: z.literal("note"), kind: z.literal("loop"), loopKind: z.string(), summary: z.string(), text: z.string() }).readonly(),
]);
const parsedIsEntry = true;
const entryIsParsed = true;
void parsedIsEntry;
void entryIsParsed;
export const sessionIdSchema = z.string().regex(ID_PATTERN);
const metaSchema = z.object({
    type: z.literal("meta"),
    v: z.literal(1),
    id: sessionIdSchema,
    projectRoot: z.string(),
    rootHash: z.string().regex(ROOT_HASH_PATTERN),
    createdAt: z.number(),
});
const count = z.number().int().nonnegative();
const handoffSchema = z.object({
    type: z.literal("handoff"),
    at: z.number(),
    objective: z.string(),
    files: z.array(z.string()).readonly(),
    failing: z.object({ command: z.string(), error: z.string() }).readonly().optional(),
    ended: z.string(),
});
const recordSchema = z.discriminatedUnion("type", [
    metaSchema,
    handoffSchema,
    z.object({ type: z.literal("entry"), entry: historyEntrySchema }),
    z.object({
        type: z.literal("turn"),
        at: z.number(),
        requests: count,
        byProvider: z.record(z.string(), count),
        stoppedBy: z.string().optional(),
    }),
]);
/* ───────────────────────── Ids ───────────────────────── */
/** How a session names its project without depending on redaction: sha256 of the real root. */
export function projectRootHash(projectRoot) {
    return createHash("sha256").update(projectRoot, "utf8").digest("hex");
}
export function isSessionId(id) {
    return sessionIdSchema.safeParse(id).success;
}
/** `YYYYMMDD-HHMMSS-<8 hex>` in UTC: sortable, unique enough, and a valid session id. */
export function newSessionId(at) {
    const stamp = at.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
    return `${stamp}-${randomBytes(4).toString("hex")}`;
}
/* ───────────────────────── Redaction ───────────────────────── */
function redactDeep(value, redact) {
    if (typeof value === "string")
        return redact(value);
    if (Array.isArray(value))
        return value.map((item) => redactDeep(item, redact));
    if (typeof value === "object" && value !== null) {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [redact(key), redactDeep(item, redact)]));
    }
    return value;
}
const JSON_ESCAPE = /\\(?:u([0-9A-Fa-f]{4})|(["\\/bfnrt]))/g;
const SIMPLE_ESCAPES = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
/** The text with JSON string escapes decoded (for args that do not parse). */
function decodeJsonEscapes(text) {
    return text.replace(JSON_ESCAPE, (_match, hex, simple) => hex === undefined ? (SIMPLE_ESCAPES[simple ?? ""] ?? "") : String.fromCharCode(Number.parseInt(hex, 16)));
}
function parsesAsJson(text) {
    try {
        JSON.parse(text);
        return true;
    }
    catch {
        return false;
    }
}
/**
 * Tool-call `args` is JSON text from the model, never redacted before. A secret can appear there escaped
 * (`\u0065`, `\n` inside a PEM block, `\"`) or under a duplicate key that parsing drops, so the text
 * alone is not enough. Args are kept as written (text-redacted) unless:
 * - the parsed value holds a secret: stored re-serialized from the redacted value;
 * - only the escape-decoded text holds one (duplicate keys): stored re-serialized from the parsed value;
 * - it does not parse (cut off by the length limit) and the decoded text holds one: `[redacted]`;
 * - it is a JSON string holding JSON (args encoded twice, which §4.2 parses once more) whose own text
 *   needs any of the above: stored as that string, redacted the same way. Each level is shorter.
 */
function redactArgs(args, redact) {
    const decoded = decodeJsonEscapes(args);
    const hiddenInEscapes = redact(decoded) !== decoded;
    let parsed;
    try {
        parsed = JSON.parse(args);
    }
    catch {
        return hiddenInEscapes ? REDACTED : redact(args);
    }
    if (typeof parsed === "string" && parsesAsJson(parsed)) {
        const inner = redactArgs(parsed, redact);
        if (inner !== parsed)
            return JSON.stringify(inner);
    }
    const canonical = JSON.stringify(parsed);
    const cleaned = JSON.stringify(redactDeep(parsed, redact));
    if (cleaned !== canonical)
        return cleaned;
    return hiddenInEscapes ? redact(canonical) : redact(args);
}
/** The record with every string redacted (keys too); the meta id and root hash are kept. */
function redactRecord(record, redact) {
    if (record.type === "meta")
        return { ...record, projectRoot: redact(record.projectRoot) };
    if (record.type !== "entry" || record.entry.role !== "assistant")
        return redactDeep(record, redact);
    const entry = { ...record.entry, toolCalls: record.entry.toolCalls.map((call) => ({ ...call, args: redactArgs(call.args, redact) })) };
    return redactDeep({ ...record, entry }, redact);
}
/**
 * Drops tool results with no pending call and lists calls left without a result. Linear in the number
 * of entries and calls: the local `pending` set is updated in place (a copy per result is quadratic).
 */
function pairCalls(entries) {
    const kept = [];
    const unanswered = [];
    const pending = new Set();
    for (const entry of entries) {
        if (entry.role === "tool") {
            if (!pending.delete(entry.callId))
                continue;
        }
        else {
            for (const id of pending)
                unanswered.push(id);
            pending.clear();
            if (entry.role === "assistant")
                for (const call of entry.toolCalls)
                    pending.add(call.id);
        }
        kept.push(entry);
    }
    for (const id of pending)
        unanswered.push(id);
    return { entries: kept, unanswered };
}
/**
 * Returns a new history where every call without a result gets one with `content`, placed right after
 * that call's other results (sandbox §15.10.5 passes INTERRUPTED_RESULT). The input is not changed.
 */
export function answerUnanswered(entries, content) {
    const out = [];
    let open = [];
    // Ids answered since the last assistant entry; filtering once per step keeps this linear.
    const answered = new Set();
    const close = () => {
        for (const call of open)
            if (!answered.has(call.id))
                out.push({ role: "tool", callId: call.id, name: call.name, content });
        open = [];
        answered.clear();
    };
    for (const entry of entries) {
        if (entry.role === "tool")
            answered.add(entry.callId);
        else
            close();
        out.push(entry);
        if (entry.role === "assistant")
            open = entry.toolCalls.map((call) => ({ id: call.id, name: call.name }));
    }
    close();
    return out;
}
const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino;
/** Throws unless the opened file is a regular file with one name (a hard link could point outside). */
function checkOpened(info, before, after) {
    if (!info.isFile())
        throw new Error("the session path is not a regular file");
    if (info.nlink !== 1)
        throw new Error("the session file has other hard links");
    if (before === undefined || after === undefined)
        return;
    // The handle and both lstats must name one file: a symlink swapped in for the open alone is caught too.
    if (!after.isFile() || !sameFile(before, after) || !sameFile(before, info))
        throw new Error("the session file changed while it was opened");
}
/** Closes `handle` when `check` throws, then rethrows. */
async function closeOnError(handle, check) {
    try {
        return await check();
    }
    catch (error) {
        await handle.close();
        throw error;
    }
}
/**
 * Opens an existing regular file without following a symlink: O_NOFOLLOW where the OS has it, else
 * (win32) an lstat before and after the open that must show the same regular file as the handle
 * (A13.3). A FIFO, a file with other hard links or anything else that is not a plain regular file is
 * refused (O_NONBLOCK keeps the open itself from blocking).
 */
async function openRegular(file, flags) {
    const before = LSTAT_GUARD ? await lstat(file) : undefined;
    if (before !== undefined && !before.isFile())
        throw new Error("the session path is not a regular file");
    const handle = await open(file, flags);
    return closeOnError(handle, async () => {
        const info = await handle.stat();
        checkOpened(info, before, before === undefined ? undefined : await lstat(file));
        return { handle, info };
    });
}
/** A new session file: O_EXCL refuses anything already at the path, a symlink included. */
async function openCreated(file) {
    const handle = await open(file, CREATE_FLAGS, SESSION_FILE_MODE);
    return closeOnError(handle, async () => ({ handle, info: await handle.stat() }));
}
/**
 * Reads the first `limit` bytes (as of the open; later appends are ignored). With `whole`, a file
 * larger than `limit` is refused before anything is read. `undefined` when the file does not exist.
 */
async function readStart(file, limit, whole) {
    const opened = await openRegular(file, READ_FLAGS).catch((error) => {
        if (isNotFound(error))
            return undefined;
        throw error;
    });
    if (opened === undefined)
        return undefined;
    try {
        if (whole && opened.info.size > limit)
            throw new Error("the session file is too large");
        const bytes = Buffer.alloc(Math.min(opened.info.size, limit));
        let filled = 0;
        while (filled < bytes.length) {
            const { bytesRead } = await opened.handle.read(bytes, filled, bytes.length - filled, filled);
            if (bytesRead === 0)
                break;
            filled += bytesRead;
        }
        return { bytes: bytes.subarray(0, filled), mtimeMs: opened.info.mtimeMs };
    }
    finally {
        await opened.handle.close();
    }
}
function parseRecord(line) {
    try {
        const parsed = recordSchema.safeParse(JSON.parse(line.toString("utf8")));
        return parsed.success ? parsed.data : undefined;
    }
    catch {
        return undefined;
    }
}
/** The newline-terminated lines of `bytes[0, end)`, without their newlines. */
function* linesBefore(bytes, end) {
    for (let start = 0; start < end;) {
        const stop = bytes.indexOf(NEWLINE, start);
        yield bytes.subarray(start, stop);
        start = stop + 1;
    }
}
/** The meta record from the first line, when it is one and names this id. */
function parseMeta(id, bytes) {
    const first = linesBefore(bytes, bytes.lastIndexOf(NEWLINE) + 1).next();
    const meta = first.done === true ? undefined : parseRecord(first.value);
    return meta?.type === "meta" && meta.id === id ? meta : undefined;
}
function storedHandoff(record) {
    return {
        at: record.at, objective: record.objective, files: record.files, ended: record.ended,
        ...(record.failing ? { failing: record.failing } : {}),
    };
}
/**
 * The records after the meta line, one line at a time: lines are never collected into an array (one
 * view per line of a file of newlines would exhaust the heap). Throws past MAX_SESSION_LINES.
 */
function parseBody(bytes, cleanLength) {
    const entries = [];
    let requests = 0;
    let skippedLines = 0;
    let lineCount = 0;
    let handoff;
    for (const line of linesBefore(bytes, cleanLength)) {
        lineCount += 1;
        if (lineCount > MAX_SESSION_LINES)
            throw new Error(`the session file has more than ${MAX_SESSION_LINES} lines`);
        if (lineCount === 1 || line.length === 0)
            continue; // the meta line; a racing newline terminator
        const record = parseRecord(line);
        if (record?.type === "entry")
            entries.push(record.entry);
        else if (record?.type === "turn")
            requests += record.requests;
        else if (record?.type === "handoff")
            handoff = storedHandoff(record);
        else
            skippedLines += 1;
    }
    return { entries, requests, skippedLines, ...(handoff ? { handoff } : {}) };
}
function parseSession(id, bytes) {
    const meta = parseMeta(id, bytes);
    if (meta === undefined)
        return undefined;
    const cleanLength = bytes.lastIndexOf(NEWLINE) + 1;
    const { entries, requests, skippedLines, handoff } = parseBody(bytes, cleanLength);
    const paired = pairCalls(entries);
    const session = {
        id,
        projectRoot: meta.projectRoot,
        createdAt: meta.createdAt,
        entries: paired.entries,
        requests,
        unansweredCallIds: paired.unanswered,
        skippedLines,
        truncatedTail: cleanLength < bytes.length,
        ...(handoff ? { handoff } : {}),
    };
    return { meta, session };
}
/* ───────────────────────── Writing ───────────────────────── */
async function endsInNewline(handle, size) {
    if (size === 0)
        return true;
    const last = Buffer.alloc(1);
    const { bytesRead } = await handle.read(last, 0, 1, size - 1);
    return bytesRead === 0 || last[0] === NEWLINE;
}
/**
 * Appends whole lines in one write() call: appendFile would split a large record into chunks, and
 * another writer's line could land between them. `head` goes first only into an empty file (the meta
 * line of a new session). When the file does not end in a newline, the write starts with one, so a
 * fragment another process left behind never swallows this record.
 */
async function writeLines(opened, head, text) {
    const { handle, info } = opened;
    try {
        await handle.chmod(SESSION_FILE_MODE).catch(() => undefined);
        const prefix = (await endsInNewline(handle, info.size)) ? "" : "\n";
        const bytes = Buffer.from(prefix + (info.size === 0 ? head : "") + text, "utf8");
        const { bytesWritten } = await handle.write(bytes, 0, bytes.length);
        if (bytesWritten !== bytes.length)
            throw new Error(`short write to the session file (${bytesWritten} of ${bytes.length} bytes)`);
    }
    finally {
        await handle.close();
    }
}
/**
 * Before a resumed session is written to: ends an unterminated last line with a newline (never cuts
 * it, since another writer's bytes may follow) and sets the mtime to `at`. True when it wrote a newline.
 */
async function touchSession(file, at) {
    const { handle, info } = await openRegular(file, APPEND_FLAGS);
    try {
        const terminated = !(await endsInNewline(handle, info.size));
        if (terminated)
            await handle.write("\n");
        await handle.utimes(at, at);
        return terminated;
    }
    finally {
        await handle.close();
    }
}
function createWriter(setup) {
    let chain = Promise.resolve();
    let file = setup.meta === undefined ? "created" : "absent";
    let release = setup.held;
    // Set by release(): from then on a record holds the lock only while it writes, so none outlives the writer.
    let released = false;
    const holdLock = async () => {
        if (release)
            return;
        const taken = await setup.lock();
        if (!taken.ok)
            throw new Error("Another freevibe process is writing this session.");
        release = taken.release;
    };
    const letGo = async () => {
        const held = release;
        release = undefined;
        await held?.();
    };
    const enqueue = (record) => {
        const run = chain.then(async () => {
            await setup.prepare();
            await holdLock();
            const head = setup.meta === undefined ? "" : setup.serialize(setup.meta);
            const text = setup.serialize(record);
            try {
                const opened = file === "absent" ? await openCreated(setup.file) : await openRegular(setup.file, APPEND_FLAGS);
                file = "created";
                await writeLines(opened, head, text);
            }
            finally {
                if (released)
                    await letGo();
            }
        });
        chain = run.catch(() => undefined);
        return run;
    };
    return {
        id: setup.id,
        projectRoot: setup.projectRoot,
        append: (entry) => enqueue({ type: "entry", entry }),
        recordTurn: (turn) => enqueue({ type: "turn", at: setup.now(), requests: turn.requests, byProvider: { ...turn.byProvider }, ...(turn.stoppedBy ? { stoppedBy: turn.stoppedBy } : {}) }),
        recordHandoff: (handoff) => enqueue({
            type: "handoff", at: setup.now(), objective: handoff.objective, files: [...handoff.files], ended: handoff.ended,
            ...(handoff.failing ? { failing: { command: handoff.failing.command, error: handoff.failing.error } } : {}),
        }),
        flush: () => chain,
        release: async () => {
            released = true;
            await chain;
            await letGo();
        },
    };
}
/* ───────────────────────── Folder helpers ───────────────────────── */
function oneLine(text) {
    const chars = Array.from(text.replace(/\s+/g, " ").trim());
    return chars.length <= FIRST_PROMPT_CHARS ? chars.join("") : `${chars.slice(0, FIRST_PROMPT_CHARS - 1).join("")}…`;
}
function summarize(session) {
    const first = session.entries.find((entry) => entry.role === "user");
    return {
        id: session.id,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        firstPrompt: first?.role === "user" ? oneLine(first.text) : "",
        requests: session.requests,
    };
}
async function sessionIdsIn(dir) {
    const names = await readdir(dir).catch((error) => {
        if (isNotFound(error))
            return [];
        throw error;
    });
    return names
        .filter((name) => name.endsWith(SESSION_SUFFIX))
        .map((name) => name.slice(0, -SESSION_SUFFIX.length))
        .filter(isSessionId);
}
/** Runs `task` over `items` with at most `limit` in flight; results keep the input order. */
async function mapLimit(items, limit, task) {
    const results = [];
    let next = 0;
    const worker = async () => {
        for (let index = next++; index < items.length; index = next++)
            results[index] = await task(items[index]);
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return results;
}
/** Never rejects: anything that goes wrong reading or parsing the file is "unreadable". */
async function loadFile(file, id) {
    try {
        const read = await readStart(file, MAX_SESSION_BYTES, true);
        if (read === undefined)
            return { ok: false, reason: "not-found" };
        const parsed = parseSession(id, read.bytes);
        if (parsed === undefined)
            return { ok: false, reason: "unreadable" };
        return { ok: true, session: { ...parsed.session, updatedAt: read.mtimeMs }, meta: parsed.meta };
    }
    catch {
        return { ok: false, reason: "unreadable" };
    }
}
/** The meta record alone, from the head of the file; `undefined` on any failure. */
async function loadMeta(file, id) {
    const read = await readStart(file, META_HEAD_BYTES, false).catch(() => undefined);
    return read === undefined ? undefined : parseMeta(id, read.bytes);
}
/** Deletes regular session files (never symlinks or other names) whose mtime is before `cutoff`. */
async function pruneOlder(dir, cutoff) {
    const outcomes = await Promise.all((await sessionIdsIn(dir)).map(async (id) => {
        const file = join(dir, `${id}${SESSION_SUFFIX}`);
        const info = await lstat(file).catch(() => undefined);
        if (info === undefined || !info.isFile() || info.mtimeMs >= cutoff)
            return "kept";
        return unlink(file).then(() => "removed", (error) => (isNotFound(error) ? "kept" : "failed"));
    }));
    return { removed: outcomes.filter((one) => one === "removed").length, failed: outcomes.filter((one) => one === "failed").length };
}
const ownsProject = (meta, projectRoot) => meta.rootHash === projectRootHash(projectRoot);
async function resumeSession(context, id, options) {
    const first = await context.load(id);
    if (!first.ok)
        return first;
    if (!ownsProject(first.meta, options.projectRoot))
        return { ok: false, reason: "other-project" };
    // RF-6: never touch (or append to) a session another live process is writing.
    const lock = await context.lock(id);
    if (!lock.ok)
        return { ok: false, reason: "other-process" };
    const result = await touchAndReload(context, id, first, options);
    if (!result.ok) {
        await lock.release();
        return result;
    }
    options.markLedgerStale();
    const { prepare, serialize, now } = context;
    const writer = createWriter({ id, projectRoot: options.projectRoot, file: context.fileOf(id), prepare, serialize, now, lock: () => context.lock(id), held: lock.release });
    return { ok: true, session: result.session, writer };
}
async function touchAndReload(context, id, first, options) {
    const touched = await touchSession(context.fileOf(id), new Date(context.now())).catch((error) => (isNotFound(error) ? "not-found" : "unreadable"));
    if (touched === "not-found" || touched === "unreadable")
        return { ok: false, reason: touched };
    // A newline may have turned a complete unterminated record into a live one: return what is on disk.
    const result = touched ? await context.load(id) : first;
    if (result.ok && !ownsProject(result.meta, options.projectRoot))
        return { ok: false, reason: "other-project" };
    return result;
}
async function listSessions(context, dir, projectRoot) {
    const summaries = await mapLimit(await sessionIdsIn(dir), LIST_CONCURRENCY, async (id) => {
        // The meta line alone decides the project, so other projects' files are never read in full.
        const meta = await loadMeta(context.fileOf(id), id);
        if (meta === undefined || !ownsProject(meta, projectRoot))
            return undefined;
        const loaded = await context.load(id);
        return loaded.ok && ownsProject(loaded.meta, projectRoot) ? summarize(loaded.session) : undefined;
    });
    return summaries.filter((summary) => summary !== undefined).sort((a, b) => b.updatedAt - a.updatedAt);
}
export function createSessionStore(options) {
    const now = options.now ?? (() => Date.now());
    const redact = (text) => options.redactor.redact(text);
    const dir = () => options.dir ?? freevibePaths().sessions;
    const serialize = (record) => `${JSON.stringify(redactRecord(record, redact))}\n`;
    /**
     * The store's folders as they are now (FREEVIBE_HOME is read once). A writer keeps the context it was
     * made with, so a FREEVIBE_HOME changed later (a test rig restoring its own on close) never splits a
     * session's file, folder and lock across two homes.
     */
    const pinned = () => {
        const home = options.dir === undefined ? freevibePaths().home : undefined;
        const sessions = dir();
        const locks = options.lockDir ?? (options.dir !== undefined ? join(options.dir, ".locks") : join(freevibePaths().locks, "sessions"));
        const fileOf = (id) => join(sessions, `${id}${SESSION_SUFFIX}`);
        return {
            now,
            fileOf,
            load: (id) => (isSessionId(id) ? loadFile(fileOf(id), id) : Promise.resolve({ ok: false, reason: "invalid-id" })),
            prepare: async () => {
                if (home !== undefined)
                    await ensureDir(home, SESSION_DIR_MODE);
                await ensureDir(sessions, SESSION_DIR_MODE);
            },
            serialize,
            lock: (id) => acquireSessionLock(locks, id),
        };
    };
    const store = {
        start: (projectRoot, id = newSessionId(new Date(now()))) => {
            const valid = sessionIdSchema.parse(id);
            const meta = { type: "meta", v: 1, id: valid, projectRoot, rootHash: projectRootHash(projectRoot), createdAt: now() };
            const context = pinned();
            return createWriter({ id: valid, projectRoot, file: context.fileOf(valid), meta, prepare: context.prepare, serialize, now, lock: () => context.lock(valid) });
        },
        load: async (id) => {
            const result = await pinned().load(id);
            return result.ok ? { ok: true, session: result.session } : result;
        },
        resume: (id, resumeOptions) => resumeSession(pinned(), id, resumeOptions),
        list: (projectRoot) => listSessions(pinned(), dir(), projectRoot),
        latest: async (projectRoot) => (await store.list(projectRoot))[0],
        prune: () => pruneOlder(dir(), now() - SESSION_RETENTION_MS),
    };
    return store;
}
