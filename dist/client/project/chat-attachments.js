import { onSessionLost } from "../api.js";
import { el, byId, iconSpan } from "../dom.js";
import { lang } from "../i18n.js";
import { MAX_BLOCKS, MAX_BLOCK_CHARS } from "./image-format.js";
import { insertAtCursor, collectPhotos, memoryLimit, memoryMessage, transferFiles } from "./chat-media.js";
import { attachTo, emptyBundle, notEmpty, sameDestination, foldable, linesOf, clipboardText } from "./chat-material.js";
import { deskButton, initDesk } from "./chat-desk.js";
import { photoButton, photoView } from "./photo-view.js";
import { owner } from "./work-model.js";
const tr = (a, b) => lang() === "es" ? a : b;
const bytes = (bundle) => bundle.images.reduce((n, img) => n + img.size, 0) + bundle.blocks.reduce((n, b) => n + b.length * 2, 0);
const bytesOf = (tray) => bytes(tray.live) + (tray.sent ? bytes(tray.sent.bundle) : 0) + tray.notes.reduce((n, p) => n + bytes(p.bundle) + 2 * p.body.length, 0);
const newTray = () => ({ reading: 0, live: emptyBundle(), notes: [] });
const textLimit = () => tr("Máximo de cuatro bloques y 80 000 caracteres en total.", "Up to four blocks and 80,000 characters in total.");
const privateNote = () => tr("Los adjuntos pendientes solo duran mientras esta ventana esté abierta.", "Unsent attachments only last while this window is open.");
export function initAttachments(box, changed, blocked, quick = false) {
    const prefix = quick ? "quick-" : "";
    const button = byId(prefix + "add-image", HTMLButtonElement);
    const pick = byId(prefix + "image-picker", HTMLInputElement);
    const area = byId(quick ? "composer" : "proj-composer", HTMLElement);
    const tray = byId(prefix + "attachment-tray", HTMLElement);
    const note = byId(prefix + "attachment-status", HTMLElement);
    const modal = byId(prefix + "attachment-view", HTMLDialogElement);
    const byChat = new Map();
    const desk = initDesk(box, draw, blocked, prefix);
    const total = () => Array.from(byChat.values()).reduce((n, t) => n + bytesOf(t), 0);
    let live, chat;
    let dest = { who: "freevibe", compatible: false, setup: true };
    let source;
    let pickedTextAt = -Infinity;
    let chain = Promise.resolve();
    let active = 0;
    let previousState = "";
    const focus = () => box.focus({ preventScroll: true });
    function warn(t, reason) {
        t.error = reason;
        if (live === t)
            draw();
    }
    function mismatch(t) {
        return notEmpty(t.live) && !sameDestination(t.live, dest);
    }
    function unsupported() {
        if (quick)
            return tr("Elige un modelo marcado «Imágenes». Para usar Codex o Claude Code, abre un proyecto.", "Choose a model marked “Images”. To use Codex or Claude Code, open a project.");
        return tr("Elige un modelo con imágenes en Codex, Claude u otro agente compatible.", "Choose an image-capable model in Codex, Claude or another supported agent.");
    }
    function draw() {
        const t = live;
        desk.sync(t, dest.who, chat);
        tray.replaceChildren();
        note.replaceChildren();
        tray.hidden = note.hidden = true;
        const label = tr("Adjuntar imágenes · pegar o arrastrar", "Attach images · paste or drop");
        button.title = label + " · PNG, JPEG, WebP";
        button.setAttribute("aria-label", label);
        if (!t)
            return;
        const b = t.live;
        button.disabled = !!t.locked;
        const refresh = () => { t.error = undefined; draw(); changed(); focus(); };
        const chip = (open, remove, name) => {
            const del = deskButton("", () => { if (live !== t || t.locked)
                return; remove(); refresh(); }, "attachment-remove");
            del.append(iconSpan("close"));
            del.setAttribute("aria-label", tr("Quitar ", "Remove ") + name);
            del.title = del.getAttribute("aria-label") ?? "";
            del.disabled = open.disabled = !!t.locked;
            tray.append(el("div", { className: "attachment" }, [open, del]));
        };
        b.images.forEach((photo, i) => {
            const name = tr("Imagen ", "Image ") + (i + 1);
            const open = photoButton(photo, name, () => preview(photo, name));
            chip(open, () => b.images.splice(i, 1), name);
        });
        b.blocks.forEach((block, i) => {
            const name = tr("Texto ", "Text ") + (i + 1);
            const open = deskButton("", () => edit(t, i), "attachment-block");
            open.title = tr("Ver o editar el texto", "View or edit text");
            open.append(el("b", { text: name }), el("span", { text: linesOf(block) + tr(" líneas", " lines") }));
            chip(open, () => b.blocks.splice(i, 1), name);
        });
        tray.hidden = !notEmpty(b);
        const hints = [];
        const target = quick ? dest.model ?? owner[dest.who] : owner[dest.who];
        if (t.error) {
            hints.push(t.error, deskButton(tr("Entendido", "Dismiss"), refresh, "attachment-action"));
        }
        else if (t.reading)
            hints.push(tr("Preparando imágenes…", "Preparing images…"));
        else if (t.locked)
            hints.push(tr("Enviando adjuntos…", "Sending attachments…"));
        else if (mismatch(t)) {
            hints.push(tr("Has cambiado de modelo.", "You changed models."), deskButton(tr("Usar adjuntos con ", "Use attachments with ") + target, () => {
                if (t !== live || t.locked)
                    return;
                b.to = dest.who;
                b.model = dest.model;
                refresh();
            }, "attachment-action"));
        }
        else if (b.images.length && !dest.compatible)
            hints.push(unsupported());
        else if (notEmpty(b))
            hints.push(el("span", { className: "attachment-hint", title: privateNote(),
                text: tr("Solo en esta ventana · ", "This window only · ") + (dest.setup ? tr("elige IA", "choose an agent") : target) }));
        if (t.sent && chat?.work && chat.work.at !== t.sent.prior && ["error", "cancelled", "denied", "unconfirmed"].includes(chat.work.state)) {
            const recover = t.sent;
            hints.push(deskButton(tr("Recuperar petición y adjuntos", "Recover request and attachments"), () => {
                if (t !== live || t.locked || t.reading)
                    return;
                desk.load(t, recover);
                if (t.live === recover.bundle) {
                    delete t.sent;
                    draw();
                }
            }, "attachment-action"));
        }
        note.hidden = !hints.length;
        note.append(...hints);
    }
    const close = () => modal.close();
    function openView(name, body, buttons) {
        const heading = el("h2", { id: prefix + "attachment-title", text: name });
        const back = deskButton(tr("Cerrar", "Close"), close);
        modal.replaceChildren(el("div", { className: "desk-head" }, [heading, back]), body, el("p", { id: prefix + "attachment-warning", role: "status" }), el("div", { className: "view-actions" }, buttons));
        modal.showModal();
        back.focus();
    }
    modal.addEventListener("close", () => { modal.replaceChildren(); modal.removeAttribute("data-view"); });
    function preview(photo, name) {
        modal.dataset.view = "image";
        const { title, frame, toggle } = photoView(photo, name);
        openView(title, frame, [toggle]);
    }
    function edit(t, i) {
        const value = t.live.blocks[i];
        if (value === undefined || t !== live)
            return;
        const title = tr("Texto adjunto", "Attached text");
        const editor = el("textarea", { id: prefix + "pasted-block", spellcheck: "false", "aria-label": title });
        editor.value = value;
        const finish = (inline) => {
            if (live !== t || t.locked || t.live.blocks[i] !== value)
                return;
            const text = editor.value;
            const alert = byId(prefix + "attachment-warning", HTMLElement);
            const size = t.live.blocks.reduce((n, b) => n + b.length, 0) - value.length + text.length;
            if (!text.trim() || text.includes("\0")) {
                alert.textContent = tr("Escribe algo o quita el bloque.", "Type some text or remove this block.");
                return;
            }
            if (inline) {
                if (!insertAtCursor(box, text)) {
                    alert.textContent = tr("No cabe en el editor.", "Too long for the editor.");
                    return;
                }
                t.live.blocks.splice(i, 1);
            }
            else {
                if (size > MAX_BLOCK_CHARS) {
                    alert.textContent = textLimit();
                    return;
                }
                t.live.blocks[i] = text;
            }
            t.error = undefined;
            close();
            draw();
            changed();
            focus();
        };
        openView(title, editor, [deskButton(tr("Pegar en el cuadro", "Insert as text"), () => finish(true)),
            deskButton(tr("Guardar bloque", "Save block"), () => finish(false), "btn btn-primary")]);
    }
    function addText(text) {
        const t = live;
        if (!t || !text.trim())
            return;
        if (t.locked) {
            warn(t, tr("Espera al envío para adjuntar otro bloque.", "Wait for the send to complete before adding another block."));
            return;
        }
        if (mismatch(t)) {
            draw();
            return;
        }
        if (t.live.blocks.length >= MAX_BLOCKS || t.live.blocks.reduce((n, b) => n + b.length, text.length) > MAX_BLOCK_CHARS || text.includes("\0")) {
            warn(t, textLimit());
            return;
        }
        if (total() + text.length * 2 > memoryLimit) {
            warn(t, memoryMessage());
            return;
        }
        if (!notEmpty(t.live) && !t.reading)
            t.live = { ...emptyBundle(), ...attachTo(dest) };
        t.live.blocks.push(text);
        t.error = undefined;
        draw();
        changed();
        focus();
    }
    function addFiles(files, t = live, from = dest) {
        if (!files.length || !t)
            return;
        if (t.locked || !sameDestination(t.live, from) && (t.reading || notEmpty(t.live))) {
            warn(t, tr("Revisa primero el envío o el destino de los adjuntos.", "Check the send and attachment destination first."));
            return;
        }
        if (!notEmpty(t.live) && !t.reading)
            t.live = { ...emptyBundle(), ...attachTo(from) };
        const ticket = active;
        const load = t.live;
        t.reading++;
        t.error = undefined;
        if (live === t) {
            draw();
            changed();
            focus();
        }
        chain = chain.then(async () => {
            const issue = await collectPhotos(files, load.images, total, () => ticket === active && load === t.live);
            if (issue)
                t.error = issue;
        }).catch(() => { t.error = tr("No se pudo leer el archivo.", "Could not read the file."); }).finally(() => {
            t.reading--;
            if (t === live) {
                draw();
                changed();
            }
        });
    }
    button.addEventListener("click", () => {
        if (!live || live.locked)
            return;
        source = { t: live, dest };
        pick.value = "";
        pick.click();
    });
    pick.addEventListener("change", () => {
        const files = Array.from(pick.files ?? []);
        pick.value = "";
        if (source)
            addFiles(files, source.t, source.dest);
        source = undefined;
    });
    pick.addEventListener("cancel", () => { source = undefined; });
    box.addEventListener("keydown", event => {
        if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "v")
            pickedTextAt = performance.now();
    });
    box.addEventListener("paste", event => {
        if (event.defaultPrevented || !event.clipboardData || !live)
            return;
        const data = event.clipboardData;
        const files = transferFiles(data);
        const text = data.getData("text/plain");
        const literal = performance.now() - pickedTextAt < 800;
        pickedTextAt = -Infinity;
        const includesText = clipboardText(text, files);
        if (!files.length && (literal || !foldable(text) || !text.trim()))
            return;
        event.preventDefault();
        if (includesText && (files.length || !literal)) {
            if (!literal && foldable(text))
                addText(text);
            else if (!insertAtCursor(box, text))
                warn(live, textLimit());
        }
        if (files.length && !(literal && includesText))
            addFiles(files);
    });
    const zone = byId(quick ? "page-chat" : "page-project", HTMLElement);
    const isFile = (ev) => !!ev.dataTransfer && Array.from(ev.dataTransfer.types).includes("Files");
    zone.addEventListener("dragover", event => {
        if (!isFile(event))
            return;
        event.preventDefault();
        area.dataset.drag = "true";
        if (event.dataTransfer)
            event.dataTransfer.dropEffect = "copy";
    });
    zone.addEventListener("dragleave", event => { if (!(event.relatedTarget instanceof Node) || !zone.contains(event.relatedTarget))
        delete area.dataset.drag; });
    zone.addEventListener("drop", event => {
        delete area.dataset.drag;
        if (!event.dataTransfer || !isFile(event))
            return;
        event.preventDefault();
        if (!document.querySelector("dialog[open]"))
            addFiles(transferFiles(event.dataTransfer));
    });
    const log = byId(quick ? "log-col" : "proj-log-col", HTMLElement);
    log.addEventListener("click", event => {
        if (!(event.target instanceof Element))
            return;
        const row = event.target.closest(".ai-quote")?.closest(".msg-ai");
        const content = row?.querySelector(".rich");
        if (!content || !log.contains(content))
            return;
        const selected = window.getSelection();
        const part = selected && !selected.isCollapsed && content.contains(selected.anchorNode) && content.contains(selected.focusNode) ? selected.toString().trim() : "";
        const answer = part || content.textContent?.trim();
        if (answer)
            addText(answer.split("\n").map(line => "> " + line).join("\n"));
    });
    function bind(key, to, model, from) {
        const previous = live;
        if (key && from && from !== key && !byChat.has(key)) {
            const old = byChat.get(from);
            if (old) {
                byChat.set(key, old);
                byChat.delete(from);
            }
        }
        if (key && !byChat.has(key))
            byChat.set(key, newTray());
        live = key ? byChat.get(key) : undefined;
        if (live) {
            if (dest.who !== to.who || dest.model !== to.model)
                live.error = undefined;
            if (!to.setup && !live.live.to && (notEmpty(live.live) || live.reading))
                Object.assign(live.live, attachTo(to));
        }
        chat = model;
        dest = to;
        if (live !== previous) {
            if (modal.open)
                close();
            delete area.dataset.drag;
        }
        const b = model?.work;
        if (live?.sent && b && b.at !== live.sent.prior && b.state === "done")
            delete live.sent;
        const sig = JSON.stringify([to, lang(), b?.state, b?.at]);
        if (previous !== live || sig !== previousState) {
            previousState = sig;
            draw();
        }
        else
            desk.sync(live, to.who, chat);
    }
    function clear() { active++; source = undefined; byChat.clear(); bind("", dest, undefined); }
    onSessionLost(clear);
    function prepare(body, busy) {
        const t = live;
        if (!t || !notEmpty(t.live) && !t.reading) {
            if (t?.error) {
                t.error = undefined;
                draw();
            }
            return;
        }
        if (t.reading || t.locked || mismatch(t)) {
            if (mismatch(t))
                t.error = undefined;
            draw();
            return false;
        }
        if (body.length + t.live.blocks.reduce((n, block) => n + block.length, 0) > 100_000) {
            warn(t, tr("Reduce el texto a 100 000 caracteres entre mensaje y bloques.", "Use at most 100,000 characters for your message and text blocks combined."));
            return false;
        }
        if (!quick && /^[!/]/u.test(body)) {
            warn(t, tr("Usa los adjuntos con un mensaje normal, sin comandos.", "Use attachments with a regular message, not commands."));
            return false;
        }
        if (t.live.images.length && !dest.compatible) {
            draw();
            return false;
        }
        if (busy) {
            warn(t, tr("Tu agente sigue trabajando. Usa ⌥/Alt + Intro para guardar este mensaje y enviarlo después.", "Your agent is busy. Press Alt + Enter to set this message aside for later."));
            return false;
        }
        const { images, blocks } = t.live;
        const bundle = t.live;
        const sender = dest.who, prior = chat?.work?.at;
        const text = body || (images.length ? tr("[Imagen adjunta]", "[Attached image]") : tr("[Texto adjunto]", "[Attached text]"));
        const fields = {
            ...(images.length ? { images: images.map(({ data, mime }) => ({ data, mime })), ...(dest.who === "freevibe" ? { imageModel: dest.model } : {}) } : {}),
            ...(blocks.length ? { blocks } : {}),
        };
        t.locked = true;
        t.error = undefined;
        draw();
        return { text, fields, settle(ok, id) {
                t.locked = false;
                if (ok && bundle === t.live) {
                    t.live = emptyBundle();
                    if (!quick)
                        t.sent = { body, bundle, sender, prior, id };
                }
                if (live === t) {
                    draw();
                    changed();
                }
            } };
    }
    // Removing a queued request is atomic on the server. Recreate only the
    // displayed, redacted text after that exact queue id has been withdrawn.
    async function editQueued(body, withdraw) {
        const t = live;
        if (!t || t.retrieving)
            return;
        if (t.notes.length >= 6 || total() + body.length * 2 > memoryLimit) {
            warn(t, tr("Haz sitio en «Para después» antes de editar. El mensaje sigue en la cola.", "Make space in On hold first. The message is still queued."));
            return;
        }
        const ticket = active;
        t.retrieving = true;
        const sender = dest.who;
        const ok = await withdraw().catch(() => false);
        t.retrieving = false;
        if (ticket !== active)
            return;
        if (!ok) {
            warn(t, tr("No se pudo retirar. Comprueba si ya empezó antes de volver a enviar.", "Could not take it out of the queue. Check if it started before sending it again."));
            return;
        }
        const pending = { body, bundle: emptyBundle(), sender };
        t.notes.unshift(pending);
        const editable = t === live && !blocked() && !t.reading && !t.locked && !box.value && !notEmpty(t.live) && !document.querySelector("dialog[open]");
        if (editable)
            desk.load(t, pending);
        warn(t, editable ?
            tr("Fuera de la cola. Comprueba el texto, el agente y los permisos antes de enviar.", "Removed from the queue. Check the text, agent and permissions before sending.") :
            tr("Está en «Para después». Tu borrador sigue aquí.", "Moved to On hold. Your current draft is unchanged."));
    }
    const hasContent = () => !!live && (notEmpty(live.live) || !!live.reading);
    return { bind, prepare, hasContent, editQueued };
}
