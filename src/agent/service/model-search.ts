import { AGENT_ROUTES, type AgentRoute } from "../gateway/agent-routes.js";
import { groupOf } from "../../app/model-recommendations.js";
import type { LiveModelInfo } from "../../providers/live-catalog.js";

/**
 * The /modelo search (web spec §1.2 model-search.ts, §8.1): the words each model answers to and the
 * filter over them. The TUI's search list builds its rows' `searchText` here and filters with the same
 * rule (every typed word must appear), so the browser's `POST /models/search` finds exactly what the
 * terminal finds. Pure.
 */

/** Measured score from which a model answers to "best", "top". */
export const TOP_SCORE = 50;

/** The words every agent route answers to (the routes are listed before the models). */
export const ROUTE_SEARCH_WORDS = "auto automatico rapido razonamiento privado local";

function idTail(model: Pick<LiveModelInfo, "modelId">): string {
  return model.modelId.replace(/:free$/iu, "").split("/").at(-1) ?? model.modelId;
}

/** A provider's trailing «(free)» in a model's name: noise wherever the row already says «gratis». */
const FREE_SUFFIX = /\s*\(free\)\s*$/iu;

/** The name without the provider's trailing «(free)»: «Muse Ember 1.1 (free)» → «Muse Ember 1.1». */
export function withoutFreeSuffix(name: string): string {
  return name.replace(FREE_SUFFIX, "").trim() || name;
}

/** A model's name as a row with a price tag shows it: a free model drops its «(free)», the tag says it. */
export function shownModelName(model: Pick<LiveModelInfo, "displayName" | "isFree">): string {
  return model.isFree ? withoutFreeSuffix(model.displayName) : model.displayName;
}

/** A model's live facts with the name as a «gratis» tag shows it (shownModelName): the web's welcome card and status. */
export function shownFacts<T extends { readonly name?: string; readonly isFree: boolean }>(facts: T): T {
  return facts.name === undefined ? facts : { ...facts, name: shownModelName({ displayName: facts.name, isFree: facts.isFree }) };
}

/**
 * Display names (a free model's «(free)» dropped: every row shows its price), with the id (or provider)
 * added where two rows would otherwise read the same, e.g. "DeepSeek V4 Flash · deepseek-v4-flash-0917".
 */
export function displayNames(models: readonly LiveModelInfo[]): ReadonlyMap<string, string> {
  const countBy = (keyOf: (model: LiveModelInfo) => string): Map<string, number> =>
    models.reduce((acc, model) => acc.set(keyOf(model), (acc.get(keyOf(model)) ?? 0) + 1), new Map<string, number>());
  // A free model's «(free)» goes; a free and a paid model of the same name need no id: every row shows its price.
  const plain = (model: LiveModelInfo): string => `${shownModelName(model).toLowerCase()}\u0000${String(model.isFree)}`;
  const withId = (model: LiveModelInfo): string => `${shownModelName(model)} · ${idTail(model)}`;
  const names = countBy(plain);
  const ids = countBy((model) => `${withId(model).toLowerCase()}\u0000${String(model.isFree)}`);
  return new Map(models.map((model) => {
    if ((names.get(plain(model)) ?? 0) <= 1) return [model.ref, shownModelName(model)];
    if ((ids.get(`${withId(model).toLowerCase()}\u0000${String(model.isFree)}`) ?? 0) <= 1) return [model.ref, withId(model)];
    return [model.ref, `${withId(model)} · ${model.providerId}`];
  }));
}

/** The price words: free, else cheap or premium by the recommendation groups. */
function priceWords(model: LiveModelInfo): string {
  if (model.isFree) return "free gratis 0$";
  return groupOf(model) === "cheap" ? "paid pago cheap barato baratos" : "paid pago flagship premium";
}

/** Everything a model answers to, lower case: ref, name, provider, vendor, price and trait words in es and en. */
export function modelSearchText(model: LiveModelInfo, name: string): string {
  const extra = [
    model.isChinese ? "chinese chino chinos" : "",
    model.isNew ? "new nuevo nuevos recent reciente" : "",
    model.coding >= TOP_SCORE && model.capabilitySource !== "none" ? "best mejor mejores top frontier" : "",
    model.reasoning ? "reasoning razonamiento razona thinking" : "",
  ].join(" ");
  return `${model.ref} ${name} ${model.providerId} ${model.providerName} ${model.vendor} ${priceWords(model)} ${extra}`.toLowerCase();
}

/** A route's search text. */
export function routeSearchText(route: AgentRoute): string {
  return `${route} ${ROUTE_SEARCH_WORDS}`;
}

/** The typed words, lower case; blank input has none. */
export function searchTokens(query: string): readonly string[] {
  return query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
}

/** Every typed word appears in the text (no words: everything matches). */
export function matchesQuery(searchText: string, query: string): boolean {
  return searchTokens(query).every((token) => searchText.includes(token));
}

/** The models the search keeps, in list order (names disambiguated as the list shows them). */
export function filterModels(list: readonly LiveModelInfo[], query: string): readonly LiveModelInfo[] {
  const names = displayNames(list);
  return list.filter((model) => matchesQuery(modelSearchText(model, names.get(model.ref) ?? model.displayName), query));
}

/** The agent routes the search keeps, in picker order. */
export function filterRoutes(query: string): readonly AgentRoute[] {
  return AGENT_ROUTES.filter((route) => matchesQuery(routeSearchText(route), query));
}
