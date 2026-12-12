/**
 * One model for everything unless the model team is on (spec 2026-12-11 "Equipo de modelos"). With the
 * team off a session runs one concrete model: no fallback chain, no escalation, no advisor or subtask
 * helpers, and no agent route except Privado and the local-only route. The team (roles, routes, fallbacks, helpers) is opt-in in
 * /ajustes → Avanzado, and an upgraded 0.5 setup that customised it keeps it on (app-state.ts).
 */
import type { Localized } from "../../catalog/schema.js";
import type { TargetContext } from "../../gateway/targets.js";
import { readyAccess } from "../../providers/readiness.js";
import { AGENT_LOCAL_ROUTE, AGENT_PRIVATE_ROUTE, isAgentRoute } from "../gateway/agent-routes.js";
import { knownFreeModel } from "./pricing.js";
import { AGENT_ROLES, type RoleAssignments } from "./roles.js";

/** The saved switch: true when the model team is on. */
export function teamOn(state: { readonly modelTeam: boolean }): boolean {
  return state.modelTeam;
}

/** Every role names the one session model (the team off). */
export function singleModelRoles(model: string): Required<RoleAssignments> {
  return Object.fromEntries(AGENT_ROLES.map((role) => [role, model])) as Required<RoleAssignments>;
}

/** The routes a session keeps with the team off: their candidates never leave the privacy the user chose. */
const ROUTES_WITHOUT_TEAM: ReadonlySet<string> = new Set([AGENT_PRIVATE_ROUTE, AGENT_LOCAL_ROUTE]);

/**
 * A ref a session may run with the team off: any provider model (a provider-side router included: it stays
 * pickable by hand), Privado and the local-only route; never another agent route, whose candidates are a
 * fallback chain across clouds. A local-only pin (/local) is never replaced by a cloud start model.
 */
export function allowedWithoutTeam(ref: string): boolean {
  return !isAgentRoute(ref) || ROUTES_WITHOUT_TEAM.has(ref);
}

/**
 * The catalog's free models that can use tools, in catalog order (routers included; the start model rule
 * drops them): providers that are ready now, never a local one (an installed local model is never picked
 * by itself). The catalog has no per-model price, so knownFreeModel (pricing.ts) is the rule.
 */
export function catalogFreeRefs(ctx: TargetContext): readonly string[] {
  return ctx.catalog.providers
    .filter((provider) => provider.kind !== "local" && readyAccess(provider, ctx) !== undefined)
    .flatMap((provider) => provider.models
      .filter((model) => model.tags.includes("tools"))
      .map((model) => `${provider.id}/${model.id}`)
      .filter((ref) => knownFreeModel(ref)));
}

/** The user-facing lines of the model team switch, Spanish and English together. */
export const MODEL_TEAM_COPY = {
  /** Once, after an upgrade kept a customised team on. */
  kept: {
    en: "Your model team stays on; turn it off in /settings → Advanced",
    es: "Tu equipo de modelos sigue activado; desactívalo en /ajustes → Avanzado",
  },
  /** The welcome line when the session starts on the automatic start model. */
  using: { en: "Using {m} · change it with /model", es: "Usando {m} · cámbialo con /modelo" },
  /** No start model at all with the team off: nothing runs on a route. */
  noFreeModel: {
    en: "No free model is ready. Pick one with /model or connect a provider with /connect.",
    es: "No hay ningún modelo gratis listo. Elige uno con /modelo o conecta un proveedor con /conectar.",
  },
  /** -p with the team off and no start model. */
  noFreeModelHeadless: {
    en: "No free model is ready. Pass one with --model provider/model, or connect a provider with freevibe and /connect.",
    es: "No hay ningún modelo gratis listo. Indica uno con --model proveedor/modelo, o conecta un proveedor con freevibe y /conectar.",
  },
  /** --model <route> (not Privado) with the team off. */
  routeNeedsTeam: {
    en: "Automatic and the other routes exist only with the model team (/settings → Advanced)",
    es: "Automático y las otras rutas solo existen con Equipo de modelos (/ajustes → Avanzado)",
  },
  /** A team setting typed with the team off: saved, used later. */
  appliesWithTeam: {
    en: "It applies when the model team is on (/settings → Advanced)",
    es: "Se aplica cuando actives Equipo de modelos (/ajustes → Avanzado)",
  },
  on: {
    en: "Model team on: each role can use another model, and when one fails another answers.",
    es: "Equipo de modelos activado: cada rol puede usar otro modelo y, si uno falla, responde otro.",
  },
  off: {
    en: "Model team off: one model for everything; when it fails, you are asked.",
    es: "Equipo de modelos desactivado: un solo modelo para todo; si falla, te preguntamos.",
  },
  /** Applying a /plan-uso plan turned the team on. */
  planOn: {
    en: "Model team on: the plan uses one model per role",
    es: "Equipo de modelos activado: el plan usa un modelo por rol",
  },
} as const satisfies Readonly<Record<string, Localized>>;
