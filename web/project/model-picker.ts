/**
 * The model picker (web spec §8.2, P24): Recomendados (the model in use, "Automático (recomendado)", two
 * free, two cheap and two premium), then "Ver todos (n) · buscar" with the search box and chips (the text
 * goes to `POST /models/search` in the body, F13, so the browser finds what the terminal finds), the
 * routes first. A choice is `PUT /projects/:pid/model {ref, pin}`: a free model applies at once; a paid or
 * unknown-price one answers with a consent that the project's card area shows (nothing switches before
 * "Activar"); a market model without its key says to connect it. "Fijar para este proyecto" is checked by
 * default; Automático unchecks it (pin:false clears the pin). Every text lands in a text node (SC-9).
 * It is a modal dialog (aria-modal): while open the rest of the page is inert, Tab stays inside, and Esc
 * closes it wherever focus is (the shell's Esc asks closeModelPicker first) and gives focus back to Modelo.
 */
import { planeGet, planePost, planePut } from "../api.js";
import { byId, closestFrom, el } from "../dom.js";
import { localized, t } from "../i18n.js";
import { holdModal, keepTabInside } from "../modal.js";
import type { MessageKey } from "../i18n-strings.js";
import type { ModelListWire, ModelRowWire, PrivacyClassWire, RouteRowWire } from "../../src/web/protocol-models.js";
import { ROUTE_KEYS } from "./labels.js";
import { actionOf, modelListOf } from "./model-data.js";
import { priceLabel } from "./model-format.js";

const AUTO = "freevibe/agent";
/** P26: "Privado" is /privado (`POST /private`): it pins the private route and offers IA local when none is ready. */
const PRIVATE = "freevibe/agent-private";
const SEARCH_DELAY_MS = 150;

const CHIPS: readonly { readonly key: MessageKey; readonly word: string }[] = [
  { key: "chipFree", word: "gratis" }, { key: "chipCheap", word: "barato" }, { key: "chipPremium", word: "premium" },
  { key: "chipNew", word: "nuevo" }, { key: "chipBest", word: "mejor" }, { key: "chipReasoning", word: "razonamiento" },
  { key: "chipChinese", word: "chino" }, { key: "chipLocal", word: "local" }, { key: "chipPrivate", word: "privado" },
];

const ROUTE_DETAIL: Readonly<Record<string, MessageKey>> = {
  "freevibe/agent": "pickAutoDetail",
  "freevibe/agent-fast": "routeAgentFastDetail",
  "freevibe/agent-reasoning": "routeAgentReasoningDetail",
  "freevibe/agent-private": "routeAgentPrivateDetail",
  "freevibe/agent-local": "routeAgentLocalDetail",
};

const PRIVACY: Readonly<Record<PrivacyClassWire, MessageKey>> = {
  local: "privLocal", no: "privNo", "opt-out": "privOptOut", yes: "privTrain", "leaves-machine": "privTrain", unknown: "privUnknown",
};

export interface PickerDeps {
  readonly pid: () => string | undefined;
  readonly notify: (text: string | undefined, tone?: "warn" | "error") => void;
  /** A banner that stays only until the consent card `promptId` closes (answered, cancelled or expired). */
  readonly notifyUntilClosed: (text: string, promptId: string) => void;
}

const scrim = (): HTMLElement => byId("model-picker", HTMLElement);
const body = (): HTMLElement => byId("mp-body", HTMLElement);
const search = (): HTMLInputElement => byId("mp-search", HTMLInputElement);
const note = (text: string): void => { byId("mp-note", HTMLElement).textContent = text; };
const control = (): HTMLButtonElement => byId("ctl-model", HTMLButtonElement);

/** Undoes the inert page while the picker is open. */
let releaseModal: (() => void) | undefined;

/** Closes the picker (true when it was open); `restoreFocus` gives focus back to Modelo. */
export function closeModelPicker(restoreFocus: boolean): boolean {
  if (scrim().hidden) return false;
  scrim().hidden = true;
  releaseModal?.();
  releaseModal = undefined;
  if (restoreFocus) control().focus();
  return true;
}

function showPicker(): void {
  scrim().hidden = false;
  releaseModal ??= holdModal(scrim());
}

function priceText(row: ModelRowWire): string {
  return priceLabel(row.free, row.inPer1M, row.outPer1M, row.priceGuessed === true);
}

function contextText(n: number): string {
  return t("pickContext", { n: n >= 1_000_000 ? `${Math.round(n / 100_000) / 10} M` : `${Math.round(n / 1_000)} k` });
}

