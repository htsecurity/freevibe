/**
 * The roles and session model a headless `-p` run uses. Roles are chosen the way the app does
 * (AppController.roleAssignments): saved roles first, else the live-model optimizer with the saved
 * preference, budget and effort, else the catalog's own scoring. Without this `-p` in a new folder ran
 * on the freevibe/agent alias, whose window is unknown when a candidate is a router (32k budget).
 */
import type { TargetContext } from "../../gateway/targets.js";
import { isRouterId, type LiveModelInfo } from "../../providers/live-catalog.js";
import { sessionModelPaid } from "../session-window.js";
import type { EffortLevel } from "../types.js";
import type { OllamaModelInfo } from "../gateway/ollama-native.js";
import type { HeadlessTeam } from "../headless.js";
import { assignRolesFromLive } from "./live-scoring.js";
import { allowedWithoutTeam, singleModelRoles } from "./model-team.js";
import { autoAssignRoles, type RoleAssignments, type TierPreference } from "./roles.js";

/** The saved app state the role choice reads. */
export interface RoleState {
  readonly roleModels: RoleAssignments;
  readonly tierPreference: TierPreference;
  readonly budgetUsd?: number;
  readonly effort: EffortLevel;
}

export interface RoleInput {
  readonly runtime: TargetContext;
  readonly liveModels: readonly LiveModelInfo[];
  readonly localInfo?: OllamaModelInfo;
  readonly state: RoleState;
}

/** Every role's model: the saved one, else the automatic choice. */
export function headlessRoles(input: RoleInput): RoleAssignments {
  const { state } = input;
  const catalogRoles = autoAssignRoles(input.runtime, { ...(input.localInfo ? { localInfo: input.localInfo } : {}), preference: state.tierPreference });
  const auto = input.liveModels.length > 0
    ? assignRolesFromLive(input.liveModels, {
        preference: state.tierPreference,
        ...(state.budgetUsd !== undefined ? { budgetUsd: state.budgetUsd } : {}),
        wantsCheapPremium: true,
        efforts: [state.effort],
      }, catalogRoles)
    : catalogRoles;
  return {
    architect: state.roleModels.architect ?? auto.architect,
    coder: state.roleModels.coder ?? auto.coder,
    advisor: state.roleModels.advisor ?? auto.advisor,
    worker: state.roleModels.worker ?? auto.worker,
    reviewer: state.roleModels.reviewer ?? auto.reviewer,
  };
}

export interface SessionModelInput extends RoleInput {
  /** --model. */
  readonly flag?: string;
  /** The project's saved model (/model in the app). */
  readonly projectModel: string | undefined;
}

export interface StartCoderInput extends RoleInput {
  /** The coder the roles resolve to now (the saved one, else the automatic choice). */
  readonly coder: string | undefined;
}

/**
 * Known to bill: the live list prices it as paid, or, with no live price (sessionModelPaid, the rule the
 * session window uses), its provider's catalog tier is `paid` (anthropic, openai, deepseek, xai, and custom
 * providers by default) or the price table knows a price above $0. A local model never is.
 */
function billsPerRequest(ref: string, input: RoleInput): boolean {
  const live = input.liveModels.find((model) => model.ref === ref);
  if (live !== undefined && live.priceUnknown !== true) return !live.isFree;
  return sessionModelPaid({ model: ref, context: input.runtime, liveModels: input.liveModels });
}

/** The routing context without paid-tier providers, so the catalog's own scoring can only pick a free or local model. */
function withoutPaidProviders(runtime: TargetContext): TargetContext {
  return { ...runtime, catalog: { ...runtime.catalog, providers: runtime.catalog.providers.filter((provider) => provider.tier !== "paid") } };
}

/**
 * The automatic coder with every paid model left out: the live optimizer with a $0 ceiling on top of the
 * catalog's scoring over free and local providers only (whose own fallback ignores the ceiling), then the
 * same scoring with the free-first preference over the whole catalog (S7-R4-01: a hybrid provider such as
 * Mistral wins the saved preference's scoring again and is held back, while the keyless free Kilo coder is
 * a free-first pick). Each candidate is checked per model with billsPerRequest. Undefined when no free
 * coder is known.
 */
function freeOnlyCoder(input: RoleInput): string | undefined {
  const runtime = withoutPaidProviders(input.runtime);
  const state = { ...input.state, roleModels: {}, budgetUsd: 0 };
  const freeFirst = { ...state, tierPreference: "free-first" as const };
  const candidates = [
    headlessRoles({ ...input, runtime, state }).coder,
    headlessRoles({ ...input, runtime, liveModels: [], state }).coder,
    headlessRoles({ ...input, state: freeFirst }).coder,
    headlessRoles({ ...input, liveModels: [], state: freeFirst }).coder,
  ];
  return candidates.find((ref) => ref !== undefined && !billsPerRequest(ref, input));
}

/**
 * The coder an app session (TUI and web) starts on when the project has no model of its own (S7-R2-04,
 * S7-R3-01, D15: free to paid never silently). A saved coder role is the user's choice (its paid card was
 * answered) and a ceiling above $0 is the opt-in to paid models; otherwise an automatic coder known to bill
 * (billsPerRequest: live price, else catalog tier or price table) gives way to the free-only coder, else
 * undefined (the session default). A coder nobody knows to bill (no live entry, a free or hybrid tier, no
 * known price) is kept.
 */
