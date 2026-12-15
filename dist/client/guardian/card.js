import { el } from "../dom.js";
// Canvas receives aggregate counts or a fixed public puzzle. Never project text, IDs, dates,
// filenames, model details, test inputs, output prices, prompts or user-defined strings.
export function totals(files, items, partial) {
    let tests = 0, bounds = 0;
    for (const { rule } of items) {
        if (rule === "boundary")
            bounds++;
        else if (rule.startsWith("test-") || ["assertions-down", "expected-changed", "tautology", "frozen-test"].includes(rule))
            tests++;
    }
    return { files, tests, bounds, other: items.length - tests - bounds, partial };
}
function paint(canvas, lang, counts, answer, logo) {
    canvas.width = 1080;
    canvas.height = 1350;
    const g = canvas.getContext("2d");
    if (!g)
        throw new Error("Missing canvas");
    const es = lang === "es";
    const text = (a, b) => es ? a : b;
    const ink = "#101113", silver = "#dfdfe2", paper = "#fafafa", orange = "#ffad79";
    const words = [];
    const type = (s, x, y, size, fill, width, mono = false, align = "left") => {
        words.push(s);
        g.font = "500 " + size + 'px "' + (mono ? "DM Mono" : "Space Grotesk") + '", sans-serif';
        g.textAlign = align;
        g.fillStyle = fill;
        g.fillText(s, x, y, width);
    };
    const rect = (x, y, w, h, r, color) => {
        g.beginPath();
        g.roundRect(x, y, w, h, r);
        g.fillStyle = color;
        g.fill();
    };
    const light = g.createRadialGradient(914, 297, 21, 852, 511, 1192);
    light.addColorStop(0, "#44464b");
    light.addColorStop(.51, "#242527");
    light.addColorStop(1, "#08090a");
    g.fillStyle = light;
    g.fillRect(0, 0, 1080, 1350);
    for (let n = 1; n < 26; n++) {
        g.strokeStyle = n % 4 ? "#dcdfe014" : "#f7f8ff30";
        g.lineWidth = 2;
        g.beginPath();
        g.ellipse(919, 612, 325 + n * 26, 283 + n * 19, -.84, 0, Math.PI * 2);
        g.stroke();
    }
    g.drawImage(logo, 79, 59, 347, 89);
    words.push("freevibe");
    type(text("GUARDIÁN", "GUARDIAN"), 1003, 117, 34, silver, 380, true, "right");
    const caption = counts
        ? [text("Antes de aceptar", "Before you accept"), text("los cambios.", "the changes.")]
        : answer
            ? [text("El fallo está", "The bug is"), text("en los 50 €.", "right at €50.")]
            : [text("¿A qué pedido", "Which order"), text("le cobran de más?", "gets overcharged?")];
    type(caption[0] ?? "", 74, 287, 100, paper, 929);
    type(caption[1] ?? "", 74, 394, 100, answer ? orange : silver, 929);
    // A torn thermal receipt, with a different footer for incomplete reviews.
    g.beginPath();
    g.moveTo(75, 475);
    for (let i = 0; i < 62; i++) {
        g.lineTo(75 + 15 * i + 7.5, 466);
        g.lineTo(75 + (i + 1) * 15, 475);
    }
    g.lineTo(1005, 1126);
    for (let i = 0; i < 62; i++) {
        g.lineTo(1005 - 15 * i - 7.5, 1136);
        g.lineTo(1005 - (i + 1) * 15, 1126);
    }
    g.closePath();
    g.fillStyle = paper;
    g.fill();
    const divider = (y) => {
        g.strokeStyle = "#ac9e98";
        g.lineWidth = 3;
        g.setLineDash([12, 10]);
        g.beginPath();
        g.moveTo(130, y);
        g.lineTo(950, y);
        g.stroke();
        g.setLineDash([]);
    };
    if (counts) {
        const n = counts.tests + counts.bounds + counts.other;
        type(text("REVISIÓN LOCAL", "LOCAL REVIEW"), 132, 565, 38, "#434549", 504, true);
        type(String(counts.files) + text(counts.files === 1 ? " archivo" : " archivos", counts.files === 1 ? " file" : " files"), 948, 565, 38, ink, 336, true, "right");
        divider(612);
        const rows = [[text("Pruebas", "Tests"), counts.tests], [text("Límites", "Thresholds"), counts.bounds],
            [text("Otros avisos", "Other alerts"), counts.other]];
        rows.forEach(([title, k], i) => {
            type(title, 132, 697 + i * 90, 52, ink, 644);
            type(String(k), 947, 697 + i * 90, 54, ink, 201, true, "right");
        });
        divider(932);
        type(text(n === 1 ? "Aviso" : "Avisos", n === 1 ? "Alert" : "Alerts"), 131, 1044, 77, ink, 535);
        type(String(n), 948, 1045, 77, "#87340c", 322, true, "right");
    }
    else {
        type(text("Envío gratis desde 50 €", "Free shipping from €50"), 131, 576, 54, ink, 818);
        divider(622);
        type(text("ANTES", "BEFORE"), 132, 708, 34, "#4f5156", 218, true);
        type("total >= 50", 946, 710, 54, ink, 562, true, "right");
        type(text("AHORA", "AFTER"), 132, 801, 34, "#4f5156", 218, true);
        type("total > 50", 946, 808, 54, "#a6330c", 562, true, "right");
        divider(862);
        const values = es ? ["49,99 €", "50,00 €", "50,01 €"] : ["€49.99", "€50.00", "€50.01"];
        values.forEach((v, i) => {
            const x = 130 + i * 282, hit = answer && i === 1;
            rect(x, 913, 255, 140, 21, hit ? "#151617" : "#e9e9ea");
            type(String.fromCharCode(65 + i), x + 127, 964, 34, hit ? paper : "#55575b", 120, true, "center");
            type(v, x + 127, 1019, 41, hit ? paper : ink, 237, true, "center");
        });
    }
    const last = counts
        ? counts.partial ? text("Revisión parcial · Solo patrones", "Partial review · Pattern checks only")
            : text("Avisos locales · Verifica cada caso", "Local alerts · Verify each case")
        : answer ? text("B · Le cobran 4,99 € de más.", "B · They pay an extra €4.99.")
            : text("¿A, B o C?", "A, B or C?");
    type(last, 78, 1231, 43, paper, 927);
    type("github.com/htsecurity/freevibe", 79, 1297, 32, silver, 903, true);
    canvas.setAttribute("aria-label", words.join(" · "));
}
/** Preview first. Download is a deliberate user action and never opens a social site. */
export function cardTools(lang, counts) {
    const tx = (a, b) => lang === "es" ? a : b;
    const title = counts ? tx("Crear resumen sin código", "Create a code-free summary") : tx("Reta a alguien con este ejemplo", "Challenge someone with this example");
    const canvas = el("canvas", { role: "img", className: "guardian-print" });
    const save = el("button", { type: "button", className: "lab-action guard-download", text: tx("Descargar PNG", "Download PNG"), disabled: true });
    const toggle = el("button", { type: "button", className: "lab-action lab-copy guard-answer", text: tx("Ver respuesta", "Show answer"), "aria-pressed": "false" });
    const status = el("p", { className: "lab-count", role: "status" });
    const wrap = el("details", { className: "guard-card" }, [
        el("summary", { text: title }),
        el("p", { className: "lab-footnote", text: counts
                ? tx("Solo incluye recuentos por tipo de aviso. No incluye rutas, código ni valores del proyecto.", "Only counts by alert type. No paths, code or values from your project.")
                : tx("Descarga la pregunta y la solución por separado. Solo usan el ejemplo de la tienda.", "Download the question and answer separately. Both use the store example only.") }),
        canvas, el("div", { className: "lab-actions" }, [!counts && toggle, save]), status,
    ]);
    const logo = new Image();
    let answer = false;
    const failed = () => {
        status.textContent = tx("Este navegador no pudo crear la imagen.", "This browser could not generate the image.");
        save.disabled = true;
    };
    const draw = () => {
        try {
            if (!logo.complete || logo.naturalWidth === 0)
                return;
            paint(canvas, lang, counts, answer, logo);
            save.disabled = false;
            status.textContent = "";
        }
        catch {
            failed();
        }
    };
    wrap.addEventListener("toggle", () => {
        if (!wrap.open)
            return;
        if (!logo.getAttribute("src"))
            logo.src = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI4MjEiIGhlaWdodD0iMjEwIiB2aWV3Qm94PSIwIDAgODIxIDIxMCIgZmlsbD0iI2ZmZiI+CiAgPHRpdGxlPmZyZWV2aWJlPC90aXRsZT4KICA8cGF0aCBkPSJNMCAxOTV2LTU5YzAtMTIuOCAyLjctMjUgNy43LTM3LjFMMzAgNDUuN0M0MiAxNy40IDY1LjUgMCA5NS4xIDBoMTMyLjFsLTIyLjkgMzQuOEMxOTcuMSA0NS42IDE4Ni43IDUxIDE3MyA1MUg5NC40Yy02LjggMC0xMS45IDMuMi0xNSA5TDcxIDc1aDc4bC0xNi43IDI1LjNDMTI1LjkgMTEwIDExNi44IDExNSAxMDQuNyAxMTVINDguNFoiLz4KICA8cGF0aCBkPSJNNTIgMTMyLjRoMzAuOGMxMC44IDAgMTkuNSA0LjcgMjUuNSAxMy44bDEzLjQgMTkuOSA1MS42LTc3LjRDMTgxLjIgNzcgMTkxLjggNzEgMjA2IDcxaDQwbC03OC44IDEyMC41QzE1OSAyMDQgMTQ4IDIxMCAxMzMuNiAyMTBoLTE1LjdjLTEzLjYgMC0yNC44LTYuNC0zMS40LTE4WiIvPgogIDxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDI3NCA0MCkiPjxwYXRoIGQ9Ik0xMCAxMTBWNDlIMFYzMmgxMHYtNEMxMCAxMCAyMC41IDAgMzkuNSAwSDUzdjE2LjVoLTkuM0MzNCAxNi41IDMwIDIwLjEgMzAgMjl2M2gxOXYxN0gzMHY2MVoiLz4KICA8cGF0aCBkPSJNNTggMTEwVjMyaDE5djEwLjNDODEuNyAzNC4yIDg5LjIgMzAgOTkgMzBxMy41IDAgNyAxLjF2MTguNmMtMi44LS45LTUuNy0xLjYtOS41LTEuNkM4NC43IDQ4LjEgNzggNTUuOCA3OCA3MHY0MFoiLz4KICA8cGF0aCB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxMDYpIiBmaWxsLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik00MC44IDExMkMxNy4zIDExMiAwIDk0LjIgMCA3MXMxNy44LTQxIDQwLjItNDFDNjQgMzAgODAgNDggODAgNzFxMCAzLjQtLjUgNi40SDE5LjZDMjIgODggMzAuMSA5NC44IDQxIDk0LjhjNy41IDAgMTMuMS0yLjggMTYuNy04LjFoMjAuMUM3Mi40IDEwMi4yIDU4LjIgMTEyIDQwLjggMTEyWk0xOS43IDYzLjVoNDAuMUM1Ny40IDUzLjggNTAuMSA0NyA0MC4xIDQ3Yy0xMC40IDAtMTcuOCA2LjgtMjAuNCAxNi41WiIvPgogIDxwYXRoIHRyYW5zZm9ybT0idHJhbnNsYXRlKDE4OSkiIGZpbGwtcnVsZT0iZXZlbm9kZCIgZD0iTTQwLjggMTEyQzE3LjMgMTEyIDAgOTQuMiAwIDcxczE3LjgtNDEgNDAuMi00MUM2NCAzMCA4MCA0OCA4MCA3MXEwIDMuNC0uNSA2LjRIMTkuNkMyMiA4OCAzMC4xIDk0LjggNDEgOTQuOGM3LjUgMCAxMy4xLTIuOCAxNi43LTguMWgyMC4xQzcyLjQgMTAyLjIgNTguMiAxMTIgNDAuOCAxMTJaTTE5LjcgNjMuNWg0MC4xQzU3LjQgNTMuOCA1MC4xIDQ3IDQwLjEgNDdjLTEwLjQgMC0xNy44IDYuOC0yMC40IDE2LjVaIi8+CiAgPHBhdGggZD0iTTI2NSAzMmgyMi4yTDMwNiA4NC45IDMyNS4yIDMySDM0N2wtMzEuMiA3OGgtMjAuNloiLz4KICA8Y2lyY2xlIGN4PSIzNjEuNCIgY3k9IjEyLjQiIHI9IjExLjUiLz4KICA8cGF0aCBkPSJNMzUxLjQgMzJoMjB2NzhoLTIwWiIvPgogIDxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgZD0iTTM4MiAxMTBWMGgyMHY0MGM2LTYuNSAxNC0xMCAyMy44LTEwIDIxLjggMCAzOC4yIDE3LjcgMzguMiA0MXMtMTYuMyA0MS0zOC4yIDQxYy0xMC4zIDAtMTguNy0zLjgtMjQuNS0xMC42djguNlpNNDAxIDcxYzAgMTIuOCA5LjQgMjIuOCAyMS44IDIyLjggMTIuNyAwIDIxLjktMTAgMjEuOS0yMi44cy05LjItMjIuOC0yMS45LTIyLjhDNDEwLjQgNDguMiA0MDEgNTguMiA0MDEgNzFaIi8+CiAgPHBhdGggdHJhbnNmb3JtPSJ0cmFuc2xhdGUoNDY3KSIgZmlsbC1ydWxlPSJldmVub2RkIiBkPSJNNDAuOCAxMTJDMTcuMyAxMTIgMCA5NC4yIDAgNzFzMTcuOC00MSA0MC4yLTQxQzY0IDMwIDgwIDQ4IDgwIDcxcTAgMy40LS41IDYuNEgxOS42QzIyIDg4IDMwLjEgOTQuOCA0MSA5NC44YzcuNSAwIDEzLjEtMi44IDE2LjctOC4xaDIwLjFDNzIuNCAxMDIuMiA1OC4yIDExMiA0MC44IDExMlpNMTkuNyA2My41aDQwLjFDNTcuNCA1My44IDUwLjEgNDcgNDAuMSA0N2MtMTAuNCAwLTE3LjggNi44LTIwLjQgMTYuNVoiLz48L2c+Cjwvc3ZnPgo=";
        void Promise.all([logo.decode(), document.fonts.load('500 34px "DM Mono"'), document.fonts.load('500 50px "Space Grotesk"')])
            .then(draw, () => { if (logo.naturalWidth)
            draw();
        else
            failed(); });
    });
    toggle.addEventListener("click", () => {
        answer = !answer;
        toggle.textContent = answer ? tx("Ver pregunta", "Show question") : tx("Ver respuesta", "Show answer");
        toggle.setAttribute("aria-pressed", String(answer));
        draw();
    });
    save.addEventListener("click", () => {
        try {
            const file = counts ? "review" : answer ? "answer" : "challenge";
            const link = el("a", { download: "freevibe-" + file + "-" + lang + ".png", href: canvas.toDataURL("image/png") });
            link.click();
        }
        catch {
            failed();
        }
    });
    return wrap;
}
