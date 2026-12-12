import { AGENT_LOCAL_ROUTE } from "../../agent/gateway/agent-routes.js";
import { allowedWithoutTeam, teamOn } from "../../agent/orchestrator/model-team.js";
import type { CardSpec } from "../../agent/service/card-spec.js";
import { paidModelCard, unknownPriceCard } from "../../agent/service/cards.js";
import { CONFIRM_COPY, PAID_COPY } from "../../agent/service/copy.js";
import { consentFor, mayCharge } from "../../agent/service/consent.js";
import { localServersOf, localToolsUnknownText, localUnusableText, type LocalModelRow, type LocalModelsState, type LocalUnusable } from "../../agent/service/local-models.js";
import { paidCardFacts, unknownPriceFacts } from "../../agent/service/model-facts.js";
import { modelSearchText, routeSearchText, shownModelName } from "../../agent/service/model-search.js";
import type { Provider } from "../../catalog/schema.js";
import type { Runtime } from "../../lib/runtime.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { openUrl as openInBrowser } from "../../lib/term.js";
import type { MarketIndex } from "../../models/market.js";
import { keyOffersFor, openRouterToConnect as openRouterToConnectIn } from "../../agent/service/key-offers.js";
import { isRouterId, lastMarketIndex, type LiveModelInfo } from "../../providers/live-catalog.js";
import { localApi } from "../../providers/local-api.js";
import { sameModel } from "../../providers/ollama.js";
import { hasKey, readyProviders } from "../../providers/readiness.js";
import type { ChoiceOption, Screen } from "../../tui/screen.js";
import { filterSearchItems, type SearchChoiceItem } from "../../tui/search-select.js";
import { spaces } from "../../tui/theme.js";
import { privacyOf } from "../../usage/view.js";
import type { AppState } from "../app-state.js";
import type { AppController } from "../controller.js";
import { cardText, count, label as safeLabel, unreachable } from "../views/format.js";
import { columnLayout, displayNames, modelColumns, modelColumnsHeader, priceText } from "../views/model-columns.js";
import {
  ADVANCED, advancedPrompt, CONNECT, LOCAL_INFO, localEmptyText, localModelsPrompt, localSectionOf, MORE, MORE_LOCAL, NO_MODEL, noModelText, simplePagePrompt,
  TEAM_SWITCH, UNUSABLE_PREFIX, usableFirst, type LocalSection,
} from "../views/model-page.js";
import { AGENT_ROUTES, isAgentRoute, modelPickerPrompt, routeName, type AgentRoute, type PickerModel } from "../views/model-picker.js";
import { connectApi, connectProviderKey, type ConnectApp, type ConnectDeps } from "./connect.js";

/** The part of the app /modelo uses, so tests can drive it with fakes. */
export type ModelSelectApp = ConnectApp & Pick<AppController, "chooseModel" | "discoverModels" | "localModels" | "setModelTeam"> & {
  /** A property, as AppController's: the model team switch and the recent models of page 1. */
  readonly state: Pick<AppState, "modelTeam" | "recentModels">;
  readonly screen: Pick<Screen, "choose" | "readLine" | "searchChoose">;
  readonly gateway: Pick<AppController["gateway"], "runtime" | "localInfo">;
  readonly session: Pick<AppController["session"], "model">;
};

/** What the paid-model consent cards need (shared with /roles). */
export interface PaidConsentApp {
  readonly screen: Pick<Screen, "choose">;
  readonly gateway: Pick<AppController["gateway"], "runtime">;
}

export interface ModelSelectDeps extends ConnectDeps {
  readonly now?: number;
  /** OpenRouter's public list; the last discovery's copy by default. */
  readonly market?: () => MarketIndex | undefined;
  /** Runs a slash command by its id (/apis, /roles…): Conectar and Avanzado's rows. The command switch passes it. */
  readonly runCommand?: (id: string) => Promise<void>;
}

export interface ChooseModelOptions {
  /** /local: only the models on this computer, every one of them. */
  readonly only?: "local";
}

const ACTIVATE = "activate";
const PRICING = "pricing";
const SEARCH_ROW_CHROME = 6;
const MAX_VISIBLE = 12;
const NO_LOCAL: LocalModelsState = { running: false, models: [] };

