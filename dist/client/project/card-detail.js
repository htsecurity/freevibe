/**
 * What a permission card shows above its options (web spec §5.4, F17): a command first and never cut,
 * with its folder and shell; the model's own words (`why`) below it, quoted, labelled "La IA dice:" and
 * capped at 300 characters with "ver todo"; a file change as its diff, cut at 2,000 rows by the server
 * with a note and a button for the whole change; the undo overwrite card lists the files that changed
 * again. Text only, in text nodes.
 */
import { el } from "../dom.js";
import { lang, t } from "../i18n.js";
import { applyReviewView } from "./apply-review-view.js";
import { revealDiffText, revealText } from "./reveal.js";
import { isRecord, num, str } from "./wire-check.js";
const WHY_MAX = 300;
const SIGN = { add: "+", remove: "−", context: " " };
function diffLinesOf(value) {
    if (!Array.isArray(value))
        return [];
    return value.flatMap((line) => {
        if (!isRecord(line) || typeof line.text !== "string")
            return [];
        const kind = line.kind === "add" || line.kind === "remove" ? line.kind : "context";
        return [{ kind, line: num(line.line) ?? 0, text: line.text }];
    });
}
/** A diff as rows of sign, line number and text (§5.3 tool card, §5.4 file card). */
export function diffNode(diff) {
    const rows = diffLinesOf(diff.lines).map((line) => el("div", { className: "diff-row", dataset: { kind: line.kind } }, [
        el("span", { className: "diff-sign", "aria-hidden": "true", text: SIGN[line.kind] }),
        el("span", { className: "diff-num", "aria-hidden": "true", text: String(line.line) }),
        el("span", { className: "diff-text", text: revealDiffText(line.text) }),
    ]));
    return el("div", { className: "diff", tabindex: "0", role: "group", "aria-label": t("toolDiff") }, rows);
}
function whyNode(raw) {
    const why = revealText(raw);
    const long = why.length > WHY_MAX;
    const text = el("span", { className: "why-text", text: long ? `${why.slice(0, WHY_MAX)}…` : why });
    const children = [el("span", { className: "why-label", text: t("cardWhyLabel") }), " ", text];
    if (long) {
        const more = el("button", { type: "button", className: "link-btn", text: t("cardShowAll") });
        more.addEventListener("click", () => {
            text.textContent = why;
            more.remove();
        });
        children.push(" ", more);
    }
    return el("blockquote", { className: "why" }, children);
}
function commandDetail(request) {
    const command = revealText(str(request.command) ?? "");
    const cwd = str(request.cwd);
    const shell = str(request.shell);
    const meta = [cwd !== undefined ? t("cardCwd", { cwd: revealText(cwd) }) : "", shell !== undefined ? t("cardShell", { shell: revealText(shell) }) : ""].filter(Boolean).join(" · ");
    const why = str(request.why);
    return {
        truncated: false,
        node: el("div", { className: "pcard-detail" }, [
            el("pre", { className: "pcard-cmd", tabindex: "0" }, [el("code", { text: command })]),
            meta !== "" ? el("p", { className: "pcard-meta", text: meta }) : null,
            why !== undefined && why.trim() !== "" ? whyNode(why) : null,
        ]),
    };
}
function fileDetail(request) {
    const diff = isRecord(request.diff) ? request.diff : {};
    const lines = diffLinesOf(diff.lines);
    const truncated = diff.truncated === true;
    const total = num(diff.totalRows) ?? lines.length;
    return {
        truncated,
        ...(truncated ? { diff: { shown: lines.length, total } } : {}),
        node: el("div", { className: "pcard-detail" }, [
            el("p", { className: "pcard-file" }, [el("span", { className: "pcard-file-label", text: `${t("cardFileLabel")}: ` }), el("code", { text: revealText(str(diff.path) ?? "") })]),
            diffNode({ lines }),
        ]),
    };
}
/** A folder-gate card's folder (S5-R2-01), first and in bold, as the TUI's first-run card shows it. */
function folderDetail(folder) {
    return {
        truncated: false,
        node: el("p", { className: "pcard-file pcard-folder" }, [el("span", { className: "pcard-file-label", text: `${t("welcomeFolder")}: ` }), el("strong", { text: revealText(folder) })]),
    };
}
/** `confirm/undo-overwrite` (P22): the files that changed again since the turn, by their redacted paths. */
function undoDetail(detail) {
    const undo = detail !== undefined && isRecord(detail.undo) ? detail.undo : undefined;
    const files = undo !== undefined && Array.isArray(undo.files) ? undo.files : [];
    const paths = files.flatMap((file) => (isRecord(file) && typeof file.rel === "string" ? [revealText(file.rel)] : []));
    if (paths.length === 0)
        return { node: undefined, truncated: false };
    return { truncated: false, node: el("div", { className: "pcard-detail" }, [el("ul", { className: "pcard-files" }, paths.map((path) => el("li", {}, [el("code", { text: path })])))]) };
}
/**
 * `permission/web` (F8): the host as its punycode key, large (what a session grant would name), then the
 * whole address, wrapped and never cut, its query marked apart; every invisible character spelled out.
 */
