import { arenaCapable } from "../arena/models.js";
import type { Provider, ProviderModel } from "../catalog/schema.js";
import { knownAliases, LOCAL_MODEL, routeCandidates } from "../gateway/targets.js";
import { tr } from "../lib/lang.js";
import { freevibePaths } from "../lib/paths.js";
import { loadRuntime, type Runtime } from "../lib/runtime.js";
import { c, out, table } from "../lib/term.js";
import { discoverModels, type DiscoveryResult } from "../providers/discovery.js";
import { discoverAllReadyModels, type LiveModelInfo } from "../providers/live-catalog.js";
import { byRank, findProvider, isReady, readyAccess } from "../providers/readiness.js";
import { flagBool, type Command } from "./types.js";

const MAX_EXTRA_MODELS = 15;

export interface AliasView {
  alias: string;
  description: string | undefined;
  candidates: { provider: string; model: string; ready: boolean }[];
}

export interface ModelView {
  id: string;
  recommended: boolean;
  tags: string[];
  /** False when the catalog recommends it but the live list does not include it right now. */
  live: boolean;
  /** Whether `freevibe arena --models <provider>/<id>` accepts it; absent when that could not be checked. */
  arena?: boolean;
}

export interface ProviderModelsView {
  id: string;
  name: string;
  ready: boolean;
  reachable: boolean;
  error?: string;
  models: ModelView[];
}

export function aliasViews(runtime: Runtime): AliasView[] {
  return knownAliases(runtime).map((alias) => {
    const route = runtime.catalog.routes.find((item) => item.alias === alias);
    const candidates = (routeCandidates(alias, runtime) ?? []).map((candidate) => {
      const provider = findProvider(runtime, candidate.provider);
      const model = candidate.model === LOCAL_MODEL ? (runtime.config.localModel ?? LOCAL_MODEL) : candidate.model;
      return { provider: candidate.provider, model, ready: provider ? isReady(provider, runtime) : false };
    });
    return { alias, description: route ? tr(route.description) : undefined, candidates };
  });
}

/** Catalog-recommended models first (with tags), then the other free models from the live list. */
export function mergeModels(catalogModels: readonly ProviderModel[], liveIds: readonly string[] | undefined): ModelView[] {
  const live = liveIds ? new Set(liveIds) : undefined;
  const recommended = catalogModels.map((model) => ({ id: model.id, recommended: true, tags: [...model.tags], live: live ? live.has(model.id) : false }));
  const known = new Set(catalogModels.map((model) => model.id));
  const others = (liveIds ?? []).filter((id) => !known.has(id)).sort().map((id) => ({ id, recommended: false, tags: [], live: true }));
  return [...recommended, ...others];
}

/**
 * Marks the models that can race (arenaCapable in the arena's own live list), so a starred router or a
 * model the provider no longer offers is not mistaken for one. Without that list nothing is marked.
 */
export function markArena(view: ProviderModelsView, live: readonly LiveModelInfo[] | undefined): ProviderModelsView {
  if (live === undefined) return view;
  const raceable = new Set(live.filter((model) => model.providerId === view.id && arenaCapable(model)).map((model) => model.modelId));
  return { ...view, models: view.models.map((model) => ({ ...model, arena: raceable.has(model.id) })) };
}

const ARENA_TAG = "arena";
const NOT_OFFERED = { en: "not offered now", es: "no disponible ahora" } as const;

async function providerView(provider: Provider, runtime: Runtime): Promise<ProviderModelsView> {
  const access = readyAccess(provider, runtime);
  const base = { id: provider.id, name: provider.name, ready: access !== undefined };
  if (!access) return { ...base, reachable: false, models: mergeModels(provider.models, undefined) };
  const result: DiscoveryResult = await discoverModels(provider, access, {}, runtime);
  if (!result.ok) return { ...base, reachable: false, error: result.error, models: mergeModels(provider.models, undefined) };
  return { ...base, reachable: true, models: mergeModels(provider.models, result.models) };
}

function printAliases(views: readonly AliasView[]): void {
  out.title(tr({ en: "Aliases (use these as the model name)", es: "Alias (úsalos como nombre de modelo)" }));
  for (const view of views) {
    out.line(`  ${c.bold(c.cyan(view.alias))}${view.description ? c.gray(`  ${view.description}`) : ""}`);
    const chain = view.candidates.map((candidate) => {
      const label = `${candidate.provider}/${candidate.model}`;
      return candidate.ready ? c.green(`✓ ${label}`) : c.gray(label);
    });
    out.line(`    ${chain.join(c.gray(" → "))}`);
  }
}

/**
 * One row: the star (recommended), the id (gray when the live list lacks it), then its tags, "arena" when
 * it can race, and in words when a reachable provider no longer offers a recommended model (gray alone
 * does not show without colour).
 */
