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
import { AGENT_ROLES, type AgentRole } from "../../agent/orchestrator/roles.js";
import { DEFAULT_MODEL } from "../../agent/loop.js";
import { paidModelCard, unknownPriceCard } from "../../agent/service/cards.js";
import { consentFor } from "../../agent/service/consent.js";
import { keepsSessionModel } from "../../agent/service/kept-model.js";
import { keyOffersFor } from "../../agent/service/key-offers.js";
import { paidCardFacts, unknownPriceFacts } from "../../agent/service/model-facts.js";
import type { CardSpec } from "../../agent/service/card-spec.js";
import { gatewayPrivacyInput } from "../../agent/model-privacy.js";
import { readAppState, updateAppState, type AppState } from "../../app/app-state.js";
import type { LiveProject } from "../live-project.js";
import { modelListWire, searchModelList, type ModelListFacts, type ModelListWire } from "../model-list.js";
import { PlaneError, requireValid, sendOk, WEB_SMALL_BODY_BYTES } from "../pipeline.js";
import type { AwaitingConsent, WireLocalized } from "../protocol.js";
import { emptyBodySchema, pidSchema } from "../schemas.js";
import { modelSearchBodySchema, modelsQuerySchema, roleBodySchema, roleSchema, strategyBodySchema } from "../schemas-models.js";
import { z } from "zod";
import { viaHub } from "./project-access.js";
import type { RouteContext, RouteSpec } from "./types.js";

const COPY = {
  unknownModel: { es: "Ningún proveedor conectado ofrece ese modelo.", en: "No connected provider serves that model." },
  needsKey: { es: "Ese modelo necesita conectar su proveedor primero.", en: "That model needs its provider connected first." },
  noProject: {
    es: "Abre un proyecto primero: el precio del programador se comprueba con sus proveedores.",
    en: "Open a project first: the coder's price is checked against its providers.",
  },
} as const satisfies Record<string, WireLocalized>;

const rolesQuerySchema = z.object({ pid: pidSchema.optional() }).strict();
const roleBody = roleBodySchema.extend({ pid: pidSchema.optional() }).strict();
const ROLE_PATH = /^\/app\/api\/roles\/(architect|coder|advisor|worker|reviewer)$/u;

/** The named project (unparked), else any live one; undefined when none is open. */
async function projectFor(context: RouteContext, pid: string | undefined): Promise<LiveProject | undefined> {
  if (pid !== undefined) return viaHub(() => context.services.hub.project(pid));
  return context.services.hub.liveProjects()[0];
}

/** `team`: app.json's switch as saved (a setting saved by PUT /settings shows before the restart rereads it). */
function factsOf(project: LiveProject | undefined, now: number, team: boolean): ModelListFacts {
  if (project === undefined) return { live: [], offers: [], now, localReady: false, team };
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

function sessionModel(project: LiveProject): string | undefined {
  return project.session.sessionModel() || undefined;
}

async function list(context: RouteContext): Promise<void> {
  const query = requireValid(modelsQuerySchema, Object.fromEntries(context.url.searchParams));
  const project = await projectFor(context, query.pid);
  if (query.refresh !== undefined) await project?.session.refreshModels();
  sendOk<ModelListWire>(context.res, modelListWire(factsOf(project, Date.now(), teamOn(await readAppState()))));
}

async function search(context: RouteContext): Promise<void> {
  const body = requireValid(modelSearchBodySchema, context.body);
  const project = await projectFor(context, body.pid);
  sendOk<ModelListWire>(context.res, searchModelList(factsOf(project, Date.now(), teamOn(await readAppState())), body.q));
}

export interface RoleRowWire {
  readonly role: AgentRole;
  readonly model?: string;
  readonly manual: boolean;
  readonly free?: boolean;
  readonly inPer1M?: number;
  readonly outPer1M?: number;
  /** The coder row: an automatic paid coder is held back and the session starts free (the TUI's "auto (gratis sin tope)", S7-R4-01). */
  readonly freeStart?: true;
}

export interface RolesWire {
  readonly roles: readonly RoleRowWire[];
  readonly strategy: AppState["tierPreference"];
  /** S7-R1-07 (P32, P33): the automatic advisor and subtasks switches (`PUT /settings`). */
  readonly autoAdvisor: boolean;
  readonly autoSubtasks: boolean;
  /** "Equipo de modelos" (spec 2026-12-11): off, every role is the session's one model. */
  readonly modelTeam: boolean;
}

/**
 * Team off: a saved role names its saved model (manual: kept, and used once the team is on, which the page
 * says); every other role names the session's one model, or none when there is no model to run (R2).
 */
function singleRows(project: LiveProject | undefined, state: AppState): readonly RoleRowWire[] {
  const one = project?.session.roles().single();
  const live = project?.session.liveModels() ?? [];
  return AGENT_ROLES.map((role): RoleRowWire => {
    const saved = state.roleModels[role];
    const model = saved ?? one;
    const info = live.find((item) => item.ref === model);
    return {
      role, manual: saved !== undefined, ...(model !== undefined ? { model } : {}),
      ...(info ? { free: info.isFree, inPer1M: info.inputPer1M, outPer1M: info.outputPer1M } : {}),
    };
  });
}

function rolesWire(project: LiveProject | undefined, state: AppState): RolesWire {
  const switches = { strategy: state.tierPreference, autoAdvisor: state.autoAdvisor, autoSubtasks: state.autoSubtasks, modelTeam: teamOn(state) };
  if (!teamOn(state)) return { roles: singleRows(project, state), ...switches };
  const live = project?.session.liveModels() ?? [];
  const rows = AGENT_ROLES.map((role): RoleRowWire => {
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
      ...(start !== undefined && start !== auto ? { freeStart: true as const } : {}),
    };
  });
  return { roles: rows, ...switches };
}

