/**
 * Undo journal (spec §2.7 step 8.4, §9 `/deshacer`, T10; A6: kept 7 days; sandbox §15.9.5: one
 * `/aplicar` is one entry).
 *
 * Before the first change to a file in a turn, the writing tools hand the file's original bytes (or
 * "it did not exist") to `recordOriginal`; after each change, `recordWritten` stores the hash of what is
 * now on disk. `/deshacer` restores the newest turn: originals are written back with the same atomic,
 * confined write the tools use, and files the turn created are removed. A file changed since the turn
 * wrote it is reported as `changed`, and only overwritten when the caller says so (the app asks first).
 * Undo restores file content only; it cannot undo what commands did.
 *
 * Layout: `<undo>/<sha256(root)[0..16]>/<turnId>/journal.json` plus `<n>.bin` per original. Folders
 * 0700, files 0600. Denied files are never written by a tool, so they never reach the journal.
 *
 * Undo never acts through a link: a journaled path is used only while its realpath is still exactly
 * the root plus the journaled name (no symlinked file or folder on the way), and only that name is
 * unlinked or replaced. An entry whose write never happened (`writtenSha1` empty) is ignored. Files
 * skipped as `changed` stay in the journal, so the user can still undo them; the rest is removed.
 * Housekeeping only touches names it made (project keys, turn ids) and never follows a link.
 */
