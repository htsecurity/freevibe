/** How often the thinking/waiting status redraws its elapsed time. */
export const STATUS_TICK_MS = 1_000;
/**
 * Line mode prints its progress instead of redrawing it, so it asks for the status far less often:
 * one "waiting for … · 15 s" line at most every 15 seconds (a screen reader reads each one aloud).
 */
export const LINE_STATUS_TICK_MS = 15_000;

/**
 * Re-renders every second while `spinning()` holds, so "pensando… · 12 s" keeps counting between agent
 * events. Returns the stop function; call it in a `finally`. The timer never keeps the process alive.
 */
export function startStatusTicker(render: () => void, spinning: () => boolean, intervalMs = STATUS_TICK_MS): () => void {
  const timer = setInterval(() => {
    if (spinning()) render();
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
