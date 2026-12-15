import { el, icon } from "../dom.js";
import { lang } from "../i18n.js";
import { storageGet, storageSet } from "../storage.js";
const preference = "freevibe.dial.clicks";
let enabled = storageGet(preference) !== "off";
let context;
let idle;
let generation = 0;
// One small mechanical strike with three voicings. The soft body decays more
// slowly than the contact noise. Fixed seed and sample rate keep the sound
// consistent on different audio devices. No files, network or audio input.
function strike(ctx, kind) {
    const hz = 48000;
    const buffer = ctx.createBuffer(1, Math.round(.089 * hz), hz);
    const data = buffer.getChannelData(0);
    const pitch = kind === "persistent" ? .79 : kind === "ultracode" ? 1.18 : 1;
    let seed = 93741, soft = 0, body = 0, peak = .001;
    for (let i = 0; i < data.length; i++) {
        const t = i / hz;
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        soft += .47 * (seed / 2147483648 - 1 - soft);
        body += .14 * (soft - body);
        const impact = (soft - body) * 1.9 * Math.exp(-t * 625);
        const a = 2 * Math.PI * pitch * (t + .00082 * (1 - Math.exp(-810 * t)));
        const snap = .33 * Math.sin(2661 * a) * Math.exp(-t * 634)
            + .28 * Math.sin(1288 * a) * Math.exp(-t * 329);
        const shell = .47 * Math.sin(648 * a) * Math.exp(-t * 203)
            + .31 * Math.sin(413 * a) * Math.exp(-t * 166)
            + .44 * Math.sin(218 * a) * Math.exp(-t * 99);
        data[i] = Math.tanh((impact + snap + shell + .6 * body * Math.exp(-t * 135))
            * (1 - Math.exp(-t * 8700))) * Math.min(1, (data.length - i - 1) / 220);
        peak = Math.max(peak, Math.abs(data[i] ?? 0));
    }
    for (let i = 0; i < data.length; i++)
        data[i] = (data[i] ?? 0) * (.255 / peak);
    return buffer;
}
function stop() {
    generation++;
    window.clearTimeout(idle);
    const ctx = context;
    context = undefined;
    if (ctx && ctx.state !== "closed")
        void ctx.close().catch(() => { });
}
// Called at the user's change, never while rendering, restoring or applying.
export function clickMode(kind) {
    if (!enabled || document.hidden || !window.AudioContext)
        return;
    const ticket = ++generation;
    try {
        const ctx = context ??= new AudioContext({ latencyHint: "interactive", sampleRate: 48000 });
        window.clearTimeout(idle);
        idle = window.setTimeout(stop, 2500);
        const play = () => {
            if (ticket !== generation || ctx.state !== "running" || document.hidden)
                return;
            const source = ctx.createBufferSource();
            source.buffer = strike(ctx, kind);
            source.connect(ctx.destination);
            source.onended = () => source.disconnect();
            source.start();
        };
        // Cold audio-device negotiation is synchronous in Chromium. A running
        // context is still in the initiating gesture even after a slow open.
        // Only expire an asynchronous resume, never a fresh synchronous click.
        if (ctx.state === "running")
            play();
        else {
            const requested = performance.now();
            void ctx.resume().then(() => {
                if (performance.now() - requested < 250)
                    play();
            }).catch(() => { });
        }
    }
    catch { /* Playback is optional. The selector still works without an audio device. */ }
}
const controls = new Set();
function refresh() {
    const es = lang() === "es";
    for (const button of controls) {
        button.setAttribute("aria-label", es ? "Sonido del selector" : "Selector sounds");
        button.setAttribute("aria-pressed", String(enabled));
        button.title = enabled ? (es ? "Silenciar clics del selector" : "Mute selector clicks")
            : (es ? "Activar clics del selector" : "Enable selector clicks");
        button.replaceChildren(icon(enabled ? "dialSound" : "dialMuted"));
    }
}
export function addSoundSwitch(dialog) {
    if (!window.AudioContext)
        return;
    const button = el("button", { type: "button", className: "icon-btn icon-btn-lg dial-sound" });
    button.addEventListener("click", event => {
        if (!event.isTrusted)
            return;
        enabled = !enabled;
        if (!enabled)
            stop();
        storageSet(preference, enabled ? "on" : "off");
        refresh();
    });
    if (!controls.size) {
        window.addEventListener("pagehide", stop);
        window.addEventListener("storage", event => {
            if (event.key !== preference)
                return;
            enabled = event.newValue !== "off";
            if (!enabled)
                stop();
            refresh();
        });
    }
    controls.add(button);
    dialog.querySelector("header h2")?.after(button);
    dialog.addEventListener("toggle", refresh);
    refresh();
}
