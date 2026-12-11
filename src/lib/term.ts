import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { tr } from "./lang.js";
import { ASCII_GLYPHS, UNICODE_GLYPHS, useAsciiGlyphs, type GlyphName } from "../tui/glyphs.js";
import { PALETTES, resolvePalette, sgrClose, themeChoice } from "../tui/theme.js";

/* Terminal output helpers. No dependencies; honours NO_COLOR, FORCE_COLOR and FREEVIBE_THEME. */

const useColor = (): boolean => {
  if (themeChoice(process.env) === "none") return false;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(stdout.isTTY);
};

/** The mark to print: ASCII where the terminal cannot show UTF-8 (same rule as the interactive interface). */
const glyph = (name: GlyphName): string => (useAsciiGlyphs(process.env, process.platform, "rich") ? ASCII_GLYPHS : UNICODE_GLYPHS)[name];

const paint = (open: number, close: number) => (text: string): string =>
  useColor() ? `\u001b[${open}m${text}\u001b[${close}m` : text;

/**
 * The brand accent, the same one the rich interface uses (theme.ts PALETTES): the palette comes from
 * FREEVIBE_THEME or the background the terminal reports, so it stays readable on a light terminal.
 */
const accent = (text: string): string => {
  if (!useColor()) return text;
  const open = PALETTES[resolvePalette(process.env)].accent;
  return `\u001b[${open}m${text}\u001b[${sgrClose(open)}m`;
};

export const c = {
  bold: paint(1, 22),
  dim: paint(2, 22),
  italic: paint(3, 23),
  red: paint(31, 39),
  green: paint(32, 39),
  yellow: paint(33, 39),
  blue: paint(34, 39),
  magenta: paint(35, 39),
  cyan: paint(36, 39),
  gray: paint(90, 39),
  accent,
  /** Older name of `accent`, kept for the classic commands that still call it. */
  lime: accent,
};

export const out = {
  line: (text = ""): void => {
    stdout.write(`${text}\n`);
  },
  title: (text: string): void => {
    stdout.write(`\n${c.bold(c.accent(glyph("mark")))} ${c.bold(text)}\n\n`);
  },
  ok: (text: string): void => {
    stdout.write(`  ${c.green(glyph("ok"))} ${text}\n`);
  },
  warn: (text: string): void => {
    stdout.write(`  ${c.yellow("!")} ${text}\n`);
  },
  fail: (text: string): void => {
    stdout.write(`  ${c.red(glyph("fail"))} ${text}\n`);
  },
  info: (text: string): void => {
    stdout.write(`  ${c.cyan(glyph("prompt"))} ${text}\n`);
  },
  hint: (text: string): void => {
    stdout.write(`    ${c.gray(text)}\n`);
  },
  error: (text: string): void => {
    process.stderr.write(`${c.red("error")} ${text}\n`);
  },
};

// eslint-disable-next-line no-control-regex -- strips ANSI color codes
const ANSI = /\u001b\[[0-9;]*m/g;
export function visibleLength(text: string): number {
  return [...text.replace(ANSI, "")].length;
}

/** Left-aligned columns; cells may contain colors. */
export function table(rows: readonly (readonly string[])[], indent = 2): string {
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, visibleLength(cell));
    });
  }
  return rows
    .map((row) =>
      " ".repeat(indent) +
      row
        .map((cell, index) => (index === row.length - 1 ? cell : cell + " ".repeat((widths[index] ?? 0) - visibleLength(cell))))
        .join("  "),
    )
    .join("\n");
}

