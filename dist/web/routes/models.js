/**
 * The model list and the roles (web spec §2.6, §8.1, §8.7): `GET /models?pid=` and `POST /models/search`
 * (the typed text rides in the body, F13) on that project's gateway and live list; `GET /roles`, a role's
 * model (`auto` or a ref), the strategy and "Volver todo a automático". A coder that would spend paid
 * credit is saved only after its consent card's "activate" (hub consent desk), whatever the project runs
 * (the saved coder is global: a private or local project keeps its model, but the next project starts on
 * it); with no live project to price it, a manual coder is refused (409). The named project then switches
 * to it unless it runs a private or local model (keepsSessionModel). Every live project reads the saved
 * roles at once.
 */
import { teamOn } from "../../agent/orchestrator/model-team.js";
import { checkRoleModel } from "../../agent/orchestrator/role-model-check.js";
import { AGENT_ROLES } from "../../agent/orchestrator/roles.js";
import { DEFAULT_MODEL } from "../../agent/loop.js";
import { paidModelCard, unknownPriceCard } from "../../agent/service/cards.js";
import { consentFor } from "../../agent/service/consent.js";
import { keepsSessionModel } from "../../agent/service/kept-model.js";
import { keyOffersFor } from "../../agent/service/key-offers.js";
import { paidCardFacts, unknownPriceFacts } from "../../agent/service/model-facts.js";
import { gatewayPrivacyInput } from "../../agent/model-privacy.js";
import { readAppState, updateAppState } from "../../app/app-state.js";
import { modelListWire, searchModelList } from "../model-list.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import { emptyBodySchema, pidSchema } from "../schemas.js";
import { modelSearchBodySchema, modelsQuerySchema, roleBodySchema, roleSchema, strategyBodySchema } from "../schemas-models.js";
import { z } from "zod";
import { viaHub } from "./project-access.js";
const COPY = {
    unknownModel: { es: "Ningún proveedor conectado ofrece ese modelo.", en: "No connected provider serves that model." },
    needsKey: { es: "Ese modelo necesita conectar su proveedor primero.", en: "That model needs its provider connected first." },
    noProject: {
        es: "Abre un proyecto primero: el precio del programador se comprueba con sus proveedores.",
        en: "Open a project first: the coder's price is checked against its providers.",
    },
};
const rolesQuerySchema = z.object({ pid: pidSchema.optional() }).strict();
const roleBody = roleBodySchema.extend({ pid: pidSchema.optional() }).strict();
const ROLE_PATH = /^\/app\/api\/roles\/(architect|coder|advisor|worker|reviewer)$/u;
/** The named project (unparked), else any live one; undefined when none is open. */
async function projectFor(context, pid) {
    if (pid !== undefined)
        return viaHub(() => context.services.hub.project(pid));
    return context.services.hub.liveProjects()[0];
}
/** `team`: app.json's switch as saved (a setting saved by PUT /settings shows before the restart rereads it). */
function factsOf(project, now, team) {
    if (project === undefined)
        return { live: [], offers: [], now, localReady: false, team };
    const { gateway } = project;
    const { privacyOf } = gatewayPrivacyInput(gateway);
    const model = sessionModel(project);
    return {
        live: project.session.liveModels(), offers: keyOffersFor(gateway.runtime(), now), now,
        localReady: gateway.localInfo()?.capabilities.includes("tools") ?? false,
        privacyOf: (ref) => privacyOf(ref).privacy, team,
        ...(model !== undefined ? { current: model } : {}),
    };
}
function sessionModel(project) {
    return project.session.sessionModel() || undefined;
}
async function list(context) {
    const query = requireValid(modelsQuerySchema, Object.fromEntries(context.url.searchParams));
    const project = await projectFor(context, query.pid);
    if (query.refresh !== undefined)
        await project?.session.refreshModels();
    sendOk(context.res, modelListWire(factsOf(project, Date.now(), teamOn(await readAppState()))));
}
async function search(context) {
    const body = requireValid(modelSearchBodySchema, context.body);
    const project = await projectFor(context, body.pid);
    sendOk(context.res, searchModelList(factsOf(project, Date.now(), teamOn(await readAppState())), body.q));
}
/**
 * Team off: a saved role names its saved model (manual: kept, and used once the team is on, which the page
 * says); every other role names the session's one model, or none when there is no model to run (R2).
 */
