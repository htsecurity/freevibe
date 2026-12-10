import { revealText } from "./reveal.js";
/** Rows a project shows before "Ver todas (n)". */
export const SIDE_SESSION_ROWS = 5;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
/** A first prompt as one sidebar line: whitespace runs become one space, invisible characters are spelled. */
export function promptLine(text) {
    const line = revealText(text.replace(/\s+/gu, " ").trim());
    return line === "" ? undefined : line;
}
/** The rows of one project, newest first; the shown conversation is always among the rows shown. */
export function sideSessionList(sessions, currentId, showAll) {
    const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
    const rows = sorted.map((item) => ({
        id: item.id, label: promptLine(item.firstPrompt), updatedAt: item.updatedAt, requests: item.requests, current: item.id === currentId,
    }));
    if (showAll || rows.length <= SIDE_SESSION_ROWS)
        return { rows, hidden: 0 };
    const head = rows.slice(0, SIDE_SESSION_ROWS);
    const current = rows.slice(SIDE_SESSION_ROWS).find((row) => row.current);
    const shown = current === undefined ? head : [...head.slice(0, -1), current];
    return { rows: shown, hidden: rows.length - shown.length };
}
/** "1 petición" / "3 peticiones" (the TUI's /reanudar detail says "{n} peticiones"). */
export function requestsText(requests, t) {
    return requests === 1 ? t("sessionRequestsOne") : t("sessionRequests", { n: requests });
}
/**
 * The row's tooltip and accessible name (P17, S6-R2-06): the first prompt, the requests and the time, so rows
 * whose prompts start alike can be told apart while the row itself stays one clean line.
 */
export function sideRowName(row, when, t) {
    return `${row.label ?? t("sessionUntitled")}${sideRowSpoken(row, t)}${when}`;
}
/**
 * What a screen reader hears between the row's visible title and time (a2#7): the row's accessible name is
 * its own text, so the visible words are in the name (WCAG 2.5.3) and it still equals `sideRowName`.
 */
export function sideRowSpoken(row, t) {
    return ` — ${requestsText(row.requests, t)} · `;
}
/** How long ago `at` was: now (under a minute), minutes, hours, days, then the date from a week on. */
export function relativeWhen(at, now) {
    const age = Math.max(0, now - at);
    if (age < MINUTE_MS)
        return { kind: "now" };
    if (age < HOUR_MS)
        return { kind: "ago", value: Math.floor(age / MINUTE_MS), unit: "minute" };
    if (age < DAY_MS)
        return { kind: "ago", value: Math.floor(age / HOUR_MS), unit: "hour" };
    if (age < WEEK_MS)
        return { kind: "ago", value: Math.floor(age / DAY_MS), unit: "day" };
    return { kind: "date", at };
}
