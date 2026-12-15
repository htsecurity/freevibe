import { el, byId, iconSpan } from "../dom.js";
import { lang } from "../i18n.js";
import { owner } from "./work-model.js";
import { emptyBundle, notEmpty } from "./chat-material.js";
const tr = (a, b) => lang() === "es" ? a : b;
const titleOf = (entry) => {
    const words = entry.body.trim().replace(/\s+/gu, " ").slice(0, 94);
    const items = entry.bundle.images.length + entry.bundle.blocks.length;
    return [words, items ? String(items) + tr(items === 1 ? " adjunto" : " adjuntos", items === 1 ? " attachment" : " attachments") : ""].filter(Boolean).join(" · ");
};
export const deskButton = (text, go, cls = "btn btn-ghost") => {
    const action = el("button", { type: "button", className: cls, text });
    action.addEventListener("click", go);
    return action;
};
export function insertText(box, value) {
    box.value = value;
    box.setSelectionRange(value.length, value.length);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.focus({ preventScroll: true });
}
/** Deliberately separate from the server queue. A note is never auto-submitted,
 * does not contain a grant and cannot affect a different conversation. */
export function initDesk(box, changed, blocked, prefix = "") {
    const button = byId(prefix + "desk-open", HTMLButtonElement);
    const modal = byId(prefix + "composer-desk", HTMLDialogElement);
    const badge = el("span", { className: "note-count" });
    button.replaceChildren(iconSpan("recents"), badge);
    let live, view;
    let who = "freevibe";
    const snapshot = (t) => ({ body: box.value, bundle: t.live, sender: who });
    const occupied = (t) => !!box.value.trim() || notEmpty(t.live);
    function message(t, text) {
        t.error = text;
        if (modal.open)
            byId(prefix + "desk-error", HTMLElement).textContent = text;
        changed();
    }
    function canMove(t) {
        if (t !== live || t.reading || t.locked || blocked()) {
            message(t, tr("Espera a que termine el envío o la lectura.", "Wait for the current attachment or send to finish."));
            return false;
        }
        return true;
    }
    function reserve(t) {
        if (t.notes.length + (t.retrieving ? 1 : 0) >= 6) {
            message(t, tr("Tienes seis mensajes en espera. Recupera o quita uno.", "Six messages are on hold. Load or remove one."));
            return false;
        }
        if (box.value.length > 100_000) {
            message(t, tr("El mensaje es demasiado largo.", "The message is too long."));
            return false;
        }
        t.notes.push(snapshot(t));
        return true;
    }
    function stage() {
        const t = live;
        if (!t || !occupied(t) || !canMove(t) || !reserve(t))
            return;
        if (modal.open)
            modal.close();
        t.error = undefined;
        t.live = emptyBundle();
        insertText(box, "");
        changed();
    }
    function load(t, n) {
        if (!canMove(t))
            return;
        const pos = t.notes.indexOf(n);
        if (pos >= 0)
            t.notes.splice(pos, 1);
        if (occupied(t) && !reserve(t)) {
            if (pos >= 0)
                t.notes.splice(pos, 0, n);
            return;
        }
        t.error = undefined;
        t.live = n.bundle;
        if (modal.open)
            modal.close();
        insertText(box, n.body);
        changed();
    }
    function present() {
        const t = live;
        if (!t || !view)
            return;
        const label = tr("Mensajes de este chat", "Messages in this chat");
        const dismiss = deskButton(tr("Cerrar", "Close"), () => modal.close());
        const heading = el("h2", { id: prefix + "desk-title", text: label });
        const save = deskButton(tr("Preparar para después", "Set aside for later"), stage, "btn btn-primary");
        save.disabled = !occupied(t) || !!t.locked || !!t.reading || blocked();
        const overview = el("p", { className: "desk-intro", text: tr("⌥/Alt + Intro aparca el borrador en esta ventana. Tú eliges cuándo enviarlo. Si recuperas otro, conservas lo que estabas escribiendo.", "Alt + Enter sets a draft aside in this window. You decide when to send. Loading another message keeps what you were typing.") });
        const content = el("div", { className: "desk-content" });
        content.append(el("h3", { text: tr("Para después", "On hold") }));
        if (!t.notes.length)
            content.append(el("p", { text: tr("No hay mensajes pendientes.", "Nothing on hold.") }));
        for (const n of t.notes) {
            const take = deskButton(titleOf(n), () => load(t, n), "note-text");
            take.prepend(el("small", { text: owner[n.sender] }));
            const remove = deskButton(tr("Quitar", "Remove"), () => {
                const index = t.notes.indexOf(n);
                if (index < 0 || t !== live)
                    return;
                t.notes.splice(index, 1);
                changed();
                present();
                dismissFocus();
            }, "note-remove");
            remove.setAttribute("aria-label", tr("Quitar «", "Remove “") + titleOf(n) + tr("»", "”"));
            content.append(el("div", { className: "desk-row" }, [take, remove]));
        }
        const seen = new Set();
        const prior = [...view.items].reverse().flatMap(item => {
            if (item.kind !== "user")
                return [];
            const value = item.text.trim();
            if (!value || /^\[(?:Imagen adjunta|Texto adjunto|Attached image|Attached text)\]$/u.test(value) || value.startsWith("!") || value.startsWith("/") || seen.has(value))
                return [];
            seen.add(value);
            return [value];
        }).slice(0, 24);
        content.append(el("h3", { text: tr("Reutilizar texto reciente", "Reuse recent text") }));
        if (!prior.length)
            content.append(el("p", { text: tr("Aquí aparecerán tus peticiones.", "Your requests will appear here.") }));
        for (const body of prior)
            content.append(el("div", { className: "desk-row" }, [
                deskButton(body.slice(0, 200) + (body.length > 200 ? "…" : ""), () => load(t, { body, bundle: emptyBundle(), sender: who }), "note-text"),
            ]));
        modal.replaceChildren(el("div", { className: "desk-head" }, [heading, dismiss]), overview, el("p", { role: "status", id: prefix + "desk-error" }), content, save);
        if (!modal.open)
            modal.showModal();
        function dismissFocus() { modal.querySelector(".desk-head button")?.focus(); }
    }
    function sync(t, agent, model) {
        if (t !== live && modal.open)
            modal.close();
        live = t;
        who = agent;
        view = model;
        const n = t?.notes.length ?? 0;
        const count = n ? String(n) : "";
        if (badge.textContent !== count)
            badge.textContent = count;
        badge.hidden = !n;
        const name = tr("Historial y mensajes para después", "History and messages on hold") + (n ? " · " + n : "");
        button.setAttribute("aria-label", name);
        button.title = name;
    }
    button.addEventListener("click", present);
    modal.addEventListener("close", () => modal.replaceChildren());
    box.addEventListener("keydown", event => {
        if (!live || event.defaultPrevented || event.isComposing || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
            return;
        if (event.key === "Enter") {
            event.preventDefault();
            stage();
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            present();
        }
    });
    return { sync, load };
}
