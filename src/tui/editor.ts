import { tr } from "../lib/lang.js";
import { joinSafe, type SafeText } from "../lib/safe-text.js";
import { stripTerminal } from "../lib/sanitize.js";
import type { Completion } from "./screen.js";
import type { KeyEvent, KeyPress } from "./keys.js";
import { safeSlice, spaces, type Theme } from "./theme.js";
import { graphemeWidth, segment, textWidth } from "./width.js";
import { truncateCells } from "./wrap.js";

/**
 * The input editor model (spec §7.8): a pure state machine over decoded key events, plus its
 * renderer. Every update returns a new state. The buffer only ever holds text stripTerminal keeps
 * unchanged (no controls but `\n` and `\t`, no bidi controls, no lone surrogates): pastes, history
 * entries and completions are cleaned on the way in, and rendering sanitizes again.
 */

export interface PastedBlock {
  /** The placeholder shown in the buffer, e.g. `[pegado: 34 líneas]`. */
  readonly marker: string;
  /** The full pasted text it stands for; it replaces the marker on submit. */
  readonly text: string;
}

export interface EditorState {
  readonly text: string;
  /** UTF-16 offset, always on a grapheme boundary. */
  readonly cursor: number;
  readonly history: readonly string[];
  /** `history.length` means the draft (not browsing). */
  readonly historyIndex: number;
  readonly draft: string;
  readonly pastes: readonly PastedBlock[];
  readonly pasteCount: number;
  /** When Ctrl+C last cleared the input (ms), for the 1.5 s exit window. */
  readonly lastCtrlCAt: number | undefined;
}

export interface EditorContext {
  /** Current time in ms (injected so tests control the Ctrl+C window). */
  readonly now: number;
  readonly complete?: (text: string, cursor: number) => Completion | undefined;
}

export type EditorEffect =
  | { readonly kind: "submit"; readonly text: string }
  | { readonly kind: "exit" }
  | { readonly kind: "exit-armed" }
  | { readonly kind: "escape" }
  | { readonly kind: "shift-tab" }
  | { readonly kind: "redraw" }
  | { readonly kind: "candidates"; readonly completion: Completion };

export interface EditorStep {
  readonly state: EditorState;
  readonly effect?: EditorEffect;
}

/** Ctrl+C twice within this window exits (§7.8). */
export const EXIT_WINDOW_MS = 3_000;
/** Pastes longer than this many lines are shown as a placeholder (§7.8). */
export const PASTE_COLLAPSE_LINES = 20;
export const MAX_EDITOR_ROWS = 8;

const PASTED_FIRST = { en: "[pasted: {n} lines]", es: "[pegado: {n} líneas]" };
const PASTED_NTH = { en: "[pasted #{k}: {n} lines]", es: "[pegado #{k}: {n} líneas]" };

export function createEditor(history: readonly string[] = []): EditorState {
  return { text: "", cursor: 0, history, historyIndex: history.length, draft: "", pastes: [], pasteCount: 0, lastCtrlCAt: undefined };
}

// --- text helpers ------------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** What may enter the buffer: CRLF/CR become LF; controls, bidi and lone surrogates go. */
export function cleanInput(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(CONTROLS, "").replace(BIDI, "").replace(LONE_SURROGATE, "");
}

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function prevBoundary(text: string, index: number): number {
  let previous = 0;
  for (const { index: at } of segmenter.segment(text)) {
    if (at >= index) break;
    previous = at;
  }
  return previous;
}

function nextBoundary(text: string, index: number): number {
  for (const { index: at, segment: part } of segmenter.segment(text)) if (at >= index) return at + part.length;
  return text.length;
}

const lineStart = (text: string, index: number): number => text.lastIndexOf("\n", index - 1) + 1;
const lineEnd = (text: string, index: number): number => {
  const at = text.indexOf("\n", index);
  return at === -1 ? text.length : at;
};
const isSpace = (char: string | undefined): boolean => char !== undefined && /\s/.test(char);

function wordLeft(text: string, index: number): number {
  let at = index;
  while (at > 0 && isSpace(text[at - 1])) at -= 1;
  while (at > 0 && !isSpace(text[at - 1])) at -= 1;
  return at;
}