export function modelRow(model: ModelView, reachable: boolean): string[] {
  const mark = model.recommended ? c.lime("★") : " ";
  const gone = model.recommended && !model.live;
  const id = gone ? c.gray(model.id) : model.id;
  const words = [...model.tags, ...(model.arena === true ? [ARENA_TAG] : []), ...(gone && reachable ? [tr(NOT_OFFERED)] : [])];
  const tags = words.length > 0 ? c.gray(words.join(", ")) : "";
  return [`${mark} ${id}`, tags];
}

function printProvider(view: ProviderModelsView, all: boolean): void {
  const state = view.ready
    ? view.reachable
      ? c.green(tr({ en: "ready", es: "listo" }))
      : c.yellow(tr({ en: "could not reach it, showing the catalog list", es: "no responde, muestro la lista del catálogo" }))
    : c.gray(tr({ en: "not set up, catalog list", es: "sin configurar, lista del catálogo" }));
  out.line();
  out.line(`  ${c.bold(view.name)} ${c.gray(`(${view.id})`)} · ${state}`);
  if (view.error) out.hint(view.error);
  const recommended = view.models.filter((model) => model.recommended);
  const others = view.models.filter((model) => !model.recommended);
  const shown = all ? others : others.slice(0, MAX_EXTRA_MODELS);
  if (recommended.length + shown.length === 0) {
    out.hint(tr({ en: "No free models found.", es: "No hay modelos gratis." }));
    return;
  }
  out.line(table([...recommended, ...shown].map((model) => modelRow(model, view.reachable)), 4));
  if (shown.length < others.length) {
    out.hint(tr({ en: `+${others.length - shown.length} more (use --all)`, es: `+${others.length - shown.length} más (usa --all)` }));
  }
}

async function runModels(only: string | undefined, all: boolean, json: boolean): Promise<number> {
  const runtime = await loadRuntime();
  const single = only ? findProvider(runtime, only) : undefined;
  if (only && !single) {
    out.error(tr({ en: `unknown provider "${only}".`, es: `proveedor desconocido "${only}".` }));
    out.hint(`${tr({ en: "Providers:", es: "Proveedores:" })} ${byRank(runtime.catalog.providers).map((provider) => provider.id).join(", ")}`);
    return 2;
  }
  const chosen = single ? [single] : byRank(runtime.catalog.providers).filter((provider) => all || isReady(provider, runtime));
  // The arena's own list (with the market's flags) marks the models that can race; failing it marks none.
  const arenaList = discoverAllReadyModels(runtime, { marketCacheDir: freevibePaths().cache }).catch(() => undefined);
  const [listed, live] = await Promise.all([Promise.all(chosen.map((provider) => providerView(provider, runtime))), arenaList]);
  const views = listed.map((view) => markArena(view, live));
  const aliases = aliasViews(runtime);
  if (json) {
    process.stdout.write(`${JSON.stringify({ aliases, providers: views }, null, 2)}\n`);
    return 0;
  }
  if (!single) printAliases(aliases);
  out.title(tr({ en: "Free models by provider", es: "Modelos gratis por proveedor" }));
  if (views.length === 0) {
    out.warn(tr({ en: "No provider is set up yet. Run: freevibe setup (or add --all to see the catalog).", es: "Aún no hay proveedores configurados. Ejecuta: freevibe setup (o añade --all para ver el catálogo)." }));
  }
  for (const view of views) printProvider(view, all);
  out.line();
  out.hint(tr(modelsHint(views)));
  return 0;
}

/** The legend, with a full name to copy: the first model that can race, else the first one listed. */
export function modelsHint(views: readonly ProviderModelsView[]): { en: string; es: string } {
  const pairs = views.flatMap((view) => view.models.map((model) => ({ view, model })));
  const sample = pairs.find((pair) => pair.model.arena === true) ?? pairs[0];
  const example = sample === undefined ? "" : ` (${sample.view.id}/${sample.model.id})`;
  const arena = pairs.some((pair) => pair.model.arena !== undefined);
  return {
    en: `★ recommended by freevibe${arena ? " · arena: can race in freevibe arena" : ""}. Write a model as <provider>/<model>${example} in freevibe arena --models or your tool's model field.`,
    es: `★ recomendado por freevibe${arena ? " · arena: puede competir en freevibe arena" : ""}. Escribe un modelo como <proveedor>/<modelo>${example} en freevibe arena --models o en el campo de modelo de tu herramienta.`,
  };
}

export const modelsCommand: Command = {
  name: "models",
  summary: { en: "List the free models you can use right now", es: "Lista los modelos gratis que puedes usar ahora" },
  usage: "freevibe models [provider] [--all] [--json]",
  run: async ({ args, flags }) => runModels(args[0], flagBool(flags, "all"), flagBool(flags, "json")),
};
