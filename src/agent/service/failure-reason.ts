import { stripTerminal } from "../../lib/sanitize.js";

/**
 * An error as one short line a client may show (a failed write-epoch bump, a consent whose apply failed):
 * the message, redacted, stripped of terminal controls, on one line and bounded. Pure; no process language.
 */

/** Characters of an error message shown; a lock or permission error is one short line. */
const MAX_REASON = 200;

/** The error's message, redacted, stripped of terminal controls, on one line and bounded. */
export function failureReason(error: unknown, redact: (text: string) => string): string {
  const message = error instanceof Error ? error.message : String(error);
  const clean = stripTerminal(redact(stripTerminal(message))).replace(/\s+/gu, " ").trim();
  return clean.length > MAX_REASON ? `${clean.slice(0, MAX_REASON - 1)}…` : clean;
}