const COPY = {
  routeNeedsTeam: {
    en: "Automatic and the other routes only exist with the Model team (/settings → Advanced)",
    es: "Automático y las otras rutas solo existen con Equipo de modelos (/ajustes → Avanzado)",
  },
  noMatch: {
    en: "No model “{m}” among yours. Search in /model, or connect its provider with /connect.",
    es: "No hay ningún modelo «{m}» entre los tuyos. Búscalo en /modelo o conecta su proveedor con /conectar.",
  },
  notInstalled: {
    en: "{m} is not installed on this computer. See the ones you have with /local.",
    es: "{m} no está instalado en tu ordenador. Mira los que tienes con /local.",
  },
  unusable: { en: "{m}: {r}", es: "{m}: {r}" },
  howToLocal: {
    en: "Install a model with tools in Ollama, or connect a local server with /connect",
    es: "Instala un modelo con herramientas en Ollama o conecta un servidor local con /conectar",
  },
  localSwitched: { en: "✓ Model → {m} (on your computer, free)", es: "✓ Modelo → {m} (en tu ordenador, gratis)" },
  emptySearch: {
    en: "Nothing for “{q}”. Connect more providers with /connect or look at On your computer (/local).",
    es: "Nada con «{q}». Conecta más proveedores con /conectar o mira En tu ordenador (/local).",
  },
  needsKey: { en: "needs a key", es: "necesita clave" },
  localRight: { en: "local · free", es: "local · gratis" },
  typeCommand: { en: "Type {c}", es: "Escribe {c}" },
  nothingReady: {
    en: "No model is ready. Connect a provider with /connect.",
    es: "No hay ningún modelo listo. Conecta un proveedor con /conectar.",
  },
  current: { en: "(current)", es: "(actual)" },
} as const;

/** An entry the picker can show: a live model, or an OpenRouter model that needs the key first. */
interface Offer {
  readonly model: LiveModelInfo;
  readonly needsConnect: boolean;
}

/** What one /modelo opening knows: the live models, the offers, the local listing and who is ready. */
interface Picking {
  readonly live: readonly LiveModelInfo[];
  readonly offers: readonly Offer[];
  readonly listed: LocalModelsState;
  readonly ready: (providerId: string) => boolean;
}

function openRouterToConnect(app: Pick<ModelSelectApp, "gateway">): Provider | undefined {
  return openRouterToConnectIn(app.gateway.runtime());
}

/**
 * Paid OpenRouter models from the public list while OpenRouter has no key: /modelo offers them with
 * "connect OpenRouter and activate", and the service's setModel answers `needs-key` for them.
 */
export function keyOffers(app: Pick<ModelSelectApp, "gateway">, now: number, market: () => MarketIndex | undefined = lastMarketIndex): LiveModelInfo[] {
  return keyOffersFor(app.gateway.runtime(), now, market);
}

function connectOffers(app: ModelSelectApp, deps: ModelSelectDeps, now: number): Offer[] {
  return keyOffers(app, now, deps.market).map((model) => ({ model, needsConnect: true }));
}

/** The listing (Task 3), refreshed each time /modelo opens; a listing that fails reads as Ollama not running. */
async function listLocal(app: ModelSelectApp): Promise<LocalModelsState> {
  try {
    return await app.localModels();
  } catch {
    return NO_LOCAL;
  }
}

/**
 * "En tu ordenador": left out when no local provider is on (Ollama disabled and no custom local server). The
 * listing says which servers are on and whether the Ollama is another user's (localServersOf); a listing that
 * failed (NO_LOCAL) is read from the runtime by the same rule.
 */
function localSection(runtime: Runtime, listed: LocalModelsState): LocalSection {
  const known = listed.servers !== undefined ? listed : { ...listed, ...localServersOf(runtime) };
  if (known.servers === "none") return { kind: "hidden" };
  return localSectionOf(known, known.servers === "ollama");
}

/** Solo local has a model to run only when config.localModel is set and its listed row can be used (agent-routes.ts). */
function localRouteUsable(runtime: Runtime, listed: LocalModelsState): boolean {
  const configured = runtime.config.localModel;
  return configured !== undefined && listed.models.some((row) => row.toolsUnknown !== true && row.unusable === undefined && sameModel(row.id, configured));
}

/** A route the session may switch to now: any with the team on; with it off only the ones allowedWithoutTeam keeps. */
function routeAllowed(app: ModelSelectApp, route: string): boolean {
  return teamOn(app.state) || allowedWithoutTeam(route);
}

