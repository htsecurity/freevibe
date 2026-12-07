/**
 * `freevibe -p … --max-requests N --max-time 3h`: bounds for a headless run, ported from the Codex
 * sandbox runner's sandboxLimits (same ranges). Unlike Codex, an absent flag means no bound, so a plain
 * `-p` run behaves as before.
 */

const MINUTE_MS = 60_000;
export const MIN_REQUESTS = 10;
export const MAX_REQUESTS = 1_000;
export const MIN_MINUTES = 15;
export const MAX_MINUTES = 12 * 60;

export interface RunLimits {
  /** A hard request cap for the turn (never extended). */
  readonly maxRequests?: number;
  /** Wall-clock time for the run; past it the run is aborted and exits 6. */
  readonly durationMs?: number;
}

function parseRequests(raw: string | boolean): number | undefined {
  if (typeof raw !== "string" || !/^\d+$/u.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= MIN_REQUESTS && value <= MAX_REQUESTS ? value : undefined;
}

function parseMinutes(raw: string | boolean): number | undefined {
  const match = typeof raw === "string" ? /^(\d+)([mh])$/u.exec(raw) : null;
  if (!match?.[1]) return undefined;
  const minutes = Number(match[1]) * (match[2] === "h" ? 60 : 1);
  return Number.isSafeInteger(minutes) && minutes >= MIN_MINUTES && minutes <= MAX_MINUTES ? minutes : undefined;
}

/** The flags' values (as parseArgs gives them); undefined when either is out of range or malformed. */
export function parseRunLimits(requests: string | boolean | undefined, time: string | boolean | undefined): RunLimits | undefined {
  const maxRequests = requests === undefined ? undefined : parseRequests(requests);
  const minutes = time === undefined ? undefined : parseMinutes(time);
  if ((requests !== undefined && maxRequests === undefined) || (time !== undefined && minutes === undefined)) return undefined;
  return {
    ...(maxRequests === undefined ? {} : { maxRequests }),
    ...(minutes === undefined ? {} : { durationMs: minutes * MINUTE_MS }),
  };
}