function singleRows(project, state) {
    const one = project?.session.roles().single();
    const live = project?.session.liveModels() ?? [];
    return AGENT_ROLES.map((role) => {
        const saved = state.roleModels[role];
        const model = saved ?? one;
        const info = live.find((item) => item.ref === model);
        return {
            role, manual: saved !== undefined, ...(model !== undefined ? { model } : {}),
            ...(info ? { free: info.isFree, inPer1M: info.inputPer1M, outPer1M: info.outputPer1M } : {}),
        };
    });
}
function rolesWire(project, state) {
    const switches = { strategy: state.tierPreference, autoAdvisor: state.autoAdvisor, autoSubtasks: state.autoSubtasks, modelTeam: teamOn(state) };
    if (!teamOn(state))
        return { roles: singleRows(project, state), ...switches };
    const live = project?.session.liveModels() ?? [];
    const rows = AGENT_ROLES.map((role) => {
        // The coder row names the model sessions start on (never an automatic paid one without a cap, S7-R2-04);
        // with no free coder at all, the session default the session runs (S7-R4-01).
        const roles = project?.session.roles();
        const auto = role === "coder" ? roles?.resolve("coder") : undefined;
        const start = role === "coder" && auto !== undefined ? roles?.startCoder() ?? DEFAULT_MODEL : undefined;
        const model = (role === "coder" ? start : roles?.resolve(role)) ?? state.roleModels[role];
        const info = live.find((item) => item.ref === model);
        return {
            role, manual: state.roleModels[role] !== undefined, ...(model !== undefined ? { model } : {}),
            ...(info ? { free: info.isFree, inPer1M: info.inputPer1M, outPer1M: info.outputPer1M } : {}),
            ...(start !== undefined && start !== auto ? { freeStart: true } : {}),
        };
    });
    return { roles: rows, ...switches };
}
/** Saves app.json and lets every live project read it (roles and strategy apply from their next request). */
async function saveAll(context, change) {
    const saved = await updateAppState(change);
    await Promise.all(context.services.hub.liveProjects().map((project) => project.session.reloadState()));
    return saved;
}
async function roles(context) {
    const query = requireValid(rolesQuerySchema, Object.fromEntries(context.url.searchParams));
    const project = await projectFor(context, query.pid);
    // app.json, not the session's copy: a switch saved by PUT /settings shows before the restart reread it.
    sendOk(context.res, rolesWire(project, await readAppState()));
}
/** A manual coder that would spend paid credit: its card (paid or unknown price), else undefined. */
function coderCard(project, ref) {
    const runtime = project.gateway.runtime();
    const need = consentFor(ref, project.session.liveModels(), runtime, keyOffersFor(runtime, Date.now()));
    switch (need.kind) {
        case "none": return undefined;
        case "paid": return { kind: "consent/paid-model", card: paidModelCard(paidCardFacts(runtime, need.model, false)) };
        case "unknown-price": return { kind: "consent/unknown-price", card: unknownPriceCard(unknownPriceFacts(need.provider, ref)) };
        case "needs-key": throw new PlaneError(409, "refused", COPY.needsKey);
        case "refused": throw new PlaneError(409, "refused", COPY.unknownModel);
    }
}
/** The project whose providers price a manual coder; none is open → 409 (never saved unpriced). */
function pricedBy(project) {
    if (project === undefined)
        throw new PlaneError(409, "refused", COPY.noProject);
    return project;
}
/**
 * After a coder change the named project runs it, unless the session keeps its private or local model; a
 * running turn keeps its model and the switch waits until it has ended (as the TUI's /roles).
 */
async function syncCoder(project) {
    // Team off: a saved coder role is a team setting, kept for later; the session's one model stays (no silent switch).
    if (project === undefined || !teamOn(await readAppState()))
        return;
    if (project.session.service.activity() !== undefined) {
        void project.session.service.idle().then(() => syncCoder(project)).catch(() => undefined);
        return;
    }
    const current = sessionModel(project) ?? "";
    const coder = project.session.roles().startCoder();
    if (coder === undefined || coder === current || keepsSessionModel(current, project.gateway.runtime()))
        return;
    await project.session.service.applyConnectedModel(coder);
}
async function setRole(context) {
    const role = roleSchema.parse(ROLE_PATH.exec(context.url.pathname)?.[1]);
    const body = requireValid(roleBody, context.body);
    const project = await projectFor(context, body.pid);
    const save = async () => {
        await saveAll(context, (state) => ({ ...state, roleModels: body.model === "auto" ? withoutRole(state.roleModels, role) : { ...state.roleModels, [role]: body.model } }));
        if (role === "coder")
            await syncCoder(project);
    };
    // A helper role (the coder has its own card below) never saves a model no API freevibe knows could serve.
    if (role !== "coder" && project !== undefined && checkRoleModel(body.model, project.session.liveModels(), project.gateway.runtime()).kind === "unknown") {
        throw new PlaneError(409, "refused", COPY.unknownModel);
    }
    const consent = role === "coder" && body.model !== "auto" ? coderCard(pricedBy(project), body.model) : undefined;
    if (consent === undefined) {
        await save();
        sendOk(context.res, { status: "applied" });
        return;
    }
    const prompt = context.services.consent.ask({ kind: consent.kind, card: consent.card, binding: { action: "set-role", target: `coder:${body.model}` }, confirmValue: "activate" }, save);
    sendOk(context.res, {
        status: "awaiting-consent", promptId: prompt.id,
        prompt: { id: prompt.id, kind: prompt.kind, card: prompt.card, ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}) },
    });
}
function withoutRole(roleModels, role) {
    return Object.fromEntries(Object.entries(roleModels).filter(([key]) => key !== role));
}
async function strategy(context) {
    const { preference } = requireValid(strategyBodySchema, context.body);
    await saveAll(context, (state) => ({ ...state, tierPreference: preference }));
    sendOk(context.res, { tierPreference: preference });
}
async function reset(context) {
    requireValid(emptyBodySchema, context.body);
    const saved = await saveAll(context, (state) => ({ ...state, roleModels: {} }));
    const project = context.services.hub.liveProjects()[0];
    sendOk(context.res, rolesWire(project, saved));
}
export const MODEL_ROUTES = [
    { method: "GET", path: "/app/api/models", access: "session", handle: list },
    { method: "POST", path: "/app/api/models/search", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: search },
    { method: "GET", path: "/app/api/roles", access: "session", handle: roles },
    { method: "PUT", path: "/app/api/roles/strategy", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: strategy },
    { method: "POST", path: "/app/api/roles/reset", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: reset },
    { method: "PUT", path: ROLE_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: setRole },
];