/**
 * The routes a list offers: with the team on every route that can run (Solo local only when its model is usable,
 * R25); with it off none, except the current one when it is a route the team off still runs.
 */
function routesFor(app: ModelSelectApp, listed: LocalModelsState, keepCurrent: boolean): AgentRoute[] {
  if (!teamOn(app.state)) return keepCurrent ? AGENT_ROUTES.filter((route) => route === app.session.model() && routeAllowed(app, route)) : [];
  const runtime = app.gateway.runtime();
  return AGENT_ROUTES.filter((route) => route !== AGENT_LOCAL_ROUTE || localRouteUsable(runtime, listed));
}

/** "fake-chat:3b: no sabe usar herramientas". */
function unusableLine(row: LocalModelRow, reason: LocalUnusable): SafeText {
  return uiFormat(COPY.unusable, { m: safeLabel(row.id, 80), r: localUnusableText(reason) });
}

function sayUnusable(app: ModelSelectApp, value: string, listed: LocalModelsState): void {
  const ref = value.startsWith(UNUSABLE_PREFIX) ? value.slice(UNUSABLE_PREFIX.length) : value;
  const row = listed.models.find((item) => item.ref === ref);
  if (row?.unusable) app.commit(unusableLine(row, row.unusable));
}

/** Runs a command for Conectar or Avanzado: through the command switch, else /conectar directly. */
async function runCommand(app: ModelSelectApp, id: string, deps: ModelSelectDeps): Promise<void> {
  if (deps.runCommand) {
    await deps.runCommand(id);
    return;
  }
  if (id === "/apis") {
    await connectApi(app, "", deps);
    return;
  }
  app.commit(uiFormat(COPY.typeCommand, { c: safeLabel(id, 20) }));
}

/** Page 1. An unusable local model or the "why no local model" row says why, then the page opens again. */
async function simplePage(app: ModelSelectApp, picking: Picking): Promise<string | undefined> {
  const runtime = app.gateway.runtime();
  const local = localSection(runtime, picking.listed);
  for (;;) {
    const picked = await app.screen.choose(simplePagePrompt({
      current: app.session.model(), team: teamOn(app.state), routes: routesFor(app, picking.listed, false), live: picking.live, ready: picking.ready,
      recent: app.state.recentModels ?? [], local, ctx: app.view(),
    }));
    if (picked === LOCAL_INFO && local.kind === "empty") app.commit(localEmptyText(local.why));
    else if (picked === NO_MODEL) app.commit(noModelText());
    else if (picked?.startsWith(UNUSABLE_PREFIX) === true) sayUnusable(app, picked, picking.listed);
    else return picked;
  }
}

/** Why no local model can be picked: Ollama's state, or each model's reason ("hidden": no local provider is on, nothing to report). */
function noLocalModelLines(local: LocalSection): SafeText[] {
  switch (local.kind) {
    case "hidden": return [];
    case "empty": return [localEmptyText(local.why)];
    case "rows": return local.rows.flatMap((row) => (row.unusable ? [unusableLine(row, row.unusable)] : []));
  }
}

/**
 * Every local model (/local, "Ver los n de tu ordenador…"); an unusable one says why and the list opens again.
 * With nothing to pick it opens no list: it says why (Ollama off, or each model's reason) and how to get one.
 */
async function localPage(app: ModelSelectApp, picking: Picking, deps: ModelSelectDeps): Promise<void> {
  const local = localSection(app.gateway.runtime(), picking.listed);
  if (local.kind !== "rows" || local.rows.every((row) => row.unusable !== undefined)) {
    app.commit(...noLocalModelLines(local), ui(COPY.howToLocal));
    return;
  }
  for (;;) {
    const picked = await app.screen.choose(localModelsPrompt(local.rows, app.view()));
    if (picked === undefined) return;
    if (!picked.startsWith(UNUSABLE_PREFIX)) {
      await activate(app, picked, picking, deps);
      return;
    }
    sayUnusable(app, picked, picking.listed);
  }
}

/** Avanzado: the model team switch, and with the team on the commands that tune it. */
async function advanced(app: ModelSelectApp, deps: ModelSelectDeps): Promise<void> {
  const team = teamOn(app.state);
  const picked = await app.screen.choose(advancedPrompt(team));
  if (picked === TEAM_SWITCH) await app.setModelTeam(!team);
  else if (picked !== undefined) await runCommand(app, picked, deps);
}

