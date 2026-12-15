import { randomBytes } from "node:crypto";
import { z } from "zod";
import { acpAccess, acpLogin, acpPath, museAccess } from "../../direct/acp-client.js";
import { AcpUnavailable } from "../../direct/acp-models.js";
import { acpAgents, acpValue, acpName, needsAcpModel } from "../../direct/acp-types.js";
import { acpCatalog } from "../../direct/acp-session.js";
import { PlaneError, requireValid, sendOk } from "../pipeline.js";
import { isParallelRoot } from "../project/parallel-guard.js";
import { token32Schema } from "../schemas.js";
import { visitProject } from "./project-access.js";
const who = z.enum(acpAgents);
const model = z.string().regex(acpValue);
const sessionId = z.string().min(1).max(128);
const options = { who, model: model.optional(), level: model.optional() };
const body = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("status"), who }),
    z.strictObject({ action: z.literal("login"), who, confirm: z.literal(true) }),
    z.strictObject({ action: z.literal("models"), who, model: model.optional() }),
    z.strictObject({ action: z.literal("use"), ...options, sessionId, confirm: z.literal(true) }),
    z.strictObject({ action: z.literal("leave"), who, sessionId: sessionId.optional(), grant: token32Schema.optional() }),
]);
const unavailable = () => new PlaneError(409, "refused", {
    es: "Revisa la sesión del proyecto, los permisos locales y el modo de solo lectura.",
    en: "Check the project session, local permissions and read-only mode.",
});
const disconnected = (name) => new PlaneError(409, "refused", {
    es: "Conecta " + name + " en el selector de agentes. Tu tarea sigue en el cuadro.",
    en: "Connect " + name + " in the agent picker. Your draft is still here.",
});
const setup = (who) => new PlaneError(409, "refused", who === "muse" ? {
    es: "Usa Muse Code con acceso para editores y una suscripción. Entra con muse login y comprueba muse usage. Una clave guardada tiene prioridad en Muse.",
    en: "Use Muse Code with editor access and a subscription. Sign in with muse login and check muse usage. A saved key takes priority in Muse.",
} : {
    es: "Usa OpenCode 2.2.3 o posterior de la serie 2. Conecta el proveedor desde /connect y comprueba sus modelos.",
    en: "Use OpenCode 2.x starting at 2.2.3. Connect the provider via /connect and check its models.",
});
// For Muse and OpenCode, defer the fresh account / version check to clientFor
// immediately before the actual ACP process. Never probe usage on every grant check.
const available = async (who, root) => needsAcpModel(who) ? !!await acpPath(who, root) : await acpAccess(who, root) === "ready";
const grants = new WeakMap();
const live = (c, p) => !!c.session && !p.chatOnly && c.services.auth.hasLiveSession(c.session.key)
    && c.services.hub.live(p.pid) === p;
