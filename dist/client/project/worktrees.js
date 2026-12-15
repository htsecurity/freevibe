import { planePost } from "../api.js";
import { el } from "../dom.js";
import { localized, t } from "../i18n.js";
import { openProject } from "./open.js";
import { action, tr } from "./pair-ui.js";
import { revealText } from "./reveal.js";
import { isRecord } from "./wire-check.js";
function listingOf(data) {
    if (!isRecord(data) || typeof data.partial !== "boolean" || !Array.isArray(data.folders) || data.folders.length > 50)
        return;
    const folders = [];
    for (const f of data.folders) {
        if (!isRecord(f) || typeof f.path !== "string" || !/^(?:\/|[a-z]:[\\/])/iu.test(f.path) ||
            typeof f.branch !== "string" || !f.branch || f.path.length > 4096 || f.branch.length > 4096 ||
            /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(f.branch + f.path) ||
            typeof f.current !== "boolean" || typeof f.detached !== "boolean")
            return;
        folders.push({ path: f.path, branch: f.branch, current: f.current, detached: f.detached });
    }
    if (folders.length && folders.filter(f => f.current).length !== 1)
        return;
    return { folders, partial: data.partial };
}
let active;
export function closeFolders() {
    if (active?.open)
        active.close();
}
const hint = (text) => el("p", { className: "guard-note", text });
async function list(pid, name, inspect) {
    if (active?.open)
        return;
    const title = el("h2", { id: "folders-title", tabindex: "-1", text: tr("Copias de Git", "Git worktrees") });
    const modal = el("dialog", { id: "team-copies", className: "guard-dialog", "aria-labelledby": title.id });
    const close = action(t("close"), () => modal.close());
    const body = el("div", { className: "folders-body" });
    const status = el("p", { className: "guard-note", role: "status", text: tr("Buscando copias…", "Finding worktrees…") });
    const intro = hint(tr("Si el agente guarda en otra copia de ", "If your agent saves in another copy of ") + name +
        tr(", elige la misma carpeta antes de activar Guardián. Abrir una copia conserva las demás.", ", select the same folder before starting Guardian. Opening one leaves the others alone."));
    modal.append(el("header", {}, [title, close]), intro, body, status);
    modal.addEventListener("keydown", event => event.stopPropagation());
    modal.addEventListener("close", () => {
        modal.remove();
        if (active !== modal)
            return;
        active = undefined;
        // The live task list can have replaced the opener since the dialog was shown.
        if (document.activeElement === document.body) {
            Array.from(document.querySelectorAll(".team-copies"))
                .find(node => node.dataset.key === "copies-" + pid)?.focus({ preventScroll: true });
        }
    }, { once: true });
    active = modal;
    document.body.append(modal);
    modal.showModal();
    title.focus();
    const result = await planePost("/app/api/projects/" + pid + "/guardian", { action: "folders" }, listingOf);
    if (!modal.open)
        return;
    if (!result.ok) {
        status.textContent = result.message ? localized(result.message) : t("pickerFailed");
        return;
    }
    const { folders, partial } = result.data;
    if (!folders.length) {
        status.textContent = tr("No se encontró un repositorio compatible en la raíz. Abre la carpeta donde trabaja tu agente desde Equipo.", "No supported repository at this root. Open your agent’s working folder from Team.");
        return;
    }
    let pending = false;
    async function pick(folder) {
        if (pending || !modal.open)
            return;
        if (folder.current) {
            modal.close();
            inspect(pid);
            return;
        }
        pending = true;
        for (const node of body.querySelectorAll("button,input"))
            node.setAttribute("disabled", "");
        status.textContent = tr("Abriendo carpeta…", "Opening folder…");
        // Selecting the visible folder uses the normal trust prompt. Never auto-approve, arm or send.
        const outcome = await openProject({ path: folder.path });
        if (!modal.open)
            return;
        if (outcome.kind === "open" || outcome.kind === "waiting") {
            modal.close();
            if (outcome.kind === "open")
                inspect(outcome.pid);
            return;
        }
        pending = false;
        for (const node of body.querySelectorAll("button,input"))
            node.removeAttribute("disabled");
        status.textContent = outcome.text;
        status.focus();
    }
    const placeholder = tr("Buscar por rama o carpeta", "Search branch or folder");
    const input = el("input", { id: "folders-filter", type: "search", className: "text-input", placeholder, "aria-label": placeholder });
    const choices = el("div", { className: "folders-choices" });
    const draw = () => {
        const query = input.value.toLocaleLowerCase().trim();
        const found = folders.filter(f => (f.branch + " " + f.path).toLocaleLowerCase().includes(query));
        choices.replaceChildren(...found.map(folder => {
            const caption = folder.current ? tr("Abrir Guardián", "Open Guardian") : tr("Abrir copia", "Open worktree");
            const button = action(caption, () => void pick(folder));
            const branch = (folder.detached ? tr("Sin rama · ", "Detached · ") : "") + revealText(folder.branch);
            const path = revealText(folder.path);
            button.setAttribute("aria-label", caption + " · " + branch + " · " + path);
            return el("div", { className: "folder-choice", dataset: { current: String(folder.current) } }, [
                el("div", {}, [el("strong", { text: branch }), folder.current && el("span", { text: tr("Actual", "Current") }), el("code", { text: path })]),
                button,
            ]);
        }));
        status.textContent = !found.length ? tr("Sin coincidencias", "No matches") :
            folders.length === 1 ? tr("Solo está disponible esta carpeta.", "Only this folder is available.") :
                tr("Carpetas visibles", "Visible folders") + " · " + found.length + "/" + folders.length;
    };
    status.tabIndex = -1;
    input.addEventListener("input", draw);
    if (folders.length > 1)
        body.append(input);
    body.append(choices);
    if (partial)
        body.append(hint(tr("Se han omitido copias incompletas, no verificadas o fuera del límite de 48 entradas.", "Some entries were incomplete, unverified or beyond the 48-entry limit.")));
    draw();
}
export function copiesButton(pid, name, inspect) {
    const button = action(tr("Ver copias Git", "Git worktrees"), () => void list(pid, name, inspect));
    button.className = "team-copies";
    button.dataset.key = "copies-" + pid;
    button.setAttribute("aria-haspopup", "dialog");
    return button;
}
