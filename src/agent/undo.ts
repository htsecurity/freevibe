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
import { checkDenied, type DenyContext } from "./fs/deny.js";
import { sha1Of } from "./tools/file-ledger.js";
import { readHardened } from "./tools/read-file.js";
import { writeBytesConfined, type UndoRecorder } from "./tools/write-file.js";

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

type UndoEntry = z.infer<typeof entrySchema>;
type Journal = z.infer<typeof journalSchema>;

export interface UndoTurnSummary {
  readonly id: string;
  readonly createdAt: number;
  readonly files: readonly string[];
}

/** unchanged: as the turn left it; changed: edited since; missing: deleted since; blocked: now a link, a folder, outside or protected. */
export type UndoFileState = "unchanged" | "changed" | "missing" | "blocked";

export interface UndoPlanFile {
  readonly rel: string;
  readonly state: UndoFileState;
  /** `restore` writes the original back; `remove` deletes a file the turn created. */
  readonly action: "restore" | "remove";
}

export interface UndoPlan {
  readonly id: string;
  readonly createdAt: number;
  readonly files: readonly UndoPlanFile[];
}

export interface UndoOutcome {
  readonly restored: readonly string[];
  readonly skipped: ReadonlyArray<{ readonly rel: string; readonly state: UndoFileState }>;
}

export interface UndoJournalOptions {
  /** The folder the tools work in (ToolContext.root). */
  readonly root: string;
  readonly deny: DenyContext;
  /** Defaults to freevibePaths().undo. */
  readonly dir?: string;
  readonly now?: () => number;
}

export interface UndoJournal extends UndoRecorder {
  /** Starts a new entry; the next recorded change belongs to it. Returns its id. */
  beginTurn(): string;
  /** This project's entries, newest first. */
  turns(): Promise<readonly UndoTurnSummary[]>;
  /** What undoing a turn (default: the newest) would do, file by file. */
  plan(turnId?: string): Promise<UndoPlan | undefined>;
  /** Undoes one turn and removes its entry. `changed` files are overwritten only with `overwriteChanged`. */
  undo(turnId: string, options: { readonly overwriteChanged: boolean }): Promise<UndoOutcome>;
}

export const projectKey = (root: string): string => createHash("sha256").update(root).digest("hex").slice(0, 16);

/** The only names housekeeping and undo act on. */
export const TURN_ID = /^\d{15}-[0-9a-f]{8}$/;
const PROJECT_KEY = /^[0-9a-f]{16}$/;

const newTurnId = (now: number): string => `${String(now).padStart(15, "0")}-${randomBytes(4).toString("hex")}`;
const createdAtOf = (id: string): number => Number(id.split("-")[0]);
/** An entry recorded before a write that then failed (or a crash in between): nothing to undo. */
const wasWritten = (entry: UndoEntry): boolean => entry.writtenSha1 !== "";

/** Real folders only: a symlink or a file under the undo folder is never entered. */
async function isRealDir(dir: string): Promise<boolean> {
  const info = await lstat(dir).catch(() => undefined);
  return info?.isDirectory() === true;
}