/** Saves app.json and lets every live project read it (roles and strategy apply from their next request). */
async function saveAll(context: RouteContext, change: (state: AppState) => AppState): Promise<AppState> {
  const saved = await updateAppState(change);
  await Promise.all(context.services.hub.liveProjects().map((project) => project.session.reloadState()));
  return saved;
}

async function roles(context: RouteContext): Promise<void> {
  const query = requireValid(rolesQuerySchema, Object.fromEntries(context.url.searchParams));
  const project = await projectFor(context, query.pid);
  // app.json, not the session's copy: a switch saved by PUT /settings shows before the restart reread it.
  sendOk(context.res, rolesWire(project, await readAppState()));
}

interface CoderConsent {
  readonly kind: "consent/paid-model" | "consent/unknown-price";
  readonly card: CardSpec;
}

/** A manual coder that would spend paid credit: its card (paid or unknown price), else undefined. */
function coderCard(project: LiveProject, ref: string): CoderConsent | undefined {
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
function pricedBy(project: LiveProject | undefined): LiveProject {
  if (project === undefined) throw new PlaneError(409, "refused", COPY.noProject);
  return project;
}

/**
 * After a coder change the named project runs it, unless the session keeps its private or local model; a
 * running turn keeps its model and the switch waits until it has ended (as the TUI's /roles).
 */
async function syncCoder(project: LiveProject | undefined): Promise<void> {
  // Team off: a saved coder role is a team setting, kept for later; the session's one model stays (no silent switch).
  if (project === undefined || !teamOn(await readAppState())) return;
  if (project.session.service.activity() !== undefined) {
    void project.session.service.idle().then(() => syncCoder(project)).catch(() => undefined);
    return;
  }
  const current = sessionModel(project) ?? "";
  const coder = project.session.roles().startCoder();
  if (coder === undefined || coder === current || keepsSessionModel(current, project.gateway.runtime())) return;
  await project.session.service.applyConnectedModel(coder);
}

async function setRole(context: RouteContext): Promise<void> {
  const role = roleSchema.parse(ROLE_PATH.exec(context.url.pathname)?.[1]);
  const body = requireValid(roleBody, context.body);
  const project = await projectFor(context, body.pid);
  const save = async (): Promise<void> => {
    await saveAll(context, (state) => ({ ...state, roleModels: body.model === "auto" ? withoutRole(state.roleModels, role) : { ...state.roleModels, [role]: body.model } }));
    if (role === "coder") await syncCoder(project);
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
  sendOk<AwaitingConsent>(context.res, {
    status: "awaiting-consent", promptId: prompt.id,
    prompt: { id: prompt.id, kind: prompt.kind, card: prompt.card, ...(prompt.expiresAt !== undefined ? { expiresAt: prompt.expiresAt } : {}) },
  });
}

function withoutRole(roleModels: AppState["roleModels"], role: AgentRole): AppState["roleModels"] {
  return Object.fromEntries(Object.entries(roleModels).filter(([key]) => key !== role));
}

async function strategy(context: RouteContext): Promise<void> {
  const { preference } = requireValid(strategyBodySchema, context.body);
  await saveAll(context, (state) => ({ ...state, tierPreference: preference }));
  sendOk(context.res, { tierPreference: preference });
}

async function reset(context: RouteContext): Promise<void> {
  requireValid(emptyBodySchema, context.body);
  const saved = await saveAll(context, (state) => ({ ...state, roleModels: {} }));
  const project = context.services.hub.liveProjects()[0];
  sendOk(context.res, rolesWire(project, saved));
}

export const MODEL_ROUTES: readonly RouteSpec[] = [
  { method: "GET", path: "/app/api/models", access: "session", handle: list },
  { method: "POST", path: "/app/api/models/search", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: search },
  { method: "GET", path: "/app/api/roles", access: "session", handle: roles },
  { method: "PUT", path: "/app/api/roles/strategy", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: strategy },
  { method: "POST", path: "/app/api/roles/reset", access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: reset },
  { method: "PUT", path: ROLE_PATH, access: "session", bodyLimit: WEB_SMALL_BODY_BYTES, handle: setRole },
];
