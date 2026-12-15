import { loopNoticeOf } from "../history.js";
import type { SessionHandoff } from "../session-store.js";
import type { AnswerOrigin, HistoryEntry, Notice } from "../types.js";
import { redactText, redactValue, type TextRedactor } from "./event-redact.js";

/**
 * What a resumed session shows (web spec §1.2 transcript.ts, §5.3), built from its stored history the
 * way the TUI's resume replay is: user messages, answers that have text, loop-detector notes as notices,
 * then the handoff block. Tool calls and results are what the model saw, so they are not replayed.
 * Every string is redacted and stripped (event-redact.ts redactText). Item ids are stable per history
 * position, for transcript pages. Pure.
 */

export type LoopNotice = Extract<Notice, { readonly kind: "loop-detected" }>;

export type TranscriptItem =
  | { readonly id: string; readonly kind: "user"; readonly text: string; readonly during?:"sent"|"received"; readonly after?:number }
  | { readonly id: string; readonly kind: "assistant"; readonly text: string; readonly origin: AnswerOrigin }
  | { readonly id: string; readonly kind: "notice"; readonly notice: LoopNotice }
  | { readonly id: string; readonly kind: "handoff"; readonly handoff: SessionHandoff };

function itemOf(entry: HistoryEntry, id: string, redactor: TextRedactor): TranscriptItem | undefined {
  const loop = loopNoticeOf(entry);
  if (loop !== undefined) return { id, kind: "notice", notice: redactValue({ kind: "loop-detected", ...loop }, redactor) };
  if (entry.role === "user") return { id, kind: "user", text: redactText(entry.text, redactor),
    ...(entry.during ? {during:entry.during,after:entry.after??0}: {}) };
  if (entry.role === "assistant" && entry.text) return { id, kind: "assistant", text: redactText(entry.text, redactor), origin: redactValue(entry.origin, redactor) };
  return undefined;
}

/** The transcript items of a stored history, and its handoff block last. */
export function transcriptFromHistory(entries: readonly HistoryEntry[], redactor: TextRedactor, handoff?: SessionHandoff): readonly TranscriptItem[] {
  const items = entries.flatMap((entry, index) => itemOf(entry, `h${index}`, redactor) ?? []);
  return handoff ? [...items, { id: "handoff", kind: "handoff", handoff: redactValue(handoff, redactor) }] : items;
}
