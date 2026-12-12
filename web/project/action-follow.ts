/**
 * Which tab follows an `action` frame a card answer asked for (P49 `open-keys`, spec 2026-12-11 `open-models`):
 * only the tab that chose that answer, and only for a while after it did. Every other tab of the project
 * sees the frame too and stays where it is. Pure, for the tests.
 */

/** How long after the answer the stopped turn's `action` frame still moves this tab. */
export const ACTION_FOLLOW_MS = 60_000;

/** `answeredAt`: when this tab answered (performance.now()), undefined when it did not. */
export function followsAction(answeredAt: number | undefined, now: number): boolean {
  return answeredAt !== undefined && now - answeredAt <= ACTION_FOLLOW_MS;
}
