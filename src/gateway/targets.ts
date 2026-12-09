import type { Catalog, Provider, RouteCandidate } from "../catalog/schema.js";
import type { ResolvedKey } from "../lib/keys.js";
import type { UserConfig } from "../lib/config.js";

export const ALIAS_PREFIX = "freevibe/";
export const LOCAL_MODEL = "@local";

export interface TargetContext {
  catalog: Catalog;
  config: UserConfig;
  keys: Readonly<Record<string, ResolvedKey>>;
  /** An unattended gateway serves its fixed aliases and no direct provider/model requests. */
  aliasesOnly?: boolean;
  /**
   * In-memory routes a running app registers for itself (a session's fallback chain). Read on every
   * request, after the user's own routes and before the catalog's; never saved anywhere.
   */
  sessionRoutes?: () => Readonly<Record<string, readonly RouteCandidate[]>>;
  /** SC-24: local providers whose loopback listener belongs to another user of this computer; never used. */
  otherUserLocal?: ReadonlySet<string>;
}

/** One concrete place a request can go: a provider, a model on it, and its credentials. */
export interface Target {
  provider: Provider;
  model: string;
  baseUrl: string;
  apiKey: string | undefined;
}

export type Availability =
  | { available: true; baseUrl: string; apiKey: string | undefined }
  | { available: false; reason: "disabled" | "missing_key" | "missing_setting" | "other-user"; missing?: string };

/** Every environment variable a provider needs: its key plus extra settings like an account id. */
export function providerEnvNames(provider: Provider): string[] {
  return [...(provider.keyEnv ? [provider.keyEnv] : []), ...provider.extraEnv.map((extra) => extra.name)];
}

export function allProviderEnvNames(catalog: Catalog): string[] {
  return [...new Set(catalog.providers.flatMap(providerEnvNames))];
}

export function providerAvailability(provider: Provider, ctx: TargetContext): Availability {
  if (ctx.config.disabledProviders.includes(provider.id)) return { available: false, reason: "disabled" };
  if (ctx.otherUserLocal?.has(provider.id)) return { available: false, reason: "other-user" };
  let apiKey: string | undefined;
  if (provider.keyEnv) {
    apiKey = ctx.keys[provider.keyEnv]?.value;
    if (!apiKey && !provider.keyOptional) return { available: false, reason: "missing_key", missing: provider.keyEnv };
  }
  let baseUrl = provider.baseUrl;
  for (const extra of provider.extraEnv) {
    const value = ctx.keys[extra.name]?.value;
    if (!value) return { available: false, reason: "missing_setting", missing: extra.name };
    baseUrl = baseUrl.split(`{${extra.name}}`).join(encodeURIComponent(value));
  }
  return { available: true, baseUrl, apiKey };
}

export function routeCandidates(alias: string, ctx: TargetContext): RouteCandidate[] | undefined {
  const override = ctx.config.routes[alias];
  if (override) return override;
  const session = ctx.sessionRoutes?.()[alias];
  if (session) return [...session];
  return ctx.catalog.routes.find((route) => route.alias === alias)?.candidates;
}

export function knownAliases(ctx: TargetContext): string[] {
  const session = Object.keys(ctx.sessionRoutes?.() ?? {});
  return [...new Set([...ctx.catalog.routes.map((route) => route.alias), ...Object.keys(ctx.config.routes), ...session])];
}

/** The alias a requested name stands for (`coder` → `freevibe/coder`), or undefined. */
function aliasFor(name: string, ctx: TargetContext): string | undefined {
  const aliases = knownAliases(ctx);
  if (aliases.includes(name)) return name;
  return aliases.includes(`${ALIAS_PREFIX}${name}`) ? `${ALIAS_PREFIX}${name}` : undefined;
}

/**
 * Route candidates for an ordered list of session models: an alias expands to its candidates, a
 * `provider/model` ref becomes one candidate, anything else is skipped; each candidate appears once.
 */
export function candidatesForModels(models: readonly string[], ctx: TargetContext): RouteCandidate[] {
  const seen = new Set<string>();
  return models.flatMap((requested) => {
    const name = requested.trim();
    const alias = aliasFor(name, ctx);
    const slash = name.indexOf("/");
    const found: readonly RouteCandidate[] = alias !== undefined
      ? routeCandidates(alias, ctx) ?? []
      : slash > 0 ? [{ provider: name.slice(0, slash), model: name.slice(slash + 1) }] : [];
    return found.filter(({ provider, model }) => {
      const key = `${provider}\0${model}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
}

export type Resolution =
  | { ok: true; alias: string | undefined; targets: Target[] }
  | { ok: false; status: number; code: string; message: string };

function toTarget(candidate: RouteCandidate, ctx: TargetContext): Target | undefined {
  const provider = ctx.catalog.providers.find((item) => item.id === candidate.provider);
  if (!provider) return undefined;
  const model = candidate.model === LOCAL_MODEL ? ctx.config.localModel : candidate.model;
  if (!model) return undefined;
  const availability = providerAvailability(provider, ctx);
  if (!availability.available) return undefined;
  return { provider, model, baseUrl: availability.baseUrl, apiKey: availability.apiKey };
}

/**
 * Turns the `model` a tool sent into an ordered list of targets:
 *  - an alias ("freevibe/coder" or just "coder") → its candidates that are set up;
 *  - "<provider>/<model>" (e.g. "groq/llama-3.3-70b-versatile") → that exact model.
 */
export function resolveModel(requested: string, ctx: TargetContext): Resolution {
  const name = requested.trim();
  const aliases = knownAliases(ctx);
  const alias = aliasFor(name, ctx);

  if (alias) {
    const candidates = routeCandidates(alias, ctx) ?? [];
    const seen = new Set<string>();
    const targets: Target[] = [];
    for (const candidate of candidates) {
      const target = toTarget(candidate, ctx);
      if (!target) continue;
      const id = `${target.provider.id}/${target.model}`;
      if (seen.has(id)) continue;
      seen.add(id);
      targets.push(target);
    }
    if (targets.length === 0) {
      return {
        ok: false,
        status: 503,
        code: "no_providers",
        message: `No provider for ${alias} is set up yet. Run "freevibe setup" to add a free API key, or start Ollama for local models.`,
      };
    }
    return { ok: true, alias, targets };
  }

  const slash = name.indexOf("/");
  if (!ctx.aliasesOnly && slash > 0) {
    const providerId = name.slice(0, slash);
    const model = name.slice(slash + 1);
    const provider = ctx.catalog.providers.find((item) => item.id === providerId);
    if (provider && model.length > 0) {
      const availability = providerAvailability(provider, ctx);
      if (!availability.available) {
        const hint =
          availability.reason === "disabled"
            ? `It is disabled in your freevibe config.`
            : availability.reason === "other-user"
              ? "Its local server belongs to another user of this computer."
              : `Missing ${availability.missing ?? "key"}. Run "freevibe keys add ${provider.id}".`;
        return { ok: false, status: 400, code: "provider_not_configured", message: `${provider.name} is not set up. ${hint}` };
      }
      return {
        ok: true,
        alias: undefined,
        targets: [{ provider, model, baseUrl: availability.baseUrl, apiKey: availability.apiKey }],
      };
    }
  }

  return {
    ok: false,
    status: 404,
    code: "model_not_found",
    message: `Unknown model "${name}". Use an alias (${aliases.join(", ")}) or "<provider>/<model>", e.g. "groq/<model id>". List them with "freevibe models".`,
  };
}
