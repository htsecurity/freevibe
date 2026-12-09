/**
 * Redaction that also catches a key split by an invisible character (SEC-02, J34), for command output:
 * run_command's live lines and result (run-command.ts) and everything that reaches the wire as command
 * output (service/event-redact.ts). Card fields have their own rule (J28).
 *
 * Three passes run on the text and their hidden stretches are joined by position in the original:
 * - plain: the text as it is (what 0.3.0 did);
 * - bare: the invisible characters taken out, so a key split by one shows whole;
 * - boundary: the bare text with one space put back before each key prefix (`sk-`, `ghp_`, `github_pat_`,
 *   `xoxb-`, `AKIA`…) that a run of invisible characters stood before, because taking the run out glues the
 *   key to the word or key before it (the `sk-` rule needs a left boundary, and a greedy `gh?_…` eats the
 *   next key's start). Only built when such a prefix exists.
 * Each pass applies the redactor twice, as 0.3.0 effectively did (run_command, then the wire): a marker the
 * first application wrote is a boundary for the second, so keys glued without any separator are caught too.
 * No pass alone is enough: the bare one misses a short `sk-` key glued to a word, and the plain one keeps
 * the tail of a key split late. Joining by text instead of position fails once a greedy pattern eats the
 * start of the next key. Invisible characters outside the hidden stretches stay. Everything is linear in
 * the text's length (a long run of invisible characters included). Callers resolve the command redaction
 * once per text (`commandRedaction`), because the command set re-stamps the .env* files on every call.
 */
import { REDACTED } from "../fs/secret-set.js";
import type { Redactor } from "../types.js";
import { guardGaps, type HiddenGap } from "./read-file.js";

/** Invisible code points a key can be split by (controls, format, default-ignorable), but not newline, tab or CR. */
const SPLITTER_SOURCE = String.raw`(?![\n\t\r])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]`;
const HAS_SPLITTER = new RegExp(SPLITTER_SOURCE, "u");
const SPLITTERS = new RegExp(SPLITTER_SOURCE, "gu");
/** The start of a key a pattern rule knows (secret-set.ts SECRET_PATTERNS and GLUED_SK_PATTERN). */
const KEY_PREFIX = /github_pat_|gh[pousr]_|xox[abp]-|AKIA|sk-/g;
/** The key prefixes KEY_PREFIX matches, spelled out for the scan below. */
const PREFIXES: readonly string[] = [
  "github_pat_",
  ..."pousr".split("").map((kind) => `gh${kind}_`),
  ..."abp".split("").map((kind) => `xox${kind}-`),
  "AKIA",
  "sk-",
];
/** An invisible character right before a letter a key prefix starts with: where a scan begins. */
const RUN_BEFORE_PREFIX_LETTER = new RegExp(`${SPLITTER_SOURCE}(?=[gxAs])`, "gu");
const IS_SPLITTER = new RegExp(`^${SPLITTER_SOURCE}$`, "u");
const FIRST_NON_ASCII = 0x7f;
const FIRST_PRINTABLE = 0x20;

/** Is this code point an invisible character? Printable ASCII is answered without the regexp. */
function isSplitter(point: string): boolean {
  const code = point.charCodeAt(0);
  if (code < FIRST_NON_ASCII) return code < FIRST_PRINTABLE && point !== "\n" && point !== "\t" && point !== "\r";
  return IS_SPLITTER.test(point);
}

/** Do the visible characters from `from` on, invisible characters skipped, start with a key prefix? */
function prefixFrom(text: string, from: number): boolean {
  let visible = "";
  for (let at = from; at < text.length; ) {
    const point = String.fromCodePoint(text.codePointAt(at) ?? 0);
    at += point.length;
    if (isSplitter(point)) continue;
    visible += point;
    if (PREFIXES.includes(visible)) return true;
    if (!PREFIXES.some((prefix) => prefix.startsWith(visible))) return false;
  }
  return false;
}

/**
 * Is a key prefix right after an invisible character, invisible characters allowed inside it? That is
 * what the boundary pass is for. A scan, not one regexp: a regexp with a loop between the prefix's letters
 * overflows the stack on a run of millions of invisible characters (J34 review 5). The scan starts only
 * where an invisible character stands right before g, x, A or s, and stops as soon as the visible
 * characters it read can no longer begin a key prefix, so emoji-heavy output stays cheap and a run is
 * walked by at most a few scans.
 */
function prefixAfterRun(text: string): boolean {
  for (const splitter of text.matchAll(RUN_BEFORE_PREFIX_LETTER)) {
    if (prefixFrom(text, splitter.index + splitter[0].length)) return true;
  }
  return false;
}

/** Does the text hold an invisible character a key could be split by? */
export function hasSplitter(text: string): boolean {
  return HAS_SPLITTER.test(text);
}

/** `text` with its invisible characters taken out. */
export function withoutSplitters(text: string): string {
  return text.replace(SPLITTERS, "");
}

/** The command redaction for one text: the .env* set read once when the redactor can (see Redactor). */
export function commandRedaction(redactor: Pick<Redactor, "redactCommandOutput" | "commandOutputSnapshot">): (text: string) => string {
  return redactor.commandOutputSnapshot?.() ?? ((text) => redactor.redactCommandOutput(text));
}

/** A pass's text, and where each of its UTF-16 units sits in the original. */
interface Projection {
  readonly text: string;
  readonly origin: readonly number[];
}

/**
 * The bare pass, and the positions an invisible run stood before (`runAt`, ascending) with where each run
 * started in the original (`runFrom`). Plain arrays, not a Map: an output can hold more runs than a Map can.
 */
