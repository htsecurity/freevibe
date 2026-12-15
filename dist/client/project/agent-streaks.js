export const duration = { ultracode: 1320, persistent: 1540 };
const tau = Math.PI * 2;
const cap = (v) => Math.min(1, Math.max(0, v));
const ease = (lo, hi, t) => {
    const x = cap((t - lo) / (hi - lo));
    return x * x * (3 - 2 * x);
};
function glow(c, x, y, w, h, ink) {
    c.save();
    c.translate(x, y);
    c.scale(w, h);
    const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, ink);
    g.addColorStop(1, "transparent");
    c.fillStyle = g;
    c.fillRect(-1, -1, 2, 2);
    c.restore();
}
function star(c, x, y, power) {
    glow(c, x, y, 32 * power, 17 * power, "#c0caffb3");
    c.save();
    c.translate(x, y);
    c.scale(power, power);
    c.beginPath();
    c.moveTo(-14, 0);
    c.quadraticCurveTo(-1, -.8, 0, -6.8);
    c.quadraticCurveTo(1, -.8, 14, 0);
    c.quadraticCurveTo(1, .8, 0, 6.8);
    c.quadraticCurveTo(-1, .8, -14, 0);
    c.fillStyle = "#fff";
    c.fill();
    c.beginPath();
    c.arc(0, 0, 2.4, 0, tau);
    c.fill();
    c.restore();
}
function neon(c, tonal, weight) {
    c.lineWidth = weight + 8;
    c.strokeStyle = "#9183ff1e";
    c.stroke();
    c.lineWidth = weight + 3;
    c.strokeStyle = "#c6bdff42";
    c.stroke();
    c.lineWidth = weight;
    c.strokeStyle = tonal;
    c.stroke();
}
// Three staggered paths leave the thumb, split, then carry one signal back together.
function branches(c, w, x, t) {
    const inPulse = ease(0, .12, t), outPulse = 1 - ease(.78, 1, t);
    const gap = 12.4 * inPulse * outPulse;
    for (const sign of [-1, 1]) {
        const room = (sign < 0 ? x : w - x) - 12;
        if (room <= 34)
            continue;
        c.save();
        c.translate(x, 0);
        c.scale(sign, 1);
        const length = room - 19;
        c.translate(19, 0);
        const distance = (u) => length * u;
        const branch = (u) => ease(.08, .27, u) * (1 - ease(.74, .93, u));
        const head = ease(-.04, .68, t), tail = ease(.48, 1, t);
        glow(c, length * (.15 + .75 * t), 0, length * .74, 38, "#9d99ff65");
        for (const side of [-1, 1, 0]) {
            const start = Math.min(head, tail);
            const path = (from, to, drift = 0) => {
                c.beginPath();
                for (let i = 0; i <= 52; i++) {
                    const u = from + (to - from) * i / 52;
                    c.lineTo(distance(u), side * gap * branch(u) + drift * Math.sin(u * Math.PI));
                }
            };
            // The soft line stays behind the tips, like an afterimage on brushed metal.
            path(start, head);
            neon(c, side === 0 ? "#f6f7ffd0" : "#dbd2ffce", 1.3);
            path(start, head, (side || 1) * 2.5);
            c.strokeStyle = "#d2e6ff5e";
            c.lineWidth = .8;
            c.stroke();
            const f = cap((t - .05 - .05 * (side + 1)) / .62);
            const tip = .5 - .5 * Math.cos(Math.PI * f);
            if (f > 0 && f < 1) {
                const back = Math.max(start, tip - .22);
                path(back, tip);
                neon(c, "#ffffff", 2.3);
                star(c, distance(tip), side * gap * branch(tip), .85 + .28 * Math.sin(f * Math.PI));
            }
            // A second fine pulse resolves all three paths into one point.
            if (t > .36 && t < .96) {
                const u = (t - .36) / .6;
                if (u > start) {
                    path(Math.max(start, u - .1), u);
                    c.lineWidth = 1.6;
                    c.strokeStyle = "#ffffff";
                    c.stroke();
                    c.beginPath();
                    c.arc(distance(u), side * gap * branch(u), 2.1, 0, tau);
                    c.fillStyle = "#fff";
                    c.fill();
                }
            }
        }
        const hit = 1 - cap(Math.abs(t - .76) / .19);
        if (hit > 0)
            star(c, length * .96, 0, hit * 1.41);
        c.restore();
    }
}
// Two lights trace a continuous figure eight. Re-stroke the front arm at the
// crossing so the pair reads as one woven loop even on a narrow phone.
function infinity(c, w, x, t) {
    const reveal = ease(.02, .31, t);
    const fold = ease(.72, .975, t);
    const open = reveal * (1 - fold);
    const target = x > w * .5 ? (x + 4) * .5 : (x + w - 4) * .5;
    const radius = Math.min(76, Math.abs(x - target) - 22);
    if (radius < 6)
        return;
    const pivot = x + (target - x) * open;
    c.save();
    c.translate(pivot, 0);
    const rx = radius * open * (1 + .035 * Math.sin(t * tau * 2.35)), ry = 14.1 * open;
    const px = (u) => rx * Math.sin(u * tau);
    const py = (u) => ry * Math.sin(u * tau * 2);
    const path = (a, b, steps, offset = 0) => {
        c.beginPath();
        for (let i = 0; i <= steps; i++) {
            const u = a + (b - a) * i / steps;
            c.lineTo(px(u), py(u) + offset * Math.sin(u * tau));
        }
    };
    glow(c, 0, 0, rx * 1.72, 34, "#9984fc86");
    const drawn = ease(0, .44, t) * .5;
    for (const origin of [.25, .75]) {
        path(origin, origin + drawn, 84);
        neon(c, "#eceaffd9", 2.1);
        path(origin, origin + drawn, 76, 3.8);
        c.lineWidth = .84;
        c.strokeStyle = "#e8e7ffad";
        c.stroke();
    }
    if (drawn > .33) {
        const depth = c.createLinearGradient(-13, 0, 13, 0);
        depth.addColorStop(0, "#17102c00");
        depth.addColorStop(.5, "#17102cec");
        depth.addColorStop(1, "#17102c00");
        path(-.042, .042, 12);
        c.lineWidth = 6;
        c.strokeStyle = depth;
        c.stroke();
        path(-.08, .08, 24);
        c.lineWidth = 2.1;
        c.strokeStyle = "#f3f2ff";
        c.stroke();
    }
    for (const origin of [.25, .75]) {
        const lead = origin + (t < .44 ? drawn : .5 + (t - .44) * 1.48);
        path(lead - .127, lead, 35);
        neon(c, "#ffffff", 2.5);
        star(c, px(lead), py(lead), 1.04);
        for (let i = 0; i < 16; i++) {
            const u = lead - .009 * i;
            c.beginPath();
            c.arc(px(u), py(u) + Math.sin(i * 37 + t * tau) * i * .38, (16 - i) * .077, 0, tau);
            c.fillStyle = "#f1fbffcb";
            c.fill();
        }
    }
    c.restore();
}
export function paintActivation(c, w, x, y, mode, t) {
    const level = ease(0, .12, t) * (1 - ease(.81, 1, t));
    if (level <= 0)
        return;
    c.save();
    c.translate(0, y);
    c.globalAlpha = level;
    c.globalCompositeOperation = "source-over";
    c.fillStyle = mode === "persistent" ? "#09061ec9" : "#0b0c1db5";
    c.fillRect(0, -24, w, 48);
    c.lineJoin = "round";
    c.lineCap = "round";
    // A brief corona around the moving handle; no full-screen flash.
    glow(c, x, 0, 92, 37, "#c3c4ff7a");
    if (mode === "persistent")
        infinity(c, w, x, t);
    else
        branches(c, w, x, t);
    c.restore();
}
