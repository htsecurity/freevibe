/**
 * A small Markdown subset parsed into plain block and inline tokens, with no DOM (web spec SC-9, SC-10):
 * paragraphs, fenced code, headings, rules, lists (nested by indent), block quotes and pipe tables.
 * md.ts builds nodes from these with textContent only. Ported from the dashboard script; links gained
 * the SC-10 rule that a link to a loopback origin on the app's port stays text.
 */
import { inlineMatches } from "./md-inline.js";

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
/** Only the opening `#`s and the whitespace after them; the rest is read by `headingText` (linear, S4-R2-03). */
const HEADING_OPEN = /^\s{0,3}(#{1,6})\s+/;
const SPACE = /\s/;
/** Characters `.` does not match: the old pattern's heading text could not hold them. */
const LINE_BREAK = /[\r\u2028\u2029]/;
const RULE = /^\s{0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const QUOTE = /^\s{0,3}>[ \t]?(.*)$/;
/** One cell of a table separator line, anchored with a single whitespace run on each side (linear). */
const TABLE_SEP_CELL = /^\s*:?-+:?\s*$/;
/**
 * S4-R2-01: deeper `>` runs stay one plain paragraph. Each level was a recursive call and, in the page,
 * a nested grid: thousands of levels overflowed the stack, and a few dozen hung WebKit's layout.
 */
export const MAX_QUOTE_DEPTH = 8;
/**
 * S4-R3-02: lists nest at most this deep. Each level is a ul/li pair in the page, and a few hundred levels
 * crashed the Chromium tab; deeper items stay at the deepest level, in order.
 */
export const MAX_LIST_DEPTH = 8;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "0.0.0.0", "[::]"]);

export type Align = "" | "center" | "right";

export interface ListItem {
  readonly indent: number;
  readonly ordered: boolean;
  readonly num: number;
  readonly text: string;
}

export type Block =
  | { readonly type: "code"; readonly lang: string; readonly text: string; readonly closed: boolean }
  | { readonly type: "heading"; readonly level: number; readonly text: string }
  | { readonly type: "hr" }
  | { readonly type: "table"; readonly head: readonly string[]; readonly align: readonly Align[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: "quote"; readonly blocks: readonly Block[] }
  | { readonly type: "list"; readonly items: readonly ListItem[] }
  | { readonly type: "p"; readonly text: string };

export type InlineToken =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly text: string }
  | { readonly type: "strong" | "em"; readonly children: readonly InlineToken[] }
  | { readonly type: "link"; readonly href: string; readonly children: readonly InlineToken[] };

/**
 * A table separator line (`| --- | :-: |`), read as the old single pattern read it but in linear time
 * (S4-R3-03: its adjacent `\s*` runs around an optional `|` backtracked quadratically on a long blank run):
 * one outer `|` may open and close the line, and every cell between pipes is dashes with optional colons.
 */
export function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  const opened = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  const inner = opened.endsWith("|") ? opened.slice(0, -1) : opened;
  return inner.split("|").every((cell) => TABLE_SEP_CELL.test(cell));
}

function isTableStart(line: string, next: string | undefined): boolean {
  return line.includes("|") && next !== undefined && next.includes("|") && next.includes("-") && isTableSeparator(next);
}

function tableCells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function tableAlign(cell: string): Align {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  return right ? "right" : "";
}

/**
 * A heading's text after its opening `#`s, as `(.*?)(?:\s+#+)?\s*$` read it: trailing whitespace goes, then
 * a closing run of `#` that follows whitespace, then the whitespace before that run. A backwards scan
 * instead of that pattern, which went quadratic on a long line (S4-R2-03).
 */
function headingText(rest: string): string {
  const text = rest.trimEnd();
  let start = text.length;
  while (start > 0 && text[start - 1] === "#") start -= 1;
  if (start === text.length || start === 0 || !SPACE.test(text[start - 1] ?? "")) return text;
  return text.slice(0, start).trimEnd();
}

function readHeading(line: string): { readonly level: number; readonly text: string } | undefined {
  const open = HEADING_OPEN.exec(line);
  if (!open) return undefined;
  const text = headingText(line.slice(open[0].length));
  return LINE_BREAK.test(text) ? undefined : { level: (open[1] ?? "#").length, text };
}

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || readHeading(line) !== undefined || RULE.test(line) || LIST_ITEM.test(line) || QUOTE.test(line) || isTableStart(line, next);
}

