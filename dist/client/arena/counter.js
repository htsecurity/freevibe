/**
 * A number that glides to each new value (the lanes' $ counters): one animation frame loop per counter,
 * stopped once it arrives; with reduced motion it jumps. The text is set with textContent only.
 */
import { tween, TWEEN_MS } from "./model.js";
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export function createCounter(node, format, initial = 0) {
    let shown = initial;
    let from = initial;
    let target = initial;
    let changedAt = 0;
    let frame;
    node.textContent = format(initial);
    const step = (now) => {
        shown = tween(from, target, now - changedAt, TWEEN_MS);
        node.textContent = format(shown);
        frame = shown === target ? undefined : window.requestAnimationFrame(step);
    };
    return {
        set(value) {
            if (value === target)
                return;
            target = value;
            if (reducedMotion()) {
                shown = value;
                node.textContent = format(value);
                return;
            }
            from = shown;
            changedAt = performance.now();
            if (frame === undefined)
                frame = window.requestAnimationFrame(step);
        },
        refresh: () => { node.textContent = format(shown); },
        stop() {
            if (frame !== undefined)
                window.cancelAnimationFrame(frame);
            frame = undefined;
            shown = target;
            node.textContent = format(target);
        },
    };
}
