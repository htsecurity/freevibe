/**
 * What leaves the process for a pending prompt, a queue or a transcript (web spec §2.7 PromptWire, SC-13):
 * every string passes the project's redactor (the same rule as frames, redactEvent), and a file prompt's
 * diff is cut at PROMPT_DIFF_MAX_ROWS rows with `truncated` and `totalRows`, so a client that wants the
 * session option must fetch the whole diff first (F17). The paths and addresses a sandbox or web-address
 * card shows are revealed first (detail-reveal.ts). One function for `/state` and the hub stream.
 */
import { redactValue, type TextRedactor } from "../agent/service/event-redact.js";
import { noticeText } from "../agent/service/copy-notices.js";
import { shownFacts } from "../agent/service/model-search.js";
import { revealDetail } from "../agent/service/detail-reveal.js";
import type { PendingPrompt } from "../agent/service/prompt-broker.js";
import type { SeqEvent } from "../agent/service/service-event.js";
import type { StatusSnapshot } from "../agent/service/status.js";
import type { FileDiff, PermissionRequest } from "../agent/types.js";
import type { TranscriptItem } from "../agent/service/transcript.js";
import type { ProjectTranscriptItem } from "./project/session.js";
import { meterWire } from "./ops/usage.js";
import type { PromptWire, StatusWire, TranscriptItemWire } from "./protocol.js";

/** §2.7: a file card's diff is cut here; the rest comes from `GET /prompts/:id/diff`. */
export const PROMPT_DIFF_MAX_ROWS = 2_000;

/** The file diff a prompt carries, if it is a file permission prompt. */
export function promptDiff(prompt: PendingPrompt): FileDiff | undefined {
  const request: PermissionRequest | undefined = prompt.detail?.request;
  return request?.kind === "file" ? request.diff : undefined;
}

/** Whether the prompt's whole diff already rides in its wire form (nothing was cut). */
export function diffFitsWire(prompt: PendingPrompt): boolean {
  const diff = promptDiff(prompt);
  return diff === undefined || diff.lines.length <= PROMPT_DIFF_MAX_ROWS;
}

function cutDetail(prompt: PendingPrompt): PendingPrompt["detail"] {
  const detail = prompt.detail;
  const request = detail?.request;
  if (detail === undefined || request?.kind !== "file" || request.diff.lines.length <= PROMPT_DIFF_MAX_ROWS) return detail;
  const diff = { ...request.diff, lines: request.diff.lines.slice(0, PROMPT_DIFF_MAX_ROWS), truncated: true, totalRows: request.diff.lines.length };
  return { ...detail, request: { ...request, diff } };
}

export function promptWire(prompt: PendingPrompt, redactor: TextRedactor): PromptWire {
  // The paths and addresses the card shows keep their bidi characters, spelled ⟨U+…⟩ (S9a-R1-04).
  const detail = revealDetail(cutDetail(prompt), redactor);
  const wire = {
    id: prompt.id,
    kind: prompt.kind,
    scope: prompt.scope,
    lifetime: prompt.lifetime,
    card: prompt.card,
    ...(detail !== undefined ? { detail } : {}),
    createdAt: prompt.createdAt,
    ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}),
  };
  // The id must survive redaction (the broker drew it so), so a client can still answer it.
  return { ...redactValue(wire, redactor), id: prompt.id } as PromptWire;
}

/** The time zone the server formats notice times in (a `waiting` notice's clock). */
export const SERVER_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * An agent notice frame with the shared words beside the core event (P72): the event itself is untouched,
 * `text` is the TUI's copy filled with the notice's values (already redacted with the frame).
 */
export function withNoticeText(frame: SeqEvent, timeZone: string = SERVER_TIME_ZONE): SeqEvent {
  if (frame.e.type !== "agent" || frame.e.event.type !== "notice") return frame;
  return { ...frame, e: { ...frame.e, text: noticeText(frame.e.event.notice, timeZone) } } as SeqEvent;
}

/**
 * The status snapshot as it leaves the process: each meter in the Uso page's wire shape, with its quota's scope
 * and reset rule (P76); `noModel` is the project's R2 state (ProjectSession.noModelToRun). A free model's name
 * drops the provider's «(free)», since the page adds «gratis» itself (welcome-live.ts, welcome-view.ts).
 */
export function statusWire(snapshot: StatusSnapshot, noModel = false): StatusWire {
  return {
    ...snapshot,
    ...(snapshot.facts !== undefined ? { facts: shownFacts(snapshot.facts) } : {}),
    meters: snapshot.meters.map((item) => ({ provider: item.provider, meter: meterWire(item.meter, item.quota) })),
    ...(noModel ? { noModel: true as const } : {}),
  };
}

/** Transcript items as they leave the process: a stored loop notice gets the same words as a live one. */
export function transcriptWire(items: readonly TranscriptItem[], timeZone: string = SERVER_TIME_ZONE): readonly TranscriptItemWire[] {
  return items.map((item) => (item.kind === "notice" ? { ...item, text: noticeText(item.notice, timeZone) } : item));
}

/** A web project's transcript as it leaves the process: an opening notice (S6-R1-06) becomes a notice item with its words. */
export function projectTranscriptWire(items: readonly ProjectTranscriptItem[], timeZone: string = SERVER_TIME_ZONE): readonly TranscriptItemWire[] {
  return items.flatMap((item) => (item.kind === "service-notice" ? [{ id: item.id, kind: "notice", notice: { kind: item.notice.kind }, text: item.notice.text }] : transcriptWire([item], timeZone)));
}
