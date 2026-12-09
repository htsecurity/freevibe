/**
 * The paths, addresses and file diffs a card shows, as they leave the process (S9a-R1-04, SPEC A8, SC-9). The wire's
 * redaction strips terminal sequences, which deletes bidi and isolate controls: a file `spoof<U+202E>txt.js`
 * would reach the browser as `spooftxt.js`, a name that does not exist. These fields are revealed first,
 * the way the TUI draws them (`revealInvisible`: `spoof⟨U+202E⟩txt.js`), and only when they hold such a
 * character. The secret check runs on the text with every invisible character removed, and the redactor runs
 * last on what is sent (J28): a key an invisible character splits leaves redacted, a terminal sequence leaves
 * stripped (its payload is never revealed). Both wire paths use it: the service's
 * `prompt-open` frames (event-redact.ts) and `/state`'s pending prompts (src/web/wire.ts); the sandbox diff
 * route (wireText) and the apply skip lines (the service's reveal) use the same rule. Pure; returns new objects.
 */
import { revealInvisible, stripTerminal } from "../../lib/sanitize.js";
import type { PromptDetail } from "./prompt-broker.js";
import type { Redactor } from "../types.js";

type TextRedactor = Pick<Redactor, "redact">;

/** The wire's own rule for one string (event-redact.ts redactText): stripped around the redaction. */
const redactText = (text: string, redactor: TextRedactor): string => stripTerminal(redactor.redact(stripTerminal(text)));

/** Every code point revealInvisible spells out (sanitize.ts INVISIBLE): what a split key hides behind. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
/** A control or lone surrogate other than newline and tab: stripTerminal may delete a whole sequence around it. */
const CONTROL = /[\p{Cc}\p{Cs}]/u;
const hasSequence = (text: string): boolean => CONTROL.test(text.replace(/[\n\t]/gu, ""));

/**
 * The redacted text with every invisible character taken out, when a key hides in the text once they are
 * gone (a zero-width or bidi character splitting it); undefined when none does (J28).
 */
function hiddenSecret(text: string, redactor: TextRedactor): string | undefined {
  const bare = stripTerminal(text).replace(HIDDEN, "");
  const redacted = redactor.redact(bare);
  return redacted === bare ? undefined : stripTerminal(redacted);
}

/**
 * One shown string, redacted exactly as sent (J28): revealed (`⟨U+…⟩`) only when what the strip would
 * delete is single invisible code points (bidi, zero-width, format) and no key hides behind them. Text
 * holding a terminal sequence leaves stripped, so a string payload (OSC, DCS) is never shown; a key split by
 * an invisible character leaves redacted with the invisible characters removed; whatever is sent passes the
 * redactor last.
 */
export function revealForWire(text: string, redactor: TextRedactor): string {
  const secret = hiddenSecret(text, redactor);
  if (secret !== undefined) return secret;
  if (hasSequence(text) || stripTerminal(text) === text) return redactText(text, redactor);
  return stripTerminal(redactor.redact(revealInvisible(text)));
}

/**
 * One shown string for a route that sends it as is (no later redaction pass, the sandbox diff list): the
 * same rule, which always redacts.
 */
export function wireText(text: string, redactor: TextRedactor): string {
  return revealForWire(text, redactor);
}

type Reveal = (text: string) => string;

const revealAll = (list: readonly string[] | undefined, reveal: Reveal): readonly string[] | undefined => list?.map(reveal);

function revealReview(review: NonNullable<PromptDetail["applyReview"]>, reveal: Reveal): NonNullable<PromptDetail["applyReview"]> {
  return {
    ...review,
    entries: review.entries.map((entry) => ({
      ...entry,
      path: reveal(entry.path),
      riskyLines: entry.riskyLines.map(reveal),
      ...(entry.collidesWith !== undefined ? { collidesWith: reveal(entry.collidesWith) } : {}),
    })),
  };
}

function revealRequest(request: NonNullable<PromptDetail["request"]>, reveal: Reveal): NonNullable<PromptDetail["request"]> {
  // The command card says invisible characters are shown as ⟨U+…⟩ (SC-9): its command, folder and reason
  // keep them on the wire (S9a-R2-04). Only shown text changes; the answer never reads these fields back.
  if (request.kind === "command") {
    return { ...request, command: reveal(request.command), cwd: reveal(request.cwd), ...(request.why !== undefined ? { why: reveal(request.why) } : {}) };
  }
  // The file card says the same (S9B-R2-03): its path and each diff line keep them, as the apply diff does.
  if (request.kind === "file") {
    return { ...request, diff: { ...request.diff, path: reveal(request.diff.path), lines: request.diff.lines.map((line) => ({ ...line, text: reveal(line.text) })) } };
  }
  if (request.kind !== "web") return request;
  return {
    ...request,
    url: reveal(request.url),
    host: reveal(request.host),
    ...(request.redirectFrom !== undefined ? { redirectFrom: reveal(request.redirectFrom) } : {}),
  };
}

/** The detail with its shown paths and addresses revealed (apply review, reset lists, the web address). */
export function revealDetail(detail: PromptDetail | undefined, redactor: TextRedactor): PromptDetail | undefined {
  if (detail === undefined) return undefined;
  const reveal: Reveal = (text) => revealForWire(text, redactor);
  const resetFiles = revealAll(detail.resetFiles, reveal);
  const resetDeleted = revealAll(detail.resetDeleted, reveal);
  return {
    ...detail,
    ...(detail.applyReview !== undefined ? { applyReview: revealReview(detail.applyReview, reveal) } : {}),
    ...(resetFiles !== undefined ? { resetFiles } : {}),
    ...(resetDeleted !== undefined ? { resetDeleted } : {}),
    ...(detail.request !== undefined ? { request: revealRequest(detail.request, reveal) } : {}),
  };
}