interface Cursor {
  readonly lines: readonly string[];
  index: number;
}

function readFence(cursor: Cursor, line: string, fence: RegExpExecArray): Block {
  const marker = fence[1] ?? "";
  const code: string[] = [];
  // A fence under a list item is indented: its lines lose up to the opening fence's own indent
  // (CommonMark), so the block reads and copies as written while deeper indentation stays.
  const unindent = new RegExp(`^ {0,${line.length - line.trimStart().length}}`);
  cursor.index += 1;
  let closed = false;
  while (cursor.index < cursor.lines.length) {
    const current = cursor.lines[cursor.index] ?? "";
    const close = FENCE.exec(current);
    if (close && (close[1] ?? "")[0] === marker[0] && (close[1] ?? "").length >= marker.length && !close[2]) {
      closed = true;
      cursor.index += 1;
      break;
    }
    code.push(current.replace(unindent, ""));
    cursor.index += 1;
  }
  return { type: "code", lang: fence[2] ?? "", text: code.join("\n"), closed };
}

function readTable(cursor: Cursor, line: string): Block {
  const head = tableCells(line);
  const align = tableCells(cursor.lines[cursor.index + 1] ?? "").map(tableAlign);
  const rows: string[][] = [];
  cursor.index += 2;
  while (cursor.index < cursor.lines.length && (cursor.lines[cursor.index] ?? "").includes("|") && (cursor.lines[cursor.index] ?? "").trim() !== "") {
    const cells = tableCells(cursor.lines[cursor.index] ?? "");
    rows.push(head.map((_, column) => cells[column] ?? ""));
    cursor.index += 1;
  }
  return { type: "table", head, align: head.map((_, column) => align[column] ?? ""), rows };
}

function readList(cursor: Cursor): Block {
  const { lines } = cursor;
  const items: ListItem[] = [];
  while (cursor.index < lines.length) {
    const current = lines[cursor.index] ?? "";
    const item = LIST_ITEM.exec(current);
    if (item && !RULE.test(current)) {
      const marker = item[2] ?? "";
      const ordered = /\d/.test(marker);
      const indent = (item[1] ?? "").replace(/\t/g, "  ").length;
      const first = items[0];
      // A bullet list followed by a numbered one (or the reverse) at the same depth is two lists.
      if (first && indent <= first.indent && ordered !== first.ordered) break;
      items.push({ indent, ordered, num: ordered ? Number.parseInt(marker, 10) : 0, text: item[3] ?? "" });
      cursor.index += 1;
      continue;
    }
    if (current.trim() === "") {
      // A blank line between items keeps one list (and its numbering); anything else ends it.
      let ahead = cursor.index + 1;
      while (ahead < lines.length && (lines[ahead] ?? "").trim() === "") ahead += 1;
      if (ahead < lines.length && LIST_ITEM.test(lines[ahead] ?? "") && !RULE.test(lines[ahead] ?? "")) {
        cursor.index = ahead;
        continue;
      }
      break;
    }
    const last = items[items.length - 1];
    if (last && /^[ \t]+\S/.test(current) && !startsBlock(current.trim(), lines[cursor.index + 1])) {
      // An indented line continues the previous item.
      items[items.length - 1] = { ...last, text: `${last.text}\n${current.trim()}` };
      cursor.index += 1;
      continue;
    }
    break;
  }
  return { type: "list", items: capDepth(items) };
}

/** Items past MAX_LIST_DEPTH become siblings at the deepest level (md.ts nests by indent). */
function capDepth(items: readonly ListItem[]): ListItem[] {
  let chain: readonly number[] = [];
  return items.map((item) => {
    let open = chain;
    while (open.length > 0 && (open[open.length - 1] ?? 0) >= item.indent) open = open.slice(0, -1);
    const deepest = open[MAX_LIST_DEPTH - 1];
    if (open.length < MAX_LIST_DEPTH || deepest === undefined) {
      chain = [...open, item.indent];
      return item;
    }
    chain = [...open.slice(0, MAX_LIST_DEPTH - 1), deepest];
    return { ...item, indent: deepest };
  });
}

