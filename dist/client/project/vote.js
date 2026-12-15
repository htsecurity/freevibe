import { el } from "../dom.js";
import { checkPatch, MAX_PASTE } from "../guardian/patch.js";
import { advice, boundaryNote } from "../guardian/protocol.js";
import { revealText } from "./reveal.js";
export function sampleEdits(lang) {
    const path = lang === "es" ? "envio.js" : "shipping.js";
    const original = "return total >= 50 ? 0 : 4.99;";
    const version = (added) => ({
        added, raw: "--- a/" + path + "\n+++ b/" + path + "\n@@ -1 +1," + added.length + " @@\n-" + original + "\n" + added.map(s => "+" + s).join("\n") + "\n",
        numbered: JSON.stringify(path) + "\n-1 " + original + "\n" + added.map((s, i) => "+" + (i + 1) + " " + s).join("\n"),
    });
    return { path, a: version(["return total > 50 ? 0 : 4.99;"]), b: version(["const fee = 4.99;", "return total >= 50 ? 0 : fee;"]) };
}
/** Offline A/B review with no provider credentials, local storage or network. */
export function patchVote(lang, details, initial) {
    const say = (es, en) => lang === "es" ? es : en;
    const sample = sampleEdits(lang);
    const title = el("h2", { id: "versus-heading" });
    const info = el("p", { className: "lab-caption" });
    const output = el("section", { className: "versus-report", tabindex: "-1", "aria-label": say("Comparación", "Comparison") });
    const columns = el("div", { className: "versus-columns" });
    let custom = initial?.custom ?? false;
    const control = (name, run, primary = false) => {
        const button = el("button", { type: "button", className: "lab-action " + (primary ? "lab-primary" : "lab-copy"), text: name });
        button.addEventListener("click", run);
        return button;
    };
    const entry = (id) => el("textarea", { id: "versus-" + id, className: "lab-source", rows: 6, spellcheck: "false", autocomplete: "off", autocapitalize: "off", autocorrect: "off",
        placeholder: say("Pega aquí el cambio ", "Paste change ") + id + say(" en formato git diff.", " in git diff format.") });
    const a = entry("A"), b = entry("B");
    if (initial) {
        a.value = initial.a;
        b.value = initial.b;
    }
    const count = el("p", { className: "lab-count", id: "versus-warning", role: "status" });
    const compare = control(say("Comparar en local", "Compare locally"), () => run(), true);
    const clear = control(say("Borrar los dos", "Clear both"), () => { a.value = ""; b.value = ""; sync(); a.focus(); });
    const toggle = control("", () => { custom = !custom; paint(); if (custom)
        a.focus(); });
    toggle.classList.add("versus-toggle");
    const actions = el("div", { className: "lab-actions" }, [compare, clear, toggle]);
    const choose = (letter) => control(say("Elijo ", "I choose ") + letter, () => run(letter), true);
    const option = (letter, field, source) => el("section", { className: "versus-option" }, [
        el("label", { for: custom ? field.id : undefined, text: say("Opción ", "Option ") + letter }),
        custom ? field : el("pre", { tabindex: "0", text: source.join("\n") }),
        !custom && choose(letter),
    ]);
    function brief(letter, report) {
        const status = !report.files ? say("No se pudo leer", "Could not read") :
            report.partial ? say("Revisión parcial", "Partial check") :
                report.issues.length ? say("Avisos", "Alerts") + " · " + report.issues.length : say("Sin avisos locales", "No local alerts");
        const first = report.issues[0];
        const location = first?.path ? revealText(first.path) + (first.line ? ":" + first.line : "") : "";
        return el("section", { className: "versus-option", dataset: { notice: String(!!report.issues.length || report.partial || !report.files) } }, [
            el("h3", { text: letter + " · " + status }),
            !!report.files && el("code", { text: "+" + report.added + " −" + report.removed }),
            !!location && el("code", { text: location }),
            first?.proof && el("strong", { text: boundaryNote(first.proof, lang) }),
            first && el("p", { text: advice[first.rule][lang] }),
        ]);
    }
    function run(picked) {
        const left = checkPatch(custom ? a.value : sample.a.raw);
        const right = checkPatch(custom ? b.value : sample.b.raw);
        const message = picked ? say("Has elegido ", "You chose ") + picked + ". " + say("Con A, un pedido de 50 € paga 4,99 € de envío. Con B sigue siendo gratis. La diferencia está en el signo igual.", "With A, a €50 order costs €4.99 to ship. With B, it still ships for free. The equals sign makes the difference.") :
            say("Contrasta las dos versiones con el requisito original. El número de avisos por sí solo no decide cuál es correcta.", "Check both versions against the requirement. Alert counts alone cannot determine which is right.");
        const more = (id, r) => el("details", { className: "lab-about" }, [
            el("summary", { text: say("Revisión completa de ", "Full review of ") + id }), details(r),
        ]);
        output.replaceChildren(el("p", { role: "status", text: message }), el("div", { className: "versus-columns" }, [brief("A", left), brief("B", right)]), more("A", left), more("B", right));
        output.focus({ preventScroll: true });
        output.scrollIntoView({ block: "nearest" });
    }
    function sync() {
        output.replaceChildren();
        const over = a.value.length > MAX_PASTE || b.value.length > MAX_PASTE;
        count.textContent = over ? say("Cada cambio admite 240.000 caracteres como máximo.", "Each change can have at most 240,000 characters.") : "";
        compare.disabled = over || !a.value.trim() || !b.value.trim();
        clear.disabled = !(a.value || b.value);
        for (const field of [a, b])
            field.setAttribute("aria-invalid", String(field.value.length > MAX_PASTE));
    }
    for (const field of [a, b]) {
        field.setAttribute("aria-describedby", "versus-warning");
        field.addEventListener("input", sync);
    }
    function paint() {
        title.textContent = custom ? say("Compara dos cambios", "Compare two changes") : say("¿Qué cambio aceptarías?", "Which change would you accept?");
        info.textContent = custom ? say("Pega dos parches para la misma tarea. Se comprueban en este navegador, sin enviarlos a nadie.", "Paste two patches for the same task. They are checked in this browser without being sent anywhere.") :
            say("El envío debe seguir siendo gratis desde 50 €. Elige primero y después mira qué encuentra Guardián.", "Shipping should stay free from €50. Pick one first, then see what Guardian finds.");
        columns.replaceChildren(option("A", a, sample.a.added), option("B", b, sample.b.added));
        compare.hidden = clear.hidden = count.hidden = !custom;
        toggle.textContent = custom ? say("Volver al reto", "Back to the challenge") : say("Comparar mis parches", "Compare my own patches");
        sync();
    }
    paint();
    const element = el("section", { className: "lab-stage versus", "aria-labelledby": title.id }, [title, info, columns, count, actions, output]);
    return { element, read: () => ({ a: a.value, b: b.value, custom }) };
}