const valid = (c, p) => live(c, p) && !p.session.service.sandbox.current();
const canRun = (p) => !isParallelRoot(p.root) && p.session.service.snapshot()?.mode !== "plan";
export async function acpAction(c) {
    const request = requireValid(body, c.body);
    const p = await visitProject(c);
    const owner = c.session?.key;
    const agent = request.who;
    if (!owner || !live(c, p))
        throw unavailable();
    const { root, session: context } = p;
    const map = grants.get(p) ?? new Map();
    grants.set(p, map);
    // A late disconnect must not revoke a replacement selection or another chat.
    // Older clients without a grant may disconnect only the current chat.
    if (request.action === "leave") {
        const target = request.grant ? request.sessionId ?? context.sessionId() : context.sessionId();
        for (const [key, g] of map) {
            if (g.owner === owner && g.session === target && g.selection.who === agent &&
                (!request.grant || key === request.grant) && (!request.sessionId || request.sessionId === target))
                map.delete(key);
        }
        sendOk(c.res, { removed: true });
        return;
    }
    const enabled = async () => (await c.services.features()).webShell && valid(c, p) && p.root === root && p.session === context;
    if (!await enabled())
        throw unavailable();
    if (request.action === "status" || request.action === "login") {
        if (request.action === "login" && (agent === "muse" || agent === "opencode"))
            throw setup(agent);
        const muse = agent === "muse" ? await museAccess(p.root) : undefined;
        const status = muse?.status ?? (request.action === "status" ? await acpAccess(agent, p.root) : await acpLogin(agent, p.root));
        if (!await enabled())
            throw unavailable();
        if (muse?.issue === "no_allowance")
            throw new PlaneError(409, "refused", {
                es: "Muse no ofrece cuota de suscripción en esta cuenta. Revisa el plan en Muse o elige otro agente.",
                en: "This account has no Muse subscription allowance. Check the plan in Muse or choose another agent.",
            });
        if (muse?.issue === "server_sent_no_usage")
            throw new PlaneError(409, "refused", {
                es: "Muse aún no ha comunicado la cuota. Compruébala en el cliente oficial y vuelve a intentarlo.",
                en: "Muse hasn’t reported an allowance yet. Check it in the official client and try again.",
            });
        if (muse?.status === "disabled")
            throw new PlaneError(409, "refused", {
                es: "El acceso desde otras aplicaciones está desactivado en Muse Code. Revisa los ajustes del cliente.",
                en: "Muse Code has disabled access from other apps. Check the client settings.",
            });
        sendOk(c.res, { status });
        return;
    }
    if (request.action === "models") {
        try {
            const result = await acpCatalog({ who: agent, enabled, ...(request.model ? { model: request.model } : {}) }, p.root);
            if (!await enabled())
                throw unavailable();
            sendOk(c.res, result);
            return;
        }
        catch (error) {
            if (error instanceof AcpUnavailable && error.problem === "model")
                throw new PlaneError(409, "refused", {
                    es: "El modelo ya no está disponible. Vuelve a abrir la lista para elegir otro.",
                    en: "This model is no longer available. Open the list again and choose another.",
                });
            if (error instanceof AcpUnavailable && error.problem === "mode")
                throw new PlaneError(409, "refused", {
                    es: "El cliente no confirmó el modo supervisado. Revisa sus permisos y actualízalo antes de continuar.",
                    en: "The client did not confirm supervised mode. Check its permissions and update it before continuing.",
                });
            if (agent === "muse" || agent === "opencode")
                throw setup(agent);
            throw new PlaneError(409, "refused", {
                es: "No se pudo leer el catálogo de este cliente. Comprueba que has iniciado sesión y que tu versión admite ACP.",
                en: "Could not read the client catalog. Check your sign-in and ACP support.",
            });
        }
    }
    if (!canRun(p) || p.session.sessionId() !== request.sessionId || (!request.model && (request.level || needsAcpModel(agent))))
        throw unavailable();
    if (!await available(agent, p.root))
        throw disconnected(acpName(agent));
    if (!await enabled() || p.session.sessionId() !== request.sessionId || !canRun(p))
        throw unavailable();
    const grant = randomBytes(32).toString("base64url");
    for (const [key, g] of map)
        if (g.owner === owner && g.session === request.sessionId)
            map.delete(key);
    const first = map.keys().next();
    if (map.size >= 64 && !first.done)
        map.delete(first.value);
    const selection = { who: agent, grant, ...(request.model ? { model: request.model } : {}), ...(request.level ? { level: request.level } : {}) };
    map.set(grant, { owner, session: request.sessionId, root, context, selection });
    sendOk(c.res, { grant });
}
export async function acpPlan(c, p, acp) {
    const grant = grants.get(p)?.get(acp.grant);
    const owner = c.session?.key;
    const selected = grant?.selection;
    if (!owner || !grant || !selected || selected.who !== acp.who || selected.model !== acp.model || selected.level !== acp.level)
        throw unavailable();
    const enabled = async () => (await c.services.features()).webShell && valid(c, p) && canRun(p) && grant.owner === owner
        && grant.root === p.root && grant.context === p.session && grant.session === p.session.sessionId()
        && grants.get(p)?.get(acp.grant) === grant;
    if (!await enabled())
        throw unavailable();
    if (!await available(acp.who, p.root))
        throw disconnected(acpName(acp.who));
    if (!await enabled())
        throw unavailable();
    return { who: acp.who, enabled, selection: acp, ...(acp.model ? { model: acp.model } : {}), ...(acp.level ? { level: acp.level } : {}) };
}
