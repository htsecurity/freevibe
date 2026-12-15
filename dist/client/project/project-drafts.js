/** Unsent text is never a chat message. Keys include both the folder id and
 * the server-issued conversation id, never a title, model or copy letter. */
import { planePost } from "../api.js";
import { lang, onLangChange } from "../i18n.js";
export const drafts = new Map();
const listeners = new Set();
const pending = new Map();
const memory = { state: "memory" };
function backupOf(value) {
    if (!value || typeof value !== "object")
        return;
    const { state, text, assignment } = value;
    if (state === "empty" || state === "saved" || state === "memory")
        return { state };
    const valid = (s) => typeof s === "string" && !!s.trim() && s.length <= 24576 && !/^[!/]/u.test(s.trimStart());
    if (state === "restored" && valid(assignment) && (text === "" || valid(text)))
        return { state, text, assignment };
    if (state === "restored" && valid(text))
        return { state, text };
    return;
}
const managed = (key) => document.documentElement.dataset.desktop === "true" && /^[0-9a-f]{16}\/[A-Za-z0-9_-]{1,64}$/u.test(key);
async function request(key, text, retry = false, assignment = false) {
    if (!managed(key))
        return memory;
    const [pid, sessionId] = key.split("/");
    const tooLarge = text !== undefined && (text.length > 24576 || JSON.stringify(text).length > 31000 || new TextEncoder().encode(text).length > 24576);
    const control = !!text && /^[!/]/u.test(text.trimStart());
    const body = retry ? { action: "retry", sessionId } : text === undefined ? { action: "load", sessionId } : tooLarge || control || !text.trim() ? { action: "forget", sessionId } : { action: "save", sessionId, text };
    const result = await planePost("/app/api/projects/" + pid + "/draft", assignment ? { ...body, assignment: true } : body, backupOf, text !== undefined);
    return result.ok && !tooLarge && !control ? result.data : memory;
}
const copies = new Map();
const assignmentSelected = (key) => copies.get(key)?.active === "assignment";
export function keepDraft(key, text, retry = false, assignment = assignmentSelected(key)) {
    const next = pending.get(key);
    const save = () => request(key, text, retry, assignment).catch(() => memory);
    return track(key, next ? next.then(save) : save());
}
function track(key, task) {
    pending.set(key, task);
    void task.then(() => { if (pending.get(key) === task)
        pending.delete(key); });
    return task;
}
// A fresh copy's assignment is independent of follow-up typing. The server
// consumes only its own slot on acceptance, even when both texts match.
const starting = new Set();
const finished = new Set();
export const startingCopy = (key) => starting.has(key);
export function stageCopyDraft(key, text) {
    starting.add(key);
    return {
        backup: keepDraft(key, text, false, true),
        settle(pendingErase) {
            if (!starting.delete(key))
                return;
            for (const listener of finished)
                listener(key, pendingErase);
        },
    };
}
export async function recoverCopy(key, text, stored, uncertain = false) {
    if (!text.trim())
        return false;
    const saved = stored || (!uncertain && (await keepDraft(key, text, false, true)).state === "saved");
    const userNote = drafts.get(key)?.text ?? "";
    copies.set(key, { assignment: text, note: userNote, active: userNote ? "note" : "assignment", temporary: !saved, uncertain });
    if (!userNote)
        drafts.set(key, { text, returned: true, temporary: !saved });
    for (const notify of listeners)
        notify(key);
    return saved;
}
/** Never replace intervening input, even if a slow read arrives after the
 * user has typed and erased text, submitted, or visited another conversation. */
