/* Managed blocks for files we cannot parse safely (bash rc files, TOML). */
import type { Localized } from "../../catalog/schema.js";

export const BLOCK_START = "# >>> freevibe >>>";
export const BLOCK_END = "# <<< freevibe <<<";
const BLOCK_NOTE = "# Managed by `freevibe configure`. Edits inside this block are replaced on the next run.";

interface Split {
  before: string;
  block: string | undefined;
  after: string;
  /** A start marker lost its end marker (deleted by hand): where our block stops is unknown. */
  corrupted: boolean;
}

/** True when some start marker has no end marker before the next start marker or the end of the file. */
export function hasBrokenBlock(text: string): boolean {
  for (let start = text.indexOf(BLOCK_START); start >= 0; start = text.indexOf(BLOCK_START, start + BLOCK_START.length)) {
    const end = text.indexOf(BLOCK_END, start);
    const nextStart = text.indexOf(BLOCK_START, start + BLOCK_START.length);
    if (end < 0 || (nextStart >= 0 && nextStart < end)) return true;
  }
  return false;
}

/** Splits a file around the first managed block. A corrupted file has no block: nothing in it is ours to replace. */
export function splitBlock(text: string): Split {
  if (hasBrokenBlock(text)) return { before: text, block: undefined, after: "", corrupted: true };
  const start = text.indexOf(BLOCK_START);
  if (start < 0) return { before: text, block: undefined, after: "", corrupted: false };
  let end = text.indexOf(BLOCK_END, start) + BLOCK_END.length;
  if (text[end] === "\n") end += 1;
  return { before: text.slice(0, start), block: text.slice(start, end), after: text.slice(end), corrupted: false };
}

/** The file text outside our block (what the user wrote). */
export function outsideBlock(text: string): string {
  const parts = splitBlock(text);
  return parts.before + parts.after;
}

export function renderBlock(lines: readonly string[]): string {
  return [BLOCK_START, BLOCK_NOTE, ...lines, BLOCK_END].join("\n") + "\n";
}

/**
 * Puts the block where it already is, or appends it at the end (separated by a blank line).
 * Running it again with the same lines returns the same text.
 */
export function upsertBlock(text: string | undefined, lines: readonly string[]): string {
  const block = renderBlock(lines);
  if (text === undefined || text.length === 0) return block;
  const parts = splitBlock(text);
  // Appending a second block would make the next run treat the user's lines in between as ours.
  if (parts.corrupted) throw new Error("the freevibe block has no end marker; check hasBrokenBlock before upserting");
  if (parts.block !== undefined) return parts.before + block + parts.after;
  const base = text.endsWith("\n") ? text : `${text}\n`;
  const separator = base.endsWith("\n\n") ? "" : "\n";
  return base + separator + block;
}

/** Print-only reason for a file whose managed block lost its end marker. */
export function brokenBlockProblem(path: string): Localized {
  return {
    en: `${path} has a freevibe block whose end line ("${BLOCK_END}") was removed, so freevibe cannot tell where its block stops and writes nothing. Restore that line (or delete the whole block), then run this again, or add the lines shown here by hand.`,
    es: `${path} tiene un bloque de freevibe al que le falta la línea final ("${BLOCK_END}"), así que freevibe no sabe dónde acaba y no escribe nada. Vuelve a poner esa línea (o borra el bloque entero) y ejecútalo otra vez, o añade a mano las líneas que se muestran aquí.`,
  };
}

/** Single-quotes a value for bash: nothing inside is expanded ($, `, ", spaces are all literal). */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Arguments that need no quoting in bash, zsh, fish or PowerShell (no leading `=`, `-` or `~`; no `@` or `,`). */
const PLAIN_ARGUMENT = /^[A-Za-z0-9_./][A-Za-z0-9_./:=+-]*$/;

/** A command-line argument: left bare when it is safe as is, single-quoted otherwise (spaces, $, quotes...). */
export function shellArg(value: string): string {
  return PLAIN_ARGUMENT.test(value) ? value : shellQuote(value);
}

/** Quotes a TOML basic string. */
export function tomlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}