function searchItem(model: LiveModelInfo, name: string, needsKey: boolean, app: ModelSelectApp): SearchChoiceItem<string | undefined> {
  const ctx = app.view();
  const layout = columnLayout(ctx.width - SEARCH_ROW_CHROME);
  const label = safeLabel(name, 80);
  return {
    value: model.ref,
    label: needsKey ? joinSafe([label, ctx.theme.style.yellow(joinSafe([ui({ en: " · ", es: " · " }), ui(COPY.needsKey)]))]) : label,
    right: modelColumns(model, layout, model.ref === app.session.model(), ctx),
    searchText: modelSearchText(model, name),
  };
}

/** A local model in the search: an unusable one is dim, says why, and is never activated. */
function localSearchItem(row: LocalModelRow, app: ModelSelectApp): SearchChoiceItem<string | undefined> {
  const { style } = app.view().theme;
  const name = safeLabel(row.id, 80);
  const current = row.ref === app.session.model() ? [spaces(1), style.accent(ui(COPY.current))] : [];
  return {
    value: row.unusable ? `${UNUSABLE_PREFIX}${row.ref}` : row.ref,
    label: row.unusable ? style.dim(name) : joinSafe([name, ...current]),
    right: style.dim(row.unusable ? localUnusableText(row.unusable) : row.toolsUnknown ? localToolsUnknownText() : ui(COPY.localRight)),
    searchText: `${row.ref} ${row.id} ${row.provider} local ordenador computer gratis free`.toLowerCase(),
  };
}

/** Everything: the routes (team on, Solo local only when usable), every live model, OpenRouter's offers that need its key, and the local models. */
function searchItems(app: ModelSelectApp, picking: Picking): SearchChoiceItem<string | undefined>[] {
  const { style } = app.view().theme;
  const current = app.session.model();
  const routes = routesFor(app, picking.listed, false).map((route): SearchChoiceItem<string | undefined> => ({
    value: route,
    label: route === current ? joinSafe([style.accent(routeName(route)), spaces(1), style.accent(ui(COPY.current))]) : style.accent(routeName(route)),
    right: style.dim(ui({ en: "automatic route", es: "ruta automática" })),
    searchText: routeSearchText(route),
  }));
  const localRefs = new Set(picking.listed.models.map((row) => row.ref));
  const live = picking.live.filter((model) => !localRefs.has(model.ref));
  const liveRefs = new Set(live.map((model) => model.ref));
  const offers = picking.offers.filter((offer) => offer.needsConnect && !liveRefs.has(offer.model.ref)).map((offer) => offer.model);
  const names = displayNames([...live, ...offers]);
  const name = (model: LiveModelInfo): string => names.get(model.ref) ?? model.displayName;
  return [
    ...routes,
    ...live.map((model) => searchItem(model, name(model), model.keyState !== "local" && !picking.ready(model.providerId), app)),
    ...offers.map((model) => searchItem(model, name(model), true, app)),
    ...usableFirst(picking.listed.models).map((row) => localSearchItem(row, app)),
  ];
}

/** Every model, in aligned columns, with the search bar seeded from the command argument. */
async function searchPage(app: ModelSelectApp, items: readonly SearchChoiceItem<string | undefined>[], query: string): Promise<string | undefined> {
  if (!app.screen.searchChoose) return undefined;
  const ctx = app.view();
  return app.screen.searchChoose<string | undefined>({
    title: uiFormat({ en: "Models · {n} · type to filter", es: "Modelos · {n} · escribe para filtrar" }, { n: count(items.length) }),
    placeholder: ui({ en: "Search model, provider, price (deepseek, claude, qwen, free, cheap, local)...", es: "Buscar modelo, proveedor o precio (deepseek, claude, qwen, gratis, barato, local)..." }),
    items,
    cancelValue: undefined,
    maxVisible: MAX_VISIBLE,
    initialQuery: query,
    header: modelColumnsHeader(columnLayout(ctx.width - SEARCH_ROW_CHROME), ctx),
    emptyText: (typed) => uiFormat(COPY.emptySearch, { q: safeLabel(typed.trim(), 40) }),
  });
}

