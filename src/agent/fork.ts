/**
 * Forks of the loop's request: the summary (/compactar and the automatic one) and the step-cap and stuck
 * wrap-ups. Providers cache the prompt as a prefix (Anthropic: tools, then system, then messages), so a fork
 * sends the request the loop would send next, the same system, tools and tool_choice, and appends its own
 * instruction as the last user message. Leaving the tools out made the fork read nothing from the cache and
 * write the whole prompt again (premium cost recheck R4-1).
 *
 * A fork the model answers with a tool call anyway runs no tool. A wrap-up's text is taken; otherwise (and
 * always for a summary, whose text replaces the history) the same request is sent once more with
 * FORK_NO_TOOLS_NOTE appended, then the old request without tools.
 */
import { FORK_NO_TOOLS_NOTE } from "./guards.js";
import type { Notice } from "./types.js";

export interface ForkAttempt {
  /** Appends FORK_NO_TOOLS_NOTE after the fork's instruction. */
  readonly firm: boolean;
  /** Sends the loop's tools (false: the request without tools, as before R4-1). */
  readonly tools: boolean;
}

/** In order: the cache-friendly fork, the same with the firmer note, the old request without tools. */
export const FORK_ATTEMPTS: readonly ForkAttempt[] = [
  { firm: false, tools: true },
  { firm: true, tools: true },
  { firm: false, tools: false },
];

/** The user messages a fork appends to the loop's history. */
export function forkNotes(instruction: string, attempt: ForkAttempt): readonly string[] {
  return attempt.firm ? [instruction, FORK_NO_TOOLS_NOTE] : [instruction];
}

type ForkNotice = Extract<Notice, { kind: "fork-tool-call" }>;

/** What happens after a fork came back with a tool call and no text: the next attempt, or nothing more. */
export function nextForkAction(next: ForkAttempt | undefined): ForkNotice["action"] {
  if (next === undefined) return "not-run";
  return next.tools ? "retry" : "no-tools";
}
