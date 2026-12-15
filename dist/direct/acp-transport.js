import { stepText } from "../agent/service/step-text.js";
import { stripTerminal } from "../lib/sanitize.js";
import { acpName } from "./acp-types.js";
import { AcpUnavailable } from "./acp-models.js";
import { acpTurn } from "./acp-session.js";
import { recordClient } from "./usage.js";
import { nativePacket } from "./project-agent.js";
const failures = {
    images: ["Este cliente no acepta imágenes. Elige otro agente. La tarea no se envió.", "This client cannot receive images. Choose another agent. No prompt was sent."],
    access: ["Comprueba la conexión y vuelve a elegir el agente.", "Check the connection and choose the agent again."],
    client: ["Actualiza el cliente oficial. No se pudo iniciar ACP.", "Update the official client. Could not start ACP."],
    model: ["El cliente no confirmó el modelo o el nivel. Vuelve a elegirlo. No se envió la tarea.", "Model or level not confirmed. Choose again. No task was sent."],
    mode: ["El agente no permite pedir permiso en este modo. Comprueba sus ajustes.", "The agent cannot ask for permission in this mode. Check its settings."],
    oversize: ["Se ha superado el límite de texto. Revisa los cambios antes de continuar.", "The text limit was reached. Review changes before continuing."],
    incomplete: ["Tarea sin confirmar. Comprueba el cliente, la cuota y los cambios antes de repetirla.", "Task unconfirmed. Check the client, usage and changes before retrying."],
};
const signIn = {
    opencode: ["Abre /connect en OpenCode y revisa el proveedor de este modelo.", "Use /connect in OpenCode and check this model's provider."],
    muse: ["Comprueba la suscripción con muse login y muse usage. Freevibe no usará una clave de API para esta cuenta.",
        "Check the subscription with muse login and muse usage. Freevibe won’t use an API key for this account."],
};
export function acpTransport(plan, root, filter, spanish, host) {
    let invoked = false;
    const name = acpName(plan.who);
    return { async *send(request, signal) {
            // Direct callers without a known secret length keep the whole response.
            const redactor = typeof filter === "function"
                ? { redact: filter, redactCommandOutput: filter, longestSecret: 360_000 } : filter;
            const clean = (v) => redactor.redactCommandOutput(stripTerminal(v));
            const child = new AbortController();
            const stop = AbortSignal.any([signal, child.signal]);
            let consumed = 0, done = false, wake;
            const pending = [];
            let released = 0, afterText = 0;
            const stream = stepText(redactor, frame => { released += frame.text.length; pending.push(frame); wake?.(); });
            // A native tool signal can reach the host one microtask before the last
            // text delta. Anchor the action to the complete, *redacted* paragraph.
            const work = (row) => plan.work?.(row.type === "acp-tool" ? { ...row, afterText } : row);
            const packet = nativePacket(request, clean);
            try {
                if (invoked)
                    throw new AcpUnavailable("incomplete");
                invoked = true;
                const task = acpTurn({ ...plan, work }, root, packet, stop, {
                    ask: req => host.askPermission(req), redact: clean,
                    emit: text => {
                        stream.add(text.slice(consumed));
                        consumed = text.length;
                    },
                    boundary: () => { if (stream.boundary())
                        afterText = released; },
                }).then(result => ({ result }), error => ({ error })).finally(() => {
                    // A broken stream can still contain useful public text. Drain it
                    // before reporting the failure, without pretending the turn ended OK.
                    try {
                        stream.end();
                    }
                    finally {
                        done = true;
                        wake?.();
                    }
                });
                yield { type: "served", provider: plan.who, model: plan.model ?? request.model };
                while (!done || pending.length) {
                    if (!pending.length)
                        await new Promise(resolve => { wake = resolve; });
                    wake = undefined;
                    for (const frame of pending.splice(0))
                        yield frame;
                }
                const result = await task;
                if ("error" in result)
                    throw result.error;
                const { text, usage } = result.result;
                if (signal.aborted)
                    throw new AcpUnavailable("incomplete");
                await recordClient(plan.who, usage);
                yield { type: "finish", reason: "stop", text, toolCalls: [], ...(usage ? { usage } : {}) };
            }
            catch (e) {
                const problem = e instanceof AcpUnavailable ? e.problem : "incomplete";
                if (!signal.aborted)
                    plan.work?.({ type: "problem", reason: problem === "images" ? "model" : e instanceof AcpUnavailable ? problem : "rpc" });
                const message = problem === "access" && (plan.who === "muse" || plan.who === "opencode") ? signIn[plan.who] : failures[problem];
                yield { type: "error", error: signal.aborted ? { kind: "aborted" } : { kind: "http", status: 400, message: name + " · " + message[spanish ? 0 : 1] } };
            }
            finally {
                child.abort();
            }
        } };
}