async function loadJournal(turnDir: string): Promise<Journal | undefined> {
  try {
    const parsed = journalSchema.safeParse(JSON.parse(await readFile(join(turnDir, "journal.json"), "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function saveJournal(turnDir: string, journal: Journal): Promise<void> {
  await ensureDir(turnDir, 0o700);
  await writeFileAtomic(join(turnDir, "journal.json"), JSON.stringify(journal), 0o600);
}

interface Located {
  /** The journaled name under the root; equal to its realpath (module comment). */
  readonly path: string;
  readonly state: UndoFileState;
}

/** Where the entry's file is now, and how it compares with what the turn wrote. */
async function locate(root: string, deny: DenyContext, entry: UndoEntry): Promise<Located | undefined> {
  const lexical = join(root, ...entry.rel.split("/"));
  const confined = await confinePath(root, entry.rel);
  if (!confined.ok || confined.real !== lexical || (await checkDenied(deny, confined)) !== undefined) return undefined;
  const read = await readHardened(lexical);
  if (read.ok) return { path: lexical, state: sha1Of(read.file.bytes) === entry.writtenSha1 ? "unchanged" : "changed" };
  if (read.error === "missing") return { path: lexical, state: "missing" };
  return { path: lexical, state: "blocked" };
}

/** Unlinks the name itself (never a link's target), after checking its folder is still the real one. */
async function removeCreated(root: string, file: string): Promise<boolean> {
  const info = await lstat(file).catch(() => undefined);
  if (info === undefined) return true;
  if (!info.isFile() || !(await confirmParentInside(root, file))) return false;
  return unlink(file).then(
    () => true,
    () => false,
  );
}

async function undoEntry(options: UndoJournalOptions, turnDir: string, entry: UndoEntry, overwrite: boolean): Promise<UndoFileState | "done"> {
  const located = await locate(options.root, options.deny, entry);
  if (located === undefined || located.state === "blocked") return "blocked";
  if (located.state === "changed" && !overwrite) return "changed";
  if (!entry.existed) return (await removeCreated(options.root, located.path)) ? "done" : "blocked";
  if (entry.blob === undefined) return "blocked";
  const original = await readFile(join(turnDir, entry.blob));
  const written = await writeBytesConfined(options.root, located.path, original, located.state === "missing");
  return written.ok ? "done" : "blocked";
}

/** Deletes the turn folders of one project older than `maxAgeMs`, and the project folder once empty. */
async function pruneProject(projectDir: string, now: number, maxAgeMs: number): Promise<number> {
  const ids = (await readdir(projectDir).catch(() => [] as string[])).filter((id) => TURN_ID.test(id));
  const old = ids.filter((id) => now - createdAtOf(id) > maxAgeMs);
  // rm on a symlinked turn folder removes the link itself, never what it points to.
  await Promise.all(old.map((id) => rm(join(projectDir, id), { recursive: true, force: true })));
  if ((await readdir(projectDir).catch(() => ["?"])).length === 0) await rmdir(projectDir).catch(() => undefined);
  return old.length;
}

/** Deletes entries older than `maxAgeMs` (all projects). Returns how many were removed. */
export async function pruneUndo(dir: string = freevibePaths().undo, now: number = Date.now(), maxAgeMs: number = UNDO_RETENTION_MS): Promise<number> {
  const projects = (await readdir(dir).catch(() => [] as string[])).filter((name) => PROJECT_KEY.test(name));
  let removed = 0;
  for (const project of projects) {
    if (await isRealDir(join(dir, project))) removed += await pruneProject(join(dir, project), now, maxAgeMs);
  }
  return removed;
}

interface CurrentTurn {
  readonly journal: Journal;
  /** realpath → entry index, for the files already recorded in this turn. */
  readonly byReal: ReadonlyMap<string, number>;
}

export function createUndoJournal(options: UndoJournalOptions): UndoJournal {
  const now = options.now ?? Date.now;
  const projectDir = join(options.dir ?? freevibePaths().undo, projectKey(options.root));
  const turnDir = (id: string): string => join(projectDir, id);
  let current: CurrentTurn | undefined;

  const startTurn = (): CurrentTurn => {
    const createdAt = now();
    const turn: CurrentTurn = { journal: { version: 1, root: options.root, id: newTurnId(createdAt), createdAt, entries: [] }, byReal: new Map() };
    current = turn;
    return turn;
  };
  const beginTurn = (): string => startTurn().journal.id;

  const recordOriginal = async (real: string, rel: string, original: Uint8Array | undefined): Promise<void> => {
    const turn = current ?? startTurn();
    if (turn.byReal.has(real)) return;
    const index = turn.journal.entries.length;
    const dir = turnDir(turn.journal.id);
    await ensureDir(dir, 0o700);
    const blob = original === undefined ? undefined : `${index}.bin`;
    if (blob !== undefined && original !== undefined) await writeFile(join(dir, blob), original, { flag: "wx", mode: 0o600 });
    const entry: UndoEntry = { rel, existed: original !== undefined, ...(blob ? { blob } : {}), writtenSha1: "" };
    const journal = { ...turn.journal, entries: [...turn.journal.entries, entry] };
    current = { journal, byReal: new Map([...turn.byReal, [real, index]]) };
    await saveJournal(dir, journal);
  };

  const discardOriginal = async (real: string): Promise<void> => {
    const turn = current;
    const index = turn?.byReal.get(real);
    const entry = index === undefined ? undefined : turn?.journal.entries[index];
    // Only the newest entry can be dropped (its blob name is reused); any other stays, ignored as unwritten.
    if (turn === undefined || entry === undefined || wasWritten(entry) || index !== turn.journal.entries.length - 1) return;
    if (entry.blob !== undefined) await rm(join(turnDir(turn.journal.id), entry.blob), { force: true });
    const journal = { ...turn.journal, entries: turn.journal.entries.slice(0, index) };
    current = { journal, byReal: new Map([...turn.byReal].filter(([key]) => key !== real)) };
    await saveJournal(turnDir(journal.id), journal);
  };

  const recordWritten = async (real: string, written: Uint8Array): Promise<void> => {
    const index = current?.byReal.get(real);
    if (current === undefined || index === undefined) return;
    const writtenSha1 = sha1Of(written);
    const entries = current.journal.entries.map((entry, i) => (i === index ? { ...entry, writtenSha1 } : entry));
    current = { ...current, journal: { ...current.journal, entries } };
    await saveJournal(turnDir(current.journal.id), current.journal);
  };

  /** The journal of a turn of this project, or undefined (bad id, a link, unreadable, another root). */
  const journalOf = async (id: string): Promise<Journal | undefined> => {
    if (!TURN_ID.test(id) || !(await isRealDir(projectDir)) || !(await isRealDir(turnDir(id)))) return undefined;
    const journal = await loadJournal(turnDir(id));
    return journal === undefined || journal.root !== options.root || journal.id !== id ? undefined : journal;
  };

  const turns = async (): Promise<readonly UndoTurnSummary[]> => {
    const ids = (await readdir(projectDir).catch(() => [] as string[])).sort().reverse();
    const journals = await Promise.all(ids.map(journalOf));
    return journals.flatMap((journal) => {
      const files = journal?.entries.filter(wasWritten).map((entry) => entry.rel) ?? [];
      return journal === undefined || files.length === 0 ? [] : [{ id: journal.id, createdAt: journal.createdAt, files }];
    });
  };

  const plan = async (turnId?: string): Promise<UndoPlan | undefined> => {
    const id = turnId ?? (await turns())[0]?.id;
    const journal = id === undefined ? undefined : await journalOf(id);
    if (journal === undefined) return undefined;
    const files = await Promise.all(
      journal.entries.filter(wasWritten).map(async (entry): Promise<UndoPlanFile> => {
        const located = await locate(options.root, options.deny, entry);
        return { rel: entry.rel, state: located?.state ?? "blocked", action: entry.existed ? "restore" : "remove" };
      }),
    );
    return { id: journal.id, createdAt: journal.createdAt, files };
  };

  const undo = async (turnId: string, undoOptions: { readonly overwriteChanged: boolean }): Promise<UndoOutcome> => {
    const journal = await journalOf(turnId);
    if (journal === undefined) return { restored: [], skipped: [] };
    const dir = turnDir(turnId);
    const restored: string[] = [];
    const skipped: Array<{ readonly rel: string; readonly state: UndoFileState }> = [];
    const kept: UndoEntry[] = [];
    for (const entry of [...journal.entries].reverse().filter(wasWritten)) {
      const result = await undoEntry(options, dir, entry, undoOptions.overwriteChanged);
      if (result === "done") restored.push(entry.rel);
      else skipped.push({ rel: entry.rel, state: result });
      if (result === "changed") kept.push(entry);
    }
    if (kept.length > 0) await saveJournal(dir, { ...journal, entries: kept.reverse() });
    else await rm(dir, { recursive: true, force: true });
    if (current?.journal.id === turnId) current = undefined;
    return { restored: restored.reverse(), skipped: skipped.reverse() };
  };

  return { beginTurn, recordOriginal, recordWritten, discardOriginal, turns, plan, undo };
}
