import { planePost } from "../api.js";
import { el, iconSpan } from "../dom.js";
import { lang, localized } from "../i18n.js";
import { tr } from "./pair-ui.js";
import { copyTitle, reviewOf } from "./parallel-data.js";
import { action } from "./parallel-form.js";
import { revealDiffText, revealText } from "./reveal.js";
// Preserve line structure and code indentation. Other controls stay visible even in the inert preview.
const visibleLines = (text) => text.split(/\r?\n/u).map(revealDiffText).join("\n");
import { isRecord } from "./wire-check.js";
function comparison(pair, path, source) {
    const html = document.documentElement.dataset.desktop === "true" && /\.html?$/iu.test(path) &&
        [pair.original, pair.proposal].every(text => text.length > 0 && text.split("\n").length <= 5000);
    const versions = el("div", { className: "parallel-versions" });
    for (const [label, text] of [[tr("Ya guardado", "Already saved"), pair.original], [source, pair.proposal]]) {
        const pre = el("pre", { tabindex: "0", text: visibleLines(text), dir: "ltr", "aria-label": label });
        versions.append(el("section", { className: "parallel-version" }, [el("h3", { text: label }),
            el("div", { className: "parallel-still", hidden: true }), pre]));
    }
    return el("div", { className: "parallel-compare" }, [
        html ? el("button", { type: "button", className: "fv-action compare-designs", "aria-expanded": "false",
            text: tr("Ver los dos diseños", "Compare both designs") }) : null,
        html ? el("span", { className: "fv-subtle", text: tr("Vista sin scripts ni conexión.", "Preview without scripts or network.") }) : null,
        el("div", { role: "status", className: "compare-state fv-subtle" }), versions,
    ]);
}
/** Only show the server's diff. It has already checked file type, redaction and limits.
 * The apply request never takes a client-controlled path or file contents. */
export function reviewCopy(copy, back, original) {
    const base = "/app/api/projects/" + copy.pid + "/parallel/";
    const status = el("p", { className: "fv-subtle", role: "status" });
    const list = el("div", { className: "parallel-files" });
    const headline = el("p", { className: "fv-lede" }, [iconSpan("parallel"),
        copyTitle(copy.index, lang() === "es") + tr(" → Proyecto original", " → Original project")]);
    const reload = action(tr("Volver a comparar", "Compare again"), () => void load());
    const view = el("div", {}, [headline, status, list, el("div", { className: "fv-actions" }, [
            action(tr("Ver copias", "View copies"), back), reload, action(tr("Abrir original", "Open original"), original),
        ])]);
    let revision = 0;
    let busy = false;
    async function load() {
        if (busy)
            return;
        const mine = ++revision;
        list.replaceChildren();
        reload.disabled = true;
        status.textContent = tr("Comparando los archivos…", "Comparing files…");
        const result = await planePost(base + "review", {}, reviewOf);
        if (revision !== mine)
            return;
        reload.disabled = false;
        if (!result.ok || result.data.parentPid !== copy.parentPid) {
            status.textContent = !result.ok && result.message ? localized(result.message) : tr("No se pudo comparar la copia.", "Could not compare this copy.");
            return;
        }
        const { skipped, changes } = result.data;
        const partial = skipped ? tr(" Sin revisar por límites o formato: ", " Skipped due to limits or format: ") + skipped + "." : "";
        status.textContent = (changes.length ? tr("Revisa el cambio antes de incorporar cada archivo.", "Review each change before applying it.") : tr("No hay diferencias que mostrar.", "No differences to show.")) + partial;
        for (const entry of changes) {
            const label = entry.conflict ? tr("Ya existe", "Already exists") : entry.kind === "delete" ? tr("Eliminado", "Deleted") : entry.kind === "add" ? tr("Nuevo", "New") : tr("Editado", "Edited");
            const summary = el("summary", {}, [el("strong", { text: revealText(entry.path) }), el("small", { text: label })]);
            const row = el("details", { open: changes.length === 1, className: "parallel-change" }, [summary]);
            const info = el("p", { className: "fv-subtle", role: "status" });
            if (entry.diff)
                row.append(el("pre", { tabindex: "0", text: visibleLines(entry.diff), dir: "ltr" }));
            const spare = entry.compare?.saveAs;
            if (entry.compare)
                row.append(comparison(entry.compare, entry.path, copyTitle(copy.index, lang() === "es")));
            if (entry.conflict)
                info.textContent = spare
                    ? tr("Puedes conservar ambos. El original se mantiene y la nueva versión se guardará como ", "Keep both. The original stays in place. The new version will be saved as ") + revealText(spare.path) + "."
                    : tr("No se puede incorporar este archivo con seguridad. Conservamos ambas versiones en sus carpetas. Revisa el original y la copia antes de continuar.", "This file cannot be applied safely. Both versions are still in their folders. Check the original and the copy before continuing.");
            else if (entry.kind === "delete")
                info.textContent = tr("Los borrados no se trasladan al proyecto original.", "Deletions are not applied to the original.");
            else if (!entry.token)
                info.textContent = tr("Este archivo no admite incorporación directa.", "This file cannot be applied directly.");
            row.append(info);
            const ticket = spare?.token ?? entry.token;
            const target = spare?.path ?? entry.path;
            if (ticket && (!entry.conflict || !!spare) && entry.kind !== "delete") {
                const incorporate = action(spare ? tr("Guardar como copia", "Save as copy") : tr("Incorporar este archivo", "Apply this file"), () => {
                    if (busy || revision !== mine || !row.open || !view.isConnected)
                        return;
                    busy = true;
                    reload.disabled = true;
                    incorporate.disabled = true;
                    info.textContent = tr("Verificando las dos versiones…", "Checking both versions…");
                    void planePost(base + (spare ? "keep" : "apply"), { token: ticket, confirm: true }, v => isRecord(v) && v.applied === true && v.path === target && v.parentPid === copy.parentPid ? true : undefined)
                        .then(r => {
                        busy = false;
                        reload.disabled = false;
                        if (!view.isConnected)
                            return;
                        info.textContent = r.ok ? (spare ? tr("Copia guardada. El original sigue intacto. ", "Copy saved. The original is unchanged. ") + revealText(target) : tr("Incorporado al proyecto original.", "Applied to the original project.")) :
                            r.message ? localized(r.message) : tr("No hay confirmación. Vuelve a comparar antes de continuar.", "Unconfirmed. Compare again before continuing.");
                        if (r.ok) {
                            summary.dataset.applied = "true";
                            incorporate.remove();
                            summary.focus();
                        }
                        else
                            reload.focus();
                    });
                }, spare ? "fv-primary parallel-keep" : "fv-primary parallel-apply");
                incorporate.setAttribute("aria-label", incorporate.textContent + " · " + revealText(target));
                row.append(incorporate);
            }
            list.append(row);
        }
    }
    void load();
    return view;
}
