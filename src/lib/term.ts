import { spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { tr } from "./lang.js";
import { PALETTE } from "../tui/theme.js";

/* Terminal output helpers. No dependencies; honours NO_COLOR and FORCE_COLOR. */

const useColor = (): boolean => {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(stdout.isTTY);
};

const paint = (open: number, close: number) => (text: string): string =>
  useColor() ? `\u001b[${open}m${text}\u001b[${close}m` : text;

/** The brand accent, the same one the rich interface uses (theme.ts PALETTE). */
const accent = (text: string): string => (useColor() ? `\u001b[${PALETTE.accent}m${text}\u001b[39m` : text);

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
    stdout.write(`\n${c.bold(c.accent("▍"))} ${c.bold(text)}\n\n`);
  },
  ok: (text: string): void => {
    stdout.write(`  ${c.green("✓")} ${text}\n`);
  },
  warn: (text: string): void => {
    stdout.write(`  ${c.yellow("!")} ${text}\n`);
  },
  fail: (text: string): void => {
    stdout.write(`  ${c.red("✗")} ${text}\n`);
  },
  info: (text: string): void => {
    stdout.write(`  ${c.cyan("›")} ${text}\n`);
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

export async function ask(question: string, fallback = ""): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(`  ${c.cyan("?")} ${question} `);
    return answer.trim() || fallback;
  } finally {
    rl.close();
  }
}

export async function confirm(question: string, defaultYes = true): Promise<boolean> {
  const suffix = defaultYes ? tr({ en: "[Y/n]", es: "[S/n]" }) : tr({ en: "[y/N]", es: "[s/N]" });
  const answer = (await ask(`${question} ${c.gray(suffix)}`)).toLowerCase();
  if (answer.length === 0) return defaultYes;
  return ["y", "yes", "s", "si", "sí"].includes(answer);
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
          stdout.write("•");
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
