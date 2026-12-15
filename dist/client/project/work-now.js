import { jobs, owner, states } from "./work-model.js";
const verbs = {
    read: ["Leyendo", "Reading"], write: ["Editando", "Editing"], check: ["Probando", "Testing"], command: ["Ejecutando", "Running"],
    connect: ["Consultando MCP", "Calling MCP"], search: ["Buscando", "Searching"], agent: ["Subtarea en curso", "Subtask running"],
    workflow: ["Coordinando tareas", "Coordinating tasks"], advisor: ["Pidiendo consejo", "Getting advice"], tool: ["Usando una herramienta", "Using a tool"],
};
export function digital(ms) {
    const n = Math.max(0, Math.floor(ms / 1000));
    const digits = (s) => String(s).padStart(2, "0");
    return (n >= 3600 ? Math.floor(n / 3600) + ":" : "") + digits(Math.floor(n / 60) % 60) + ":" + digits(n % 60);
}
export function activityTime(ms, tr) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? s + " s" : Math.floor(s / 60) + tr(" min ", " min ") + s % 60 + " s";
}
function focusNode(board, active) {
    let selected;
    for (const node of board.nodes) {
        if (active && node.state !== "running")
            continue;
        if (!selected || (node.updated ?? node.id) >= (selected.updated ?? selected.id))
            selected = node;
    }
    return selected;
}
function step(n, tr) {
    const title = n.title && n.kind !== "workflow" && n.kind !== "agent" ? n.title : "";
    if (n.queued && n.state === "running")
        return tr("En espera", "Pending") + " · " + tr(...jobs[n.kind]);
    return tr(...verbs[n.kind]) + (title ? " " + title : "");
}
export function activityNow(board, pending, offline, now, tr) {
    const who = board.owner === "grok" ? "Grok" : board.owner === "claude" ? "Claude" : board.owner === "freevibe" ? tr("tu IA", "your AI") : owner[board.owner];
    const signal = board.signal;
    const delta = Math.max(0, now - (board.lastSignal ?? board.at));
    const latest = focusNode(board, false), active = focusNode(board, true);
    const recent = signal === "message" ? tr("Respuesta en curso", "Reply in progress") :
        signal === "sent" ? tr("Petición enviada", "Request sent") :
            signal === "plan" ? tr("Plan actualizado", "Plan updated") :
                signal === "allowed" ? tr("Permiso concedido", "Approved") :
                    signal === "declined" ? tr("Permiso denegado", "Declined") :
                        latest ? (latest.state === "running" ? step(latest, tr) : tr(...jobs[latest.kind]) + (latest.title && latest.kind !== "workflow" ? " · " + latest.title : "") + " · " + tr(...states[latest.state])) :
                            tr("Inicio de la tarea", "Task started");
    const detail = delta < 1000 ? tr("Ahora", "Just now") : tr("Hace ", "") + activityTime(delta, tr) + tr("", " ago");
    const from = activityTime(delta, tr);
    const files = board.files === 1 ? tr("1 archivo con cambios", "1 file changed") : board.files + tr(" archivos con cambios", " files changed");
    const result = board.files ? files + (board.partial ? tr(" · Lista parcial", " · Partial list") : "") : board.partial ? tr("Revisa la carpeta. La comprobación está incompleta.", "Check your folder. The scan was incomplete.") : "";
    if (board.state !== "running") {
        const label = board.state === "done" ? (board.files ? tr("Cambios listos", "Changes ready") : tr("Respuesta sin cambios registrados", "Reply without recorded edits")) :
            board.state === "error" && signal === "lost" ? tr("Se perdió la conexión con ", "Lost connection to ") + who :
                board.state === "error" && signal === "timed-out" ? tr("Se agotó el tiempo de espera", "Timed out") : tr(...states[board.state]);
        const hint = result || (board.state === "done" ? tr("Si pediste un archivo, revisa la carpeta.", "If you asked for a file, check your folder.") :
            board.state === "cancelled" ? tr("Se detuvo la tarea. Revisa los cambios antes de seguir.", "Task stopped. Check changes before continuing.") :
                tr("Revisa la carpeta antes de volver a intentarlo.", "Check the folder before trying again."));
        return { tone: board.state, label, hint, detail, recent };
    }
    if (offline)
        return { tone: "offline", label: tr("Reconectando con Freevibe", "Reconnecting to Freevibe"), hint: tr("Sin conexión. El agente podría seguir trabajando.", "Offline. The agent may still be working."), detail, recent };
    if (signal === "lost" || signal === "timed-out")
        return { tone: "error", label: signal === "lost" ? tr("Conexión interrumpida", "Connection lost") : tr("Tiempo agotado", "Timed out"), hint: recent, detail, recent };
    if (pending)
        return { tone: "permission", label: tr("Te toca decidir", "Your approval is needed"), hint: tr("Revisa la solicitud de arriba.", "Review the request above."), detail, recent };
    if (board.retryIn)
        return { tone: "quiet", label: tr("Límite del modelo", "Model rate limit"), hint: tr("Reintento en ", "Retry in ") + board.retryIn + " s", detail, recent };
    if (delta >= 8000) {
        const limit = (board.owner === "agy" || board.owner === "grok" || board.owner === "opencode" || board.owner === "muse") && now - board.at >= 25 * 60_000 ?
            tr("El cliente tiene un límite de 30 min por petición.", "The client has a 30 min request limit.") : tr("Puedes esperar o detener la tarea.", "You can wait or stop the task.");
        return { tone: "quiet", label: tr("Esperando a ", "Waiting for ") + who, hint: tr("Sin novedades desde hace ", "No updates for ") + from + " · " + limit, detail, recent };
    }
    const parallel = board.nodes.filter(r => r.kind === "agent" && r.state === "running").length;
    const label = parallel > 1 ? tr("En paralelo", "In parallel") :
        signal === "message" ? tr("Recibiendo respuesta", "Receiving reply") :
            signal === "plan" ? tr("Plan actualizado", "Plan updated") :
                signal === "declined" ? tr("Acción rechazada", "Action declined") :
                    signal === "allowed" ? tr("Permiso concedido", "Permission granted") :
                        active ? step(active, tr) :
                            board.nodes.some(r => r.kind === "agent") && board.nodes.filter(r => r.kind === "agent").every(r => r.state === "done") ? tr("Reuniendo resultados", "Combining results") :
                                !board.requests ? tr("Preparando la tarea", "Preparing the task") : tr("Esperando a ", "Waiting for ") + who;
    return { tone: "active", label, hint: tr("Última señal", "Last update") + " · " + detail, detail, recent };
}
export function failureText(board, tr) {
    if (board.state === "cancelled")
        return tr("Has detenido la tarea. Los cambios ya hechos pueden seguir en la carpeta.", "Task stopped. Previous edits can still be in the folder.");
    if (board.state !== "error" && board.state !== "unconfirmed")
        return "";
    switch (board.problem) {
        case "access": return tr("No se pudo confirmar el acceso al cliente. Revisa la conexión de tu cuenta.", "Client access could not be verified. Check your account connection.");
        case "client": return tr("El cliente no pudo iniciar la sesión de trabajo.", "The client could not start a work session.");
        case "model": return tr("El cliente no confirmó el modelo o el nivel. Vuelve a elegirlo.", "The client did not confirm the model or level. Choose again.");
        case "mode": return tr("El cliente no permite solicitar permisos con este modo.", "The client cannot request permissions in this mode.");
        case "oversize": return tr("Se superó el límite de texto de Freevibe.", "Freevibe’s text limit was reached.");
        case "timed-out": return tr("El cliente no contestó dentro del tiempo previsto.", "The client did not respond in time.");
        case "lost":
        case "stream_broken": return tr("Se interrumpió la conexión antes del resultado.", "The connection dropped before the result arrived.");
        case "max_turn_requests": return tr("El agente alcanzó el límite de peticiones del turno.", "The agent reached the request limit for this turn.");
        case "max_tokens": return tr("El agente alcanzó su límite de respuesta.", "The agent reached the response limit.");
        case "refusal": return tr("El agente rechazó la petición.", "The agent declined the request.");
        case "cancelled": return tr("El cliente indicó que la tarea se canceló.", "The client reported a cancelled task.");
        case "empty": return tr("El agente acabó sin enviar una respuesta escrita.", "The agent finished without a written reply.");
        case "rate_limited": return tr("El servicio ha indicado un límite de uso. Consulta Consumo.", "The service reported a usage limit. Check Usage.");
        case "network": return tr("No se pudo establecer la conexión.", "Could not establish a connection.");
        case "no_providers":
        case "all_failed": return tr("No hubo un proveedor disponible para responder.", "No provider was available to respond.");
        case "permission": return tr("La sesión terminó con un permiso sin resolver.", "The session ended with an unresolved approval.");
        case "stall": return tr("El agente dejó de responder.", "The agent stopped responding.");
        case "malformed": return tr("El agente envió una instrucción que no se pudo aplicar.", "The agent sent an invalid instruction.");
        case "rpc": return tr("El cliente devolvió un error sin confirmar el resultado.", "The client returned an error without confirming the outcome.");
        default: return tr("No se confirmó el resultado. No hay un motivo verificable.", "The result was not confirmed. No verified cause is available.");
    }
}
