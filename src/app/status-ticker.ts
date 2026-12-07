/** How often the thinking/waiting status redraws its elapsed time. */
export const STATUS_TICK_MS = 1_000;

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