export function appStartCoder(input: StartCoderInput): string | undefined {
  const { coder, state } = input;
  if (coder === undefined || state.roleModels.coder !== undefined || (state.budgetUsd ?? 0) > 0 || !billsPerRequest(coder, input)) return coder;
  return freeOnlyCoder(input);
}

/**
 * Free by live data; without it, only when the id itself says so: a `:free` model or a free router
 * (`kilo-auto/free`, `openrouter/free`: the ids pricing.ts and the keyless listing also take as free).
 * a5#8: the router was not counted, so when live discovery failed a keyless -p run dropped its catalog
 * coder and ran on the session alias, whose first model can be one the gateway no longer serves (404).
 */
function knownFree(ref: string, liveModels: readonly LiveModelInfo[]): boolean {
  const live = liveModels.find((m) => m.ref === ref);
  if (live !== undefined) return live.isFree;
  const id = ref.slice(ref.indexOf("/") + 1);
  return id.endsWith(":free") || (isRouterId(id) && id.endsWith("/free"));
}

/**
 * --model, the project's model or a saved coder role (the user's own choices, paid or not); else the
 * automatic coder when it is free or a ceiling above $0 is saved; else the free-only coder. Nobody
 * watches a -p run, so it never starts on a paid model the user did not pick (the opt-in rule of the
 * fallback chain, spend.ts paidLinksAllowed). Undefined leaves the session default.
 */
export function headlessSessionModel(input: SessionModelInput): string | undefined {
  const chosen = input.flag ?? input.projectModel ?? input.state.roleModels.coder;
  if (chosen !== undefined) return chosen;
  const auto = headlessRoles(input).coder;
  if (auto !== undefined && (knownFree(auto, input.liveModels) || (input.state.budgetUsd ?? 0) > 0)) return auto;
  const free = headlessRoles({ ...input, state: { ...input.state, budgetUsd: 0 } }).coder;
  return free !== undefined && knownFree(free, input.liveModels) ? free : undefined;
}

/**
 * The model a session starts on with the team off (spec 2026-12-11): the app's start-coder ranking over the
 * live models that are free, use tools, are eligible and are not a provider-side router (kilo-auto/free,
 * openrouter/free: their answers come from a different model each time). A saved coder role is a team
 * setting and does not count. A ranking that lands outside those models (the catalog's own scoring, whose
 * keyless coder is a router) counts as none: then the best coder among them by coding score. Only with no
 * such live model, the first fixed free catalog model (`live: false`, so the caller does not pin it).
 * Undefined only when both are empty.
 */
export function singleStartModel(input: RoleInput & { readonly catalogFree: readonly string[] }): { readonly ref: string; readonly live: boolean } | undefined {
  const usable = input.liveModels.filter((model) => model.isFree && model.supportsTools && model.eligible && !isRouterId(model.modelId));
  const refs = new Set(usable.map((model) => model.ref));
  if (usable.length > 0) {
    const ranked = { ...input, liveModels: usable, state: { ...input.state, roleModels: {} } };
    const coder = appStartCoder({ ...ranked, coder: headlessRoles(ranked).coder });
    if (coder !== undefined && refs.has(coder)) return { ref: coder, live: true };
    // The optimizer formed no team from them: the best coder among them still beats the catalog's fixed list.
    const best = [...usable].sort((a, b) => b.coding - a.coding)[0];
    if (best !== undefined) return { ref: best.ref, live: true };
  }
  const fixed = input.catalogFree.find((ref) => !isRouterId(ref.slice(ref.indexOf("/") + 1)));
  return fixed === undefined ? undefined : { ref: fixed, live: false };
}

/** The saved state -p's setup reads: the role choice plus the helper switches. */
export interface HeadlessSetupState extends RoleState {
  readonly autoAdvisor: boolean;
  readonly autoSubtasks: boolean;
}

/**
 * `-p`'s model, team and fallback. With the team on: today's rule (headlessSessionModel, the saved team, the
 * fallback chain). With the team off: --model (main.ts refused a route other than Privado and the local route before), else the
 * project model when it is allowed without the team, else singleStartModel; every role is that model, no
 * fallback and no helpers. A saved coder role is a team setting, kept for when the team is on. Headless never pins.
 */
export function headlessSetup(input: SessionModelInput & { readonly state: HeadlessSetupState; readonly team: boolean; readonly catalogFree: readonly string[] }): { readonly model: string | undefined; readonly team: HeadlessTeam; readonly withFallback: boolean } {
  const { state } = input;
  if (input.team) {
    return { model: headlessSessionModel(input), team: { roles: headlessRoles(input), autoAdvisor: state.autoAdvisor, autoSubtasks: state.autoSubtasks }, withFallback: true };
  }
  const project = input.projectModel !== undefined && allowedWithoutTeam(input.projectModel) ? input.projectModel : undefined;
  const model = input.flag ?? project ?? singleStartModel(input)?.ref;
  return { model, team: { roles: model === undefined ? {} : singleModelRoles(model), autoAdvisor: false, autoSubtasks: false }, withFallback: false };
}
