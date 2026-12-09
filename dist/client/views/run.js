/** Whether a Chat rápido answer or a comparison is running, and how to stop it (Esc, Parar). */
let controllers = [];
let since = 0;
const listeners = [];
export function isRunning() {
    return controllers.length > 0 || since > 0;
}
export function runningSince() {
    return since;
}
export function onRunChange(listener) {
    listeners.push(listener);
}
function notify() {
    for (const listener of listeners)
        listener(isRunning());
}
export function beginRun() {
    controllers = [];
    since = performance.now();
    notify();
}
/** A new abortable request inside the current run. */
export function runController() {
    const controller = new AbortController();
    controllers = [...controllers, controller];
    return controller;
}
export function endRun() {
    controllers = [];
    since = 0;
    notify();
}
export function stopAll() {
    for (const controller of controllers)
        controller.abort();
}
