import { el } from "../dom.js";
import { lang, t } from "../i18n.js";
import { revealText } from "./reveal.js";
import { copyText } from "../views/clipboard.js";
import { action, tr } from "./pair-ui.js";
import { anchorKey, notesDraft, pendingNotes, prDraft, rowsOf, storeComment, where } from "./review-book.js";
import { isRecord } from "./wire-check.js";
import { advice } from "../guardian/protocol.js";
export function readDiff(data) {
    if (!isRecord(data) || typeof data.revision !== "number" || !Number.isSafeInteger(data.revision)
        || data.revision < 0 || typeof data.text !== "string" || typeof data.partial !== "boolean")
        return;
    return { revision: data.revision, text: data.text, partial: data.partial };
}
const note = (text) => el("p", { className: "guard-note", text });
function edit(tools, anchor) {
    const { book } = tools;
    if (book.editing && anchorKey(book.editing) !== anchorKey(anchor)) {
        document.getElementById("guard-comment-text")?.focus();
        return;
    }
    const old = book.comments.find(c => anchorKey(c) === anchorKey(anchor));
    book.editing ??= { revision: anchor.revision, path: anchor.path, side: anchor.side, line: anchor.line, section: anchor.section, text: old?.body ?? "" };
    tools.redraw();
    document.getElementById("guard-comment-text")?.focus();
}
function editor(tools, revision) {
    const { book } = tools;
    const draft = book.editing;
    if (!draft)
        return;
    const key = anchorKey(draft);
    const field = el("textarea", { id: "guard-comment-text", className: "text-input", rows: 3, maxlength: 600, autocomplete: "off",
        placeholder: tr("Explica qué debe seguir funcionando…", "Explain what should keep working…") });
    field.value = draft.text;
    const finish = () => {
        tools.redraw();
        const row = document.getElementById("guard-line-" + key);
        (row ?? document.getElementById("guard-inspect") ?? document.getElementById("guard-title"))?.focus();
    };
    const save = action(tr("Guardar nota", "Save note"), () => { if (storeComment(book))
        finish(); }, true);
    save.disabled = !field.value.trim();
    field.addEventListener("input", () => {
        draft.text = field.value;
        save.disabled = !field.value.trim();
    });
    const cancel = action(tr("Cancelar nota", "Cancel note"), () => { book.editing = undefined; finish(); });
    field.addEventListener("keydown", event => {
        if (event.isComposing)
            return;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            cancel.click();
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            save.click();
        }
    });
    return el("div", { className: "guard-editor" }, [
        el("label", { for: field.id, text: tr("Nota para ", "Note for ") + where(draft) + " · v" + draft.revision }),
        draft.revision !== revision && el("p", { className: "guard-stale", text: tr("Es una versión anterior. Esta nota quedará fuera del envío.", "Older version. This note will stay out of the handoff.") }),
        field, el("div", { className: "guard-actions" }, [save, cancel]),
    ]);
}
export function presentDiff(view, stale, update, tools) {
    const { book } = tools;
    if (book.viewedRevision !== view.revision) {
        book.viewedRevision = view.revision;
        book.section = undefined;
    }
    const box = el("div", { className: "guard-patch guard-diff", tabindex: "0", role: "group", dataset: { revision: String(view.revision) }, "aria-label": t("guardDiff") });
    const rows = rowsOf(view.text, view.revision);
    const headers = rows.filter(r => !r.anchor && r.text.startsWith('"'));
    const select = el("select", { className: "text-input", id: "guard-file-filter", "aria-label": tr("Filtrar por archivo", "Filter by file") }, [
        el("option", { value: "", text: tr("Todos los archivos", "All files") + " · " + headers.length }),
        ...headers.map(r => el("option", { value: r.section, text: r.text })),
    ]);
    select.value = String(book.section ?? "");
    select.addEventListener("change", () => {
        book.section = select.value ? Number(select.value) : undefined;
        tools.redraw();
        document.getElementById("guard-file-filter")?.focus();
    });
    const buttons = [];
    const comments = new Map(book.comments.map(c => [anchorKey(c), c]));
    for (const { text, anchor, section } of rows) {
        if (book.section && section !== book.section)
            continue;
        if (!anchor) {
            box.append(el("span", { dataset: { diff: "file" }, text }));
            continue;
        }
        const key = anchorKey(anchor);
        const existing = comments.get(key);
        const selected = !!book.editing && anchorKey(book.editing) === key;
        const b = el("button", { type: "button", className: "guard-line", id: "guard-line-" + key, dataset: { diff: anchor.side },
            tabindex: buttons.length ? "-1" : "0", "aria-pressed": String(selected), disabled: stale,
            title: tr("Añadir o editar nota", "Add or edit a note") }, [
            el("code", { text }), el("i", { "aria-hidden": "true", text: existing ? existing.resolved ? "✓" : "●" : "+" }),
            el("span", { className: "sr-only", text: tr("Anotar línea", "Annotate line") }),
        ]);
        b.addEventListener("click", () => edit(tools, anchor));
        b.addEventListener("focus", () => { for (const other of buttons)
            other.tabIndex = b === other ? 0 : -1; });
        buttons.push(b);
        box.append(b);
    }
    box.addEventListener("keydown", event => {
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || !buttons.length || stale)
            return;
        event.preventDefault();
        const position = buttons.indexOf(document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : position + (event.key === "ArrowDown" ? 1 : -1);
        buttons[Math.min(buttons.length - 1, Math.max(0, next))]?.focus();
    });
    return el("div", { className: "guard-lines" }, [
        el("h3", { text: t("guardDiff") }),
        note(t("guardDiffHint")),
        stale && el("p", { className: "guard-stale", text: t("guardDiffOld") }),
        stale && update,
        view.partial && note(t("guardDiffShort")),
        headers.length > 1 && select,
        view.text ? box : el("p", { text: t("guardDiffEmpty") }),
    ]);
}
function copyButton(label, text) {
    const copy = action(label, () => void copyText(text).then(ok => { copy.textContent = t(ok ? "copied" : "copyFailed"); }));
    return copy;
}
export function reviewNotes(tools, state, goal) {
    const { book } = tools;
    const revision = state.revision;
    const parts = [];
    const field = editor(tools, revision);
    if (field)
        parts.push(field);
    const open = pendingNotes(book, revision);
    if (book.comments.length) {
        const list = el("section", { className: "guard-notes" }, [
            el("h3", { text: tr("Mis notas", "My notes") + " · " + open.length }),
            note(tr("Solo se agrupan las pendientes de esta versión. Se borran al dejar de vigilar o recargar.", "Only pending notes on this version are grouped. Stopping or reloading clears them.")),
        ]);
        for (const c of book.comments) {
            const current = c.revision === revision;
            const remove = action(tr("Eliminar", "Delete"), () => {
                book.comments = book.comments.filter(i => i !== c);
                if (book.editing && anchorKey(book.editing) === anchorKey(c))
                    book.editing = undefined;
                tools.redraw();
            });
            const resolve = action(c.resolved ? tr("Reabrir", "Reopen") : tr("Resolver", "Resolve"), () => {
                c.resolved = !c.resolved;
                tools.redraw();
                document.getElementById("resolve-" + anchorKey(c))?.focus();
            });
            resolve.id = "resolve-" + anchorKey(c);
            list.append(el("div", { className: "review-note", dataset: { status: !current ? "stale" : c.resolved ? "done" : "open" } }, [
                el("strong", { text: where(c) + " · v" + c.revision + (!current ? tr(" · anterior", " · outdated") : c.resolved ? tr(" · resuelta", " · resolved") : "") }),
                el("p", { text: c.body }),
                el("div", { className: "guard-actions" }, [
                    current && resolve, current && action(tr("Editar", "Edit"), () => edit(tools, c)), remove,
                ]),
            ]));
        }
        const message = notesDraft(book, revision, lang());
        if (message)
            list.append(el("div", { className: "guard-actions" }, [
                action(tr("Pasar al borrador", "Add to draft"), () => tools.draft(message), true),
                copyButton(tr("Copiar notas", "Copy notes"), message),
            ]), note(tr("Podrás leerlas en el chat antes de enviarlas.", "Review them in chat before sending.")));
        parts.push(list);
    }
    if (state.total) {
        const text = prDraft(state, book, lang(), goal);
        parts.push(el("details", { className: "guard-help guard-pr" }, [
            el("summary", { text: tr("Preparar descripción de PR", "Draft a PR description") }),
            note(tr("Resumen local para copiar. No crea una rama ni publica nada.", "Local summary to copy. No branches are created or published.")),
            el("div", { className: "guard-patch", tabindex: "0", text }),
            copyButton(tr("Copiar Markdown", "Copy Markdown"), text),
        ]));
    }
    return parts;
}
function delta(mark) {
    const events = [];
    for (const [changes, text, tone] of [
        [mark.returned, tr("Vuelve el aviso", "Alert returned"), "again"],
        [mark.firstSeen, tr("Nuevo aviso", "New alert"), "new"],
        [mark.missing, tr("Ya no aparece", "No longer flagged"), "gone"],
    ]) {
        const first = changes[0];
        if (!first)
            continue;
        events.push(el("div", { className: "guard-delta", dataset: { tone } }, [
            el("strong", { text: text + (changes.length > 1 ? " · " + changes.length : "") }),
            el("code", { text: revealText(first.path) }),
            el("span", { text: advice[first.rule][lang()] }),
        ]));
    }
    return events;
}
export function activity(history) {
    return el("details", { className: "guard-help guard-history" }, [
        el("summary", { text: t("guardHistory") }),
        el("p", { className: "guard-note", text: t("guardHistoryHint") }),
        el("ol", {}, history.map(mark => {
            const { time, total, count, partial, location, revision } = mark;
            const changes = delta(mark);
            return el("li", {}, [
                el("time", { datetime: new Date(time).toISOString(), text: new Date(time).toLocaleTimeString(lang()) }),
                el("span", { text: "v" + revision + " · " + (total || partial ? t(count === 1 ? "guardEventOne" : "guardEvent", { n: total, c: count }) : t("guardReverted")) }),
                !changes.length && location && el("code", { text: revealText(location) }),
                partial && el("span", { text: t("guardDiffShort") }),
                ...changes,
            ]);
        })),
    ]);
}
