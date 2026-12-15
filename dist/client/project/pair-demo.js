import { el } from "../dom.js";
import { checkPatch } from "../guardian/patch.js";
import { atBoundary, partner } from "../guardian/protocol.js";
import { SHIPPING_EXAMPLE } from "../guardian/shipping-example.js";
export const agentName = (name) => name === "claude" ? "Claude Code" : "Codex";
function action(label, handler, style) {
    const b = el("button", { type: "button", className: style, text: label });
    b.addEventListener("click", handler);
    return b;
}
/** A local walkthrough, using the same two-line change and numeric witness as the inspector. */
export function pairDemo(language, inApp, choose, previous) {
    const tr = (es, en) => language === "es" ? es : en;
    const saved = previous?.querySelector(".duet")?.dataset;
    let writer = saved?.writer === "claude" ? "claude" : "codex";
    let index = Math.max(0, ["0", "1", "2", "3"].indexOf(saved?.step ?? "0"));
    choose(writer);
    let timer;
    const report = checkPatch(SHIPPING_EXAMPLE);
    const proof = report.issues.find(f => f.proof)?.proof;
    if (!proof)
        throw new Error("Missing sample");
    const price = new Intl.NumberFormat(language === "es" ? "es-ES" : "en-IE", { style: "currency", currency: "EUR" });
    const before = price.format(Number(atBoundary(proof, proof.limit, "before")));
    const after = price.format(Number(atBoundary(proof, proof.limit, "after")));
    const roots = (role, symbol) => {
        const name = el("strong");
        const detail = el("p");
        const card = el("div", { className: "duet-person" }, [
            el("div", { className: "duet-row" }, [
                el("span", { className: "duet-mark", "aria-hidden": "true", text: symbol }),
                el("div", {}, [el("span", { className: "duet-role", text: role }), name]),
            ]), detail,
        ]);
        return { name, detail, card };
    };
    const author = roots(tr("Programa", "Writes"), "</>");
    const reviewer = roots(tr("Revisa", "Reviews"), "✓");
    const message = el("p", { className: "duet-message", role: "status", "aria-atomic": "true" });
    const swap = action("⇄", () => { writer = partner(writer); choose(writer); paint(); }, "duet-swap");
    const swapLabel = tr("Intercambiar agentes", "Swap agents");
    swap.title = swapLabel;
    swap.setAttribute("aria-label", swapLabel);
    const play = action("", () => { if (timer !== undefined)
        pause();
    else
        start(index === 3 ? 1 : index + 1); }, "duet-play");
    const steps = [tr("Conectar", "Connect"), tr("Editar", "Edit"), tr("Revisar", "Review"), tr("Avisar", "Alert")].map((s, i) => {
        const b = action(String(i + 1) + " ", () => { pause(); index = i; paint(); }, "duet-step");
        b.title = s;
        b.append(el("span", { text: s }));
        return b;
    });
    const scene = el("section", { className: "duet", "aria-labelledby": "duet-title" }, [
        el("div", { className: "duet-head" }, [
            el("h2", { id: "duet-title", text: tr("Una IA programa. Otra revisa.", "One AI writes. Another reviews.") }),
            el("span", { className: "duet-sample", text: tr("Ejemplo sin conexión", "Offline example") }),
        ]),
        el("div", { className: "duet-people" }, [author.card, swap, reviewer.card]),
        message,
        el("div", { className: "duet-controls" }, [play, el("div", { className: "duet-steps", role: "group", "aria-label": tr("Pasos de la demo", "Demo steps") }, steps)]),
        !inApp && el("p", { className: "duet-how", text: tr("Para usarlo en un proyecto, abre la app de Freevibe y elige Guardián → Vigilar una carpeta → Conectar dos agentes. Este archivo solo muestra el ejemplo y revisa texto en tu navegador.", "For your own project, open Freevibe and select Guardian → Watch a folder → Connect two agents. This file only demonstrates the workflow and checks text in your browser.") }),
    ]);
    function paint() {
        const a = agentName(writer), b = agentName(partner(writer));
        author.name.textContent = a;
        reviewer.name.textContent = b;
        const script = [
            [tr("Sigue en tu editor habitual.", "Keep using it in your editor."),
                tr("Lee los cambios que autorices.", "Reads the changes you authorize."),
                tr("Abre la carpeta de " + a + ". Autoriza a " + b + " para 1, 3 o 5 revisiones en 30 minutos.", "Open the folder " + a + " edits. Allow " + b + " to run 1, 3 or 5 reviews in 30 minutes.")],
            [tr("Guarda la versión 1.", "Saves version 1."),
                tr("Espera a que acabe la tanda.", "Waits for the batch to settle."),
                tr(a + " cambia «desde 50 €» por «más de 50 €». Guardián agrupa los cambios guardados.", a + " changes “from €50” to “over €50”. Guardian groups the saved edits.")],
            [tr("Ya trabaja en la versión 2.", "Already working on version 2."),
                tr("Revisa la versión 1.", "Reviewing version 1."),
                tr(a + " sigue programando. Mientras " + b + " revisa, Guardián guarda en cola la versión más reciente.", a + " keeps coding. While " + b + " reviews, Guardian queues the latest version.")],
            [tr("Puede seguir programando.", "Can keep working."),
                tr("Detecta un cobro de más.", "Spots an extra charge."),
                tr("Con 50 € el envío pasa de " + before + " a " + after + ". También cambió la prueba. Tú decides si pedir un arreglo.", "At €50 shipping goes from " + before + " to " + after + ". The test changed too. You decide whether to ask for a fix.")],
        ];
        const step = script[index];
        if (!step)
            return;
        scene.dataset.step = String(index);
        scene.dataset.writer = writer;
        author.detail.textContent = step[0] ?? "";
        reviewer.detail.textContent = step[1] ?? "";
        message.textContent = step[2] ?? "";
        for (const [i, b] of steps.entries())
            b.setAttribute("aria-pressed", String(index === i));
        play.textContent = timer !== undefined ? tr("Pausar", "Pause") : index === 0 ? tr("Ver cómo funciona", "See how it works") :
            index === 3 ? tr("Repetir ejemplo", "Replay example") : tr("Continuar", "Continue");
    }
    function pause() {
        window.clearTimeout(timer);
        timer = undefined;
        paint();
    }
    function start(next) {
        index = next;
        timer = next < 3 ? window.setTimeout(() => {
            if (!scene.isConnected || document.hidden || scene.closest("[hidden]")) {
                pause();
                return;
            }
            start(next + 1);
        }, 6200) : undefined;
        paint();
    }
    paint();
    return scene;
}
