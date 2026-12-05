import type { SafeText } from "../lib/safe-text.js";
import { createKeyDecoder, type KeyEvent } from "./keys.js";
import { control, themeOptions, type ThemeOptions } from "./theme.js";

/**
 * The raw terminal under the rich screen (spec §7.1): raw mode, bracketed paste, a hidden
 * hardware cursor (the editor draws its own), key events, debounced resize, and the only write
 * path. `write` takes SafeText only; the control sequences it needs are SafeText minted in
 * theme.ts from constants and numbers. A raw string is a compile error and a cast is caught by the
 * SafeText scan, so untrusted text can only reach the terminal through the S1 sanitizers.
 */

export { control };

/** What `write` takes: SafeText, our own control sequences included. */
export type OutputPart = SafeText;

export interface TerminalInput {
  readonly isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

export interface TerminalOutput {
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
  write(chunk: string): unknown;
  on(event: "resize", listener: () => void): unknown;
  off(event: "resize", listener: () => void): unknown;
}

export interface TerminalOptions {
  readonly input: TerminalInput;
  readonly output: TerminalOutput;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: NodeJS.Platform;
}

export interface Terminal {
  /** Width in cells (80 when unknown). */
  columns(): number;
  /** Height in rows (24 when unknown). */
  rows(): number;
  /** Raw mode on, bracketed paste on, cursor hidden, input and resize listeners on. Idempotent. */
  start(): void;
  /** Always restores: synchronized output off, paste off, cursor shown, raw mode off. Idempotent. */
  stop(): void;
  write(parts: readonly OutputPart[]): void;
  onKey(handler: (event: KeyEvent) => void): () => void;
  /**
   * The events of one input chunk together, before the per-event handlers run. A prompt that
   * must ignore whatever follows a paste in the same chunk (select-list `selectEvents`) uses this.
   */
  onKeys(handler: (events: readonly KeyEvent[]) => void): () => void;
  /** Called 100 ms after the last resize event, with the new width. */
  onResize(handler: (columns: number) => void): () => void;
  /** Colour and glyph choice for this terminal in the given mode. */
  themeOptions(mode: "rich" | "line"): ThemeOptions;
}

export const RESIZE_DEBOUNCE_MS = 100;
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

const positive = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;

/** Runs every step even if one throws, then rethrows the first error. */
function runAll(steps: readonly (() => void)[]): void {
  let first: unknown;
  for (const step of steps) {
    try {
      step();
    } catch (error: unknown) {
      first ??= error;
    }
  }
  if (first !== undefined) throw first;
}

/** A list of handlers; `add` returns the unsubscribe function. */
function handlerList<H>(): { add(handler: H): () => void; all(): readonly H[] } {
  let list: readonly H[] = [];
  return {
    add(handler) {
      list = [...list, handler];
      return () => {
        list = list.filter((h) => h !== handler);
      };
    },
    all: () => list,
  };
}

/** Runs `fire` once, `ms` after the last `trigger`. */
function debounce(fire: () => void, ms: number): { trigger(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    trigger() {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        fire();
      }, ms);
    },
    cancel,
  };
}

export function createTerminal(options: TerminalOptions): Terminal {
  const { input, output } = options;
  const decoder = createKeyDecoder();
  const keyHandlers = handlerList<(event: KeyEvent) => void>();
  const batchHandlers = handlerList<(events: readonly KeyEvent[]) => void>();
  const resizeHandlers = handlerList<(columns: number) => void>();
  let started = false;

  const columns = (): number => positive(output.columns, DEFAULT_COLUMNS);
  const write = (parts: readonly OutputPart[]): void => {
    const text = parts.join("");
    if (text !== "") output.write(text);
  };
  const onData = (chunk: Buffer | string): void => {
    const events = decoder.push(chunk);
    if (events.length === 0) return;
    for (const handler of batchHandlers.all()) handler(events);
    for (const event of events) for (const handler of keyHandlers.all()) handler(event);
  };
  const resize = debounce(() => {
    const width = columns();
    for (const handler of resizeHandlers.all()) handler(width);
  }, RESIZE_DEBOUNCE_MS);
  const onResizeEvent = (): void => resize.trigger();
  const onExit = (): void => stop();

  function start(): void {
    if (started) return;
    started = true;
    input.setRawMode?.(true);
    input.on("data", onData);
    input.resume();
    output.on("resize", onResizeEvent);
    process.on("exit", onExit);
    write([control.pasteOn, control.cursorHide]);
  }

  function stop(): void {
    if (!started) return;
    started = false;
    resize.cancel();
    decoder.reset();
    runAll([
      () => process.off("exit", onExit),
      () => output.off("resize", onResizeEvent),
      () => input.off("data", onData),
      () => write([control.syncEnd, control.pasteOff, control.cursorShow]),
      () => input.setRawMode?.(false),
      () => input.pause(),
    ]);
  }

  return {
    columns,
    rows: () => positive(output.rows, DEFAULT_ROWS),
    start,
    stop,
    write,
    onKey: keyHandlers.add,
    onKeys: batchHandlers.add,
    onResize: resizeHandlers.add,
    themeOptions: (mode) =>
      themeOptions({ env: options.env, platform: options.platform, isTTY: output.isTTY === true, mode }),
  };
}