export interface Bare extends Projection {
  readonly runAt: readonly number[];
  readonly runFrom: readonly number[];
}

/** `text` with its invisible characters taken out, and where everything kept sits in `text`. */
export function bareOf(text: string): Bare {
  const kept: string[] = [];
  const origin: number[] = [];
  const runAt: number[] = [];
  const runFrom: number[] = [];
  let index = 0;
  let runStart = -1;
  for (const char of text) {
    if (HAS_SPLITTER.test(char)) {
      if (runStart < 0) runStart = index;
    } else {
      if (runStart >= 0) {
        runAt.push(origin.length);
        runFrom.push(runStart);
      }
      runStart = -1;
      kept.push(char);
      for (let unit = 0; unit < char.length; unit += 1) origin.push(index + unit);
    }
    index += char.length;
  }
  return { text: kept.join(""), origin, runAt, runFrom };
}

/** The key prefixes of the bare text an invisible run stood before, with where that run started. */
function prefixesAfterRuns(bare: Bare): readonly { readonly at: number; readonly from: number }[] {
  const found: { at: number; from: number }[] = [];
  let run = 0;
  for (const match of bare.text.matchAll(KEY_PREFIX)) {
    while (run < bare.runAt.length && (bare.runAt[run] ?? 0) < match.index) run += 1;
    const from = bare.runFrom[run];
    if (bare.runAt[run] === match.index && from !== undefined) found.push({ at: match.index, from });
  }
  return found;
}

/** The bare text with one space before each key prefix an invisible run stood before; undefined when there is none. */
function boundaryOf(bare: Bare): Projection | undefined {
  const spaces = prefixesAfterRuns(bare);
  if (spaces.length === 0) return undefined;
  const parts: string[] = [];
  const origin: number[] = [];
  let cursor = 0;
  for (const { at, from } of spaces) {
    parts.push(bare.text.slice(cursor, at), " ");
    for (let unit = cursor; unit < at; unit += 1) origin.push(bare.origin[unit] ?? 0);
    origin.push(from);
    cursor = at;
  }
  parts.push(bare.text.slice(cursor));
  for (let unit = cursor; unit < bare.text.length; unit += 1) origin.push(bare.origin[unit] ?? 0);
  return { text: parts.join(""), origin };
}

/** The redactor applied twice: a marker the first application wrote is a boundary for the second. */
const twice =
  (redact: (text: string) => string) =>
  (text: string): string => {
    const once = redact(text);
    return once === text ? once : redact(once);
  };

/** A gap of a pass's text as the stretch of the original it covers (invisible characters inside it too). */
function toOriginal(gap: HiddenGap, origin: readonly number[]): HiddenGap | undefined {
  const start = origin[gap.start];
  const last = origin[gap.end - 1];
  return start === undefined || last === undefined || gap.end <= gap.start ? undefined : { start, end: last + 1 };
}

/** Gaps sorted, with overlapping or touching ones joined: one sort, then one linear walk. */
function unionGaps(gaps: readonly HiddenGap[]): readonly HiddenGap[] {
  const sorted = [...gaps].sort((a, b) => a.start - b.start);
  const merged: HiddenGap[] = [];
  for (const gap of sorted) {
    const last = merged[merged.length - 1];
    if (last === undefined || gap.start > last.end) merged.push(gap);
    else if (gap.end > last.end) merged[merged.length - 1] = { start: last.start, end: gap.end };
  }
  return merged;
}

/** `text` with each gap replaced by one `[redacted]`, as the redactor itself writes it. */
function maskEach(text: string, gaps: readonly HiddenGap[]): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const gap of gaps) {
    parts.push(text.slice(cursor, gap.start), REDACTED);
    cursor = gap.end;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}

/** The gaps a projected pass hid (`redacted` = its text redacted), placed in the original; undefined when they cannot be placed. */
function passGaps(pass: Projection, redacted: string): readonly HiddenGap[] | undefined {
  if (redacted === pass.text) return [];
  const gaps = guardGaps(pass.text, redacted);
  return gaps?.map((gap) => toOriginal(gap, pass.origin)).filter((gap): gap is HiddenGap => gap !== undefined);
}

/**
 * `text` redacted by `redactor`, with keys split by invisible characters caught too (see the module
 * comment). Pass a redactor that reads its secrets once (`commandRedaction`): it runs up to six times. A text
 * whose bare form hides nothing and has no key prefix right after an invisible character returns early,
 * without the position bookkeeping.
 * When the hidden stretches cannot be placed (a redactor that does more than replace text, never the real
 * one), the whole text is hidden: it fails closed.
 */
export function redactSplit(text: string, redactor: (text: string) => string): string {
  const redact = twice(redactor);
  const redacted = redact(text);
  if (!HAS_SPLITTER.test(text)) return redacted;
  const bareText = withoutSplitters(text);
  const bareRedacted = redact(bareText);
  const prefixed = prefixAfterRun(text);
  if (bareRedacted === bareText && !prefixed) return redacted;
  const bare = bareOf(text);
  const boundary = prefixed ? boundaryOf(bare) : undefined;
  const bareGaps = passGaps(bare, bareRedacted);
  const boundaryGaps = boundary === undefined ? [] : passGaps(boundary, redact(boundary.text));
  if (bareGaps === undefined || boundaryGaps === undefined) return REDACTED;
  if (bareGaps.length === 0 && boundaryGaps.length === 0) return redacted;
  const plain = guardGaps(text, redacted);
  if (plain === undefined) return REDACTED;
  return maskEach(text, unionGaps([...plain, ...bareGaps, ...boundaryGaps]));
}