function wordRight(text: string, index: number): number {
  let at = index;
  while (at < text.length && isSpace(text[at])) at += 1;
  while (at < text.length && !isSpace(text[at])) at += 1;
  return at;
}

/** Cells one grapheme takes in the editor: a tab is drawn as two spaces (§7.5). */
const editorCells = (part: string): number => (part === "\t" ? 2 : graphemeWidth(part));

/** Cells a run of text (no `\n`) takes in the editor. */
function editorWidth(text: string): number {
  let width = 0;
  for (const { segment: part } of segmenter.segment(text)) width += editorCells(part);
  return width;
}

/** The offset in the line starting at `start` whose column is closest to `column` cells. */
function offsetAtColumn(text: string, start: number, column: number): number {
  const end = lineEnd(text, start);
  let width = 0;
  for (const { segment: part, index } of segmenter.segment(text.slice(start, end))) {
    if (width >= column) return start + index;
    width += editorCells(part);
  }
  return end;
}

const withText = (state: EditorState, text: string, cursor: number): EditorState => ({ ...state, text, cursor });
const splice = (state: EditorState, from: number, to: number, insert = ""): EditorState =>
  withText(state, state.text.slice(0, from) + insert + state.text.slice(to), from + insert.length);

// --- editing actions ---------------------------------------------------------------------------

function insertText(state: EditorState, raw: string): EditorState {
  const text = cleanInput(raw);
  return text === "" ? state : splice(state, state.cursor, state.cursor, text);
}

function countLines(text: string): number {
  const lines = text.split("\n").length;
  return text.endsWith("\n") ? lines - 1 : lines;
}

function insertPaste(state: EditorState, raw: string): EditorState {
  const text = cleanInput(raw);
  const lines = countLines(text);
  if (lines <= PASTE_COLLAPSE_LINES) return insertText(state, text);
  const number = state.pasteCount + 1;
  const template = tr(number === 1 ? PASTED_FIRST : PASTED_NTH);
  const marker = template.replace("{k}", String(number)).replace("{n}", String(lines));
  const next = splice(state, state.cursor, state.cursor, marker);
  return { ...next, pastes: [...state.pastes, { marker, text }], pasteCount: number };
}

function backspace(state: EditorState): EditorState {
  const before = state.text.slice(0, state.cursor);
  const block = state.pastes.find((paste) => before.endsWith(paste.marker));
  if (block) {
    const next = splice(state, state.cursor - block.marker.length, state.cursor);
    return { ...next, pastes: state.pastes.filter((paste) => paste !== block) };
  }
  return state.cursor === 0 ? state : splice(state, prevBoundary(state.text, state.cursor), state.cursor);
}

/** The text that is sent: every placeholder replaced by its pasted text. */
export function submittedText(state: EditorState): string {
  return state.pastes.reduce((text, paste) => text.replace(paste.marker, () => paste.text), state.text);
}

function submit(state: EditorState): EditorStep {
  const { text, cursor } = state;
  if (cursor > 0 && text[cursor - 1] === "\\" && cursor === lineEnd(text, cursor)) return { state: splice(state, cursor - 1, cursor, "\n") };
  const full = submittedText(state);
  if (full.trim() === "") return { state };
  return { state: createEditor(state.history), effect: { kind: "submit", text: full } };
}

function browse(state: EditorState, index: number): EditorState {
  const draft = state.historyIndex === state.history.length ? state.text : state.draft;
  const entry = index === state.history.length ? draft : cleanInput(state.history[index] ?? "");
  return { ...state, text: entry, cursor: entry.length, historyIndex: index, draft };
}

/** ↑/↓ move by logical lines (split on `\n`), not wrapped rows; history starts on the first or last one. */
function vertical(state: EditorState, direction: -1 | 1): EditorState {
  const { text, cursor } = state;
  const start = lineStart(text, cursor);
  const column = editorWidth(text.slice(start, cursor));
  if (direction === -1) {
    if (start === 0) return state.historyIndex > 0 ? browse(state, state.historyIndex - 1) : state;
    return withText(state, text, offsetAtColumn(text, lineStart(text, start - 1), column));
  }
  const end = lineEnd(text, cursor);
  if (end === text.length) return state.historyIndex < state.history.length ? browse(state, state.historyIndex + 1) : state;
  return withText(state, text, offsetAtColumn(text, end + 1, column));
}

