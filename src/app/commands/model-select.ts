import type { CardSpec } from "../../agent/service/card-spec.js";
import { paidModelCard, unknownPriceCard } from "../../agent/service/cards.js";
import { CONFIRM_COPY, PAID_COPY } from "../../agent/service/copy.js";
import { consentFor, mayCharge } from "../../agent/service/consent.js";
import { paidCardFacts, unknownPriceFacts } from "../../agent/service/model-facts.js";
import { modelSearchText, routeSearchText } from "../../agent/service/model-search.js";
import type { Provider } from "../../catalog/schema.js";
import { EMPTY_SAFE, joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { openUrl as openInBrowser } from "../../lib/term.js";
import type { MarketIndex } from "../../models/market.js";
import { keyOffersFor, openRouterToConnect as openRouterToConnectIn } from "../../agent/service/key-offers.js";
import { lastMarketIndex, type LiveModelInfo } from "../../providers/live-catalog.js";
import { hasKey, readyProviders } from "../../providers/readiness.js";
import type { ChoiceOption, Screen } from "../../tui/screen.js";
import type { SearchChoiceItem } from "../../tui/search-select.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells } from "../../tui/wrap.js";
import { privacyOf } from "../../usage/view.js";
import type { AppController } from "../controller.js";
import { recommendModels, type RecommendationGroup } from "../model-recommendations.js";
import { cardText, count, label as safeLabel, unreachable, type ViewContext } from "../views/format.js";
import { columnLayout, displayNames, modelColumns, modelColumnsHeader, priceText, type ColumnLayout } from "../views/model-columns.js";
import { AGENT_ROUTES, isAgentRoute, modelPickerPrompt, routeName, type PickerModel } from "../views/model-picker.js";
import { connectProviderKey, type ConnectApp, type ConnectDeps } from "./connect.js";

/** The part of the app /modelo uses, so tests can drive it with fakes. */
export type ModelSelectApp = ConnectApp & Pick<AppController, "chooseModel" | "discoverModels"> & {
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
}

const SHOW_ALL = "__all__";
const ACTIVATE = "activate";
const PRICING = "pricing";
const GROUP_W = 9;
/** "› 1. " in front of every option of a choice list. */
const OPTION_PREFIX_W = 5;
/** Option prefix, box borders and the gap before the columns on the recommended page. */
const CHOICE_CHROME = 12;
/** Below this width the group label moves under the name, so the row still fits. */
const GROUP_COLUMN_MIN_WIDTH = 60;
const SEARCH_ROW_CHROME = 6;
const MAX_VISIBLE = 12;
const MIN_NAME_W = 10;

/** An entry the picker can show: a live model, or an OpenRouter model that needs the key first. */
interface Offer {
  readonly model: LiveModelInfo;
  readonly needsConnect: boolean;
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

function groupLabel(group: RecommendationGroup, app: ModelSelectApp): SafeText {
  const { style } = app.view().theme;
  switch (group) {
    case "free": return style.green(ui({ en: "Free", es: "Gratis" }));
    case "cheap": return style.cyan(ui({ en: "Cheap", es: "Barato" }));
    case "premium": return style.yellow(ui({ en: "Premium", es: "Premium" }));
  }
}

function padTo(text: SafeText, width: number, app: ModelSelectApp): SafeText {
  const cut = truncateCells(text, width, app.view().theme);
  return joinSafe([cut, spaces(Math.max(0, width - textWidth(cut)))]);
}

function groupWidth(ctx: ViewContext): number {
  return ctx.width >= GROUP_COLUMN_MIN_WIDTH ? GROUP_W : 0;
}

/** One line of the recommended page: group | name | columns. The header uses the same widths. */
function recommendedLine(group: SafeText, name: SafeText, right: SafeText, app: ModelSelectApp): SafeText {
  const ctx = app.view();
  const groupW = groupWidth(ctx);
  const nameWidth = Math.max(MIN_NAME_W, ctx.width - CHOICE_CHROME - groupW - textWidth(right));
  return joinSafe([...(groupW > 0 ? [padTo(group, groupW, app)] : []), padTo(name, nameWidth, app), spaces(1), right]);
}

function recommendedOption(offer: Offer, group: RecommendationGroup, name: string, layout: ColumnLayout, current: string, app: ModelSelectApp): ChoiceOption<string> {
  const ctx = app.view();
  const right = modelColumns(offer.model, layout, offer.model.ref === current, ctx);
  const row = recommendedLine(groupLabel(group, app), safeLabel(name, 80), right, app);
  const connect = offer.needsConnect ? ctx.theme.style.dim(ui({ en: "needs an OpenRouter key: connect and activate", es: "necesita clave de OpenRouter: conectar y activar" })) : undefined;
  const parts = [...(groupWidth(ctx) === 0 ? [groupLabel(group, app)] : []), ...(connect ? [connect] : [])];
  return { label: row, value: offer.model.ref, ...(parts.length > 0 ? { detail: joinSafe(parts, ctx.theme.style.dim(ui({ en: " · ", es: " · " }))) } : {}) };
}

/** First page: Automático, two free, two cheap and two premium, then "see all". */
async function recommendedPage(app: ModelSelectApp, offers: readonly Offer[], liveCount: number, now: number): Promise<string | undefined> {
  const ctx = app.view();
  const current = app.session.model();
  const layout = columnLayout(ctx.width - groupWidth(ctx) - OPTION_PREFIX_W);
  const picks = recommendModels(offers.map((offer) => offer.model), now);
  const names = displayNames(picks.map((pick) => pick.model));
  const byRef = new Map(offers.map((offer) => [offer.model.ref, offer]));
  const auto: ChoiceOption<string> = {
    label: joinSafe([ctx.theme.style.accent(routeName("freevibe/agent")), ...(current === "freevibe/agent" ? [spaces(1), ctx.theme.style.accent(ui({ en: "(current)", es: "(actual)" }))] : [])]),
    value: "freevibe/agent",
    detail: ui({ en: "picks the best ready model per task and switches when one fails", es: "elige el mejor modelo listo para cada tarea y cambia si uno falla" }),
  };
  const rows = picks.flatMap((pick) => {
    const offer = byRef.get(pick.model.ref);
    return offer ? [recommendedOption(offer, pick.group, names.get(pick.model.ref) ?? pick.model.displayName, layout, current, app)] : [];
  });
  const all: ChoiceOption<string> = { label: uiFormat({ en: "See all models ({n}) · search", es: "Ver todos los modelos ({n}) · buscar" }, { n: count(liveCount) }), value: SHOW_ALL };
  const cancel: ChoiceOption<string | undefined> = { label: ui({ en: "Cancel", es: "Cancelar" }), value: undefined };
  const header = modelColumnsHeader(layout, ctx);
  return app.screen.choose<string | undefined>({
    title: ui({ en: "Models · Recommended", es: "Modelos · Recomendados" }),
    body: [ui({ en: "The best models with tools by score (★, dim when estimated), recent first. Prices per 1M tokens.", es: "Los mejores modelos con herramientas por puntuación (★, atenuada si es estimada), primero los recientes. Precios por 1 M de tokens." }),
      joinSafe([spaces(OPTION_PREFIX_W), recommendedLine(EMPTY_SAFE, header.label, header.right, app)])],
    bodyWrap: "words",
    options: [auto, ...rows, all, cancel],
    initialIndex: 0,
    cancelValue: undefined,
    tone: "normal",
    hint: ui({ en: "↑↓ Enter · Esc cancel", es: "↑↓ Enter · Esc cancelar" }),
  });
}

function searchItem(model: LiveModelInfo, name: string, layout: ColumnLayout, current: string, app: ModelSelectApp): SearchChoiceItem<string | undefined> {
  return {
    value: model.ref,
    label: safeLabel(name, 80),
    right: modelColumns(model, layout, model.ref === current, app.view()),
    searchText: modelSearchText(model, name),
  };
}

/** Every model, in aligned columns, with the search bar seeded from the command argument. */
async function searchPage(app: ModelSelectApp, live: readonly LiveModelInfo[], query: string): Promise<string | undefined> {
  if (!app.screen.searchChoose) return undefined;
  const ctx = app.view();
  const { style } = ctx.theme;
  const current = app.session.model();
  const layout = columnLayout(ctx.width - SEARCH_ROW_CHROME);
  const names = displayNames(live);
  const routes: SearchChoiceItem<string | undefined>[] = AGENT_ROUTES.map((route) => ({
    value: route,
    label: route === current ? joinSafe([style.accent(routeName(route)), spaces(1), style.accent(ui({ en: "(current)", es: "(actual)" }))]) : style.accent(routeName(route)),
    right: style.dim(ui({ en: "automatic route", es: "ruta automática" })),
    searchText: routeSearchText(route),
  }));
  const items = [...routes, ...live.map((model) => searchItem(model, names.get(model.ref) ?? model.displayName, layout, current, app))];
  return app.screen.searchChoose<string | undefined>({
    title: uiFormat({ en: "Models · {n} · type to filter", es: "Modelos · {n} · escribe para filtrar" }, { n: count(live.length) }),
    placeholder: ui({ en: "Search model, provider, price (deepseek, claude, qwen, free, cheap)...", es: "Buscar modelo, proveedor o precio (deepseek, claude, qwen, gratis, barato)..." }),
    items,
    cancelValue: undefined,
    maxVisible: MAX_VISIBLE,
    initialQuery: query,
    header: modelColumnsHeader(layout, ctx),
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
    ? uiFormat({ en: "✓ Model → {m} ({p}, free)", es: "✓ Modelo → {m} ({p}, gratis)" }, { m: safeLabel(model.displayName, 40), p: safeLabel(model.providerId, 16) })
    : uiFormat({ en: "✓ Model → {m} ({p}, {i}/{o} per 1M)", es: "✓ Modelo → {m} ({p}, {i}/{o} por 1 M)" }, {
        m: safeLabel(model.displayName, 40), p: safeLabel(model.providerId, 16), i: safeLabel(priceText(model.inputPer1M), 12), o: safeLabel(priceText(model.outputPer1M), 12),
      });
}

/** Switches to `ref`, after the price consent for paid models (and connecting OpenRouter if needed). */
async function activate(app: ModelSelectApp, ref: string, offers: readonly Offer[], deps: ModelSelectDeps): Promise<void> {
  const offer = offers.find((item) => item.model.ref === ref);
  if (offer && !offer.model.isFree && !await consent(app, offer, deps)) return;
  if (offer?.needsConnect) {
    const provider = openRouterToConnect(app);
    // A key saved while OpenRouter could not be reached still activates: the user agreed to the price.
    if (!provider || await connectProviderKey(app, provider, deps) === "skipped") return;
  }
  await app.chooseModel(ref);
  if (offer) app.commit(switchedLine(offer.model));
}

/** Plain terminals without the search list: the catalog picker of ready providers. */
async function linePicker(app: ModelSelectApp, offers: readonly Offer[], deps: ModelSelectDeps): Promise<void> {
  const runtime = app.gateway.runtime();
  const models: PickerModel[] = readyProviders(runtime).flatMap<PickerModel>((provider) => {
    const privacy = privacyOf(provider, runtime.config.localModel);
    if (provider.kind === "local") {
      const model = runtime.config.localModel;
      return model ? [{ provider: provider.id, model, privacy, tools: app.gateway.localInfo()?.capabilities.includes("tools") === true, keyState: "local" as const }] : [];
    }
    return provider.models.map((model) => ({ provider: provider.id, model: model.id, privacy, tools: model.tags.includes("tools"), keyState: hasKey(provider, runtime) ? "key" as const : "keyless" as const }));
  });
  const picked = await app.screen.choose(modelPickerPrompt({ current: app.session.model(), models }, app.view()));
  if (picked) await activate(app, picked, offers, deps);
}

/** /modelo [query|ref]: recommended first page, searchable full list, consent before paid models. */
export async function chooseModel(app: ModelSelectApp, arg: string, deps: ModelSelectDeps = {}): Promise<void> {
  const now = deps.now ?? Date.now();
  const live = await app.discoverModels();
  const offers: Offer[] = [...live.map((model) => ({ model, needsConnect: false })), ...connectOffers(app, deps, now)];
  const typed = arg.trim();
  if (typed) {
    if (isAgentRoute(typed) || offers.some((offer) => offer.model.ref === typed)) {
      await activate(app, typed, offers, deps);
      return;
    }
    const slash = typed.indexOf("/");
    const provider = slash > 0 ? readyProviders(app.gateway.runtime()).find((item) => item.id === typed.slice(0, slash)) : undefined;
    if (provider) {
      await activateTyped(app, provider, typed, deps);
      return;
    }
  }
  if (!app.screen.searchChoose) {
    await linePicker(app, offers, deps);
    return;
  }
  const first = typed ? SHOW_ALL : await recommendedPage(app, offers, live.length, now);
  const picked = first === SHOW_ALL ? await searchPage(app, live, typed) : first;
  if (picked) await activate(app, picked, offers, deps);
}