/** The TUI rendering of a consent card: its own sanitized title and body, and the pricing URL it opens. */
interface ConsentView {
  readonly title: SafeText;
  readonly body: readonly SafeText[];
  readonly url?: string;
}

/**
 * Activate / open the pricing page / cancel; true when the user agrees. The options and the default come
 * from the shared card (cards.ts paidModelCard/unknownPriceCard, web spec D7); the card's pricing link is a
 * TUI option that opens the page and asks again.
 */
async function askToActivate(app: PaidConsentApp, card: CardSpec, view: ConsentView, deps: ModelSelectDeps): Promise<boolean> {
  const value = (option: string): string | undefined => (option === card.cancelValue ? undefined : option);
  const answers = card.options.map((option): ChoiceOption<string | undefined> => ({ label: cardText(option.label), value: value(option.value) }));
  const pricing: ChoiceOption<string | undefined>[] = view.url ? [{ label: ui(PAID_COPY.pricingPage), value: PRICING }] : [];
  const options = [...answers.slice(0, -1), ...pricing, ...answers.slice(-1)];
  const initialIndex = Math.max(0, options.findIndex((option) => option.value === value(card.defaultValue)));
  for (;;) {
    const action = await app.screen.choose<string | undefined>({ title: view.title, body: view.body, bodyWrap: "words", options, initialIndex, cancelValue: undefined, tone: "normal", hint: ui(CONFIRM_COPY.pickerHint) });
    if (action !== PRICING || !view.url) return action === ACTIVATE;
    await (deps.openUrl ?? openInBrowser)(view.url);
  }
}

/** "¿Usar X con saldo de pago? $in / $out por 1 M" — true when the user agrees. */
async function consent(app: PaidConsentApp, offer: Offer, deps: ModelSelectDeps): Promise<boolean> {
  const { model } = offer;
  const facts = paidCardFacts(app.gateway.runtime(), model, offer.needsConnect);
  const url = facts.pricingUrl;
  const card = paidModelCard(facts);
  return askToActivate(app, card, {
    title: uiFormat(PAID_COPY.title, { m: safeLabel(model.displayName, 60) }),
    body: [
      uiFormat(PAID_COPY.price, { in: safeLabel(priceText(model.inputPer1M), 12), out: safeLabel(priceText(model.outputPer1M), 12), p: safeLabel(model.providerName, 40) }),
      ...(offer.needsConnect ? [ui(PAID_COPY.needsConnect)] : []),
    ],
    ...(url ? { url } : {}),
  }, deps);
}

/** Consent for a typed model whose price is unknown; true when the user agrees. */
async function consentUnknownPrice(app: PaidConsentApp, provider: Provider, ref: string, deps: ModelSelectDeps): Promise<boolean> {
  const facts = unknownPriceFacts(provider, ref);
  const { modelId } = facts;
  const url = facts.pricingUrl;
  const card = unknownPriceCard(facts);
  return askToActivate(app, card, {
    title: uiFormat(PAID_COPY.unknownTitle, { m: safeLabel(modelId, 60) }),
    body: [uiFormat(PAID_COPY.unknownBody, { p: safeLabel(provider.name, 40) })],
    ...(url ? { url } : {}),
  }, deps);
}

/**
 * The /modelo price consent for a switch made elsewhere (/roles coder). Free models, freevibe routes
 * and local models need none; a priced paid model shows the price card; a model the live list does not
 * show gets the unknown-price card when its provider may charge, and is refused when no provider
 * serves it. True when the session may switch.
 */
export async function confirmPaidSwitch(app: PaidConsentApp, ref: string, live: readonly LiveModelInfo[], deps: ModelSelectDeps = {}): Promise<boolean> {
  const need = consentFor(ref, live, app.gateway.runtime());
  switch (need.kind) {
    case "none":
      return true;
    case "paid":
      return consent(app, { model: need.model, needsConnect: false }, deps);
    case "unknown-price":
      return consentUnknownPrice(app, need.provider, ref, deps);
    case "needs-key":
    case "refused":
      return false;
    default:
      return unreachable(need);
  }
}