function interrupt(state: EditorState, now: number): EditorStep {
  if (state.lastCtrlCAt !== undefined && now - state.lastCtrlCAt <= EXIT_WINDOW_MS) return { state, effect: { kind: "exit" } };
  return { state: { ...createEditor(state.history), lastCtrlCAt: now }, effect: { kind: "exit-armed" } };
}

function longestCommonPrefix(values: readonly string[]): string {
  const [first = "", ...rest] = values;
  let length = first.length;
  for (const value of rest) while (length > 0 && !value.startsWith(first.slice(0, length))) length -= 1;
  return first.slice(0, length);
}

function complete(state: EditorState, context: EditorContext): EditorStep {
  const completion = context.complete?.(state.text, state.cursor);
  if (!completion || completion.candidates.length === 0) return { state };
  const { start, end } = completion;
  if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= state.text.length)) return { state };
  const [only] = completion.candidates;
  if (completion.candidates.length === 1 && only) return { state: splice(state, start, end, cleanInput(only.insert)) };
  const common = cleanInput(longestCommonPrefix(completion.candidates.map((candidate) => candidate.insert)));
  const next = common.length > end - start ? splice(state, start, end, common) : state;
  return { state: next, effect: { kind: "candidates", completion } };
}

// --- key dispatch ------------------------------------------------------------------------------

type Action =
  | "submit" | "newline" | "left" | "right" | "word-left" | "word-right" | "line-start" | "line-end"
  | "up" | "down" | "backspace" | "delete" | "delete-word" | "kill-start" | "kill-end" | "complete"
  | "shift-tab" | "escape" | "interrupt" | "eof" | "redraw" | "space";

const CTRL_ACTIONS: Readonly<Record<string, Action>> = {
  j: "newline", a: "line-start", e: "line-end", b: "left", f: "right", p: "up", n: "down", w: "delete-word",
  u: "kill-start", k: "kill-end", d: "eof", c: "interrupt", l: "redraw",
};
const ALT_ACTIONS: Readonly<Record<string, Action>> = { b: "word-left", f: "word-right", left: "word-left", right: "word-right", backspace: "delete-word", enter: "newline" };
const PLAIN_ACTIONS: Readonly<Record<string, Action>> = {
  enter: "submit", left: "left", right: "right", home: "line-start", end: "line-end", up: "up", down: "down",
  backspace: "backspace", delete: "delete", tab: "complete", escape: "escape", space: "space",
};

function actionFor(key: KeyPress): Action | undefined {
  if (key.name === "tab" && key.shift) return "shift-tab";
  if (key.name === "enter" && (key.shift || key.ctrl)) return "newline";
  if (key.ctrl && (key.name === "left" || key.name === "right" || key.name === "backspace")) return ALT_ACTIONS[key.name];
  if (key.ctrl) return CTRL_ACTIONS[key.name];
  if (key.alt) return ALT_ACTIONS[key.name];
  return PLAIN_ACTIONS[key.name];
}

const MOVES: Readonly<Partial<Record<Action, (text: string, cursor: number) => number>>> = {
  left: (text, cursor) => prevBoundary(text, cursor),
  right: (text, cursor) => (cursor >= text.length ? cursor : nextBoundary(text, cursor)),
  "word-left": wordLeft,
  "word-right": wordRight,
  "line-start": lineStart,
  "line-end": lineEnd,
};

function applyAction(state: EditorState, action: Action, context: EditorContext): EditorStep {
  const { text, cursor } = state;
  const move = MOVES[action];
  if (move) return { state: withText(state, text, move(text, cursor)) };
  switch (action) {
    case "submit": return submit(state);
    case "newline": return { state: insertText(state, "\n") };
    case "space": return { state: insertText(state, " ") };
    case "up": return { state: vertical(state, -1) };
    case "down": return { state: vertical(state, 1) };
    case "backspace": return { state: backspace(state) };
    case "delete": return { state: cursor >= text.length ? state : splice(state, cursor, nextBoundary(text, cursor)) };
    case "delete-word": return { state: splice(state, wordLeft(text, cursor), cursor) };
    case "kill-start": return { state: splice(state, lineStart(text, cursor), cursor) };
    case "kill-end": return { state: splice(state, cursor, lineEnd(text, cursor)) };
    case "complete": return complete(state, context);
    case "shift-tab": return { state, effect: { kind: "shift-tab" } };
    case "escape": return { state, effect: { kind: "escape" } };
    case "redraw": return { state, effect: { kind: "redraw" } };
    case "interrupt": return interrupt(state, context.now);
    case "eof": return text === "" ? { state, effect: { kind: "exit" } } : applyAction(state, "delete", context);
    default: return { state };
  }
}

