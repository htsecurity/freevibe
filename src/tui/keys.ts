/**
 * The raw-mode key decoder (spec §7.8, §12.3). It turns stdin chunks into key, text and paste
 * events, and parses CSI, SS3, kitty CSI-u, bracketed paste and UTF-8 split across chunks.
 *
 * - Esc is a chunk that ends in a bare `\x1b`: no timer. `\x1b` then `\x03` in one chunk is Esc
 *   followed by Ctrl+C; `\x1b\r` is Alt+Enter; `\x1b` + a printable character is Alt+that key.
 * - A sequence cut after `\x1b[` (or `\x1bO`, `\x1b\x1b[`) waits for the next chunk.
 * - Bracketed paste content is returned whole, as a paste, never as keys (CRLF and CR become LF).
 *   A paste is handed over in pieces of at most MAX_PASTE units, so an unterminated paste cannot
 *   grow the buffer without bound; until its end marker every byte stays paste content.
 * - `CSI [ A`–`CSI [ E` (the Linux console's and libuv-on-Windows' F1–F5) are F1–F5, not text.
 * - Unknown sequences, C1 controls and unbound control bytes are dropped: they never become text.
 */

export interface KeyPress {
  readonly type: "key";
  /** "enter", "tab", "escape", "backspace", "delete", "insert", "up", "down", "left", "right",
   *  "home", "end", "pageup", "pagedown", "space", "f1"–"f12", or a single lowercase character. */
  readonly name: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export type KeyEvent =
  | KeyPress
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "paste"; readonly text: string };

export interface KeyDecoder {
  push(chunk: string | Uint8Array): KeyEvent[];
  /** Forgets partial sequences, a pending paste and split UTF-8 bytes. */
  reset(): void;
}

const ESC = "\u001b";
const PASTE_BEGIN = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;
/** An unterminated CSI longer than this is dropped instead of buffered. */
const MAX_SEQUENCE = 64;
/** Paste content is emitted in pieces of at most this many UTF-16 units (10 MB of ASCII). */
export const MAX_PASTE = 10 * 1024 * 1024;

interface Mods {
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

const NONE: Mods = { ctrl: false, alt: false, shift: false };
const press = (name: string, mods: Mods = NONE): KeyPress => ({ type: "key", name, ...mods });

/** xterm modifier parameter: 1 + (shift 1 | alt 2 | ctrl 4 | meta 8). */
function modifiers(param: string | undefined): Mods {
  const value = Number.parseInt(param ?? "1", 10);
  const bits = Number.isFinite(value) && value > 1 ? value - 1 : 0;
  return { shift: (bits & 1) !== 0, alt: (bits & 2) !== 0 || (bits & 8) !== 0, ctrl: (bits & 4) !== 0 };
}

const LETTER_KEYS: Readonly<Record<string, string>> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", P: "f1", Q: "f2", R: "f3", S: "f4" };
const TILDE_KEYS: Readonly<Record<string, string>> = {
  "1": "home", "2": "insert", "3": "delete", "4": "end", "5": "pageup", "6": "pagedown", "7": "home", "8": "end",
  "11": "f1", "12": "f2", "13": "f3", "14": "f4", "15": "f5", "17": "f6", "18": "f7", "19": "f8", "20": "f9", "21": "f10", "23": "f11", "24": "f12",
};
const CODE_KEYS: Readonly<Record<number, string>> = { 9: "tab", 13: "enter", 27: "escape", 32: "space", 127: "backspace" };

/** A kitty CSI-u key: `CSI code[:alt...] ; mods[:event] u`. */
function csiU(params: string): KeyEvent | undefined {
  const [codePart, modPart] = params.split(";");
  const code = Number.parseInt(codePart?.split(":")[0] ?? "", 10);
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return undefined;
  const mods = modifiers(modPart?.split(":")[0]);
  const named = CODE_KEYS[code];
  if (named) return press(named, mods);
  const char = String.fromCodePoint(code);
  if (!isPrintable(char)) return undefined;
  if (!mods.ctrl && !mods.alt) return { type: "text", text: mods.shift ? char.toUpperCase() : char };
  return press(char.toLowerCase(), mods);
}

/** Maps a complete CSI (params, final byte) to an event; undefined for sequences we ignore. */
function csiEvent(params: string, final: string): KeyEvent | undefined {
  if (params.startsWith("<") || params.startsWith("?") || params.startsWith(">")) return undefined;
  if (final === "u") return csiU(params);
  if (final === "Z") return press("tab", { ...NONE, shift: true });
  const parts = params.split(";");
  if (final === "~") {
    const name = TILDE_KEYS[parts[0] ?? ""];
    return name ? press(name, modifiers(parts[1])) : undefined;
  }
  const name = LETTER_KEYS[final];
  return name ? press(name, modifiers(parts[1])) : undefined;
}

const isPrintable = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0;
  return code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f);
};