/** An explicit <ready-provider>/<model-id> that the live list does not show yet. */
async function activateTyped(app: ModelSelectApp, provider: Provider, ref: string, deps: ModelSelectDeps): Promise<void> {
  if (mayCharge(provider, ref) && !await consentUnknownPrice(app, provider, ref, deps)) return;
  await app.chooseModel(ref);
  app.commit(uiFormat({
    en: "✓ Model → {m} (not in the live list, so its price is unknown; check it with /usage)",
    es: "✓ Modelo → {m} (no está en la lista en vivo, así que no sé su precio; míralo en /uso)",
  }, { m: safeLabel(ref, 60) }));
}

function switchedLine(model: LiveModelInfo): SafeText {
  return model.isFree
    ? uiFormat({ en: "✓ Model → {m} ({p}, free)", es: "✓ Modelo → {m} ({p}, gratis)" }, { m: safeLabel(shownModelName(model), 40), p: safeLabel(model.providerName, 24) })
    : uiFormat({ en: "✓ Model → {m} ({p}, {i}/{o} per 1M)", es: "✓ Modelo → {m} ({p}, {i}/{o} por 1 M)" }, {
        m: safeLabel(model.displayName, 40), p: safeLabel(model.providerName, 24), i: safeLabel(priceText(model.inputPer1M), 12), o: safeLabel(priceText(model.outputPer1M), 12),
      });
}

/** A local model the user picked: free, on this computer (the service writes config.localModel for an Ollama one). */
async function activateLocal(app: ModelSelectApp, row: LocalModelRow): Promise<void> {
  await app.chooseModel(row.ref);
  app.commit(uiFormat(COPY.localSwitched, { m: safeLabel(row.id, 60) }));
  if (row.toolsUnknown) app.commit(app.view().theme.style.dim(localToolsUnknownText()));
}

/**
 * Switches to `ref`, after the price consent for paid models (and connecting OpenRouter if needed). A route the
 * team off does not run is refused here, whichever list or typed ref it came from.
 */
async function activate(app: ModelSelectApp, ref: string, picking: Picking, deps: ModelSelectDeps): Promise<void> {
  if (isAgentRoute(ref) && !routeAllowed(app, ref)) {
    app.commit(ui(COPY.routeNeedsTeam));
    return;
  }
  const local = picking.listed.models.find((row) => row.ref === ref && row.unusable === undefined);
  if (local) {
    await activateLocal(app, local);
    return;
  }
  const offer = picking.offers.find((item) => item.model.ref === ref);
  if (offer && !offer.model.isFree && !await consent(app, offer, deps)) return;
  if (offer?.needsConnect) {
    const provider = openRouterToConnect(app);
    // A key saved while OpenRouter could not be reached still activates: the user agreed to the price.
    if (!provider || await connectProviderKey(app, provider, deps) === "skipped") return;
  }
  await app.chooseModel(ref);
  if (offer) app.commit(switchedLine(offer.model));
}

/** A typed `<local provider>/<model>`: it switches when the model is installed and usable, and otherwise says why. */
async function chooseTypedLocal(app: ModelSelectApp, provider: Provider, typed: string, picking: Picking): Promise<void> {
  const id = typed.slice(provider.id.length + 1);
  const row = picking.listed.models.find((item) => item.provider === provider.id && (item.id === id || sameModel(item.id, id)));
  if (row?.unusable) {
    sayUnusable(app, row.ref, picking.listed);
    return;
  }
  if (row) {
    await activateLocal(app, row);
    return;
  }
  const ollama = localApi(provider, app.gateway.runtime()) === "ollama";
  app.commit(ollama && !picking.listed.running ? localEmptyText(picking.listed.otherUser === true ? "other-user" : "off") : uiFormat(COPY.notInstalled, { m: safeLabel(typed, 80) }));
}

/**
 * `/modelo <ref>`: a route (with the team off only the ones allowedWithoutTeam keeps), a local model, a listed
 * or offered model, or a model of a ready provider the live list does not show. True when the ref was
 * handled (switched or explained); false sends a plain word to the search. A ref nothing matches says so.
 */
