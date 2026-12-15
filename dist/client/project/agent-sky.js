/** Draw one local frame inside the effort control. No URL, image data or readback. */
import { paintActivation } from "./agent-streaks.js";
const tau = Math.PI * 2;
export const clamp = (n) => Math.min(1, Math.max(0, n));
export const inset = 27;
export const center = 34;
const curve = (x) => .5 + .5 * Math.sin(x);
const rand = (seed) => {
    const x = Math.sin(seed * 27.846 + 185.37) * 16728.63;
    return x - Math.floor(x);
};
const dust = Array.from({ length: 136 }, (_, n) => ({
    u: rand(32 * n + 1), v: rand(32 * n + 2), size: rand(32 * n + 3), life: rand(32 * n + 4),
    angle: rand(32 * n + 5) * tau, hue: rand(32 * n + 6), anchor: rand(32 * n + 7),
}));
function dot(c, x, y, r, color) {
    c.fillStyle = color;
    c.beginPath();
    c.arc(x, y, r, 0, tau);
    c.fill();
}
function capsule(c, x, y, w, h) {
    c.beginPath();
    c.roundRect(x, y, w, h, Math.min(w, h) / 2);
}
function flare(c, x, y, w, h, color) {
    c.save();
    c.translate(x, y);
    c.scale(w, h);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, color);
    g.addColorStop(1, "transparent");
    c.fillStyle = g;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
}
function sparkle(c, x, y, r, color, scale = 1) {
    c.save();
    c.translate(x, y);
    c.scale(scale, 1);
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, -r);
    c.quadraticCurveTo(.12 * r, -r * .12, r, 0);
    c.quadraticCurveTo(.12 * r, r * .12, 0, r);
    c.quadraticCurveTo(-.12 * r, .12 * r, -r, 0);
    c.quadraticCurveTo(-.12 * r, -.12 * r, 0, -r);
    c.fill();
    c.restore();
}
/** The sky lives in track coordinates. The light cone and wake follow the hand. */
function stars(c, w, x, hue, s) {
    const { phase, impulse, peak, speed, trail, power, workflow } = s;
    const bright = clamp(power * .87 + workflow * .22 + impulse * .32);
    const y = center;
    const bound = w - 2 * inset;
    const count = Math.floor(36 + 75 * bright + 22 * peak);
    const stretch = Math.min(1.45, Math.abs(speed) * 1.7);
    const behind = trail - x;
    for (let i = 0; i < count; i++) {
        const p = dust[i];
        if (!p)
            continue;
        const side = phase * (.009 + .046 * p.life);
        const u = p.u + side + .29 * (x / w) * p.anchor;
        const px = 10 + (u - Math.floor(u)) * (w - 20);
        const d = px - x;
        const local = Math.exp(-Math.abs(d) / (72 + power * 54));
        const orbit = p.angle + phase * (.55 + p.anchor * 1.22);
        const py = y + (p.v - .5) * 43 + Math.sin(orbit) * (2.1 + local * 8 + impulse * 3.2);
        const filled = px < x;
        const alpha = (filled ? .79 : .17 + .32 * local) + local * .24 + peak * .16;
        const blink = .53 + .47 * curve(orbit * 2);
        const r = (.57 + Math.pow(p.size, 3) * (1.92 + 1.1 * bright)) * (.77 + .3 * blink);
        c.globalAlpha = clamp(alpha * (.62 + blink * .36) + local * stretch * .31);
        const tint = p.hue > .55 ? "#fff" : p.hue > .18 ? "#f1e1ff" : "#c9ddff";
        if (stretch > .039) {
            const size = (stretch * (1 + 17 * p.life) + Math.abs(behind) * .15) * (.36 + local);
            c.strokeStyle = tint;
            c.lineWidth = Math.max(.56, r * .64);
            c.lineCap = "round";
            c.globalAlpha *= .54;
            c.beginPath();
            c.moveTo(px, py);
            c.lineTo(px - Math.sign(speed) * size, py + (py - y) * .06);
            c.stroke();
            c.globalAlpha *= 1.6;
        }
        if (i % 13 === 1 && filled) {
            flare(c, px, py, 12, 10, "#f1deff60");
            sparkle(c, px, py, 2.4 + r * (1.3 + impulse), tint, 1.04 + stretch * .53);
        }
        else {
            if (p.size > .88 && filled)
                dot(c, px, py, r * 2.35, "#f9ebff25");
            dot(c, px, py, r, tint);
        }
    }
    c.globalAlpha = 1;
    // At the last real notch, the energy returns along the filled section.
    if (peak > .005) {
        const t = 1 - peak;
        const wave = x - t * bound * 1.28;
        flare(c, wave, y, 79, 51, "hsla(" + hue + ",95%,85%," + .52 * peak + ")");
        for (let i = 0; i < 32; i++) {
            const p = dust[i];
            if (!p)
                continue;
            const dx = x - 13 - (.2 + .8 * p.life) * Math.sqrt(t) * Math.min(403, bound);
            const dy = y + Math.sin(p.angle + t * 2) * (9 + 21 * t + p.v * 8);
            c.globalAlpha = clamp(peak * 1.92) * (.48 + .42 * p.u);
            sparkle(c, dx, dy, (1.9 + p.size * 3.8) * (.46 + peak), i % 4 ? "#fff" : "#ffdffb", 1 + peak * 1.64);
        }
        c.globalAlpha = 1;
    }
}
function handle(c, x, hue, s) {
    const { power, persistent, drag, peak, speed, workflow, impulse } = s;
    const transform = s.still ? 0 : Math.min(Math.abs(speed), .82);
    const r = 24.3 + drag * 1.26 + peak * .6;
    c.save();
    c.translate(x, center);
    c.scale(1 + transform * .105 - impulse * .043 + peak * .041, 1 - transform * .072 + impulse * .075);
    if (!s.still) {
        c.globalAlpha = .44 + .26 * power;
        flare(c, 0, 0, 46 + impulse * 13, 36, "hsla(" + hue + ",100%,81%,.95)");
        c.globalAlpha = 1;
    }
    c.shadowBlur = 6;
    c.shadowOffsetY = 2;
    c.shadowColor = "#12064b70";
    dot(c, 0, 0, r, "#fff");
    c.shadowBlur = 0;
    c.shadowOffsetY = 0;
    c.shadowColor = "transparent";
    const tint = "hsl(" + hue + ",72%," + (31 + 14 * power) + "%)";
    if (persistent) {
        c.beginPath();
        c.moveTo(0, 0);
        c.bezierCurveTo(5.4, -9.6, 14, -8, 14, 0);
        c.bezierCurveTo(14, 8, 5.4, 9.6, 0, 0);
        c.bezierCurveTo(-5.4, -9.6, -14, -8, -14, 0);
        c.bezierCurveTo(-14, 8, -5.4, 9.6, 0, 0);
        c.lineWidth = 3.1;
        c.lineCap = "round";
        c.strokeStyle = tint;
        c.stroke();
    }
    else if (workflow > .5) {
        // One source, three paths. The current level still controls the hue and position.
        c.lineWidth = 2.2;
        c.strokeStyle = tint;
        c.lineCap = "round";
        for (const lane of [-1, 0, 1]) {
            c.beginPath();
            c.moveTo(-10, 0);
            c.lineTo(-6, 0);
            c.bezierCurveTo(1, 0, -1, lane * 9, 6, lane * 9);
            c.lineTo(9, lane * 9);
            c.stroke();
            dot(c, 10, lane * 9, 2.4, tint);
        }
        dot(c, -10, 0, 2.6, tint);
    }
    else {
        c.rotate(speed * .26 - peak * .54);
        const r1 = 10.6 + power * 2 + impulse * 1.95;
        sparkle(c, -1.85, 1, r1, tint, .95);
        sparkle(c, 7.95, -7.76, 3.8 + workflow * 1.72, tint);
        if (power > .62 || workflow > .5)
            sparkle(c, 8.35, 8.02, 2.55, tint);
    }
    c.restore();
}
export function paintSky(c, w, s) {
    const { at, power, phase, workflow, impulse, trail } = s;
    const right = w - inset, span = right - inset;
    const x = inset + span * clamp(at);
    const h = 43, top = center - h / 2, bottom = top + h;
    const hue = 207 + 65 * Math.pow(power, .84) + workflow * 11;
    c.clearRect(0, 0, w, center * 2);
    c.save();
    flare(c, x, center, 89 + 40 * impulse, 42, "hsla(" + hue + ",98%,67%," + (.31 + .2 * power) + ")");
    capsule(c, 3, top, w - 6, h);
    c.fillStyle = "#32343e";
    c.fill();
    c.save();
    c.clip();
    const base = c.createLinearGradient(0, top, 0, bottom);
    base.addColorStop(0, "#242632");
    base.addColorStop(.68, "#313341");
    base.addColorStop(1, "#353949");
    c.fillStyle = base;
    c.fillRect(0, 0, w, 68);
    const g = c.createLinearGradient(2, top, Math.max(x, 52), bottom);
    g.addColorStop(0, "hsl(" + (hue - 9) + "," + (48 + 17 * power) + "%," + (32 + 5 * power) + "%)");
    g.addColorStop(.26, "hsl(" + (hue - 17) + ",58%,46%)");
    g.addColorStop(.68, "hsl(" + (hue - 6) + ",67%,52%)");
    g.addColorStop(1, "hsl(" + (hue + 6) + ",84%,65%)");
    c.fillStyle = g;
    c.fillRect(0, 0, x, 68);
    c.globalCompositeOperation = "screen";
    flare(c, x - 25, center - 5, 141 + Math.abs(x - trail), 43, "hsla(" + hue + ",91%,77%," + (.48 + .34 * impulse) + ")");
    if (!s.still) {
        flare(c, trail, center + 5, 95, 24, "hsla(" + (hue - 36) + ",100%,63%," + (.46 + .35 * impulse) + ")");
        // Interleaved bands inside the capsule. Opposing currents follow direction changes.
        for (let j = 0; j < 4; j++) {
            const tone = j % 2 ? hue + 33 : hue - 29;
            const pos = curve(phase * .33 + j * 1.7);
            const offset = curve(phase * .45 + j * 2.43);
            const reach = (.22 + pos * .62) * x;
            flare(c, reach, center + (offset - .5) * 46, 58 + pos * 78, 18 + offset * 11, "hsla(" + tone + ",85%,58%," + (.24 + .11 * power) + ")");
        }
        if (impulse > .018 || Math.abs(x - trail) > 1) {
            const behind = trail - x;
            for (let j = -2; j <= 2; j++) {
                c.strokeStyle = "rgba(251,240,255," + impulse * (.29 - .056 * Math.abs(j)) + ")";
                c.lineWidth = 1 + .8 * impulse;
                c.beginPath();
                c.moveTo(x, center);
                c.quadraticCurveTo(x + behind * .72, center + j * 7 + 6 * Math.cos(phase + j), x + behind * 1.6, center + j * 10);
                c.stroke();
            }
        }
        stars(c, w, x, hue, s);
    }
    for (let i = 0; i < s.count; i++) {
        const tx = inset + span * i / (s.count - 1);
        if (Math.abs(x - tx) > 29) {
            dot(c, tx, center, 3.2, tx < x ? "#fcf8ffb0" : "#ffffff55");
            if (tx > x)
                dot(c, tx, center, 1.6, "#191724a0");
        }
    }
    if (s.activation && !s.still)
        paintActivation(c, w, x, center, s.activation.mode, s.activation.progress);
    c.restore();
    capsule(c, 3.5, top + .5, w - 7, h - 1);
    c.lineWidth = 1;
    c.strokeStyle = "#f1edfc30";
    c.stroke();
    handle(c, x, hue, s);
    c.restore();
}
