/**
 * Calendar maths for usage windows and quota resets (spec §8.2, §8.4 rule 5). Pure: every function
 * takes the time zone as a parameter, so results never depend on the process TZ unless the caller
 * passes `localTimeZone()`. Uses Intl only (Temporal is not in Node 22.0).
 */

export const SECOND_MS = 1_000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** The zones catalog quotas reset in (§8.1), plus any IANA zone for the user's own clock. */
export type ProviderTimeZone = "UTC" | "America/Los_Angeles";

interface DateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  formatters.set(timeZone, created);
  return created;
}

/** The time zone of this computer (what "local time" means on screen). */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Wall-clock fields of an instant in a zone. */
export function zonedParts(ms: number, timeZone: string): DateParts {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/** Offset of a zone from UTC at an instant, in ms (positive east of Greenwich). */
function zoneOffset(ms: number, timeZone: string): number {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(ms / SECOND_MS) * SECOND_MS;
}

/**
 * The instant of 00:00 on a calendar date in a zone. Month and day may overflow (Date.UTC
 * normalises them), so `day + 1` is the next day. Where midnight does not exist (a DST jump at
 * 00:00), this returns the first instant of that day.
 */
export function zonedMidnight(year: number, month: number, day: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day);
  const first = wall - zoneOffset(wall, timeZone);
  const second = wall - zoneOffset(first, timeZone);
  // A DST jump at 00:00 leaves `second` in the previous day: the day then starts one hour later.
  return zonedParts(second, timeZone).day === new Date(wall).getUTCDate() ? second : second + HOUR_MS;
}

/** Start of the calendar day containing `ms` in a zone. */
export function dayStart(ms: number, timeZone: string): number {
  const parts = zonedParts(ms, timeZone);
  return zonedMidnight(parts.year, parts.month, parts.day, timeZone);
}

/** Start of the next calendar day in a zone: when a daily calendar quota resets. */
export function nextDayStart(ms: number, timeZone: string): number {
  const parts = zonedParts(ms, timeZone);
  return zonedMidnight(parts.year, parts.month, parts.day + 1, timeZone);
}

/** 00:00 on the 1st of the month containing `ms` in a zone. */
export function monthStart(ms: number, timeZone: string): number {
  const parts = zonedParts(ms, timeZone);
  return zonedMidnight(parts.year, parts.month, 1, timeZone);
}

/** 00:00 on the 1st of the next month in a zone: when a monthly calendar quota resets. */
export function nextMonthStart(ms: number, timeZone: string): number {
  const parts = zonedParts(ms, timeZone);
  return zonedMidnight(parts.year, parts.month + 1, 1, timeZone);
}

/** Local calendar day, YYYY-MM-DD, in a zone. */
export function dayKey(ms: number, timeZone: string): string {
  const parts = zonedParts(ms, timeZone);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

/** "HH:MM" of an instant in a zone, 24-hour clock. Rule 5 shows `01:00 (00:00 UTC)`. */
export function clockTime(ms: number, timeZone: string): string {
  const parts = zonedParts(ms, timeZone);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}