async function chooseTyped(app: ModelSelectApp, typed: string, picking: Picking, deps: ModelSelectDeps): Promise<boolean> {
  if (isAgentRoute(typed)) {
    await activate(app, typed, picking, deps);
    return true;
  }
  const runtime = app.gateway.runtime();
  const slash = typed.indexOf("/");
  const provider = slash > 0 ? runtime.catalog.providers.find((item) => item.id === typed.slice(0, slash)) : undefined;
  if (provider?.kind === "local") {
    await chooseTypedLocal(app, provider, typed, picking);
    return true;
  }
  if (picking.offers.some((offer) => offer.model.ref === typed)) {
    await activate(app, typed, picking, deps);
    return true;
  }
  const ready = provider ? readyProviders(runtime).find((item) => item.id === provider.id) : undefined;
  if (ready) {
    await activateTyped(app, ready, typed, deps);
    return true;
  }
  if (provider || (slash > 0 && filterSearchItems(searchItems(app, picking), typed).length === 0)) {
    app.commit(uiFormat(COPY.noMatch, { m: safeLabel(typed, 80) }));
    return true;
  }
  return false;
}

/**
 * Plain terminals without the search list: ready providers' models and the usable local models. This list is
 * page 1 there, so with the team off a provider-side router is no row (Review Focus 2) unless the session
 * holds it; typed (`/modelo kilo/kilo-auto/free`) it stays reachable.
 */
async function linePicker(app: ModelSelectApp, picking: Picking, deps: ModelSelectDeps): Promise<void> {
  const runtime = app.gateway.runtime();
  const current = app.session.model();
  const shown = (ref: string, id: string): boolean => teamOn(app.state) || !isRouterId(id) || ref === current;
  const cloud = readyProviders(runtime).filter((provider) => provider.kind !== "local").flatMap((provider) => {
    const privacy = privacyOf(provider, runtime.config.localModel);
    return provider.models.filter((model) => shown(`${provider.id}/${model.id}`, model.id)).map((model): PickerModel => ({ provider: provider.id, model: model.id, privacy, tools: model.tags.includes("tools"), keyState: hasKey(provider, runtime) ? "key" : "keyless" }));
  });
  const local = picking.listed.models.filter((row) => row.unusable === undefined).map((row): PickerModel => {
    const provider = runtime.catalog.providers.find((item) => item.id === row.provider);
    return { provider: row.provider, model: row.id, privacy: provider ? privacyOf(provider, row.id) : "local", tools: row.toolsUnknown !== true, keyState: "local" };
  });
  const prompt = modelPickerPrompt({ current, models: [...cloud, ...local], routes: routesFor(app, picking.listed, true) }, app.view());
  if (prompt.options.length === 0) {
    app.commit(ui(COPY.nothingReady));
    return;
  }
  const picked = await app.screen.choose(prompt);
  if (picked) await activate(app, picked, picking, deps);
}

/**
 * /modelo [query|ref]: page 1 in plain words (current, recent, free, local, then more, connect, advanced),
 * the searchable full list, consent before paid models. `only: "local"` lists every local model (/local).
 */
export async function chooseModel(app: ModelSelectApp, arg: string, deps: ModelSelectDeps = {}, options: ChooseModelOptions = {}): Promise<void> {
  const now = deps.now ?? Date.now();
  const [live, listed] = await Promise.all([app.discoverModels(), listLocal(app)]);
  const runtime = app.gateway.runtime();
  // A local provider never needs a key (Ollama is "ready" only once config.localModel is set: R12).
  const readyIds = new Set([...readyProviders(runtime), ...runtime.catalog.providers.filter((provider) => provider.kind === "local")].map((provider) => provider.id));
  const picking: Picking = {
    live, listed, ready: (providerId) => readyIds.has(providerId),
    offers: [...live.map((model) => ({ model, needsConnect: false })), ...connectOffers(app, deps, now)],
  };
  if (options.only === "local") {
    await localPage(app, picking, deps);
    return;
  }
  const typed = arg.trim();
  if (typed && await chooseTyped(app, typed, picking, deps)) return;
  if (!app.screen.searchChoose) {
    await linePicker(app, picking, deps);
    return;
  }
  const first = typed ? MORE : await simplePage(app, picking);
  if (first === undefined) return;
  if (first === MORE_LOCAL) await localPage(app, picking, deps);
  else if (first === CONNECT) await runCommand(app, "/apis", deps);
  else if (first === ADVANCED) await advanced(app, deps);
  else if (first !== MORE) await activate(app, first, picking, deps);
  else {
    const picked = await searchPage(app, searchItems(app, picking), typed);
    if (picked?.startsWith(UNUSABLE_PREFIX) === true) sayUnusable(app, picked, listed);
    else if (picked !== undefined) await activate(app, picked, picking, deps);
  }
}