/** Something that can report a write error, such as process.stdout. */
export interface ErrorEmitter {
  on(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * When the reader closes the pipe early (`freevibe tools --json | head -1`), writing fails with EPIPE.
 * That is not an error for a CLI: the broken stream is dropped (Node discards later writes to it) and the
 * command runs to the end, so its work is done and its exit code stays its own. Any other write error still surfaces.
 */
export function ignoreBrokenPipe(stream: ErrorEmitter): void {
  stream.on("error", (error: Error) => {
    if ((error as NodeJS.ErrnoException).code === "EPIPE") return;
    throw error;
  });
}

export function isInteractive(): boolean {
  return Boolean(stdin.isTTY && stdout.isTTY) && process.env.CI === undefined;
}

/**
 * Set while a classic command runs inside the app (app/suspend.ts). There every card closes with Esc, so
 * a prompt does too, and the first prompt says how to leave. Outside the app (plain `freevibe setup`)
 * prompts behave as any shell prompt.
 */
let appPrompts: { hinted: boolean } | undefined;

export function promptsInsideApp(inside: boolean): void {
  appPrompts = inside ? { hinted: false } : undefined;
}

export function insideApp(): boolean {
  return appPrompts !== undefined;
}

function cancelHintOnce(): void {
  if (!appPrompts || appPrompts.hinted) return;
  appPrompts = { hinted: true };
  out.hint(tr({ en: "Esc or Ctrl+C to cancel", es: "Esc o Ctrl+C para cancelar" }));
}

interface Keypress {
  readonly name?: string;
}

/** Words of `text` packed into rows of at most `width` cells; a word longer than a row keeps a row to itself. */
export function wrapWords(text: string, width: number): string[] {
  const limit = Math.max(1, Math.floor(width));
  return text.split("\n").flatMap((line) => {
    const rows: string[] = [];
    let row = "";
    for (const word of line.split(" ")) {
      const next = row === "" ? word : `${row} ${word}`;
      if (row !== "" && visibleLength(next) > limit) {
        rows.push(row);
        row = word;
      } else row = next;
    }
    return [...rows, row];
  });
}

/** The width classic commands wrap to: the terminal's, less one cell, or 79 when it is unknown. */
export function wrapWidth(): number {
  return Math.max(20, (stdout.columns ?? 80) - 1);
}

export async function ask(question: string, fallback = ""): Promise<string> {
  cancelHintOnce();
  const rl = createInterface({ input: stdin, output: stdout });
  const escape = new AbortController();
  // readline reports a lone Esc as the key "escape" (an arrow key's sequence is a different key).
  const onKeypress = (_text: string | undefined, key: Keypress | undefined): void => {
    if (key?.name === "escape") escape.abort();
  };
  const escCancels = insideApp() && stdin.isTTY === true;
  if (escCancels) stdin.on("keypress", onKeypress);
  try {
    const answer = await rl.question(`  ${c.cyan("?")} ${question} `, { signal: escape.signal });
    return answer.trim() || fallback;
  } catch (error) {
    // Esc or Ctrl+C leaves the cursor on the prompt's row: end that row so what prints next starts clean.
    if (insideApp() && stdout.isTTY && error instanceof Error && error.name === "AbortError") stdout.write("\n");
    throw error;
  } finally {
    if (escCancels) stdin.off("keypress", onKeypress);
    rl.close();
  }
}

const YES_WORDS: readonly string[] = ["y", "yes", "s", "si", "sí"];

const confirmSuffix = (defaultYes: boolean): string => (defaultYes ? tr({ en: "[Y/n]", es: "[S/n]" }) : tr({ en: "[y/N]", es: "[s/N]" }));

export async function confirm(question: string, defaultYes = true): Promise<boolean> {
  const answer = (await ask(`${question} ${c.gray(confirmSuffix(defaultYes))}`)).toLowerCase();
  if (answer.length === 0) return defaultYes;
  return YES_WORDS.includes(answer);
}

/** How a yes/no question ended: an answer, or Ctrl+C. The end of input (Ctrl+D, a pipe that ends) is a no. */
export type ConfirmOutcome = "yes" | "no" | "interrupted";

export interface PromptStreams {
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
  /** Whether readline treats them as a terminal (keys such as Ctrl+C); default: the output is a TTY. */
  readonly terminal?: boolean;
}

/**
 * confirm() for a caller that must tell Ctrl+C from the end of input (the arena's questions: Ctrl+C stops
 * with 130, Ctrl+D answers no). readline reports Ctrl+C as its own "SIGINT" event while a listener is
 * there, so this owns that event instead of reading the error's words (they differ between Node
 * versions); the question also ends when the input closes, whether or not this Node rejects it then.
 * The prompts of every other command (ask, confirm) are unchanged.
 */
export async function confirmOrInterrupt(question: string, defaultYes = true, streams: PromptStreams = { input: stdin, output: stdout }): Promise<ConfirmOutcome> {
  const rl = createInterface({ input: streams.input, output: streams.output, ...(streams.terminal === undefined ? {} : { terminal: streams.terminal }) });
  let interrupted = false;
  rl.on("SIGINT", () => {
    interrupted = true;
    rl.close();
  });
  const closed = new Promise<undefined>((resolve) => {
    rl.once("close", () => resolve(undefined));
  });
  const asked = rl.question(`  ${c.cyan("?")} ${question} ${c.gray(confirmSuffix(defaultYes))} `).catch((error: unknown) => {
    if (error instanceof Error && error.name === "AbortError") return undefined;
    throw error;
  });
  try {
    const answer = await Promise.race([asked, closed]);
    if (answer === undefined) {
      // Ctrl+C or Ctrl+D leaves the cursor on the prompt's row: end that row so what prints next starts clean.
      streams.output.write("\n");
      return interrupted ? "interrupted" : "no";
    }
    const word = answer.trim().toLowerCase();
    if (word.length === 0) return defaultYes ? "yes" : "no";
    return YES_WORDS.includes(word) ? "yes" : "no";
  } finally {
    rl.close();
  }
}

/** Reads a secret without echoing it. Pasting works; Backspace and Ctrl+C are handled. */
export async function askSecret(question: string): Promise<string> {
  if (!stdin.isTTY) return ask(question);
  return new Promise((resolve, reject) => {
    let value = "";
    const wasRaw = stdin.isRaw;
    // Turn terminal echo off BEFORE showing the prompt, so a key pasted straight away is never shown.
    stdin.setRawMode(true);
    stdout.write(`  ${c.cyan("?")} ${question} `);
    stdin.resume();
    stdin.setEncoding("utf8");
    const finish = (error?: Error): void => {
      stdin.setRawMode(wasRaw);
      stdin.pause();
      stdin.off("data", onData);
      stdout.write("\n");
      if (error) reject(error);
      else resolve(value.trim());
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === "\u0003") return finish(new Error("cancelled"));
        // A lone Esc (the whole chunk: never part of a pasted key) cancels inside the app, like every card.
        if (insideApp() && chunk === "\u001b") return finish(new Error("cancelled"));
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u007f" || char === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stdout.write("\b \b");
          }
          continue;
        }
        if (char >= " ") {
          value += char;
          stdout.write(useAsciiGlyphs(process.env, process.platform, "rich") ? "*" : "•");
        }
      }
    };
    stdin.on("data", onData);
  });
}

/** Lets the user pick one option by number. Returns the index. */
export async function choose(question: string, options: readonly string[], defaultIndex = 0): Promise<number> {
  out.line(`  ${c.cyan("?")} ${question}`);
  options.forEach((option, index) => out.line(`    ${c.bold(String(index + 1))}. ${option}`));
  const answer = await ask(tr({ en: `Number [${defaultIndex + 1}]:`, es: `Número [${defaultIndex + 1}]:` }));
  const picked = Number.parseInt(answer, 10);
  return Number.isInteger(picked) && picked >= 1 && picked <= options.length ? picked - 1 : defaultIndex;
}

/** Opens an http(s) URL in the default browser without going through a shell. */
/** Opens an http(s) URL in the default browser. Resolves true only if the opener really started. */
export function openUrl(url: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return Promise.resolve(false);
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: "ignore", detached: true });
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
      child.once("error", () => resolve(false));
    } catch {
      resolve(false);
    }
  });
}