import { createHash, randomBytes } from "node:crypto";
import { lstat, readdir, readFile, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ensureDir, writeFileAtomic } from "../lib/fsx.js";
import { freevibePaths } from "../lib/paths.js";
import { confinePath, confirmParentInside } from "./fs/confine.js";
import { checkDenied } from "./fs/deny.js";
import { sha1Of } from "./tools/file-ledger.js";
import { readHardened } from "./tools/read-file.js";
import { writeBytesConfined } from "./tools/write-file.js";
/** A6: undo entries are kept 7 days. */
export const UNDO_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const entrySchema = z.object({
    rel: z.string().min(1),
    existed: z.boolean(),
    blob: z.string().regex(/^\d+\.bin$/).optional(),
    writtenSha1: z.string(),
});
const journalSchema = z.object({
    version: z.literal(1),
    root: z.string(),
    id: z.string(),
    createdAt: z.number(),
    entries: z.array(entrySchema),
});
export const projectKey = (root) => createHash("sha256").update(root).digest("hex").slice(0, 16);
/** The only names housekeeping and undo act on. */
export const TURN_ID = /^\d{15}-[0-9a-f]{8}$/;
const PROJECT_KEY = /^[0-9a-f]{16}$/;
const newTurnId = (now) => `${String(now).padStart(15, "0")}-${randomBytes(4).toString("hex")}`;
const createdAtOf = (id) => Number(id.split("-")[0]);
/** An entry recorded before a write that then failed (or a crash in between): nothing to undo. */
const wasWritten = (entry) => entry.writtenSha1 !== "";
/** Real folders only: a symlink or a file under the undo folder is never entered. */
async function isRealDir(dir) {
    const info = await lstat(dir).catch(() => undefined);
    return info?.isDirectory() === true;
}
async function loadJournal(turnDir) {
    try {
        const parsed = journalSchema.safeParse(JSON.parse(await readFile(join(turnDir, "journal.json"), "utf8")));
        return parsed.success ? parsed.data : undefined;
    }
    catch {
        return undefined;
    }
}
async function saveJournal(turnDir, journal) {
    await ensureDir(turnDir, 0o700);
    await writeFileAtomic(join(turnDir, "journal.json"), JSON.stringify(journal), 0o600);
}
/** Where the entry's file is now, and how it compares with what the turn wrote. */
async function locate(root, deny, entry) {
    const lexical = join(root, ...entry.rel.split("/"));
    const confined = await confinePath(root, entry.rel);
    if (!confined.ok || confined.real !== lexical || (await checkDenied(deny, confined)) !== undefined)
        return undefined;
    const read = await readHardened(lexical);
    if (read.ok)
        return { path: lexical, state: sha1Of(read.file.bytes) === entry.writtenSha1 ? "unchanged" : "changed" };
    if (read.error === "missing")
        return { path: lexical, state: "missing" };
    return { path: lexical, state: "blocked" };
}
/** Unlinks the name itself (never a link's target), after checking its folder is still the real one. */
async function removeCreated(root, file) {
    const info = await lstat(file).catch(() => undefined);
    if (info === undefined)
        return true;
    if (!info.isFile() || !(await confirmParentInside(root, file)))
        return false;
    return unlink(file).then(() => true, () => false);
}
async function undoEntry(options, turnDir, entry, overwrite) {
    const located = await locate(options.root, options.deny, entry);
    if (located === undefined || located.state === "blocked")
        return "blocked";
    if (located.state === "changed" && !overwrite)
        return "changed";
    if (!entry.existed)
        return (await removeCreated(options.root, located.path)) ? "done" : "blocked";
    if (entry.blob === undefined)
        return "blocked";
    const original = await readFile(join(turnDir, entry.blob));
    const written = await writeBytesConfined(options.root, located.path, original, located.state === "missing");
    return written.ok ? "done" : "blocked";
}
/** Deletes the turn folders of one project older than `maxAgeMs`, and the project folder once empty. */
async function pruneProject(projectDir, now, maxAgeMs) {
    const ids = (await readdir(projectDir).catch(() => [])).filter((id) => TURN_ID.test(id));
    const old = ids.filter((id) => now - createdAtOf(id) > maxAgeMs);
    // rm on a symlinked turn folder removes the link itself, never what it points to.
    await Promise.all(old.map((id) => rm(join(projectDir, id), { recursive: true, force: true })));
    if ((await readdir(projectDir).catch(() => ["?"])).length === 0)
        await rmdir(projectDir).catch(() => undefined);
    return old.length;
}
/** Deletes entries older than `maxAgeMs` (all projects). Returns how many were removed. */
export async function pruneUndo(dir = freevibePaths().undo, now = Date.now(), maxAgeMs = UNDO_RETENTION_MS) {
    const projects = (await readdir(dir).catch(() => [])).filter((name) => PROJECT_KEY.test(name));
    let removed = 0;
    for (const project of projects) {
        if (await isRealDir(join(dir, project)))
            removed += await pruneProject(join(dir, project), now, maxAgeMs);
    }
    return removed;
}
export function createUndoJournal(options) {
    const now = options.now ?? Date.now;
    const projectDir = join(options.dir ?? freevibePaths().undo, projectKey(options.root));
    const turnDir = (id) => join(projectDir, id);
    let current;
    const startTurn = () => {
        const createdAt = now();
        const turn = { journal: { version: 1, root: options.root, id: newTurnId(createdAt), createdAt, entries: [] }, byReal: new Map() };
        current = turn;
        return turn;
    };
    const beginTurn = () => startTurn().journal.id;
    const recordOriginal = async (real, rel, original) => {
        const turn = current ?? startTurn();
        if (turn.byReal.has(real))
            return;
        const index = turn.journal.entries.length;
        const dir = turnDir(turn.journal.id);
        await ensureDir(dir, 0o700);
        const blob = original === undefined ? undefined : `${index}.bin`;
        if (blob !== undefined && original !== undefined)
            await writeFile(join(dir, blob), original, { flag: "wx", mode: 0o600 });
        const entry = { rel, existed: original !== undefined, ...(blob ? { blob } : {}), writtenSha1: "" };
        const journal = { ...turn.journal, entries: [...turn.journal.entries, entry] };
        current = { journal, byReal: new Map([...turn.byReal, [real, index]]) };
        await saveJournal(dir, journal);
    };
    const discardOriginal = async (real) => {
        const turn = current;
        const index = turn?.byReal.get(real);
        const entry = index === undefined ? undefined : turn?.journal.entries[index];
        // Only the newest entry can be dropped (its blob name is reused); any other stays, ignored as unwritten.
        if (turn === undefined || entry === undefined || wasWritten(entry) || index !== turn.journal.entries.length - 1)
            return;
        if (entry.blob !== undefined)
            await rm(join(turnDir(turn.journal.id), entry.blob), { force: true });
        const journal = { ...turn.journal, entries: turn.journal.entries.slice(0, index) };
        current = { journal, byReal: new Map([...turn.byReal].filter(([key]) => key !== real)) };
        await saveJournal(turnDir(journal.id), journal);
    };
    const recordWritten = async (real, written) => {
        const index = current?.byReal.get(real);
        if (current === undefined || index === undefined)
            return;
        const writtenSha1 = sha1Of(written);
        const entries = current.journal.entries.map((entry, i) => (i === index ? { ...entry, writtenSha1 } : entry));
        current = { ...current, journal: { ...current.journal, entries } };
        await saveJournal(turnDir(current.journal.id), current.journal);
    };
    /** The journal of a turn of this project, or undefined (bad id, a link, unreadable, another root). */
    const journalOf = async (id) => {
        if (!TURN_ID.test(id) || !(await isRealDir(projectDir)) || !(await isRealDir(turnDir(id))))
            return undefined;
        const journal = await loadJournal(turnDir(id));
        return journal === undefined || journal.root !== options.root || journal.id !== id ? undefined : journal;
    };
    const turns = async () => {
        const ids = (await readdir(projectDir).catch(() => [])).sort().reverse();
        const journals = await Promise.all(ids.map(journalOf));
        return journals.flatMap((journal) => {
            const files = journal?.entries.filter(wasWritten).map((entry) => entry.rel) ?? [];
            return journal === undefined || files.length === 0 ? [] : [{ id: journal.id, createdAt: journal.createdAt, files }];
        });
    };
    const plan = async (turnId) => {
        const id = turnId ?? (await turns())[0]?.id;
        const journal = id === undefined ? undefined : await journalOf(id);
        if (journal === undefined)
            return undefined;
        const files = await Promise.all(journal.entries.filter(wasWritten).map(async (entry) => {
            const located = await locate(options.root, options.deny, entry);
            return { rel: entry.rel, state: located?.state ?? "blocked", action: entry.existed ? "restore" : "remove" };
        }));
        return { id: journal.id, createdAt: journal.createdAt, files };
    };
    const undo = async (turnId, undoOptions) => {
        const journal = await journalOf(turnId);
        if (journal === undefined)
            return { restored: [], skipped: [] };
        const dir = turnDir(turnId);
        const restored = [];
        const skipped = [];
        const kept = [];
        for (const entry of [...journal.entries].reverse().filter(wasWritten)) {
            const result = await undoEntry(options, dir, entry, undoOptions.overwriteChanged);
            if (result === "done")
                restored.push(entry.rel);
            else
                skipped.push({ rel: entry.rel, state: result });
            if (result === "changed")
                kept.push(entry);
        }
        if (kept.length > 0)
            await saveJournal(dir, { ...journal, entries: kept.reverse() });
        else
            await rm(dir, { recursive: true, force: true });
        if (current?.journal.id === turnId)
            current = undefined;
        return { restored: restored.reverse(), skipped: skipped.reverse() };
    };
    return { beginTurn, recordOriginal, recordWritten, discardOriginal, turns, plan, undo };
}
