import { el, iconSpan } from "../dom.js";
import { deskButton } from "../project/chat-desk.js";
import { action, tr } from "../project/pair-ui.js";
import { collectPhotos, insertAtCursor, transferFiles } from "../project/chat-media.js";
import { clipboardText } from "../project/chat-material.js";
import { photoButton, photoView } from "../project/photo-view.js";
const listeners = new WeakMap();
let queue = Promise.resolve();
function show(box, photo, name) {
    const { title, frame, toggle } = photoView(photo, name);
    const modal = el("dialog", { id: "da-attachment-view", className: "fv-dialog", "aria-label": title, dataset: { view: "image" } });
    const close = action(tr("Cerrar", "Close"), () => modal.close());
    modal.append(el("div", { className: "desk-head" }, [el("h2", { text: title }), close]), frame, el("div", { className: "view-actions" }, [toggle]));
    modal.addEventListener("close", () => modal.remove(), { once: true });
    box.append(modal);
    modal.showModal();
    close.focus();
}
export function thumbnails(c, remove) {
    const bar = el("div", { className: "attachment-row", id: "da-photos", hidden: !c.photos.length });
    c.photos.forEach((photo, i) => {
        const name = tr("Imagen ", "Image ") + (i + 1);
        const group = el("div", { className: "attachment" }, [photoButton(photo, name, () => show(bar, photo, name))]);
        if (remove) {
            const del = deskButton("", () => remove(i), "attachment-remove");
            del.append(iconSpan("close"));
            del.setAttribute("aria-label", tr("Quitar ", "Remove ") + name);
            group.append(del);
        }
        bar.append(group);
    });
    return bar;
}
/** One-off client drafts belong to one project and one account. Never attach them to a handoff. */
export function addPhotos(box, editor, c, changed, total, exists) {
    const pick = el("input", { id: "da-picker", type: "file", multiple: true, accept: "image/png,image/jpeg,image/webp", hidden: true });
    const button = action(tr("Añadir imágenes", "Add images"), () => { pick.value = ""; pick.click(); });
    button.prepend(iconSpan("paperclip"));
    button.id = "da-add-image";
    const hint = el("span", { className: "da-note", role: "status" });
    const area = el("div", { className: "da-media" });
    const refresh = () => {
        if (!exists())
            return;
        area.replaceChildren(thumbnails(c, i => {
            if (!exists() || !editor.isConnected)
                return;
            c.photos.splice(i, 1);
            delete c.photoError;
            refresh();
            editor.focus({ preventScroll: true });
        }));
        area.hidden = !c.photos.length;
        hint.textContent = c.reading ? tr("Leyendo imágenes…", "Reading images…") : c.photoError ?? (c.photos.length ?
            tr("Solo para esta petición. Revísalas antes de enviar.", "For this request only. Review before sending.") :
            tr("Pega o arrastra una captura.", "Paste or drop a screenshot."));
        changed();
    };
    if (c.reading)
        listeners.set(c, refresh);
    function add(files, warning = "") {
        if (!files.length || !exists() || !editor.isConnected)
            return;
        ++c.reading;
        listeners.set(c, refresh);
        delete c.photoError;
        refresh();
        queue = queue.then(async () => {
            const msg = await collectPhotos(files, c.photos, total, exists);
            if (exists() && (msg || warning))
                c.photoError = [warning, msg].filter(Boolean).join(" ");
        }).catch(() => { c.photoError = tr("No se pudo leer el archivo.", "Could not read the file."); })
            .finally(() => { --c.reading; if (exists())
            listeners.get(c)?.(); if (!c.reading)
            listeners.delete(c); });
    }
    pick.addEventListener("change", () => { add(Array.from(pick.files ?? [])); pick.value = ""; });
    editor.addEventListener("paste", ev => {
        if (!ev.clipboardData || ev.defaultPrevented)
            return;
        const files = transferFiles(ev.clipboardData);
        if (!files.length)
            return;
        ev.preventDefault();
        const text = ev.clipboardData.getData("text/plain");
        const omitted = clipboardText(text, files) && !insertAtCursor(editor, text);
        add(files, omitted ? tr("El texto supera los 5.000 caracteres.", "Text exceeds 5,000 characters.") : "");
    });
    box.addEventListener("dragover", ev => { if (ev.dataTransfer?.types.includes("Files"))
        ev.preventDefault(); });
    box.addEventListener("drop", ev => {
        if (!ev.dataTransfer?.types.includes("Files"))
            return;
        ev.preventDefault();
        add(transferFiles(ev.dataTransfer));
    });
    box.append(area, el("div", { className: "da-photo-row" }, [pick, button, hint]));
    refresh();
}
