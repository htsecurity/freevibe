/**
 * Fake terminals for the rich engine's tests (spec §12.3), owned by S13.
 *
 * - FakeTtyInput: a PassThrough with `isTTY` and a `setRawMode` stub that records every call.
 *   `send()` emits a `data` chunk synchronously, exactly as one `read()` from a real TTY would.
 * - FakeTtyOutput: a writable with `isTTY`, `columns` and `rows` that records every write and can
 *   forward it to a headless terminal; `resize()` changes the size and emits `resize`.
 * - HeadlessScreen: an `@xterm/headless` terminal (Unicode 6 widths only: emoji are 1 cell there,
 *   so frame tests use ASCII, accents, CJK and combining marks) with promise-based writes and
 *   readers for the viewport, the scrollback and the cursor.
 */
import { PassThrough, Writable } from "node:stream";
import xterm from "@xterm/headless";

const { Terminal } = xterm;
type HeadlessTerminal = InstanceType<typeof Terminal>;

export class FakeTtyInput extends PassThrough {
  readonly isTTY = true;
  isRaw = false;
  /** Every setRawMode argument, in order. */
  readonly rawCalls: boolean[] = [];

  setRawMode(mode: boolean): this {
    this.isRaw = mode;
    this.rawCalls.push(mode);
    return this;
  }

  /** One chunk as the TTY would deliver it (bytes or text). */
  send(data: string | Uint8Array): void {
    this.emit("data", typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data));
  }
}

export interface FakeTtyOutputOptions {
  readonly columns?: number;
  readonly rows?: number;
  readonly isTTY?: boolean;
}

export class FakeTtyOutput extends Writable {
  readonly isTTY: boolean;
  columns: number;
  rows: number;
  /** Every string written, in order. */
  readonly chunks: string[] = [];
  private readonly sinks: ((chunk: string) => void)[] = [];

  constructor(options: FakeTtyOutputOptions = {}) {
    super({ decodeStrings: false });
    this.isTTY = options.isTTY ?? true;
    this.columns = options.columns ?? 80;
    this.rows = options.rows ?? 24;
  }

  override _write(chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    callback();
    void chunk;
  }

  /** Synchronous capture (the stream machinery may defer `_write`, so writes are recorded here). */
  override write(chunk: unknown, ...rest: unknown[]): boolean {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
    this.chunks.push(text);
    for (const sink of this.sinks) sink(text);
    const callback = rest.find((value): value is () => void => typeof value === "function");
    callback?.();
    return true;
  }

  /** Everything written so far, joined. */
  text(): string {
    return this.chunks.join("");
  }

  /** Forgets what was recorded (sinks stay attached). */
  clear(): void {
    this.chunks.length = 0;
  }

  /** Also sends every later write to `sink` (e.g. a HeadlessScreen). */
  pipeTo(sink: (chunk: string) => void): void {
    this.sinks.push(sink);
  }

  /** Changes the size and emits `resize`, as a real TTY does on SIGWINCH. */
  resize(columns: number, rows: number = this.rows): void {
    this.columns = columns;
    this.rows = rows;
    this.emit("resize");
  }
}

export interface FakeTty {
  readonly input: FakeTtyInput;
  readonly output: FakeTtyOutput;
}

export function createFakeTty(options: FakeTtyOutputOptions = {}): FakeTty {
  return { input: new FakeTtyInput(), output: new FakeTtyOutput(options) };
}

export interface HeadlessScreen {
  readonly term: HeadlessTerminal;
  /** Queues text; `flush()` waits until everything queued has been parsed. */
  write(text: string): void;
  flush(): Promise<void>;
  /** The visible rows, right-trimmed. */
  viewport(): string[];
  /** Every row from the top of the scrollback to the bottom of the viewport, right-trimmed. */
  allLines(): string[];
  cursor(): { readonly x: number; readonly y: number };
  /** Resizes the emulator (it reflows, as real terminals do). */
  resize(columns: number, rows: number): void;
  dispose(): void;
}

export function createHeadlessScreen(columns: number, rows: number, scrollback = 1_000): HeadlessScreen {
  const term = new Terminal({ cols: columns, rows, scrollback, allowProposedApi: true });
  let pending: Promise<void> = Promise.resolve();
  const lineAt = (index: number): string => term.buffer.active.getLine(index)?.translateToString(true) ?? "";
  return {
    term,
    write(text) {
      pending = pending.then(() => new Promise<void>((resolve) => term.write(text, resolve)));
    },
    flush: () => pending,
    viewport() {
      const base = term.buffer.active.viewportY;
      return Array.from({ length: term.rows }, (_, row) => lineAt(base + row));
    },
    allLines() {
      return Array.from({ length: term.buffer.active.length }, (_, row) => lineAt(row));
    },
    cursor: () => ({ x: term.buffer.active.cursorX, y: term.buffer.active.cursorY }),
    resize: (cols, newRows) => term.resize(cols, newRows),
    dispose: () => term.dispose(),
  };
}

/** A fake TTY whose output is mirrored into a headless terminal of the same size. */
export function createMirroredTty(columns: number, rows: number): FakeTty & { readonly screen: HeadlessScreen } {
  const tty = createFakeTty({ columns, rows });
  const screen = createHeadlessScreen(columns, rows);
  tty.output.pipeTo((chunk) => screen.write(chunk));
  return { ...tty, screen };
}

/** Removes SGR colour/style sequences, for comparing written text without styling. */
export function stripSgr(text: string): string {
  // eslint-disable-next-line no-control-regex -- SGR sequences are what this removes
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

/** True when the text holds any ESC, C1 CSI or other C0/C1 control except `\n`. */
export function hasControl(text: string): boolean {
  // eslint-disable-next-line no-control-regex -- control characters are what this detects
  return /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text);
}