function tags(row: ModelRowWire): readonly HTMLElement[] {
  const tag = (text: string, tone?: string): HTMLElement => el("span", { className: "mp-tag", text, ...(tone ? { dataset: { tone } } : {}) });
  return [
    ...(row.isNew ? [tag(t("pickNewTag"), "accent")] : []),
    ...(row.keyState === "keyless" ? [tag(t("pickNoKeyTag"))] : []),
    ...(row.expiresSoon ? [tag(t("pickExpiring"), "warn")] : []),
    ...(row.superseded ? [tag(t("pickOld"))] : []),
  ];
}

function modelOption(row: ModelRowWire, current: string | undefined, label?: MessageKey): HTMLElement {
  const facts = [row.provider, priceText(row), ...(row.score !== undefined ? [`★ ${row.score}`] : []), ...(row.context !== undefined ? [contextText(row.context)] : [])];
  return el("button", { type: "button", className: "mp-opt", role: "option", "aria-selected": String(row.ref === current), dataset: { ref: row.ref, free: String(row.free) } }, [
    el("span", { className: "mp-name" }, [
      ...(row.privacy !== undefined ? [el("span", { className: "mp-dot", dataset: { privacy: row.privacy }, title: t(PRIVACY[row.privacy]), "aria-label": t(PRIVACY[row.privacy]) })] : []),
      el("span", { className: "mp-label", text: row.name }),
      ...(label !== undefined ? [el("span", { className: "mp-tag", dataset: { tone: "accent" }, text: t(label) })] : []),
      ...tags(row),
    ]),
    el("span", { className: "mp-facts", text: facts.join(" · ") }),
  ]);
}

function routeOption(route: RouteRowWire, current: string | undefined): HTMLElement {
  const key = route.ref === AUTO ? "pickAutoRecommended" : ROUTE_KEYS[route.ref] ?? "modelAuto";
  const detail = route.enabled ? t(ROUTE_DETAIL[route.ref] ?? "pickAutoDetail") : t("pickLocalOff");
  return el("button", {
    type: "button", className: "mp-opt", role: "option", "aria-selected": String(route.ref === current), dataset: { ref: route.ref, route: "1" },
    ...(route.enabled ? {} : { "aria-disabled": "true" }),
  }, [el("span", { className: "mp-name" }, [el("span", { className: "mp-label", text: t(key) })]), el("span", { className: "mp-facts", text: detail })]);
}

function group(title: string, children: readonly HTMLElement[]): HTMLElement | undefined {
  if (children.length === 0) return undefined;
  return el("div", { className: "mp-group", role: "group", "aria-label": title }, [el("p", { className: "mp-group-title", "aria-hidden": "true", text: title }), ...children]);
}

function recommendedView(list: ModelListWire): readonly HTMLElement[] {
  const current = list.current;
  const inUse = list.models.find((row) => row.ref === current);
  const auto = list.routes.find((route) => route.ref === AUTO);
  const byGroup = (wanted: ModelRowWire["group"]): HTMLElement[] => list.recommended.filter((item) => item.group === wanted).map((item) => modelOption(item.model, current));
  const routeInUse = current !== undefined && current !== AUTO ? list.routes.find((route) => route.ref === current) : undefined;
  return [
    group(t("pickCurrent"), inUse ? [modelOption(inUse, current, "pickCurrent")] : routeInUse ? [routeOption(routeInUse, current)] : []),
    group(t("pickRecommended"), auto ? [routeOption(auto, current)] : []),
    group(t("pickFree"), byGroup("free")),
    group(t("pickCheap"), byGroup("cheap")),
    group(t("pickPremium"), byGroup("premium")),
    el("button", { type: "button", className: "btn btn-ghost mp-all", id: "mp-see-all", text: t("pickSeeAll", { n: list.total }) }),
  ].filter((node): node is HTMLElement => node !== undefined);
}

function allView(list: ModelListWire): readonly HTMLElement[] {
  const current = list.current;
  const nodes = [
    group(t("pickRoutes"), list.routes.map((route) => routeOption(route, current))),
    group(t("pickAll"), list.models.map((row) => modelOption(row, current))),
    group(t("pickOffers"), list.connectOffers.map((row) => modelOption(row, current))),
  ].filter((node): node is HTMLElement => node !== undefined);
  return nodes.length > 0 ? nodes : [el("p", { className: "mp-empty", text: t("pickNone") })];
}

export interface ModelPicker {
  open(): void;
  close(restoreFocus: boolean): boolean;
}

