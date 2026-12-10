/**
 * The sidebar's conversation rows (web spec §5.2, P17; S6-R1-01), pure: newest first, the first prompt on
 * one line with its invisible characters spelled out, a short relative time, the shown one marked, and the
 * first few rows until "Ver todas". No DOM, so the rules are unit-tested (tests/web-side-sessions.test.ts).
 */
import type { SessionSummaryWire } from "../../src/web/protocol.js";
import type { MessageKey } from "../i18n-strings.js";
import { revealText } from "./reveal.js";

/** Rows a project shows before "Ver todas (n)". */
export const SIDE_SESSION_ROWS = 5;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

export interface SideSessionRow {
  readonly id: string;
  /** The first prompt on one line, or undefined when the conversation has none yet. */
  readonly label: string | undefined;
  readonly updatedAt: number;
  readonly requests: number;
  readonly current: boolean;
}

export interface SideSessionList {
  readonly rows: readonly SideSessionRow[];
  /** Rows left out until "Ver todas"; 0 when every row is shown. */
  readonly hidden: number;
}

/** A first prompt as one sidebar line: whitespace runs become one space, invisible characters are spelled. */
export function promptLine(text: string): string | undefined {
  const line = revealText(text.replace(/\s+/gu, " ").trim());
  return line === "" ? undefined : line;
}

/** The rows of one project, newest first; the shown conversation is always among the rows shown. */
export function sideSessionList(sessions: readonly SessionSummaryWire[], currentId: string | undefined, showAll: boolean): SideSessionList {
  const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  const rows = sorted.map((item): SideSessionRow => ({
    id: item.id, label: promptLine(item.firstPrompt), updatedAt: item.updatedAt, requests: item.requests, current: item.id === currentId,
  }));
  if (showAll || rows.length <= SIDE_SESSION_ROWS) return { rows, hidden: 0 };
  const head = rows.slice(0, SIDE_SESSION_ROWS);
  const current = rows.slice(SIDE_SESSION_ROWS).find((row) => row.current);
  const shown = current === undefined ? head : [...head.slice(0, -1), current];
  return { rows: shown, hidden: rows.length - shown.length };
}

type Translate = (key: MessageKey, vars?: Readonly<Record<string, string | number>>) => string;

/** "1 petición" / "3 peticiones" (the TUI's /reanudar detail says "{n} peticiones"). */
export function requestsText(requests: number, t: Translate): string {
  return requests === 1 ? t("sessionRequestsOne") : t("sessionRequests", { n: requests });
}

/**
 * The row's tooltip and accessible name (P17, S6-R2-06): the first prompt, the requests and the time, so rows
 * whose prompts start alike can be told apart while the row itself stays one clean line.
 */
export function sideRowName(row: SideSessionRow, when: string, t: Translate): string {
  return `${row.label ?? t("sessionUntitled")}${sideRowSpoken(row, t)}${when}`;
}

/**
 * What a screen reader hears between the row's visible title and time (a2#7): the row's accessible name is
 * its own text, so the visible words are in the name (WCAG 2.5.3) and it still equals `sideRowName`.
 */
export function sideRowSpoken(row: SideSessionRow, t: Translate): string {
  return ` — ${requestsText(row.requests, t)} · `;
}

export type RelativeWhen =
  | { readonly kind: "now" }
  | { readonly kind: "ago"; readonly value: number; readonly unit: "minute" | "hour" | "day" }
  | { readonly kind: "date"; readonly at: number };

/** How long ago `at` was: now (under a minute), minutes, hours, days, then the date from a week on. */
export function relativeWhen(at: number, now: number): RelativeWhen {
  const age = Math.max(0, now - at);
  if (age < MINUTE_MS) return { kind: "now" };
  if (age < HOUR_MS) return { kind: "ago", value: Math.floor(age / MINUTE_MS), unit: "minute" };
  if (age < DAY_MS) return { kind: "ago", value: Math.floor(age / HOUR_MS), unit: "hour" };
  if (age < WEEK_MS) return { kind: "ago", value: Math.floor(age / DAY_MS), unit: "day" };
  return { kind: "date", at };
}
