import type { Provider, RouteCandidate } from "../../catalog/schema.js";
import { providerAvailability, resolveModel, routeCandidates, type Target, type TargetContext } from "../../gateway/targets.js";
import { isOpenRouterFree } from "../../providers/discovery.js";
import { privacyOf } from "../../usage/view.js";
import { AGENT_LOCAL_ROUTE, isLocalOllamaModel } from "../gateway/agent-routes.js";
import type { RouteSnapshot, UnattendedBudget } from "../sandbox/types.js";

export const HOUR_MS = 60 * 60 * 1000;
export const DEFAULT_KILO_PACE = 60;
const MAX_ROUTER_ATTEMPTS = 5;

interface BudgetOptions {
  readonly now: number;
  readonly route: RouteSnapshot;
  readonly pacePerHour?: number;
  readonly kiloPacePerHour?: number;
  readonly commandTimeoutMs?: number;
}

type BudgetChoice = BudgetOptions & (
  | { readonly preset: "two-hours" | "until-0700" }
  | { readonly preset: "custom"; readonly durationMs: number; readonly maxAttempts: number }
);

function bounded(value: number, min: number, max: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Invalid unattended ${label}.`);
  return value;
}

function nextSeven(now: number): number {
  const end = new Date(now);
  end.setHours(7, 0, 0, 0);
  if (end.getTime() <= now) end.setDate(end.getDate() + 1);
  return end.getTime();
}

export function usesAnonymousKilo(route: RouteSnapshot): boolean {
  return route.providers.some(({ id, keyless }) => id === "kilo" && keyless);
}

export function createUnattendedBudget(choice: BudgetChoice): UnattendedBudget {
  const { preset, now, route } = choice;
  const maxAttempts = preset === "custom" ? bounded(choice.maxAttempts, 10, 1_000, "request limit") : preset === "until-0700" ? 600 : 200;
  const deadline = preset === "until-0700"
    ? nextSeven(now)
    : now + (preset === "custom" ? bounded(choice.durationMs, HOUR_MS / 4, 12 * HOUR_MS, "duration") : 2 * HOUR_MS);
  const pace = choice.pacePerHour ?? (preset === "until-0700" ? 100 : undefined);
  const commandTimeoutMs = bounded(choice.commandTimeoutMs ?? 120_000, 1_000, 600_000, "command timeout");
  return {
    preset,
    deadline,
    maxAttempts,
    commandTimeoutMs,
    ...(pace === undefined ? {} : { pacePerHour: bounded(pace, 1, 1_000, "hourly pace") }),
    ...(usesAnonymousKilo(route)
      ? { kiloPacePerHour: bounded(choice.kiloPacePerHour ?? DEFAULT_KILO_PACE, 1, 180, "Kilo hourly pace") }
      : {}),
  };
}

/** A free endpoint can still sell other models. Reject unpriced aliases and cloud-tagged Ollama models. */
function isFreeModel(provider: Provider, model: string): boolean {
  if (provider.billing !== "never" || model.length === 0 || /\s/.test(model)) return false;
  if (provider.kind === "local") return provider.id === "ollama" && model !== "@local" && isLocalOllamaModel(model);
  if (provider.id === "openrouter" || provider.id === "kilo") {
    const freeAlias = provider.id === "kilo" ? "kilo-auto/free" : "openrouter/free";
    return model.endsWith(":free") || model === freeAlias;
  }
  if (provider.freeFilter === "openrouter-free") return isOpenRouterFree({ id: model });
  return provider.freeFilter === "all" || provider.models.some(({ id }) => id === model);
}

function asProvider({ provider, model, apiKey }: Target): RouteSnapshot["providers"][number] {
  return { id: provider.id, privacy: privacyOf(provider, model), keyless: !apiKey, billing: "never" };
}

function localTarget(context: TargetContext, model: string): Target | undefined {
  const provider = context.catalog.providers.find(({ id, kind }) => id === "ollama" && kind === "local");
  if (provider === undefined || !isFreeModel(provider, model)) return undefined;
  const access = providerAvailability(provider, context);
  return access.available ? { ...access, provider, model } : undefined;
}

/** Takes a snapshot after the caller has derived the agent routes and checked local readiness. */
export function buildRouteSnapshot(context: TargetContext, alias: string, localModel?: string): RouteSnapshot | undefined {
  const resolution = resolveModel(alias, context);
  if (!resolution.ok) return undefined;
  const freeTargets = resolution.targets.filter(({ provider, model }) => isFreeModel(provider, model));
  const remote = freeTargets.filter(({ provider }) => provider.kind !== "local");
  const requested = resolution.alias === undefined ? resolution.targets.map(({ provider }) => provider.id)
    : (routeCandidates(resolution.alias, context) ?? []).map(({ provider }) => provider);
  const localOnly = requested.length > 0 && requested.every((id) => context.catalog.providers.some((p) => p.id === id && p.kind === "local"));
  const approvedLocal = localModel === undefined ? undefined : localTarget(context, localModel);
  const targets = remote.length > 0 ? remote : localOnly ? freeTargets : approvedLocal ? [approvedLocal] : [];
  if (targets.length === 0) return undefined;
  const fallback = remote.length > 0 ? approvedLocal : undefined;
  const providers = new Map((fallback === undefined ? targets : [...targets, fallback]).map((target) => [target.provider.id, asProvider(target)]));
  return {
    alias: resolution.alias ?? alias.trim(),
    candidates: targets.map(({ provider, model }) => ({ provider: provider.id, model })),
    providers: [...providers.values()],
    billingAccepted: false,
    ...(fallback === undefined ? {} : { localModel: fallback.model }),
  };
}

/**
 * Reconstructs only the saved route and approved fallback against current credentials and the
 * bundled billing rules. No provider, model, keyless mode or alias may be added on resume.
 */
export function applyRouteSnapshot(context: TargetContext, route: RouteSnapshot): TargetContext {
  if (route.billingAccepted !== false || route.candidates.length === 0 || route.providers.some(({ billing }) => billing !== "never")) {
    throw new TypeError("Invalid unattended route snapshot.");
  }

  const providers: Provider[] = [];
  for (const saved of route.providers) {
    const current = context.catalog.providers.find(({ id }) => id === saved.id);
    if (current?.billing !== "never") throw new TypeError(`Provider ${saved.id} is not approved for unattended use.`);
    // Keep every resolved secret available for redaction, while anonymous targets get no key.
    providers.push(saved.keyless ? { ...current, keyEnv: undefined } : current);
  }

  const routes: Record<string, RouteCandidate[]> = Object.create(null) as Record<string, RouteCandidate[]>;
  const planned = route.candidates.map(({ provider, model }) => ({ provider, model }));
  routes[route.alias] = planned;
  if (route.localModel !== undefined) {
    if (route.alias === AGENT_LOCAL_ROUTE) throw new TypeError("Duplicate unattended local route.");
    routes[AGENT_LOCAL_ROUTE] = [{ provider: "ollama", model: route.localModel }];
  }
  for (const candidate of Object.values(routes).flat()) {
    const provider = providers.find(({ id }) => id === candidate.provider);
    if (provider === undefined || !isFreeModel(provider, candidate.model)) throw new TypeError("Invalid unattended model.");
  }

  const localModel = route.localModel ?? planned.find(({ provider }) => provider === "ollama")?.model;
  const config = {
    ...context.config,
    routes,
    localModel,
    maxAttempts: Math.min(MAX_ROUTER_ATTEMPTS, context.config.maxAttempts),
    disabledProviders: [...context.config.disabledProviders],
  };
  const constrained: TargetContext = {
    config,
    keys: context.keys,
    aliasesOnly: true,
    catalog: { ...context.catalog, providers, routes: [] },
  };
  for (const provider of providers) {
    const saved = route.providers.find(({ id }) => id === provider.id);
    const access = providerAvailability(provider, constrained);
    if (access.available && !access.apiKey && saved?.keyless === false) config.disabledProviders.push(provider.id);
  }
  if (!resolveModel(route.alias, constrained).ok) throw new TypeError("No approved unattended provider is ready.");
  return constrained;
}
