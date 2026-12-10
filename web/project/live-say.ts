/**
 * What the project's live region says (audit a2#0). The visible status line ticks every second with the
 * elapsed time; a screen reader must hear only the changes of state, never the clock. Pure, no DOM.
 */
import type { MessageKey } from "../i18n-strings.js";

/** The state last spoken; the empty string is silence (no project, or nothing has happened yet). */
export type LiveSay = "" | "working" | "waiting" | "finished";

export interface LiveFacts {
  readonly turnActive: boolean;
  /** How many cards wait for an answer. */
  readonly pending: number;
}

/** The state to speak now; the caller writes the region only when it differs from `previous`. */
export function nextLiveSay(previous: LiveSay, facts: LiveFacts | undefined): LiveSay {
  if (facts === undefined) return "";
  if (facts.pending > 0) return "waiting";
  if (facts.turnActive) return "working";
  return previous === "" ? "" : "finished";
}

const KEYS: Readonly<Record<Exclude<LiveSay, "">, MessageKey>> = { working: "liveSayWorking", waiting: "liveWaiting", finished: "liveSayFinished" };

export function liveSayKey(say: Exclude<LiveSay, "">): MessageKey {
  return KEYS[say];
}