export function draftRecovery(box, refresh, sending) {
    const note = document.createElement("small");
    note.className = "draft-hint";
    note.setAttribute("role", "status");
    note.hidden = true;
    const options = document.createElement("div");
    options.className = "draft-options";
    options.setAttribute("role", "group");
    options.hidden = true;
    box.before(options, note);
    let current = "", generation = 0, dirty = false;
    let timer;
    const warnings = new Map();
    let visibleNotice;
    const message = (type) => {
        visibleNotice = type;
        const es = lang() === "es";
        note.hidden = !type;
        note.textContent = type === "sent" ? (es ? "Petición enviada. No se pudo borrar el borrador anterior y podría volver a aparecer." : "Request sent. The old draft could not be deleted and might reappear.") :
            type === "erase" ? (es ? "El borrador anterior podría volver a aparecer. No se pudo borrar." : "The old draft might reappear. It could not be deleted.") :
                type === "choose" ? (es ? "Elige qué texto revisar. Solo se enviará el que veas aquí." : "Pick a draft to review. Only the text shown here will be sent.") :
                    type === "check" ? (es ? "Envío sin confirmar. Revisa el historial antes de volver a enviar." : "Delivery unconfirmed. Check the conversation before sending again.") :
                        type === "saved" ? (es ? "Borrador guardado en este dispositivo." : "Draft saved on this device.") :
                            type === "cleared" ? (es ? "Borrado pendiente resuelto." : "Pending deletion resolved.") :
                                type === "memory" ? (es ? "Este borrador solo se conserva en esta ventana. Cópialo antes de cerrar." : "This draft is only in this window. Copy it before closing.") :
                                    type === "restored" ? (es ? "Borrador recuperado. Revisa la IA antes de enviar." : "Draft recovered. Check the selected AI before sending.") :
                                        type === "rejected" ? (es ? "Sin enviar. Revisa la conexión antes de intentarlo de nuevo." : "Not sent. Check the connection before trying again.") : "";
        if (type !== "memory" && type !== "erase" && type !== "sent")
            return;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "draft-retry";
        const discard = type !== "memory";
        retry.textContent = discard ? (es ? "Reintentar borrado" : "Retry deletion") : (es ? "Volver a guardar" : "Retry saving");
        retry.addEventListener("click", async () => {
            if (retry.disabled || !retry.isConnected)
                return;
            const key = current, content = box.value, valid = generation;
            retry.disabled = true;
            const result = await keepDraft(key, content, discard);
            if (valid !== generation || current !== key || box.value !== content)
                return;
            const ok = result.state === (discard ? "empty" : "saved");
            if (ok) {
                warnings.delete(key);
                const pair = copies.get(key);
                if (pair?.active === "assignment")
                    pair.temporary = false;
                if (pair?.active === "note")
                    pair.noteTemporary = false;
            }
            const focus = document.activeElement === retry || document.activeElement === document.body;
            message(ok ? (discard ? "cleared" : "saved") : type);
            if (focus)
                box.focus({ preventScroll: true });
        });
        note.append(" ", retry);
    };
    function rebind(from, key) {
        const previous = copies.get(from);
        if (previous && !copies.has(key)) {
            copies.set(key, previous);
            copies.delete(from);
        }
    }
    function returned(key, held, assignment) {
        const pair = copies.get(key);
        if (pair)
            pair[assignment ? "assignment" : "note"] = held;
    }
    function temporary(pair) { return pair.active === "assignment" ? pair.temporary : pair.noteTemporary; }
    function renderOptions() {
        const pair = copies.get(current);
        const visible = pair && (pair.active === "note" ? pair.assignment : pair.note);
        options.hidden = !visible;
        options.replaceChildren();
        if (!pair || !visible)
            return;
        const es = lang() === "es";
        options.setAttribute("aria-label", es ? "Elegir borrador de esta copia" : "Choose a draft for this copy");
        for (const slot of ["assignment", "note"]) {
            const control = document.createElement("button");
            control.type = "button";
            control.setAttribute("aria-pressed", String(pair.active === slot));
            control.setAttribute("aria-controls", box.id);
            control.disabled = sending(current);
            control.textContent = !pair[slot] ? (es ? "Nuevo mensaje" : "New message") : slot === "note" ? (es ? "Mi nota" : "My note") :
                pair.uncertain ? (es ? "Encargo sin confirmar" : "Unconfirmed task") : (es ? "Encargo sin enviar" : "Unsent task");
            control.addEventListener("click", () => {
                if (!control.isConnected || sending(current) || copies.get(current) !== pair)
                    return;
                if (pair.active !== slot) {
                    flush();
                    clear();
                    pair.active = slot;
                    box.value = pair[slot];
                    drafts.set(current, { text: box.value });
                    refresh();
                    renderOptions();
                    message(temporary(pair) ? "memory" : pair.uncertain ? "check" : options.hidden ? undefined : "choose");
                }
                box.focus({ preventScroll: true });
                box.setSelectionRange(box.value.length, box.value.length);
            });
            options.append(control);
        }
    }
    function accepted(key, pendingErase, text, assignment = false) {
        if (!managed(key))
            return;
        const pair = copies.get(key), slot = assignment ? "assignment" : "note";
        if (pair && text !== undefined) {
            if (pair[slot].trim() === text.trim())
                pair[slot] = "";
            if (!pair.assignment && !pair.note)
                copies.delete(key);
            if (assignment) {
                pair.temporary = false;
                pair.uncertain = false;
            }
            else
                pair.noteTemporary = false;
            if (key === current)
                renderOptions();
        }
        if (pendingErase) {
            warnings.set(key, "sent");
            if (current === key && !dirty && !box.value)
                message("sent");
        }
        else if (!drafts.get(key)?.text && !(key === current && box.value))
            warnings.delete(key);
    }
    function flush() {
        clearTimeout(timer);
        timer = undefined;
        if (!dirty || !managed(current))
            return;
        dirty = false;
        const valid = generation, content = box.value, key = current;
        const assignment = assignmentSelected(key);
        void keepDraft(key, content, false, assignment).then(result => {
            if (valid !== generation && current === key)
                return;
            const warning = result.state === "memory" && !/^[!/]/u.test(content.trimStart()) ? (content.trim() ? "memory" : "erase") : undefined;
            const pair = copies.get(key);
            if (pair && assignment && content === pair.assignment)
                pair.temporary = warning === "memory";
            if (pair && !assignment && content === pair.note)
                pair.noteTemporary = warning === "memory";
            if (warning)
                warnings.set(key, warning);
            else
                warnings.delete(key);
            if (valid === generation && content === box.value)
                message(warning);
        });
    }
    function changed() {
        generation++;
        const pair = copies.get(current);
        if (pair) {
            pair[pair.active] = box.value;
            renderOptions();
        }
        message();
        dirty = true;
        clearTimeout(timer);
        if (managed(current))
            timer = setTimeout(flush, 225);
    }
    function clear() {
        generation++;
        clearTimeout(timer);
        dirty = false;
        message();
    }
    function bind(key, saved) {
        clear();
        current = key;
        const pair = copies.get(key);
        if (pair && !saved && !sending(key))
            box.value = pair[pair.active];
        renderOptions();
        if (pair?.uncertain)
            message("check");
        else if (saved?.temporary || pair && temporary(pair)) {
            message("memory");
            const valid = generation;
            // A parked or reconnecting chat gets one storage retry on a deliberate visit.
            // This operation cannot enqueue or send the assignment.
            void keepDraft(key, box.value).then(result => {
                if (valid === generation && result.state === "saved") {
                    if (saved)
                        saved.temporary = false;
                    if (pair?.active === "assignment")
                        pair.temporary = false;
                    if (pair?.active === "note")
                        pair.noteTemporary = false;
                    message("rejected");
                }
            });
        }
        else if (warnings.has(key))
            message(warnings.get(key));
        else if (!options.hidden)
            message("choose");
        else if (saved?.returned)
            message("rejected");
        if (!managed(key) || saved || pair || box.value || warnings.has(key) || startingCopy(key))
            return;
        const valid = generation;
        void (async () => {
            await pending.get(key);
            if (generation !== valid || startingCopy(key))
                return;
            const result = await request(key).catch(() => memory);
            if (key !== current || startingCopy(key) || sending(key) || result.state !== "restored")
                return;
            const edited = generation !== valid || !!box.value;
            if (result.assignment && !copies.has(key)) {
                const content = edited ? box.value : result.text ?? "";
                const active = edited || content ? "note" : "assignment";
                copies.set(key, { assignment: result.assignment, note: content, active });
                if (!edited)
                    box.value = active === "assignment" ? result.assignment : content;
                renderOptions();
            }
            else if (!edited && result.text)
                box.value = result.text;
            else
                return;
            refresh();
            if (!edited)
                message(options.hidden ? "restored" : "choose");
        })();
    }
    finished.add((key, pendingErase) => {
        if (pendingErase !== undefined)
            accepted(key, pendingErase);
        if (key === current)
            refresh();
    });
    listeners.add(key => {
        const pair = copies.get(key);
        if (!pair || key !== current)
            return;
        if (box.value || dirty) {
            pair.active = "note";
            pair.note = box.value;
            drafts.set(key, { text: box.value });
        }
        else {
            clear();
            box.value = pair[pair.active];
        }
        if (pair.active === "note" && warnings.get(key) === "memory")
            pair.noteTemporary = true;
        renderOptions();
        refresh();
        message(temporary(pair) ? "memory" : pair.uncertain ? "check" : !options.hidden ? "choose" : "rejected");
    });
    onLangChange(() => { renderOptions(); message(visibleNotice); });
    box.addEventListener("blur", flush);
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => { if (document.hidden)
        flush(); });
    function beforeSend(key, text) {
        const changedHere = dirty || pending.has(key);
        clear();
        renderOptions();
        // Replacing an old saved draft and immediately pressing Enter must not bring
        // the old content back on the next launch. Freeze this exact message first.
        if (managed(key) && changedHere)
            return keepDraft(key, text);
        return undefined;
    }
    return { bind, flush, clear, changed, beforeSend, accepted, assignmentSelected, rebind, returned };
}
