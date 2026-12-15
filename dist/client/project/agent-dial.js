import { el, icon } from "../dom.js";
import { clickMode } from "./agent-click.js";
import { createSignal, settle } from "./agent-light.js";
/** A native range handles dragging, keyboard controls and assistive tech. Tick labels are shortcuts. */
export function dial(kind, label, values, initial, title, change, options) {
    const section = options?.client ? "acp" : "agent";
    const id = `${section}-${kind}-slider`;
    const steps = [undefined, ...values];
    const name = el("label", { for: id, text: label });
    const status = el("strong", { "aria-hidden": "true" });
    const reset = el("button", { type: "button", className: "dial-reset", title: options?.reset, "aria-label": options?.reset }, [icon("effortReset")]);
    const model = el("span", { className: "dial-caption", text: options?.model });
    const badge = el("span", { className: "dial-bolt", "aria-hidden": "true" }, [icon("effortBolt")]);
    const heading = el("div", { className: "dial-heading" }, kind === "speed" ? [name, status] : [
        badge,
        el("div", { className: "dial-level" }, [name, status, model]),
        reset,
    ]);
    const bar = el("progress", { max: values.length, value: 0, "aria-hidden": "true" });
    const range = el("input", { id, type: "range", min: 0, max: values.length, step: 1, "aria-describedby": options?.client ? undefined : "agent-model-hint" });
    const ticks = el("div", { className: "dial-ticks", "aria-hidden": "true" });
    const signal = kind === "effort" ? createSignal(range, steps.length, choose) : undefined;
    const track = el("div", { className: "dial-track" }, [bar, ticks, signal?.canvas, range]);
    const legend = el("div", { className: "dial-legend" });
    const panel = el("div", { id: `${section}-${kind}s`, className: `agent-dial dial-${kind}`, dataset: { count: String(steps.length) } }, [heading, track, legend]);
    function choose(index, trusted = false) { range.valueAsNumber = index; select(true, trusted); }
    reset.addEventListener("click", () => { choose(0); range.focus({ preventScroll: true }); });
    const labels = steps.map((value, index) => {
        ticks.append(el("i"));
        const button = el("button", { type: "button", tabindex: -1, text: title(value), title: title(value), dataset: { [kind]: value ?? "default" } });
        button.addEventListener("click", event => {
            choose(index, event.isTrusted);
            range.focus({ preventScroll: true });
        });
        legend.append(button);
        return button;
    });
    let last = 0;
    let workflow = false;
    function activeMode(index) {
        const value = steps[index];
        if (!value)
            return;
        const id = value.toLowerCase();
        if (id === "persistent" || id === "ultracode")
            return id;
        // Some ACP catalogs use opaque values and a separate display name.
        if (options?.client) {
            const caption = title(value).trim().toLowerCase();
            if (caption === "persistent" || caption === "persistente")
                return "persistent";
            if (caption === "ultracode")
                return "ultracode";
        }
        return;
    }
    function draw(motion) {
        if (signal) {
            // Use only an advertised level or an enabled Claude workflow, never the final notch by itself.
            const mode = workflow ? "ultracode" : activeMode(last);
            if (panel.dataset.mode !== mode) {
                if (mode)
                    panel.dataset.mode = mode;
                else
                    delete panel.dataset.mode;
                badge.replaceChildren(icon(mode === "ultracode" ? "effortSplit" : mode === "persistent" ? "effortLoop" : "effortBolt"));
                if (motion)
                    settle(badge, [{ transform: "scale(.72)", opacity: .4 }, { transform: "scale(1.2)", offset: .52 }, { transform: "scale(1)" }], 420);
            }
            signal.update(last, mode, motion);
        }
        if (!signal && motion) {
            const current = ticks.children[last];
            if (current instanceof HTMLElement)
                settle(current, [{ transform: "scale(1)", opacity: .8 }, { transform: "scale(3.8)", opacity: .24, offset: .69 }, { transform: "scale(4.5)", opacity: 0 }], 390);
        }
    }
    if (signal)
        panel.addEventListener("agent-mode", event => {
            const active = panel.parentElement?.dataset.workflow === "true";
            if (active !== workflow) {
                workflow = active;
                draw(!active || (event instanceof CustomEvent && event.detail === true));
            }
        });
    function select(notify = true, trusted = false) {
        const index = range.valueAsNumber;
        const value = steps[index];
        const text = title(value);
        range.setAttribute("aria-valuetext", text);
        status.textContent = text;
        bar.value = index;
        panel.dataset.value = value ?? "default";
        labels.forEach((button, i) => {
            button.setAttribute("aria-pressed", String(i === index));
            ticks.children[i]?.classList.toggle("reached", i <= index);
        });
        const direction = index > last ? 1 : -1;
        if (trusted && signal && index !== last && value) {
            // A named mode can itself occupy the final notch. Emit only one cue.
            const mode = activeMode(index);
            const level = value.toLowerCase();
            const peak = level === "max" || /^(max|máximo)$/iu.test(text)
                || (index === values.length && !/^(?:off|none|disabled|auto|default|standard|minimal|min|low|medium)$/u.test(level));
            if (mode)
                clickMode(mode);
            else if (peak)
                clickMode("max");
        }
        last = index;
        panel.dataset.intensity = String(Math.round(index / values.length * 6));
        draw(notify);
        if (notify)
            settle(status, [
                { transform: "translateY(" + 5 * direction + "px)", opacity: .64 },
                { transform: "translateY(-.6px)", opacity: 1, offset: .75 },
                { transform: "translateY(0)", opacity: 1 },
            ], 245);
        if (notify)
            change(value);
    }
    range.valueAsNumber = Math.max(0, steps.indexOf(initial));
    range.addEventListener("input", event => select(true, event.isTrusted));
    select(false);
    return panel;
}
