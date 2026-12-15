/**
 * The session panel of a project (web spec §5.2, S6): one side sheet (a bottom sheet on a phone) that
 * shows what the TUI's session commands show, from the §2.4 routes: conversations (new, resume, continue;
 * P16–P18), changes and their diffs by issued index (P21), undo of the last turn (P22: the confirmation
 * cards come from the server), the full output (P23), granted permissions with Revocar (P47), the
 * reasoning viewer (P09), context with Compactar (P19, P20) and the command list (/ayuda). A command whose
 * panel belongs to a later slice says so plainly. Esc closes it and focus returns where it was.
 */
import { planeDelete, planeGet, planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { formatElapsed } from "../format.js";
import { lang, localized, t } from "../i18n.js";
import { isRecord } from "./wire-check.js";
import { diffNode } from "./card-detail.js";
import { loadCommands } from "./commands.js";
import { revealText } from "./reveal.js";
import { sessionRefusalKey } from "./session-refusal.js";
import { requestsText } from "./side-sessions-model.js";
import { actionResultOf, changesOf, compactOf, contextOf, fileDiffOf, outputOf, resumeOf, revokedOf, sessionsOf, stringsOf, thoughtAnswerOf, undoPlanOf, } from "./wire-tools.js";
const TITLES = {
    sessions: "toolSessions", changes: "changesTitle", undo: "undoTitle", output: "outputTitle", grants: "grantsTitle", thoughts: "toolThoughts", context: "contextTitle", commands: "commandsTitle",
};
const UNDO_STATE = { unchanged: undefined, changed: "undoStateChanged", missing: "undoStateMissing", blocked: "undoStateBlocked" };
const number = (value) => value.toLocaleString(lang() === "es" ? "es-ES" : "en");
const when = (at) => new Date(at).toLocaleString(lang() === "es" ? "es-ES" : "en", { dateStyle: "medium", timeStyle: "short" });
const note = (text, tone = "info") => el("p", { className: "tp-note", dataset: { tone }, text });
const button = (text, run, className = "btn") => {
    const node = el("button", { type: "button", className, text });
    node.addEventListener("click", run);
    return node;
};
/** Where focus can go back: still in the page and not inside something hidden (a closed menu, a redrawn card). */
function focusable(node) {
    return node !== undefined && node.isConnected && node.closest("[hidden]") === null;
}
export function createToolPanel(deps) {
    const root = byId("proj-panel", HTMLElement);
    const title = byId("proj-panel-title", HTMLElement);
    const body = byId("proj-panel-body", HTMLElement);
    let shown;
    let returnTo;
    let generation = 0;
    const api = (path) => `/app/api/projects/${deps.pid() ?? ""}/${path}`;
    const failed = (message) => body.replaceChildren(note(message !== undefined ? localized(message) : t("panelFailed"), "error"));
    /** Runs `work` for the panel shown now; a newer open drops its result. */
    const guarded = async (work, draw) => {
        const mine = ++generation;
        const value = await work;
        if (mine === generation && shown !== undefined)
            draw(value);
    };
    async function sessions() {
        await guarded(planeGet(api("sessions"), sessionsOf), (result) => {
            if (!result.ok)
                return failed(result.message);
            const current = deps.sessionId();
            const rows = result.data.map((item) => {
                // Invisible characters spelled out, as the sidebar shows them (S6-R3-05).
                const label = item.firstPrompt.trim() === "" ? t("sessionUntitled") : revealText(item.firstPrompt);
                const open = el("button", { type: "button", className: "tp-row", "aria-current": item.id === current ? "true" : undefined }, [
                    el("span", { className: "tp-row-main", text: label }),
                    el("span", { className: "tp-row-meta", text: [when(item.updatedAt), requestsText(item.requests, t), item.id === current ? t("sessionsCurrent") : ""].filter(Boolean).join(" · ") }),
                ]);
                open.addEventListener("click", () => void resume(item.id));
                return el("li", {}, [open]);
            });
            body.replaceChildren(el("div", { className: "tp-actions" }, [button(t("toolNew"), () => void startNew(), "btn btn-primary"), button(t("sessionsContinue"), () => void continueLast())]), rows.length === 0 ? note(t("sessionsEmpty")) : el("ul", { className: "tp-list" }, rows));
        });
    }
    const sessionDone = (status, code) => {
        if (status === "resumed" || status === "applied") {
            deps.notify(undefined);
            close();
            return;
        }
        if (status === "none")
            return deps.notify(t("sessionNoEarlier"), "info");
        deps.notify(t(sessionRefusalKey(code)), "warn");
        // The list drops a conversation that no longer exists (S6-R3-06).
        if (code === "not-found")
            void sessions();
    };
    async function startNew() {
        const result = await planePost(api("new"), {}, actionResultOf);
        sessionDone(result.ok ? result.data.status : undefined, result.ok && result.data.status === "refused" ? result.data.code : undefined);
    }
    async function resume(id) {
        const result = await planePost(api("resume"), { sessionId: id }, resumeOf);
        sessionDone(result.ok ? result.data.status : undefined, result.ok && result.data.status === "refused" ? result.data.code : undefined);
    }
    async function continueLast() {
        const result = await planePost(api("continue"), {}, resumeOf);
        sessionDone(result.ok ? result.data.status : undefined, result.ok && result.data.status === "refused" ? result.data.code : undefined);
    }
    async function changes(selected) {
        await guarded(planeGet(api("changes"), changesOf), (result) => {
            if (!result.ok)
                return failed(result.message);
            if (result.data.length === 0)
                return body.replaceChildren(note(selected ? (lang() === "es" ? "Esta conversación no conserva una copia del cambio. Comprueba el archivo en la carpeta del proyecto." : "This chat no longer has the change. Check the file in the project folder.") : t("changesEmpty")));
            if (selected) {
                const matches = result.data.filter(file => file.path.split(/[\\/]/u).at(-1) === selected);
                if (matches.length === 1 && matches[0]) {
                    void showDiff(matches[0].index, matches[0].path, matches[0].current);
                    return;
                }
            }
            body.replaceChildren(el("ul", { className: "tp-list" }, result.data.map((file) => {
                const open = el("button", { type: "button", className: "tp-row" }, [
                    el("code", { className: "tp-row-main", text: file.path }),
                    el("span", { className: "tp-row-meta", text: file.current ? (lang() === "es" ? "Copia actual" : "Current copy") : `+${file.added} −${file.removed}` }),
                ]);
                open.addEventListener("click", () => void showDiff(file.index, file.path, file.current));
                return el("li", {}, [open]);
            })));
        });
    }
    function previewControls(path, current = false) {
        if (document.documentElement.dataset.desktop !== "true" || !/\.html?$/iu.test(path))
            return [];
        const es = lang() === "es";
        const preview = el("button", { type: "button", className: "btn btn-primary", id: "project-html-open", dataset: { snapshot: String(current) },
            "aria-controls": "project-html-image", "aria-expanded": "false", text: es ? "Ver diseño" : "View design" });
        const image = el("div", { id: "project-html-image", hidden: true, role: "status" });
        return [el("div", { className: "project-preview" }, [
                preview, note(es ? "Primera pantalla del HTML sin scripts ni recursos externos." : "First screen of the HTML. Scripts and external assets are disabled."), image,
            ])];
    }
    async function showDiff(index, path, current) {
        if (current) {
            const currentOf = (value) => isRecord(value) && value.current === true && typeof value.text === "string" && value.text.length <= 147456 ? value.text : undefined;
            return guarded(planePost(api("changes/diff"), { index, current }, currentOf), result => {
                const back = button(t("changesBack"), () => void changes());
                const es = lang() === "es";
                if (!result.ok) {
                    body.replaceChildren(back, note(es ? "No se puede abrir ahora. Comprueba que el agente haya terminado y que el archivo siga en la carpeta. Se excluyen archivos sensibles, enlaces y archivos grandes." : "Unavailable. Wait for the agent to finish and check the file still exists. Sensitive files, links and large files are excluded.", "warn"));
                }
                else {
                    const lines = result.data.split(/\r?\n/u);
                    const code = lines.length <= 5000 ? el("div", { className: "diff saved-copy", tabindex: "0" }, lines.map(row => el("div", { className: "diff-row", dataset: { kind: "current" } }, [el("span", { className: "diff-text", text: row })]))) :
                        el("pre", { className: "tp-output", tabindex: "0", text: result.data });
                    body.replaceChildren(back, el("p", { className: "tp-sub" }, [el("code", { text: path })]), note(es ? "Copia actual del proyecto. Puede haber cambiado desde aquel mensaje. El historial conserva el nombre del archivo, sin el contenido anterior." : "Current project file. It may have changed since that message. The history kept its name, without the previous contents."), ...(lines.length <= 5000 ? previewControls(path, true) : []), code);
                }
                back.focus({ preventScroll: true });
            });
        }
        await guarded(planePost(api("changes/diff"), { index }, fileDiffOf), (result) => {
            const back = button(t("changesBack"), () => void changes());
            if (!result.ok)
                return body.replaceChildren(back, note(t("changesGone"), "warn"));
            body.replaceChildren(back, el("p", { className: "tp-sub" }, [el("code", { text: path }), ` · +${result.data.added} −${result.data.removed}`]), diffNode(result.data));
            const file = result.data;
            if (document.documentElement.dataset.desktop === "true" && file.isNewFile && /\.html?$/iu.test(path) &&
                !file.removed && file.lines.length > 0 && file.added === file.lines.length && file.lines.length <= 5000 && file.lines.every((r, i) => r.kind === "add" && r.line === i + 1)) {
                body.querySelector(".diff")?.before(...previewControls(path));
            }
            back.focus();
        });
    }
    async function undo() {
        await guarded(planeGet(api("undo"), undoPlanOf), (result) => {
            if (!result.ok)
                return failed(result.message);
            const plan = result.data;
            if ("unavailable" in plan)
                return body.replaceChildren(note(t(plan.unavailable === "sandbox" ? "undoSandbox" : plan.unavailable === "chat-only" ? "undoChatOnly" : "undoNone")));
            const rows = plan.files.map((file) => {
                const state = UNDO_STATE[file.state];
                return el("li", { className: "tp-file", dataset: { state: file.state } }, [
                    el("code", { text: file.rel }),
                    el("span", { className: "tp-row-meta", text: [t(file.action === "remove" ? "undoRemove" : "undoRestore"), state !== undefined ? t(state) : ""].filter(Boolean).join(" · ") }),
                ]);
            });
            const run = button(t("undoRun"), () => void confirmUndo(plan.id), "btn btn-primary");
            body.replaceChildren(note(t("undoLede")), el("ul", { className: "tp-list tp-files" }, rows), el("div", { className: "tp-actions" }, [run]));
        });
    }
    async function confirmUndo(turnId) {
        const result = await planePost(api("undo"), { turnId }, actionResultOf);
        if (result.ok && result.data.status === "awaiting-consent") {
            close();
            deps.notify(t("undoAsked"), "info");
            return;
        }
        deps.notify(t(result.ok && result.data.status === "refused" && result.data.code === "busy" ? "sessionBusy" : "undoNone"), "warn");
        void undo();
    }
    async function output() {
        await guarded(planeGet(api("output"), outputOf), (result) => {
            if (!result.ok)
                return failed(result.message);
            if (result.data.text === null)
                return body.replaceChildren(note(t("outputEmpty")));
            body.replaceChildren(el("pre", { className: "tool-output tp-pre", tabindex: "0", "aria-label": t("outputTitle") }, [el("code", { text: result.data.text })]));
        });
    }
    async function grants() {
        await guarded(planeGet(api("grants"), stringsOf), (result) => {
            if (!result.ok)
                return failed(result.message);
            if (result.data.length === 0)
                return body.replaceChildren(note(t("grantsEmpty")));
            body.replaceChildren(el("ul", { className: "tp-list" }, result.data.map((command) => {
                const revoke = el("button", { type: "button", className: "btn", text: t("grantsRevoke"), "aria-label": t("grantsRevokeLabel", { c: command }) });
                revoke.addEventListener("click", () => void planeDelete(api("grants"), revokedOf, { command }).then(() => grants()));
                return el("li", { className: "tp-grant" }, [el("code", { text: command }), revoke]);
            })));
        });
    }
    async function thoughts(n) {
        await guarded(planeGet(api(`thoughts?n=${n}`), thoughtAnswerOf), (result) => {
            const thought = result.ok ? result.data.thought : undefined;
            // None yet (200 null) or an older one past the last (404): the terminal's empty-state words.
            if (thought === null || (!result.ok && result.status === 404))
                return body.replaceChildren(note(t("thoughtsEmpty")));
            if (thought === undefined)
                return body.replaceChildren(note(t("panelFailed"), "error"));
            title.textContent = t("thoughtsTitle", { i: thought.total - thought.index + 1, n: thought.total });
            const older = button(t("thoughtsOlder"), () => void thoughts(thought.index + 1));
            const newer = button(t("thoughtsNewer"), () => void thoughts(thought.index - 1));
            older.disabled = thought.index >= thought.total;
            newer.disabled = thought.index <= 1;
            body.replaceChildren(el("p", { className: "tp-sub", text: t("thoughtsMeta", { c: number(thought.chars), s: formatElapsed(thought.ms, lang()) }) }), el("pre", { className: "tp-thought", tabindex: "0", "aria-label": t("toolThoughts") }, [thought.text]), el("div", { className: "tp-actions" }, [older, newer]));
        });
    }
    async function context(message) {
        await guarded(planeGet(api("context"), contextOf), (result) => {
            if (!result.ok)
                return failed(result.message);
            const facts = result.data;
            const compact = button(t("contextCompact"), () => void runCompact(), "btn btn-primary");
            compact.disabled = !facts.compactable;
            const parts = [
                el("p", { className: "tp-sub", text: t("contextUsed", { n: number(facts.usedTokens) }) }),
                note(facts.window !== undefined ? t("contextWindow", { n: number(facts.window), p: facts.percent ?? 0 }) : t("contextNoWindow")),
                facts.window !== undefined ? el("progress", { className: "tp-meter", max: "100", value: String(Math.min(100, facts.percent ?? 0)), "aria-label": t("contextTitle") }) : undefined,
                el("div", { className: "tp-actions" }, [compact]),
                message !== undefined ? note(message, "info") : undefined,
            ];
            body.replaceChildren(...parts.filter((part) => part !== undefined));
        });
    }
    async function runCompact() {
        const result = await planePost(api("compact"), {}, compactOf);
        if (!result.ok)
            return context(t("contextCompactFailed"));
        const outcome = result.data;
        if (outcome.status === "compacted")
            return context(t("contextCompacted", { b: number(outcome.beforeTokens), a: number(outcome.afterTokens) }));
        return context(t(outcome.status === "refused" && outcome.code === "busy" ? "sessionBusy" : "contextCompactFailed"));
    }
    const commandRow = (command) => {
        const name = command.names[lang()][0] ?? command.id;
        const terminalOnly = command.web === "terminal-only";
        const pick = el("button", { type: "button", className: "tp-row", dataset: { web: command.web } }, [
            el("code", { className: "tp-row-main", text: name }),
            el("span", { className: "tp-row-meta", text: [localized(command.summary), terminalOnly ? t("commandsTerminal") : ""].filter(Boolean).join(" · ") }),
        ]);
        pick.addEventListener("click", () => {
            close();
            deps.insertCommand(name);
        });
        return el("li", {}, [pick]);
    };
    async function commands() {
        await guarded(loadCommands(), (list) => {
            if (list.length === 0)
                return failed();
            body.replaceChildren(el("ul", { className: "tp-list" }, list.map(commandRow)));
        });
    }
    function draw() {
        if (shown === undefined)
            return;
        const { kind } = shown;
        title.textContent = kind === "not-yet" ? t("toolCommands") : t(TITLES[kind]);
        body.replaceChildren(note(t("panelLoading")));
        switch (kind) {
            case "sessions":
                void sessions();
                break;
            case "changes":
                void changes(shown.arg);
                break;
            case "undo":
                void undo();
                break;
            case "output":
                void output();
                break;
            case "grants":
                void grants();
                break;
            case "thoughts": {
                const n = Number.parseInt(shown.arg ?? "1", 10);
                void thoughts(Number.isFinite(n) && n > 0 ? n : 1);
                break;
            }
            case "context":
                void context();
                break;
            case "commands":
                void commands();
                break;
            case "not-yet":
                body.replaceChildren(note(t("panelNotYet", { c: shown.arg ?? "" })));
                break;
        }
    }
    function show(next) {
        if (shown === undefined)
            returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : undefined;
        shown = next;
        root.hidden = false;
        root.closest(".page-project")?.toggleAttribute("data-panel-open", true);
        draw();
        title.focus();
    }
    function close() {
        if (shown === undefined)
            return;
        shown = undefined;
        generation += 1;
        root.hidden = true;
        root.closest(".page-project")?.toggleAttribute("data-panel-open", false);
        body.replaceChildren();
        (focusable(returnTo) ? returnTo : deps.composer()).focus({ preventScroll: true });
        if (document.activeElement === document.body)
            deps.composer().focus({ preventScroll: true });
        returnTo = undefined;
    }
    byId("proj-panel-close", HTMLButtonElement).addEventListener("click", close);
    root.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || event.defaultPrevented)
            return;
        event.preventDefault();
        event.stopPropagation();
        close();
    });
    return {
        open: (kind, arg) => show({ kind, ...(arg !== undefined ? { arg } : {}) }),
        notYet: (command) => show({ kind: "not-yet", arg: command }),
        close,
        isOpen: () => shown !== undefined,
        refresh: draw,
    };
}