/** A single control byte (no ESC) as a key, or undefined when it has no binding. */
function controlKey(code: number, alt: boolean): KeyPress | undefined {
  const mods: Mods = { ...NONE, alt };
  if (code === 0x0d) return press("enter", mods);
  if (code === 0x09) return press("tab", mods);
  if (code === 0x7f || code === 0x08) return press("backspace", mods);
  if (code === 0x00) return press("space", { ...mods, ctrl: true });
  if (code >= 0x01 && code <= 0x1a) return press(String.fromCharCode(code + 0x60), { ...mods, ctrl: true });
  return undefined;
}

type Parsed = { readonly events: readonly KeyEvent[]; readonly next: number } | "incomplete";

const CONSOLE_F_KEYS: Readonly<Record<string, string>> = { A: "f1", B: "f2", C: "f3", D: "f4", E: "f5" };

/** Parses `ESC [ [ letter` at `index` (Linux console and Windows F1–F5); other letters are dropped, a non-letter is left for the main loop. */
function parseConsoleKey(buffer: string, index: number): Parsed {
  const final = buffer[index + 3];
  if (final === undefined) return "incomplete";
  if (!/^[A-Za-z]$/.test(final)) return { events: [], next: index + 3 };
  const name = CONSOLE_F_KEYS[final];
  return { events: name ? [press(name)] : [], next: index + 4 };
}

/** Parses `ESC [ ...` at `index`; `alt` when it came as `ESC ESC [`. */
function parseCsi(buffer: string, index: number, alt: boolean): Parsed {
  if (!alt && buffer[index + 2] === "[") return parseConsoleKey(buffer, index);
  let end = index + 2;
  while (end < buffer.length) {
    const code = buffer.charCodeAt(end);
    if (code >= 0x40 && code <= 0x7e) break;
    if (code < 0x20 || code > 0x3f) return { events: [press("[", { ...NONE, alt: true })], next: index + 2 };
    end += 1;
  }
  if (end >= buffer.length) return end - index > MAX_SEQUENCE ? { events: [], next: buffer.length } : "incomplete";
  const params = buffer.slice(index + 2, end);
  const event = csiEvent(params, buffer[end] ?? "");
  const withAlt = event && alt && event.type === "key" ? { ...event, alt: true } : event;
  return { events: withAlt ? [withAlt] : [], next: end + 1 };
}

/** Parses an escape at `index`, where `buffer[index]` is ESC. */
function parseEscape(buffer: string, index: number): Parsed {
  const next = buffer[index + 1];
  if (next === undefined) return { events: [press("escape")], next: index + 1 };
  if (next === "[") return parseCsi(buffer, index, false);
  if (next === "O") {
    const final = buffer[index + 2];
    if (final === undefined) return "incomplete";
    const name = LETTER_KEYS[final];
    return { events: name ? [press(name)] : [], next: index + 3 };
  }
  if (next === ESC) {
    if (buffer[index + 2] === "[") return parseCsi(buffer, index + 1, true);
    return { events: [press("escape")], next: index + 1 };
  }
  const code = next.charCodeAt(0);
  if (code === 0x0d || code === 0x7f || code === 0x08) return { events: [controlKey(code, true) ?? press("escape")], next: index + 2 };
  if (code < 0x20) return { events: [press("escape")], next: index + 1 };
  const char = String.fromCodePoint(buffer.codePointAt(index + 1) ?? code);
  if (!isPrintable(char)) return { events: [press("escape")], next: index + 1 };
  return { events: [press(char.toLowerCase(), { ...NONE, alt: true, shift: char !== char.toLowerCase() })], next: index + 1 + char.length };
}

function isPasteStart(buffer: string, index: number): boolean {
  return buffer.startsWith(PASTE_BEGIN, index);
}

const normalizeNewlines = (text: string): string => text.replace(/\r\n?/g, "\n");
const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const asPaste = (text: string): KeyEvent => ({ type: "paste", text: normalizeNewlines(text) });

