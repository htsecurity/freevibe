import type { SafeText } from "../lib/safe-text.js";
import type { KeyEvent } from "./keys.js";
import type { SearchChoicePrompt } from "./search-select.js";

/**
 * The terminal, as the app sees it (spec §7.1). Two implementations exist: rich mode (raw
 * input, one redrawn live region under the native scrollback) and line mode (readline, plain
 * sequential printing). Everything drawn is SafeText.
 */
export interface Screen {
  readonly kind: "rich" | "line";
  /** Current width in cells (80 when unknown). */
  columns(): number;
  /** Raw mode and bracketed paste on (rich). Idempotent. */
  start(): void;
  /** Always restores the terminal: bracketed paste off, raw mode off, cursor shown. Idempotent. */
  stop(): void;
  /** Prints lines once into the native scrollback, above the live region. */
  commit(lines: readonly SafeText[]): void;
  /** Clears what is on screen and redraws the live region at the top (rich only); the scrollback is kept. */
  clear?(): void;
  /** Replaces the live region (rich: redrawn at most 30 times per second; line: see §7.1). */
  setLive(state: LiveState): void;
  /** Opens the input editor and resolves when the user sends, interrupts or exits. */
  readInput(options: InputOptions): Promise<InputResult>;
  /**
   * Type-ahead while a turn runs (rich only): a composer under the status line. Enter hands the text
   * to `onSubmit` and clears the composer; Esc and Ctrl+C still interrupt the turn; any modal prompt
   * takes the keys first. The returned function closes it and keeps an unsent draft for the next
   * `readInput`.
   */
  startQueuedInput?(options: InputOptions, onSubmit: (text: string) => void): () => void;
  /** A numbered choice: permission prompts, the quota card, pickers, panels. */
  choose<T>(prompt: ChoicePrompt<T>): Promise<T>;
  /** Interactive type-to-search scrollable picker (e.g. /model across 300+ live models). */
  searchChoose?<T>(prompt: SearchChoicePrompt<T>): Promise<T>;
  /**
   * Closes the open `choose` or `readLine` as if the user cancelled it (its cancel value, or undefined): the
   * prompt it draws was answered by another client or cancelled by the service. Nothing when none is open.
   */
  cancelPrompt?(): void;
  /** One line of text (a note, a folder name). `undefined` when the user cancels with Esc. */
  readLine(prompt: SafeText, options?: { readonly secret?: boolean; readonly allowEmpty?: boolean }): Promise<string | undefined>;
  /** Hands the terminal to a classic CLI flow (wizards): live region cleared, listeners off, paste off, raw off. */
  suspend(): Promise<void>;
  /** Takes the terminal back after `suspend()` and redraws the live region. */
  resume(): void;
  /**
   * Called on Esc (a lone `\x1b`) or Ctrl+C while a turn runs, i.e. while no `readInput`,
   * `choose` or `readLine` is open (the type-ahead composer passes them on). Returns an unsubscribe function.
   */
  onInterrupt(handler: () => void): () => void;
  /** Called when the terminal is resized (after the screen has redrawn). Returns an unsubscribe function. */
  onResize(handler: (columns: number) => void): () => void;
}

export interface LiveState {
  /** The streaming paragraph, not yet committed (rich: at most 6 rows shown). */
  readonly stream: readonly SafeText[];
  /** The spinner/status line text, e.g. "esperando a kilo › kilo-auto/free · 3 s". */
  readonly status?: SafeText;
  /** True while waiting: the screen draws an animated spinner frame before `status`. */
  readonly spinning: boolean;
  /** Up to 8 rows under the status line (tool output tail, completion list). */
  readonly popup: readonly SafeText[];
  /** Messages typed during the turn, in the order they will be sent (shown faint as "› en cola: …"). */
  readonly queue?: readonly SafeText[];
  /** The footer, normally 2 lines (§7.9). Already cut to the width by the view. */
  readonly footer: readonly SafeText[];
}

export const EMPTY_LIVE: LiveState = { stream: [], spinning: false, popup: [], footer: [] };

export interface Completion {
  /** Text to replace, as [start, end) offsets into the current input. */
  readonly start: number;
  readonly end: number;
  readonly candidates: readonly CompletionCandidate[];
  /** Slash palette: Enter runs what was typed unless the user moved the highlight (or `autoPick` applies). */
  readonly kind?: "slash";
  /** A bare "/": only the basic commands are offered, and the palette says how to find the rest. */
  readonly basicOnly?: true;
}

export interface CompletionCandidate {
  readonly insert: string;
  readonly label: SafeText;
  readonly detail?: SafeText;
  /** Safe for Enter to run when it is the only candidate for a typed prefix. */
  readonly autoPick?: boolean;
  /** An `@` file the deny list protects (its label says so; the web greys it out). */
  readonly protected?: boolean;
}

export interface InputOptions {
  readonly placeholder: SafeText;
  /** Oldest first; ↑/↓ on the first/last line walks it. */
  readonly history: readonly string[];
  /** Tab completion for `/command` and `@path`. */
  readonly complete?: (text: string, cursor: number) => Completion | undefined;
  /** Shift+Tab: the app cycles the permission mode and updates the footer. */
  readonly onShiftTab?: () => void;
  /** Return true to consume a key before the editor sees it (e.g. Ctrl+T for the last thought). */
  readonly onKey?: (key: KeyEvent) => boolean;
  /** Text the input box opens with, before any unsent type-ahead draft (queued messages held back after Esc). */
  readonly initialText?: string;
}

export type InputResult =
  | { readonly kind: "submit"; readonly text: string }
  /** Ctrl+C twice within 3 s (the footer says so after the first), or Ctrl+D on an empty input. */
  | { readonly kind: "exit" };

export interface ChoiceOption<T> {
  readonly label: SafeText;
  readonly value: T;
  /** A dim second line under the label. */
  readonly detail?: SafeText;
  /** The group this option belongs to: a dim, unnumbered line is drawn above the first option of each group. */
  readonly section?: SafeText;
}

export interface ChoicePrompt<T> {
  readonly title: SafeText;
  /** Lines shown above the options (diff, command, warnings). */
  readonly body: readonly SafeText[];
  /**
   * How body lines wrap in the box: "exact" (default) keeps every space and breaks anywhere, so a
   * command reads back exactly; "words" breaks prose at spaces (the Full confirmation, review R2-5).
   */
  readonly bodyWrap?: "exact" | "words";
  /** Options are numbered 1..N; a digit chooses and confirms at once. */
  readonly options: readonly ChoiceOption<T>[];
  readonly initialIndex: number;
  /** Returned on Esc. */
  readonly cancelValue: T;
  /** Returned on Ctrl+C when it must not mean the same as Esc (the first-run cards: Ctrl+C quits). Default: `cancelValue`. */
  readonly interruptValue?: T;
  /** "danger" draws the box in the error colour (red prompts, invisible characters). */
  readonly tone: "normal" | "danger";
  /** Pending type-ahead is discarded and keys are ignored for this long (permission prompts: 250). */
  readonly keyGuardMs?: number;
  /** Extra single keys, e.g. { d: "show-diff", r: "refresh" }. */
  readonly extraKeys?: Readonly<Record<string, T>>;
  /** The help line at the bottom, e.g. "1-3 o ↑↓ Enter · Esc = No". */
  readonly hint?: SafeText;
  /**
   * A picker that should stay short (it sits under text the user is reading): the box takes at most this
   * many rows and the options scroll in a window. Ignored by guarded prompts and by the line screen.
   */
  readonly maxRows?: number;
}
