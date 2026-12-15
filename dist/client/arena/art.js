/** A small vector instrument panel. The same geometry is used on the downloadable print. */
export function surface(canvas, type, tone, phase = 0) {
    const ctx = canvas.getContext("2d");
    if (!ctx)
        return;
    const w = canvas.width, h = canvas.height;
    const ink = type === 0 ? "#0f0926" : "#1d0f09";
    const top = type === 0 ? "#5121ac" : "#ba3820";
    const light = type === 0 ? "#b1edff" : "#ffda79";
    const back = ctx.createLinearGradient(0, 0, w * .84, h);
    back.addColorStop(0, ink);
    back.addColorStop(.58, top);
    back.addColorStop(1, ink);
    ctx.fillStyle = back;
    ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.scale(w / 960, h / 420);
    ctx.fillStyle = "#ffffff30";
    for (let x = 20; x < 960; x += 24)
        for (let y = 18; y < 420; y += 24)
            ctx.fillRect(x, y, 2, 2);
    if (type === 0) {
        for (let k = 0; k < 48; k++) {
            ctx.beginPath();
            for (let x = 0; x <= 960; x += 4) {
                const f = x / 960;
                const swell = Math.sin(Math.PI * f) ** 2;
                const arc = Math.sin(f * (9 + tone * 1.18) - phase * 7 - k * .068) * 112 + Math.cos(f * 6 + k * .06) * 47;
                const y = 192 + (k - 23) * 2.8 + swell * arc;
                ctx.lineTo(x, y);
            }
            ctx.strokeStyle = "hsla(" + (185 + 2.8 * k) + ",98%,79%," + (.48 + k / 128) + ")";
            ctx.lineWidth = k % 7 === 0 ? 3.2 : 1.35;
            ctx.stroke();
        }
    }
    else {
        ctx.translate(480, 210);
        for (let k = 0; k < 76; k++) {
            const t = k / 76;
            ctx.beginPath();
            ctx.ellipse((t - .5) * 520, Math.sin(t * (6 + tone * .46) + phase * 5) * 38, 92 + Math.sin(phase * 9 + k / 9) * 32, 152, (t - .5) * 1.8 + phase, 0, 2 * Math.PI);
            ctx.strokeStyle = "hsla(" + (8 + 50 * t) + ",100%,72%," + (.44 + .45 * t) + ")";
            ctx.lineWidth = k % 8 ? 1.4 : 3.2;
            ctx.stroke();
        }
        ctx.translate(-480, -210);
    }
    ctx.fillStyle = light;
    for (const x of [30, 930])
        for (const y of [28, 392]) {
            ctx.fillRect(x - 9, y - 1, 18, 2);
            ctx.fillRect(x - 1, y - 9, 2, 18);
        }
    ctx.restore();
}
export function printCard(canvas, choice, title, label, count, code) {
    canvas.width = 1080;
    canvas.height = 1350;
    const ctx = canvas.getContext("2d");
    if (!ctx)
        return;
    ctx.fillStyle = "#100d19";
    ctx.fillRect(0, 0, 1080, 1350);
    const print = (text, y, size, colour, family = '"Space Grotesk",sans-serif') => {
        ctx.font = "500 " + size + "px " + family;
        ctx.fillStyle = colour;
        ctx.fillText(text, 70, y, 936);
    };
    print("freevibe    /    Arena", 118, 54, "#f5eeff");
    print(code, 198, 38, "#c8a9ff", '"DM Mono", monospace');
    const field = document.createElement("canvas");
    field.width = 1440;
    field.height = 660;
    surface(field, choice % 2, choice + 1);
    ctx.drawImage(field, 0, 250, 1080, 500);
    print(title, 852, 66, "#f5eeff");
    print(label, 1002, 126, "#ffcf65");
    print(count, 1080, 44, "#f5eeff");
    ctx.fillStyle = "#564d65";
    ctx.fillRect(70, 1160, 940, 2);
    print("github.com/htsecurity/freevibe", 1260, 46, "#cfadff", '"DM Mono", monospace');
}
