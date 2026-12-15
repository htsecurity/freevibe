import { planePost } from "../api.js";
import { byId, el } from "../dom.js";
import { lang, localized } from "../i18n.js";
const modes = {
    ask: ["Preguntar", "Ask", "Revisa cambios y comandos antes de aprobarlos.", "Review edits and commands that need approval in Freevibe."],
    plan: ["Solo lectura", "Read only", "Propone un plan sin cambiar archivos.", "Inspect files and propose a plan without editing."],
    "auto-edit": ["Aceptar ediciones", "Accept edits", "Edita sin preguntar. Algunos comandos requieren permiso.", "Edit project files. Freevibe still asks about commands that need approval."],
    "claude-auto": ["Auto de Claude", "Claude Auto", "Claude revisa el riesgo de cada acción. Requiere un plan compatible.", "Claude Code evaluates actions and blocks ones it considers risky. Requires a supported plan."],
    "dont-ask": ["Denegar si requiere permiso", "Deny if permission required", "Claude omite las acciones que requieren aprobación.", "Claude Code skips actions that would need your approval."],
    workspace: ["Solo el proyecto", "Workspace", "Codex edita y ejecuta comandos en su entorno de trabajo sin ampliar permisos.", "Codex edits and runs commands in its workspace-write sandbox. Additional access requests are denied."],
    review: ["Revisión automática", "Auto-review", "Codex revisa por ti las solicitudes de acceso adicional.", "Codex reviews requests for additional access on your behalf from the workspace sandbox."],
    "full-access": ["Acceso total", "Full access", "Puede ejecutar comandos, usar la red y cambiar archivos fuera del proyecto sin preguntarte.", "Can run commands, use the network and change files outside the project without asking."],
};
const native = (mode) => mode !== "ask" && mode !== "plan" && mode !== "auto-edit";
const nameOf = (who) => who === "claude" ? "Claude Code" : "Codex";
function grantOf(data) {
    if (typeof data !== "object" || !data || !("grant" in data) || typeof data.grant !== "string")
        return;
    return /^[A-Za-z0-9_-]{43}$/u.test(data.grant) ? data.grant : undefined;
}
/** Scope modes to the visible conversation and the selected agent. Never store a grant on disk. */
export function initAgentPermissions(redraw) {
    const button = byId("proj-permissions", HTMLButtonElement);
    const dialog = byId("agent-permissions", HTMLDialogElement);
    const title = byId("agent-permissions-title", HTMLElement);
    const body = byId("agent-permissions-body", HTMLElement);
    const close = byId("agent-permissions-close", HTMLButtonElement);
    const picks = new Map();
    let context;
    let scope;
    let revision = 0;
    function choice() {
        return (context && picks.get(context.who)) ?? { permission: context?.plan ? "plan" : "ask" };
    }
    function render(next) {
        const newScope = next && JSON.stringify([next.pid, next.sessionId, next.sandbox]);
        if (newScope !== scope || next?.who !== context?.who) {
            revision++;
            if (dialog.open)
                dialog.close();
            // Only an uninterrupted selection can use a previous grant. Coming back to a draft requires a fresh decision.
            picks.clear();
        }
        scope = newScope;
        context = next;
        button.hidden = !next;
        if (!next) {
            delete button.dataset.permission;
            button.textContent = "";
            button.removeAttribute("title");
            return "";
        }
        const es = lang() === "es";
        const { permission } = choice();
        const copy = modes[permission];
        button.dataset.permission = permission;
        button.textContent = `${es ? "Permisos" : "Permissions"} · ${copy[es ? 0 : 1]} ▾`;
        button.title = copy[es ? 2 : 3];
        return native(permission) ? (es ? "Freevibe no puede deshacer estos cambios." : "Freevibe cannot undo these changes.") : copy[es ? 2 : 3];
    }
    function open() {
        if (!context || dialog.open)
            return;
        const { who, pid, sessionId, sandbox } = context;
        const es = lang() === "es";
        const name = nameOf(who);
        const generation = ++revision;
        const current = choice().permission;
        const active = () => generation === revision && dialog.open;
        const error = el("p", { role: "alert", className: "agent-permissions-error", hidden: true });
        let busy = false;
        async function apply(permission) {
            if (!active() || busy)
                return;
            let grant;
            if (native(permission)) {
                if (sandbox || !sessionId)
                    return;
                busy = true;
                const result = await planePost(`/app/api/projects/${pid}/agent-access`, { agent: who, permission, sessionId, confirm: true }, grantOf);
                busy = false;
                if (!active())
                    return;
                if (!result.ok) {
                    error.hidden = false;
                    error.textContent = result.message ? localized(result.message) : es ? "No se pudo activar. Revisa las herramientas locales." : "Could not enable this mode. Check local tools.";
                    return;
                }
                grant = result.data;
            }
            picks.set(who, { permission, ...(grant ? { grant } : {}) });
            dialog.close();
            redraw();
            button.focus();
        }
        function confirmFull() {
            title.textContent = es ? `¿Dar acceso total a ${name}?` : `Allow ${name} full access?`;
            const cancel = el("button", { type: "button", className: "agent-cancel", text: es ? "Cancelar" : "Cancel" });
            const accept = el("button", { type: "button", id: "agent-full-confirm", text: es ? "Activar acceso total" : "Enable full access" });
            cancel.addEventListener("click", () => dialog.close());
            accept.addEventListener("click", () => void apply("full-access"));
            body.replaceChildren(el("p", { text: modes["full-access"][es ? 2 : 3] }), el("p", { text: es ? "Los cambios los hace el programa directamente. Freevibe no puede deshacerlos. Solo se activa para este agente y esta conversación en esta pestaña. Al recargar se desactiva." : "The client makes changes directly. Freevibe cannot undo them. Applies only to this agent and conversation in this tab. Reloading resets it." }), error, el("div", { className: "agent-confirm" }, [cancel, accept]));
            cancel.focus();
        }
        title.textContent = (es ? "Permisos de " : "Permissions for ") + name;
        const items = ["ask", "plan", "auto-edit", ...(who === "claude" ? ["claude-auto", "dont-ask"] : ["workspace", "review"]), "full-access"];
        body.replaceChildren(el("p", { text: es ? "Solo para las próximas tareas de este chat." : "Only for new tasks in this conversation." }));
        for (const id of items) {
            if (id === items[3])
                body.append(el("h3", { text: sandbox || !sessionId ? (es ? "Modos nativos no disponibles en esta sesión" : "Native modes unavailable in this session") : es ? `Herramientas de ${name} · sin Deshacer` : `${name} tools · no Undo` }));
            const [label, en, info, infoEn] = modes[id];
            const row = el("button", { type: "button", className: "agent-mode", dataset: { permission: id }, "aria-pressed": String(id === current), disabled: native(id) && (sandbox || !sessionId) }, [
                el("strong", { text: es ? label : en }), el("span", { text: es ? info : infoEn }),
            ]);
            row.addEventListener("click", () => {
                if (busy)
                    return;
                if (id === "full-access")
                    confirmFull();
                else
                    void apply(id);
            });
            body.append(row);
        }
        body.append(error);
        dialog.showModal();
        body.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
        dialog.scrollTop = 0;
    }
    close.addEventListener("click", () => dialog.close());
    button.addEventListener("click", open);
    return { render, choice, open };
}