function webDetail(url, host, subtask) {
    const shown = revealText(url);
    const queryAt = shown.indexOf("?");
    const address = queryAt < 0
        ? [el("code", { text: shown })]
        : [el("code", { text: shown.slice(0, queryAt) }), el("code", { className: "pcard-query", text: shown.slice(queryAt) })];
    return {
        truncated: false,
        node: el("div", { className: "pcard-detail" }, [
            host !== undefined ? el("p", { className: "pcard-host", text: revealText(host) }) : null,
            el("pre", { className: "pcard-cmd", tabindex: "0" }, address),
            // P50: a subtask's address names it ("Lo pide: subtarea {n}").
            subtask !== undefined ? el("p", { className: "pcard-meta pcard-asker", text: t("cardAskedBySubtask", { n: subtask }) }) : null,
        ]),
    };
}
const pathList = (value) => (Array.isArray(value) ? value.filter((path) => typeof path === "string") : []);
const pathRows = (paths) => paths.map((path) => el("li", { className: "apply-row" }, [el("code", { text: revealText(path) })]));
/**
 * The unapplied files a reset would lose (§7.2): the copy's paths, every invisible character spelled out;
 * the files deleted in the copy apart, since a deletion is never applied (S9a-R1-09).
 */
function resetDetail(detail) {
    const files = pathList(detail.resetFiles);
    const deleted = pathList(detail.resetDeleted);
    // The files, then the body (the apply-first advice for them, then the one deletion line), then the
    // deleted files that line introduces (S9a-R1-09): the advice never sits under a file it cannot keep.
    return {
        truncated: false,
        node: files.length > 0 ? el("div", { className: "pcard-detail" }, [el("ul", { className: "apply-list" }, pathRows(files))]) : undefined,
        ...(deleted.length > 0 ? { trailing: el("div", { className: "pcard-detail" }, [el("ul", { className: "apply-list", dataset: { group: "deleted" } }, pathRows(deleted))]) } : {}),
    };
}
function shortFields(raw) {
    try {
        const data = JSON.parse(raw);
        if (!isRecord(data) || raw.length > 164)
            return;
        const entries = Object.entries(data);
        if (entries.length < 1 || entries.length > 3)
            return;
        const summary = el("dl", { className: "pcard-fields" });
        for (const [key, value] of entries) {
            if (!/^[\p{L}\d_ -]{1,34}$/u.test(key) || typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
                return;
            const display = revealText(String(value));
            if (!display.trim() || display.trim() !== display || display.length > 80)
                return;
            const label = key === "hora" ? (lang() === "es" ? "Hora de consulta" : "Requested time") :
                lang() === "es" && /^(?:path|file_path|filepath)$/iu.test(key) ? "Archivo" :
                    lang() === "es" && /^content$/iu.test(key) ? "Contenido" :
                        lang() === "es" && /^command$/iu.test(key) ? "Comando" : key;
            summary.append(el("div", {}, [el("dt", { text: label }), el("dd", { text: display, dir: "auto" })]));
        }
        return summary;
    }
    catch {
        return;
    }
}
export function detailView(kind, detail, owner) {
    const folder = detail !== undefined && kind.startsWith("consent/") ? str(detail.folder) : undefined;
    if (folder !== undefined)
        return folderDetail(folder);
    if (kind === "confirm/undo-overwrite")
        return undoDetail(detail);
    if (kind === "confirm/sandbox-apply") {
        const review = applyReviewView(detail, owner);
        if (review !== undefined)
            return { node: review.node, truncated: false, selection: review.selection, replacesBody: true, optionState: review.optionState, onChange: review.onChange, restoreSelection: review.restore };
    }
    if (kind === "confirm/sandbox-reset" && detail !== undefined && Array.isArray(detail.resetFiles))
        return resetDetail(detail);
    const request = detail !== undefined && isRecord(detail.request) ? detail.request : undefined;
    if (request === undefined)
        return { node: undefined, truncated: false };
    if (kind === "permission/mcp" && request.kind === "mcp") {
        const labels = [request.server, request.endpoint, request.tool, request.arguments].map(v => revealText(str(v) ?? ""));
        const values = shortFields(str(request.arguments) ?? "");
        const code = el("pre", { className: "pcard-cmd", tabindex: "0" }, [el("code", { text: labels[3] })]);
        return {
            node: el("div", { className: "pcard-mcp" }, [
                el("strong", { className: "pcard-host", text: labels[0] + " · " + labels[2] }),
                request.protocol !== "acp" && el("div", { text: labels[1] }),
                values
                    ? el("details", { className: "pcard-data" }, [el("summary", { text: lang() === "es" ? "Ver datos exactos" : "See exact data" }), code])
                    : code,
            ]), ...(values ? { values } : {}), truncated: false,
        };
    }
    if (kind === "permission/command" && request.kind === "command")
        return commandDetail(request);
    if (kind === "permission/file" && request.kind === "file")
        return fileDetail(request);
    if (request.kind === "web" && typeof request.url === "string")
        return webDetail(request.url, str(request.host), typeof request.subtask === "number" ? request.subtask : undefined);
    return { node: undefined, truncated: false };
}