/** A run of quote lines: nested blocks, or past MAX_QUOTE_DEPTH the lines as written, in one paragraph. */
function readQuote(cursor: Cursor, depth: number): Block {
  const { lines } = cursor;
  const run: string[] = [];
  while (cursor.index < lines.length && QUOTE.test(lines[cursor.index] ?? "")) {
    run.push(lines[cursor.index] ?? "");
    cursor.index += 1;
  }
  if (depth >= MAX_QUOTE_DEPTH) return { type: "p", text: run.join("\n") };
  const quoted = run.map((line) => QUOTE.exec(line)?.[1] ?? "");
  return { type: "quote", blocks: parseLevel(quoted.join("\n"), depth + 1) };
}

/**
 * Splits model text into blocks. Every line is read again on each streamed frame, so half-written
 * structures (an unclosed fence, a table without its rows yet) must still parse to something sensible.
 */
export function parseBlocks(text: string): Block[] {
  return parseLevel(text, 0);
}

/** `depth` is the number of quotes around `text`. */
function parseLevel(text: string, depth: number): Block[] {
  const blocks: Block[] = [];
  const cursor: Cursor = { lines: text.split("\n"), index: 0 };
  const { lines } = cursor;
  while (cursor.index < lines.length) {
    const line = lines[cursor.index] ?? "";
    const fence = FENCE.exec(line);
    if (fence) {
      blocks.push(readFence(cursor, line, fence));
      continue;
    }
    if (line.trim() === "") {
      cursor.index += 1;
      continue;
    }
    const heading = readHeading(line);
    if (heading) {
      blocks.push({ type: "heading", ...heading });
      cursor.index += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: "hr" });
      cursor.index += 1;
      continue;
    }
    if (isTableStart(line, lines[cursor.index + 1])) {
      blocks.push(readTable(cursor, line));
      continue;
    }
    if (QUOTE.test(line)) {
      blocks.push(readQuote(cursor, depth));
      continue;
    }
    if (LIST_ITEM.test(line)) {
      blocks.push(readList(cursor));
      continue;
    }
    const para: string[] = [];
    while (cursor.index < lines.length && (lines[cursor.index] ?? "").trim() !== "" && (para.length === 0 || !startsBlock(lines[cursor.index] ?? "", lines[cursor.index + 1]))) {
      para.push(lines[cursor.index] ?? "");
      cursor.index += 1;
    }
    blocks.push({ type: "p", text: para.join("\n") });
  }
  return blocks;
}

/**
 * Only absolute http(s) links become anchors; anything else stays text. A link to a loopback origin on
 * the app's own port also stays text (SC-10), so model text cannot hand out a working app link.
 */
export function safeHref(raw: string, appPort = ""): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    if (appPort !== "" && LOOPBACK_HOSTS.has(url.hostname) && port === appPort) return "";
    return url.href;
  } catch {
    return "";
  }
}

function plainText(tokens: readonly InlineToken[]): string {
  return tokens.map((token) => ("children" in token ? plainText(token.children) : token.text)).join("");
}

const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/u, "");

/**
 * SC-10: a link always shows its full URL; its label is shown beside it only when it says something else
 * (a name, or a different address, as in `[https://banco.es](https://evil.example)`).
 */
export function linkShowsLabel(token: Extract<InlineToken, { readonly type: "link" }>): boolean {
  const label = plainText(token.children).trim();
  return label !== token.href && withoutTrailingSlash(label) !== withoutTrailingSlash(token.href);
}

/** Inline Markdown as plain tokens; nested formatting goes into `children`. A link whose target is unsafe stays text. */
export function inlineTokens(text: string, appPort = ""): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  for (const match of inlineMatches(text)) {
    const link = match.kind === "link" ? safeHref(match.href, appPort) : "";
    if (match.kind === "link" && !link) continue;
    if (match.start > last) tokens.push({ type: "text", text: text.slice(last, match.start) });
    if (match.kind === "code") tokens.push({ type: "code", text: match.inner });
    else if (match.kind === "link") tokens.push({ type: "link", href: link, children: inlineTokens(match.label, appPort) });
    else tokens.push({ type: match.kind, children: inlineTokens(match.inner, appPort) });
    last = match.end;
  }
  if (last < text.length) tokens.push({ type: "text", text: text.slice(last) });
  return tokens;
}