/** Applies one decoded key event. */
export function editorKey(state: EditorState, event: KeyEvent, context: EditorContext): EditorStep {
  if (event.type === "text") return { state: insertText(state, event.text) };
  if (event.type === "paste") return { state: insertPaste(state, event.text) };
  const action = actionFor(event);
  return action ? applyAction(state, action, context) : { state };
}

// --- rendering ---------------------------------------------------------------------------------

export interface EditorRenderOptions {
  /** Cells available, prompt included. */
  readonly width: number;
  readonly placeholder: SafeText;
  readonly theme: Theme;
  /** Rows shown at most (default 8); the view scrolls to keep the cursor visible. */
  readonly maxRows?: number;
}

export interface EditorView {
  readonly lines: readonly SafeText[];
  /** Row of the drawn cursor within `lines`. */
  readonly cursorRow: number;
}

/** One drawn cell group: a grapheme (tabs as two spaces) or the cursor cell past a line's end. */
interface Cell {
  readonly text: SafeText;
  readonly width: number;
  readonly cursor: boolean;
}

function lineCells(line: string, offset: number, cursor: number): Cell[] {
  const cells: Cell[] = [];
  for (const { segment: part, index } of segmenter.segment(line)) {
    const text = part === "\t" ? spaces(2) : stripTerminal(part);
    cells.push({ text, width: editorCells(part), cursor: offset + index === cursor });
  }
  if (cursor === offset + line.length) cells.push({ text: spaces(1), width: 1, cursor: true });
  return cells;
}

/** Hard-wraps cells into rows of at most `width` cells. */
function cellRows(cells: readonly Cell[], width: number): Cell[][] {
  const rows: Cell[][] = [[]];
  let used = 0;
  for (const cell of cells) {
    const row = rows.at(-1) ?? [];
    if (used + cell.width > width && row.length > 0) {
      rows.push([cell]);
      used = cell.width;
    } else {
      row.push(cell);
      used += cell.width;
    }
  }
  return rows;
}

function placeholderLine(prefix: SafeText, options: EditorRenderOptions, available: number): SafeText {
  const { placeholder, theme } = options;
  const shown = truncateCells(placeholder, available, theme);
  const first = segment(shown).find((part) => part.kind === "char");
  if (!first) return joinSafe([prefix, theme.style.cursor(spaces(1))]);
  const end = first.start + first.text.length;
  return joinSafe([prefix, theme.style.cursor(safeSlice(shown, 0, end)), theme.style.dim(safeSlice(shown, end))]);
}

/** Draws the editor: `› ` before the first row, two spaces before the others, an inverse cursor. */
export function renderEditor(state: EditorState, options: EditorRenderOptions): EditorView {
  const { theme } = options;
  const prompt = joinSafe([theme.glyph.prompt, spaces(1)]);
  const indent = spaces(textWidth(prompt));
  const available = Math.max(1, Math.floor(options.width) - textWidth(prompt));
  if (state.text === "") return { lines: [placeholderLine(prompt, options, available)], cursorRow: 0 };
  let offset = 0;
  const rows: Cell[][] = [];
  for (const line of state.text.split("\n")) {
    rows.push(...cellRows(lineCells(line, offset, state.cursor), available));
    offset += line.length + 1;
  }
  const cursorRow = Math.max(0, rows.findIndex((row) => row.some((cell) => cell.cursor)));
  const maxRows = Math.max(1, options.maxRows ?? MAX_EDITOR_ROWS);
  const first = rows.length <= maxRows ? 0 : Math.min(Math.max(0, cursorRow - maxRows + 1), rows.length - maxRows);
  const lines = rows.slice(first, first + maxRows).map((row, index) =>
    joinSafe([first + index === 0 ? prompt : indent, ...row.map((cell) => (cell.cursor ? theme.style.cursor(cell.text) : cell.text))]),
  );
  return { lines, cursorRow: cursorRow - first };
}
