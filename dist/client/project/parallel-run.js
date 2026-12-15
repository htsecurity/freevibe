import { planeGet, planePost, planePut } from "../api.js";
import { localized } from "../i18n.js";
import { sessionSet } from "../storage.js";
import { localOf } from "../views/settings-data.js";
import { modelsOf } from "./agent-models.js";
import { actionOf, modelListOf } from "./model-data.js";
import { rememberChoice } from "./parallel-data.js";
import { tr } from "./pair-ui.js";
import { stageCopyDraft, recoverCopy } from "./project-drafts.js";
import { inputAcceptedOf, projectStateOf } from "./wire-check.js";
export async function listModels(pid, who) {
    if (who !== "freevibe") {
        const listed = await planePost("/app/api/projects/" + pid + "/agent-models", { agent: who }, modelsOf);
        if (!listed.ok)
            return { rows: [], error: listed.message ? localized(listed.message) : tr("Comprueba la conexión en Mis cuentas.", "Check the connection in My accounts.") };
        return { rows: listed.data.map(row => ({ id: row.id, name: row.label, who })) };
    }
    const [models, local] = await Promise.all([planeGet("/app/api/models?pid=" + pid, modelListOf), planeGet("/app/api/models/local", localOf)]);
    const rows = [];
    const seen = new Set();
    const add = (id, name) => {
        if (seen.has(id))
            return;
        seen.add(id);
        rows.push({ who, id, name });
    };
    if (local.ok)
        for (const m of local.data.models)
            if (m.ref && m.eligible && m.tools)
                add(m.ref, "Local · " + m.id);
    if (models.ok)
        for (const m of models.data.models) {
            if (!m.tools || m.superseded)
                continue;
            const source = m.keyState === "local" ? "Local" : m.free ? tr("Gratuito", "Free") : tr("API de pago", "Paid API");
            add(m.ref, [source, m.name, m.provider].join(" · "));
        }
    return rows.length ? { rows } : { rows, error: tr("Conecta un modelo con herramientas o inicia un modelo local.", "Connect a model with tools or start a local model.") };
}
/** One POST per new copy, never retried. Each one is addressed to its own fresh session.
 * A consent request (including one caused by changing prices) never resumes the submission. */
export async function submitCopy(copy, task) {
    const base = "/app/api/projects/" + copy.pid;
    const failed = (message) => ({ state: "unknown", pick: task.pick, message });
    const unknown = tr("Sin confirmación. Abre el chat antes de volver a enviar.", "Not confirmed. Check this chat before sending again.");
    const state = await planeGet(base + "/state", projectStateOf);
    if (!state.ok)
        return failed(state.message ? localized(state.message) : unknown);
    const sessionId = state.data.session.id;
    if (!sessionId || state.data.pid !== copy.pid || state.data.turn || state.data.pending.length || state.data.chatOnly ||
        state.data.transcript.length || state.data.session.resumed || state.data.snapshot?.sandbox)
        return failed(tr("La copia no está lista. Revisa su conversación.", "The copy is not ready. Check its conversation."));
    const { pick } = task;
    const key = copy.pid + "/" + sessionId;
    // Persist while the fresh writer is still live. The server consumes only this exact text on acceptance.
    rememberChoice(copy, sessionId, pick);
    sessionSet("fv.client." + key, pick.who);
    const staged = stageCopyDraft(key, task.text);
    try {
        return await launch();
    }
    finally {
        staged.settle();
    }
    async function launch() {
        const backup = await staged.backup;
        const refused = async (message) => {
            // A denied send has no user-message frame. Keep the exact assignment in
            // this empty chat only, without retrying, opening a client, or saving grants.
            staged.settle();
            const kept = await recoverCopy(key, task.text, backup.state === "saved");
            return { state: "refused", pick, message: kept ? message : message + " " + tr("El borrador solo está en esta ventana. Ábrelo antes de cerrar.", "This draft is only in this window. Open it before closing.") };
        };
        if (pick.who === "freevibe") {
            const chosen = await planePut(base + "/model", { ref: pick.id, pin: true }, actionOf);
            if (!chosen.ok)
                return refused(chosen.message ? localized(chosen.message) : tr("No se pudo elegir ese modelo.", "Unable to select that model."));
            if (chosen.data.status !== "applied")
                return refused(chosen.data.status === "awaiting-consent"
                    ? tr("Falta tu permiso. Abre la copia y vuelve a enviar si quieres.", "Permission required. Open the copy before sending manually.")
                    : tr("Falta una clave. Configura el proveedor antes de enviar.", "Missing key. Set up this provider before sending."));
        }
        const clientMsgId = Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, "0")).join("");
        const input = { text: task.text, sessionId, clientMsgId, assignmentDraft: true, ...(pick.who === "freevibe" ? {} : { agent: pick.who, permission: "ask", model: { id: pick.id } }) };
        const result = await planePost(base + "/input", input, inputAcceptedOf);
        if (!result.ok) {
            if (result.status >= 400 && result.status < 500)
                return refused(result.message ? localized(result.message) : tr("No se pudo enviar. Abre la copia para revisar el borrador.", "Not sent. Open this copy to review the draft."));
            // A broken connection can mean the server already accepted the turn.
            // Keep the text accessible in memory without saving it over a receipt.
            staged.settle();
            await recoverCopy(key, task.text, backup.state === "saved", true);
            return failed(unknown);
        }
        staged.settle(result.data.draftPending === true);
        return { state: "accepted", pick };
    }
}
