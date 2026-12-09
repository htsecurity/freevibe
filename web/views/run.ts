/** Whether a Chat rápido answer or a comparison is running, and how to stop it (Esc, Parar). */
let controllers: readonly AbortController[] = [];
let since = 0;
const listeners: ((running: boolean) => void)[] = [];

export function isRunning(): boolean {
  return controllers.length > 0 || since > 0;
}

export function runningSince(): number {
  return since;
}

export function onRunChange(listener: (running: boolean) => void): void {
  listeners.push(listener);
}

function notify(): void {
  for (const listener of listeners) listener(isRunning());
}

export function beginRun(): void {
  controllers = [];
  since = performance.now();
  notify();
}

/** A new abortable request inside the current run. */
export function runController(): AbortController {
  const controller = new AbortController();
  controllers = [...controllers, controller];
  return controller;
}

export function endRun(): void {
  controllers = [];
  since = 0;
  notify();
}

export function stopAll(): void {
  for (const controller of controllers) controller.abort();
}