export function initModelPicker(deps: PickerDeps): ModelPicker {
  let mode: "recommended" | "all" = "recommended";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;

  function show(nodes: readonly HTMLElement[]): void {
    body().replaceChildren(...nodes);
    byId("mp-search-wrap", HTMLElement).hidden = mode !== "all";
    byId("mp-back", HTMLButtonElement).hidden = mode !== "all";
  }

  async function load(refresh = false): Promise<void> {
    const pid = deps.pid();
    if (pid === undefined) return;
    const ticket = (asked += 1);
    note("");
    const query = search().value.trim();
    const result = mode === "all" && query !== ""
      ? await planePost("/app/api/models/search", { q: query.slice(0, 200), pid }, modelListOf)
      : await planeGet(`/app/api/models?pid=${pid}${refresh ? "&refresh=1" : ""}`, modelListOf);
    if (ticket !== asked) return;
    if (!result.ok) return note(t("pickLoadFailed"));
    show(mode === "all" ? allView(result.data) : recommendedView(result.data));
  }

  const close = closeModelPicker;

  async function choose(option: HTMLElement): Promise<void> {
    const pid = deps.pid();
    const ref = option.dataset.ref;
    if (pid === undefined || ref === undefined || option.getAttribute("aria-disabled") === "true") return;
    const pin = ref === AUTO ? false : byId("mp-pin", HTMLInputElement).checked;
    const result = ref === PRIVATE
      ? await planePost(`/app/api/projects/${pid}/private`, {}, actionOf)
      : await planePut(`/app/api/projects/${pid}/model`, { ref, pin }, actionOf);
    // The server's reason when it gave one (409 busy while a turn runs), else the generic line.
    if (!result.ok) return note(result.message !== undefined ? localized(result.message) : t("pickFailed"));
    if (result.data.status === "needs-key") return note(t("pickNeedsKey", { p: result.data.provider }));
    // The consent card can reach the page on the stream before this answer and take focus (S6 cards.ts): giving
    // focus back to Modelo would steal it, and a stray Enter would reopen the picker instead of answering (§13 join).
    const card = result.data.status === "awaiting-consent" ? document.querySelector<HTMLElement>("#proj-cards .pcard") : null;
    close(card === null);
    card?.focus();
    // Privado's own question is the IA local offer (the route is already on): no "activate" banner for it.
    if (result.data.status === "awaiting-consent" && ref !== PRIVATE) deps.notifyUntilClosed(t("pickConsent"), result.data.promptId);
    else deps.notify(undefined);
  }

  function keys(event: KeyboardEvent): void {
    keepTabInside(byId("model-picker", HTMLElement), event);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const options = [...body().querySelectorAll<HTMLElement>(".mp-opt")];
    if (options.length === 0) return;
    const index = options.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    options[(next + options.length) % options.length]?.focus();
    event.preventDefault();
  }

  function seeAll(): void {
    mode = "all";
    void load().then(() => search().focus());
  }

  function renderChips(): void {
    byId("mp-chips", HTMLElement).replaceChildren(...CHIPS.map((chip) => el("button", { type: "button", className: "chip", dataset: { word: chip.word }, text: t(chip.key) })));
  }

  scrim().addEventListener("keydown", keys);
  scrim().addEventListener("click", (event) => {
    if (event.target === scrim()) close(true);
  });
  body().addEventListener("click", (event) => {
    if (closestFrom(event.target, "#mp-see-all") !== null) return seeAll();
    const option = closestFrom(event.target, ".mp-opt");
    if (option !== null) void choose(option);
  });
  byId("mp-chips", HTMLElement).addEventListener("click", (event) => {
    const chip = closestFrom(event.target, "[data-word]");
    if (chip === null) return;
    const words = new Set(search().value.trim().split(/\s+/u).filter(Boolean));
    if (words.has(chip.dataset.word ?? "")) words.delete(chip.dataset.word ?? "");
    else words.add(chip.dataset.word ?? "");
    search().value = [...words].join(" ");
    void load();
  });
  search().addEventListener("input", () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => void load(), SEARCH_DELAY_MS);
  });
  byId("mp-close", HTMLButtonElement).addEventListener("click", () => close(true));
  byId("mp-refresh", HTMLButtonElement).addEventListener("click", () => void load(true));
  byId("mp-back", HTMLButtonElement).addEventListener("click", () => {
    mode = "recommended";
    search().value = "";
    void load();
  });
  control().addEventListener("click", () => {
    mode = "recommended";
    search().value = "";
    byId("mp-pin", HTMLInputElement).checked = true;
    renderChips();
    showPicker();
    body().replaceChildren();
    void load().then(() => (body().querySelector<HTMLElement>(".mp-opt[aria-selected='true']") ?? body().querySelector<HTMLElement>(".mp-opt"))?.focus());
  });

  return { open: () => control().click(), close };
}
