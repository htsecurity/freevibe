import { TypeAheadQueue as SharedTypeAheadQueue } from "../agent/service/type-ahead.js";
import type { SafeText } from "../lib/safe-text.js";
import type { InputResult } from "../tui/screen.js";
import { label as safeLabel } from "./views/format.js";

/** The queue rule moved to the shared service layer (web spec §1.3); re-exported for one release. */
export { turnFinished, type TurnOutcome } from "../agent/service/type-ahead.js";

/** Characters of a queued message shown under the status line. */
const PREVIEW_CHARS = 200;

/**
 * The TUI's type-ahead queue: the shared queue (agent/service/type-ahead.ts) plus the input-box wiring
 * and the sanitized previews for the live region.
 */
export class TypeAheadQueue extends SharedTypeAheadQueue {
  /** The oldest queued message as a submit, else whatever `read` (the input box) returns. */
  async next(read: () => Promise<InputResult>): Promise<InputResult> {
    const first = this.shift();
    return first === undefined ? read() : { kind: "submit", text: first };
  }

  /** One sanitized row per queued message, for the live region. */
  previews(): readonly SafeText[] {
    return queuePreviews(this.items());
  }
}

/** One sanitized row per queued message (the service's queue, oldest first), for the live region. */
export function queuePreviews(items: readonly string[]): readonly SafeText[] {
  return items.map((text) => safeLabel(text.replace(/\s+/gu, " "), PREVIEW_CHARS));
}
