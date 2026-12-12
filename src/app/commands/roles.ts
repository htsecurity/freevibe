import { FLAGSHIP_OUTPUT_PER_1M } from "../../models/price-tier.js";
import { AGENT_LOCAL_ROUTE, AGENT_PRIVATE_ROUTE } from "../../agent/gateway/agent-routes.js";
import { formatModelPrice, modelCostProfile, type ModelCostProfile } from "../../agent/orchestrator/pricing.js";
import { checkRoleModel } from "../../agent/orchestrator/role-model-check.js";
import { AGENT_ROLES, type AgentRole, type RoleAssignments, type TierPreference } from "../../agent/orchestrator/roles.js";
import { MODEL_TEAM_COPY, teamOn } from "../../agent/orchestrator/model-team.js";
import { DEFAULT_MODEL } from "../../agent/loop.js";
import { getLang } from "../../lib/lang.js";
import { EMPTY_SAFE, joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";
import type { ChoiceOption, Screen } from "../../tui/screen.js";
import type { SearchChoiceItem } from "../../tui/search-select.js";
import { updateAppState, type AppState } from "../app-state.js";
import type { AppController } from "../controller.js";
import { compact, label as safeLabel, modelName as displayName, shortModel, SPACE, type ViewContext } from "../views/format.js";
import { modelName, isAgentRoute, routeName } from "../views/model-picker.js";
import { roleLabel, tierLabel } from "../views/role-labels.js";
import { pick, select, type DialogApp } from "./dialogs.js";
import { confirmPaidSwitch } from "./model-select.js";

/** The part of the app /roles uses, so tests can drive it with fakes. */
export type RolesApp = DialogApp & Pick<AppController, "commit" | "view" | "chooseModel" | "discoverModels" | "roleAssignments" | "resolveRole" | "startCoder" | "open" | "writer" | "setModelTeam" | "modelFacts"> & {
  state: AppState;
  readonly screen: Pick<Screen, "choose" | "searchChoose">;
  readonly session: Pick<AppController["session"], "history" | "model">;
  readonly gateway: Pick<AppController["gateway"], "runtime">;
};

/** Session models /privado and /local choose: a role change never moves the session off them. */
const KEPT_ROUTES: ReadonlySet<string> = new Set([AGENT_PRIVATE_ROUTE, AGENT_LOCAL_ROUTE]);

/** The session runs a private route or a local model, so the conversation must not move to a cloud coder. */
function keepsSessionModel(app: RolesApp): boolean {
  const current = app.session.model();
  if (KEPT_ROUTES.has(current)) return true;
  const provider = app.gateway.runtime().catalog.providers.find((item) => current.startsWith(`${item.id}/`));
  return provider?.kind === "local";
}

function keptLine(app: RolesApp): SafeText {
  return uiFormat({
    en: "The session stays on {m} so your conversation does not move to another provider. The role is saved; switch model with /model when you want to leave.",
    es: "La sesión sigue en {m} para que la conversación no pase a otro proveedor. El rol queda guardado; cambia de modelo con /modelo cuando quieras salir.",
  }, { m: shortModel(app.session.model(), 40) });
}

async function save(app: RolesApp, change: Partial<AppState>): Promise<void> {
  app.state = await updateAppState((state) => ({ ...state, ...change }));
}

/**
 * A model's name as /model shows it: the API's own display name ("Muse Ember 1.1") when the live list has
 * the model, else the tidied id. /roles used to tidy the id always, which lost the dots ("Muse Ember 1 1").
 */
function liveName(ref: string, live: readonly LiveModelInfo[], max: number): SafeText {
  const found = live.find((item) => item.ref === ref);
  return found === undefined ? shortModel(ref, max) : listedName(found, max);
}

/** A listed model's name; an API that sends the id as the name gives no name, so the id is tidied. */
function listedName(model: LiveModelInfo, max: number): SafeText {
  const named = model.displayName !== model.modelId && model.displayName !== model.ref && !model.modelId.endsWith(`/${model.displayName}`);
  return named ? displayName(model.ref, { name: model.displayName }, max) : shortModel(model.ref, max);
}

/** Price per million tokens, coloured by cost; a free model reads "free", with no unit. */
export function styledPriceBadge(model: Pick<ModelCostProfile, "inputPer1M" | "outputPer1M" | "isFree">, ctx: ViewContext): SafeText {
  const { theme } = ctx;
  const raw = formatModelPrice(model, getLang());
  if (model.isFree) return theme.style.green(safeLabel(raw, 12));
  const labelWithUnit = safeLabel(`${raw}/1M`, 18);
  if (model.outputPer1M <= 2.5) return theme.style.cyan(labelWithUnit);
  if (model.outputPer1M <= 16) return theme.style.yellow(labelWithUnit);
  return theme.style.red(labelWithUnit);
}

/** Capability badge: ★ + score on the Artificial Analysis scale, dim when it is only an estimate. */
function capabilityBadge(model: LiveModelInfo, ctx: ViewContext): SafeText {
  const { theme } = ctx;
  if (model.capabilitySource === "none") return theme.style.dim(safeLabel("  ·", 6));
  const label = safeLabel(`★${Math.round(model.coding)}`, 6);
  if (model.capabilitySource !== "measured" && model.capabilitySource !== "arena") return theme.style.dim(label);
  return model.coding >= 50 ? theme.style.green(label) : model.coding >= 30 ? theme.style.cyan(label) : label;
}

function liveModelToSearchItem(model: LiveModelInfo, current: string, ctx: ViewContext): SearchChoiceItem<string | undefined> {
  const { theme } = ctx;
  const isCurrent = model.ref === current;
  const badges: SafeText[] = [
    ...(model.isNew ? [theme.style.accent(ui({ en: " NEW", es: " NUEVO" }))] : []),
    ...(model.expiresSoon ? [theme.style.yellow(ui({ en: " retiring", es: " se retira" }))] : []),
    ...(model.superseded ? [theme.style.dim(ui({ en: " old", es: " antiguo" }))] : []),
    ...(isCurrent ? [theme.style.accent(ui({ en: " (current)", es: " (actual)" }))] : []),
  ];
  const name = joinSafe([listedName(model, isCurrent || badges.length > 0 ? 32 : 38), ...badges]);
  const ctxTag = model.contextLength ? joinSafe([theme.style.dim(compact(model.contextLength)), theme.style.dim(ui({ en: " · ", es: " · " }))]) : EMPTY_SAFE;
  const provTag = joinSafe([theme.style.dim(safeLabel(model.providerId, 14)), theme.style.dim(ui({ en: " · ", es: " · " }))]);
  const right = joinSafe([capabilityBadge(model, ctx), SPACE(), provTag, ctxTag, styledPriceBadge(model, ctx)]);
  const priceWords = model.isFree
    ? "free gratis 0$"
    : model.outputPer1M <= FLAGSHIP_OUTPUT_PER_1M
      ? "paid pago cheap barato baratos premium"
      : "paid pago flagship premium";
  const regionWords = model.isChinese ? "chinese chino chinos" : "";
  const freshness = [
    model.isNew ? "new nuevo nuevos recent reciente" : "",
    model.coding >= 50 && model.capabilitySource !== "none" ? "best mejor mejores top frontier" : "",
    model.reasoning ? "reasoning razonamiento thinking" : "",
  ].join(" ");
  const searchText = `${model.ref} ${model.displayName} ${model.providerId} ${model.providerName} ${model.vendor} ${priceWords} ${regionWords} ${freshness}`.toLowerCase();
  return { value: model.ref, label: name, right, searchText };
}

function roleTitle(role: AgentRole): SafeText {
  switch (role) {
    case "architect": return ui({ en: "Architect (takes over when the coder gets stuck)", es: "Arquitecto (entra cuando el programador se atasca)" });
    case "coder": return ui({ en: "Coder (main editing & coding)", es: "Programador (código principal y ediciones)" });
    case "advisor": return ui({ en: "Advisor (fast review / loop break)", es: "Asesor (revisión rápida / romper bucles)" });
    case "worker": return ui({ en: "Worker (subtasks / explore / tests)", es: "Subtareas (explorar / tests / búsqueda)" });
    case "reviewer": return ui({ en: "Reviewer (diff verification)", es: "Revisor (verificación de cambios)" });
  }
}

async function reopen(app: RolesApp): Promise<void> {
  await app.open(app.session.history(), app.writer, true);
}

/**
 * After the coder role changes, the session runs the model /roles now shows for it, except on a
 * private or local session, and a paid model only after the /modelo price card (`agreed` is the model
 * the user already accepted). An automatic coder is not pinned to the project, so later automatic
 * picks still apply.
 */
async function syncCoder(app: RolesApp, live: readonly LiveModelInfo[], agreed?: string): Promise<void> {
  await reopen(app);
  if (keepsSessionModel(app)) {
    app.commit(keptLine(app));
    return;
  }
  const coder = app.resolveRole("coder");
  if (!coder) return;
  const current = app.session.model();
  if (coder !== current && coder !== agreed && !await confirmPaidSwitch(app, coder, live)) {
    app.commit(stayLine(current));
    return;
  }
  await app.chooseModel(coder, { pin: app.state.roleModels.coder !== undefined });
}

function stayLine(current: string): SafeText {
  return uiFormat({ en: "The session stays on {m}.", es: "La sesión sigue en {m}." }, { m: shortModel(current, 40) });
}

/**
 * A coder the user names: on a session that will switch, the price card comes before anything is saved,
 * so Cancel leaves the role and the session as they were. Returns the model agreed to, or false.
 */
async function agreeToCoder(app: RolesApp, model: string, live: readonly LiveModelInfo[]): Promise<string | undefined | false> {
  if (model === "auto" || keepsSessionModel(app) || model === app.session.model()) return undefined;
  return await coderPriceAgreed(app, model, live) ? model : false;
}

/** The /modelo price card for a coder the user names; on Cancel nothing is saved and the line says so. */
async function coderPriceAgreed(app: RolesApp, model: string, live: readonly LiveModelInfo[]): Promise<boolean> {
  if (await confirmPaidSwitch(app, model, live)) return true;
  app.commit(ui({ en: "Coder not changed.", es: "Programador sin cambios." }));
  return false;
}

/** A typed model its provider does not list: saved, with a warning in case that role stops answering. */
function unlistedLine(model: string, provider: string): SafeText {
  return uiFormat({
    en: "Careful: {m} is not in the model list of {p}. If that role stops answering, check the name with /roles.",
    es: "Ojo: {m} no aparece en la lista de modelos de {p}. Si ese rol deja de responder, revisa el nombre con /roles.",
  }, { m: safeLabel(model, 60), p: safeLabel(provider, 30) });
}

/** How a role row says where its model came from; an automatic coder held back from a paid model says why. */
function originLabel(app: RolesApp, role: AgentRole, freeStart: boolean): SafeText {
  if (app.state.roleModels[role]) return ui({ en: " · manual", es: " · manual" });
  return freeStart ? ui({ en: " · auto (free, no cap)", es: " · auto (gratis sin tope)" }) : ui({ en: " · auto", es: " · auto" });
}

function roleDetail(app: RolesApp, role: AgentRole, ref: string | undefined, live: readonly LiveModelInfo[], ctx: ViewContext, freeStart = false): SafeText {
  // freevibe's own routes pick the model themselves: named as /modelo names them, never priced (polish F3).
  if (ref !== undefined && isAgentRoute(ref)) return joinSafe([modelName(ref), originLabel(app, role, freeStart)]);
  const profile = ref ? live.find((m) => m.ref === ref) ?? modelCostProfile(ref) : undefined;
  return joinSafe([
    ref === undefined ? shortModel("none", 30) : liveName(ref, live, 30),
    ...(profile ? [ui({ en: " · ", es: " · " }), styledPriceBadge(profile, ctx)] : []),
    originLabel(app, role, freeStart),
  ]);
}

/**
 * The model each /roles row names: the coder row names the coder sessions start on (appStartCoder via
 * AppController.startCoder, as the web Roles page), not a paid automatic coder no session runs without a cap.
 * With no free coder at all, that is the session default (S7-R4-01).
 */
function shownRoles(app: RolesApp): { readonly models: RoleAssignments; readonly freeStart: boolean } {
  const current = app.roleAssignments();
  const start = app.startCoder();
  // appStartCoder returns the coder it was given unless it holds a paid one back: undefined then means the session default runs.
  const coder = start ?? (current.coder !== undefined ? DEFAULT_MODEL : undefined);
  return { models: { ...current, coder }, freeStart: coder !== undefined && coder !== current.coder };
}

/**
 * With the team on and only one model ready, every role resolves to it. That is no defect: the picker says
 * how each role could use another model.
 */
function oneModelNote(models: RoleAssignments): readonly SafeText[] {
  const refs = AGENT_ROLES.map((role) => models[role]);
  const [first] = refs;
  if (first === undefined || refs.some((ref) => ref !== first)) return [];
  return [ui({
    en: "Only one model is ready; with more providers (/connect) each role can use another.",
    es: "Solo hay un modelo listo; con más proveedores (/conectar) cada rol puede usar otro.",
  })];
}

/**
 * /roles with the model team off: one model for everything. Typed changes (`/roles <role> <model>`,
 * `/roles auto`) are saved for when the team is on and leave the session model alone; the picker names the
 * one model and offers to turn the team on. A coder role is what a team-on session starts on
 * (appStartCoder keeps a saved coder as answered), so a paid one shows its price card before it is saved.
 */
async function singleModelRolesCommand(app: RolesApp, parts: readonly string[]): Promise<void> {
  const [first] = parts;
  if (first === "auto" || first === "reset") {
    await save(app, { roleModels: {} });
    app.commit(ui({ en: "Roles reset to automatic smart selection.", es: "Roles restablecidos a selección automática inteligente." }), ui(MODEL_TEAM_COPY.appliesWithTeam));
    return;
  }
  if (parts.length >= 2 && first !== undefined && (AGENT_ROLES as readonly string[]).includes(first)) {
    const role = first as AgentRole;
    const model = parts.slice(1).join(" ");
    const live = await app.discoverModels();
    const typed = checkRoleModel(model, live, app.gateway.runtime());
    if (typed.kind === "unknown") {
      app.commit(uiFormat({ en: "I don't know the model {m}. Type /roles and pick one from the list.", es: "No conozco el modelo {m}. Escribe /roles y elige uno de la lista." }, { m: safeLabel(model, 60) }));
      return;
    }
    if (role === "coder" && model !== "auto" && model !== app.session.model() && !await coderPriceAgreed(app, model, live)) return;
    await save(app, { roleModels: { ...app.state.roleModels, [role]: model === "auto" ? undefined : model } });
    app.commit(uiFormat({ en: "Role {r} → {m}", es: "Rol {r} → {m}" }, { r: roleLabel(role), m: safeLabel(model, 60) }), ui(MODEL_TEAM_COPY.appliesWithTeam));
    if (typed.kind === "unlisted") app.commit(unlistedLine(model, typed.provider));
    return;
  }
  // The name the footer and the welcome box show: the live display name (controller.modelFacts), a route by its name.
  const current = app.session.model();
  const name = isAgentRoute(current) ? routeName(current) : displayName(current, app.modelFacts(current), 40);
  const one = uiFormat({ en: "One model for everything: {m}", es: "Un solo modelo para todo: {m}" }, { m: name });
  // No Cancelar row: Esc closes it, as on /modelo, /modo and /ajustes.
  const choice = await pick<"team-on" | "keep">(app, ui({ en: "Model roles", es: "Roles de modelos" }), [
    { label: ui({ en: "Turn on the model team", es: "Activar Equipo de modelos" }), value: "team-on" },
    { label: ui({ en: "Leave it as it is", es: "Dejarlo así" }), value: "keep" },
  ], [one]);
  if (choice === "team-on") await app.setModelTeam(true);
}

export async function rolesCommand(app: RolesApp, arg: string): Promise<void> {
  const parts = arg.trim().split(/\s+/u).filter(Boolean);
  if (!teamOn(app.state)) {
    await singleModelRolesCommand(app, parts);
    return;
  }
  const live = await app.discoverModels();
  if (parts[0] === "auto" || parts[0] === "reset") {
    await save(app, { roleModels: {} });
    await syncCoder(app, live);
    app.commit(ui({ en: "Roles reset to automatic smart selection.", es: "Roles restablecidos a selección automática inteligente." }));
    return;
  }
  if (parts.length >= 2 && parts[0] !== undefined && (AGENT_ROLES as readonly string[]).includes(parts[0])) {
    const role = parts[0] as AgentRole;
    const model = parts.slice(1).join(" ");
    const typed = checkRoleModel(model, live, app.gateway.runtime());
    if (typed.kind === "unknown") {
      app.commit(uiFormat({ en: "I don't know the model {m}. Type /roles and pick one from the list.", es: "No conozco el modelo {m}. Escribe /roles y elige uno de la lista." }, { m: safeLabel(model, 60) }));
      return;
    }
    const agreed = role === "coder" ? await agreeToCoder(app, model, live) : undefined;
    if (agreed === false) return;
    await save(app, { roleModels: { ...app.state.roleModels, [role]: model === "auto" ? undefined : model } });
    if (role === "coder") await syncCoder(app, live, agreed);
    else await reopen(app);
    app.commit(uiFormat({ en: "Role {r} → {m}", es: "Rol {r} → {m}" }, { r: roleLabel(role), m: liveName(model, live, 40) }));
    if (typed.kind === "unlisted") app.commit(unlistedLine(model, typed.provider));
    return;
  }
  const ctx = app.view();
  const { models: current, freeStart } = shownRoles(app);
  const options: ChoiceOption<AgentRole | "tier" | "reset">[] = [
    ...AGENT_ROLES.map((role) => ({
      label: roleTitle(role),
      value: role as AgentRole,
      detail: roleDetail(app, role, current[role], live, ctx, role === "coder" && freeStart),
    })),
    {
      label: ui({ en: "Priority strategy", es: "Estrategia de prioridad" }),
      value: "tier" as const,
      detail: tierLabel(app.state.tierPreference),
    },
    {
      label: ui({ en: "Reset all roles to auto", es: "Restablecer roles a automático" }),
      value: "reset" as const,
    },
  ];
  const choice = await select(app, ui({ en: "Model Roles & Specialization", es: "Roles y especialización de modelos" }), options, oneModelNote(current));
  if (!choice) return;
  if (choice === "reset") {
    await rolesCommand(app, "reset");
    return;
  }
  if (choice === "tier") {
    const pref = await select<TierPreference>(app, ui({ en: "Choose prioritization strategy", es: "Elige estrategia de prioridad" }), [
      { label: ui({ en: "Balanced (fast/free subtasks + Haiku/fast advisor + top coder)", es: "Equilibrado (subtareas gratis/rápidas + asesor rápido + mejor programador)" }), value: "balanced" },
      { label: ui({ en: "Free first (strictly prefer free & local models)", es: "Gratis primero (priorizar modelos gratis y locales)" }), value: "free-first" },
      { label: ui({ en: "Best quality (flagship models on coder & architect)", es: "Máxima calidad (modelos top de programador y arquitecto)" }), value: "best-quality" },
    ]);
    if (pref) {
      await save(app, { tierPreference: pref });
      await reopen(app);
      app.commit(uiFormat({ en: "Priority set to {p}.", es: "Prioridad cambiada a {p}." }, { p: tierLabel(pref) }));
    }
    return;
  }
  const currentRef = current[choice] ?? "";
  let picked: string | undefined;
  if (app.screen.searchChoose) {
    picked = await app.screen.searchChoose<string | undefined>({
      title: roleTitle(choice),
      placeholder: ui({ en: "Search any model or price (deepseek, claude, qwen, free, cheap)...", es: "Buscar modelo o precio (deepseek, claude, qwen, gratis, barato)..." }),
      items: [
        {
          value: "__auto__",
          label: ctx.theme.style.accent(ui({ en: "Automatic (recommended)", es: "Automático (recomendado)" })),
          searchText: "auto automatico recommended",
        },
        ...live.map((m) => liveModelToSearchItem(m, currentRef, ctx)),
      ],
      cancelValue: undefined,
      maxVisible: 12,
    });
  } else {
    picked = await select<string>(app, roleTitle(choice), [
      { label: ui({ en: "Automatic (recommended)", es: "Automático (recomendado)" }), value: "__auto__" },
      ...live.slice(0, 20).map((m) => ({
        label: joinSafe([listedName(m, 30), SPACE(), styledPriceBadge(m, ctx)]),
        value: m.ref,
      })),
    ]);
  }
  if (!picked) return;
  const agreed = choice === "coder" ? await agreeToCoder(app, picked === "__auto__" ? "auto" : picked, live) : undefined;
  if (agreed === false) return;
  await save(app, { roleModels: { ...app.state.roleModels, [choice]: picked === "__auto__" ? undefined : picked } });
  if (choice === "coder") await syncCoder(app, live, agreed);
  else await reopen(app);
  app.commit(uiFormat({ en: "Role {r} updated.", es: "Rol {r} actualizado." }, { r: roleLabel(choice) }));
}
