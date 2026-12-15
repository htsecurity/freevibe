import { el } from "../dom.js";
import { center, clamp, inset, paintSky } from "./agent-sky.js";
import { duration } from "./agent-streaks.js";
/**
 * The native range owns the discrete accessible value. While a pointer is held
 * its visible knob follows the exact position. No request or persistence here.
 */
export function createSignal(range, count, choose) {
    const canvas = el("canvas", { className: "effort-sky", "aria-hidden": "true" });
    const ctx = canvas.getContext("2d");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    const contrast = matchMedia("(forced-colors: active)");
    const sky = {
        at: 0, power: 0, count, phase: 0, impulse: 0, peak: 0, speed: 0, trail: inset,
        drag: 0, workflow: 0, persistent: false, still: reduce.matches,
    };
    let width = 0, scale = 1, index = 0, target = 0, velocity = 0;
    let frame = 0, last = 0, until = 0, impact = -9999, crest = -9999;
    let workflow = false, started = 0;
    function clearActivation() {
        if (!sky.activation)
            return;
        sky.activation = undefined;
        delete canvas.dataset.activation;
    }
    let pointer = null, offset = 0, original = 0;
    let dialog = null;
    let closed = false;
    const max = count - 1;
    const position = () => inset + Math.max(0, width - 2 * inset) * sky.at;
    const passive = () => !ctx || contrast.matches;
    const paint = () => {
        if (!ctx || width <= 2 * inset || contrast.matches)
            return;
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        paintSky(ctx, width, sky);
    };
    function rest() {
        cancelAnimationFrame(frame);
        frame = 0;
        clearActivation();
        velocity = sky.speed = sky.impulse = sky.peak = 0;
        sky.at = target;
        sky.power = target;
        sky.workflow = Number(workflow);
        sky.drag = pointer === null || sky.still ? 0 : 1;
        sky.trail = position();
        canvas.dataset.motion = sky.still ? "reduced" : "rest";
        paint();
    }
    function resize() {
        const next = canvas.clientWidth;
        const density = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
        if (next <= 2 * inset || closed || (width === next && scale === density))
            return;
        width = next;
        scale = density;
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(2 * center * scale);
        sky.trail = position();
        paint();
    }
    function animate(now) {
        frame = 0;
        if (closed || !canvas.isConnected || (dialog && !dialog.open))
            return stop();
        if (passive() || sky.still || document.hidden || now >= until)
            return rest();
        const dt = Math.max(.002, Math.min(.035, (now - last) / 1000));
        last = now;
        const before = sky.at;
        if (pointer !== null) {
            sky.at = target;
            velocity = 0;
        }
        else {
            // Critically controlled spring with a short overshoot; substeps keep slow machines stable.
            const iterations = Math.ceil(dt / .006), step = dt / iterations;
            for (let i = 0; i < iterations; i++) {
                velocity += ((target - sky.at) * 610 - 34 * velocity) * step;
                sky.at += velocity * step;
                if (sky.at > 1 || sky.at < 0) {
                    sky.at = clamp(sky.at);
                    velocity *= -.26;
                }
            }
        }
        const instantaneous = Math.min(1, Math.max(-1, (sky.at - before) / dt * .32));
        sky.speed += (instantaneous - sky.speed) * (1 - Math.exp(-dt * 17));
        sky.power += (sky.at - sky.power) * (1 - Math.exp(-dt * 19));
        sky.workflow += (Number(workflow) - sky.workflow) * (1 - Math.exp(-dt * 16));
        sky.drag += (Number(pointer !== null) - sky.drag) * (1 - Math.exp(-dt * 25));
        sky.trail += (position() - sky.trail) * (1 - Math.exp(-dt * 9.6));
        const a = clamp((now - impact) / 505);
        sky.impulse = (1 - a) ** 2 * (.68 + .46 * Math.sin(a * Math.PI * 2.7));
        sky.peak = (1 - clamp((now - crest) / 1010)) ** 2;
        if (sky.activation) {
            sky.activation.progress = clamp((now - started) / duration[sky.activation.mode]);
            if (sky.activation.progress >= 1)
                clearActivation();
        }
        const settling = clamp((until - now) / 570);
        sky.phase += dt * (1.68 + 2.35 * sky.power + Math.abs(sky.speed) * 4 + sky.impulse * 3.4) * settling;
        paint();
        frame = requestAnimationFrame(animate);
    }
    function wake(ms) {
        if (closed)
            return;
        if (passive() || sky.still || document.hidden) {
            rest();
            return;
        }
        const now = performance.now();
        until = Math.max(until, now + ms);
        if (!frame) {
            last = now - 8;
            canvas.dataset.motion = "active";
            frame = requestAnimationFrame(animate);
        }
    }
    function update(value, mode, motion) {
        const edge = value === max && index !== max;
        const previous = workflow ? "ultracode" : sky.persistent ? "persistent" : undefined;
        const changed = index !== value || previous !== mode;
        index = value;
        sky.persistent = mode === "persistent";
        workflow = mode === "ultracode";
        if (pointer === null)
            target = value / max;
        if (!motion || closed) {
            rest();
            return;
        }
        const now = performance.now();
        if (changed)
            impact = now;
        // No loop on reopen. A gesture can replace a cue, never queue up another one.
        if (mode !== previous) {
            clearActivation();
            if (mode && !sky.still && !passive() && !document.hidden) {
                started = now;
                sky.activation = { mode, progress: 0 };
                canvas.dataset.activation = mode;
            }
        }
        if (edge || (changed && workflow && value === max))
            crest = now;
        wake(sky.activation && started === now ? duration[sky.activation.mode] + 95 : edge ? 1570 : 995);
    }
    function follow(e) {
        const bounds = range.getBoundingClientRect();
        const u = clamp((e.clientX - bounds.left - inset - offset) / Math.max(1, bounds.width - 2 * inset));
        const i = Math.round(u * max);
        target = u;
        if (i !== index)
            choose(i, e.isTrusted);
        wake(930);
    }
    function release(cancel = false) {
        if (pointer === null)
            return;
        const id = pointer;
        pointer = null;
        if (range.hasPointerCapture(id))
            range.releasePointerCapture(id);
        if (cancel && index !== original) {
            choose(original);
            clearActivation();
        }
        target = index / max;
        if (!cancel && target === 1 && sky.at > .94) {
            velocity = -1.24;
            crest = performance.now();
        }
        impact = performance.now();
        wake(target === 1 ? 1590 : 925);
    }
    range.addEventListener("pointerdown", e => {
        if (!e.isPrimary || e.button !== 0 || passive() || closed || pointer !== null)
            return;
        e.preventDefault();
        range.focus({ preventScroll: true });
        resize();
        original = index;
        pointer = e.pointerId;
        range.setPointerCapture(pointer);
        const delta = e.clientX - range.getBoundingClientRect().left - position();
        offset = Math.abs(delta) < 19 ? delta : 0;
        impact = performance.now();
        follow(e);
    });
    range.addEventListener("pointermove", e => { if (e.pointerId === pointer)
        follow(e); });
    range.addEventListener("pointerup", e => { if (e.pointerId === pointer) {
        follow(e);
        release();
    } });
    range.addEventListener("lostpointercapture", e => { if (e.pointerId === pointer)
        release(); });
    range.addEventListener("pointercancel", e => { if (e.pointerId === pointer)
        release(true); });
    range.addEventListener("keydown", () => { if (pointer !== null)
        release(); });
    const resizeObserver = new ResizeObserver(resize);
    const lifecycle = new AbortController();
    const opts = { signal: lifecycle.signal };
    function stop() {
        if (closed)
            return;
        closed = true;
        clearActivation();
        resizeObserver.disconnect();
        lifecycle.abort();
        cancelAnimationFrame(frame);
        frame = 0;
        canvas.dataset.motion = "closed";
    }
    function sync() {
        sky.still = reduce.matches;
        range.parentElement?.classList.toggle("native-rail", passive());
        resize();
        rest();
    }
    queueMicrotask(() => {
        if (!canvas.isConnected || closed)
            return;
        dialog = canvas.closest("dialog");
        dialog?.addEventListener("close", stop, opts);
        canvas.closest(".agent-dial")?.addEventListener("dial-dispose", stop, opts);
        reduce.addEventListener("change", sync, opts);
        contrast.addEventListener("change", sync, opts);
        document.addEventListener("visibilitychange", rest, opts);
        resizeObserver.observe(canvas);
        // A legacy Ultracode toggle replaces the entire slider in the same event.
        // Preserve only an explicit activation that happened before this microtask.
        if (frame && sky.activation)
            resize();
        else
            sync();
    });
    return { canvas, update };
}
export function disposeDials(root) {
    for (const old of root.querySelectorAll(".agent-dial"))
        old.dispatchEvent(new Event("dial-dispose"));
}
/** Repeated inputs cancel, never stack. */
export function settle(node, keyframes, duration = 310) {
    node.getAnimations().forEach(motion => motion.cancel());
    if (!node.isConnected || matchMedia("(prefers-reduced-motion: reduce)").matches)
        return;
    node.animate(keyframes, { duration, easing: "cubic-bezier(.2,.7,.25,1)" });
}