/** Where to cut a piece of at most MAX_PASTE units: never inside a surrogate pair or a CRLF. */
function pieceEnd(text: string): number {
  if (text.length <= MAX_PASTE) return text.length;
  const at = isHighSurrogate(text.charCodeAt(MAX_PASTE - 1)) ? MAX_PASTE - 1 : MAX_PASTE;
  return text[at - 1] === "\r" && text[at] === "\n" ? at - 1 : at;
}

/**
 * Paste content between the markers. Chunks are kept in a list and only the last few units (a
 * possible start of the end marker) are searched again with the next chunk, so a paste of any
 * size arriving in any number of chunks is scanned and copied a bounded number of times.
 */
class PasteBuffer {
  private readonly parts: string[] = [];
  private length = 0;
  private tail = "";
  /** Whether a piece was already handed over (an empty paste is reported only when none was). */
  private handedOver = false;

  /** Adds a chunk; returns full pieces to hand over and, once the end marker is seen, what follows it. */
  add(text: string): { readonly events: KeyEvent[]; readonly rest?: string } {
    const window = this.tail + text;
    const end = window.indexOf(PASTE_END);
    if (end !== -1) {
      this.parts.push(window.slice(0, end));
      return { events: this.take(true), rest: window.slice(end + PASTE_END.length) };
    }
    const keep = Math.min(PASTE_END.length - 1, window.length);
    const body = window.slice(0, window.length - keep);
    this.parts.push(body);
    this.length += body.length;
    this.tail = window.slice(window.length - keep);
    return { events: this.length >= MAX_PASTE ? this.take(false) : [] };
  }

  /** Every full MAX_PASTE piece, and the remainder too when `all`; the remainder otherwise stays. */
  private take(all: boolean): KeyEvent[] {
    let content = this.parts.join("");
    this.parts.length = 0;
    const events: KeyEvent[] = [];
    while (content.length > MAX_PASTE || (all && content !== "") || (!all && content.length === MAX_PASTE)) {
      const cut = pieceEnd(content);
      events.push(asPaste(content.slice(0, cut)));
      content = content.slice(cut);
    }
    if (all && events.length === 0 && !this.handedOver) events.push(asPaste(""));
    this.handedOver ||= events.length > 0;
    this.parts.push(content);
    this.length = content.length;
    return events;
  }
}

class Decoder implements KeyDecoder {
  private utf8 = new TextDecoder("utf-8");
  private pending = "";
  private paste: PasteBuffer | undefined;

  push(chunk: string | Uint8Array): KeyEvent[] {
    const text = typeof chunk === "string" ? chunk : this.utf8.decode(chunk, { stream: true });
    const buffer = this.pending + text;
    this.pending = "";
    return this.parse(buffer);
  }

  reset(): void {
    this.utf8 = new TextDecoder("utf-8");
    this.pending = "";
    this.paste = undefined;
  }

  private parse(buffer: string): KeyEvent[] {
    const events: KeyEvent[] = [];
    let index = 0;
    let run = "";
    const flushRun = (): void => {
      if (run !== "") events.push({ type: "text", text: run });
      run = "";
    };
    while (index < buffer.length) {
      if (this.paste !== undefined) {
        flushRun();
        const done = this.paste.add(buffer.slice(index));
        events.push(...done.events);
        if (done.rest === undefined) return events;
        // The rest is a suffix of this buffer: the end marker is longer than the kept tail.
        this.paste = undefined;
        index = buffer.length - done.rest.length;
        continue;
      }
      const char = String.fromCodePoint(buffer.codePointAt(index) ?? 0);
      if (char !== ESC && isPrintable(char)) {
        run += char;
        index += char.length;
        continue;
      }
      flushRun();
      if (char !== ESC) {
        const key = controlKey(char.charCodeAt(0), false);
        if (key) events.push(key);
        index += char.length;
        continue;
      }
      if (isPasteStart(buffer, index)) {
        this.paste = new PasteBuffer();
        index += PASTE_BEGIN.length;
        continue;
      }
      const parsed = parseEscape(buffer, index);
      if (parsed === "incomplete") {
        this.pending = buffer.slice(index);
        return events;
      }
      events.push(...parsed.events);
      index = parsed.next;
    }
    flushRun();
    return events;
  }
}

export function createKeyDecoder(): KeyDecoder {
  return new Decoder();
}
