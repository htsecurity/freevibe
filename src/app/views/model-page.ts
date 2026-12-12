import { allowedWithoutTeam } from "../../agent/orchestrator/model-team.js";
import { localToolsUnknownText, localUnusableText, type LocalModelRow, type LocalModelsState, type LocalUnusable } from "../../agent/service/local-models.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { stripTerminal } from "../../lib/sanitize.js";
import { shownModelName } from "../../agent/service/model-search.js";
import { isRouterId, type LiveModelInfo } from "../../providers/live-catalog.js";
import type { ChoiceOption, ChoicePrompt } from "../../tui/screen.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells } from "../../tui/wrap.js";
import { RECENT_MODELS_MAX } from "../app-state.js";
import { HELP_COMMANDS } from "./help.js";
import { groupOf } from "../model-recommendations.js";
import { count, label as safeLabel, localized, type ViewContext } from "./format.js";
import { isAgentRoute, routeName, type AgentRoute } from "./model-picker.js";

/**
 * /modelo page 1 (spec 2026-12-11 Goal 3): one plain line per model, no columns. In order: the current
 * model ("actual"), the routes when the model team is on, up to RECENT_ROWS recent models, "Gratis y
 * listos" (ready free models with tools, never a provider-side router), "En tu ordenador" (every local
 * model, usable first; the unusable ones dimmed, saying why when picked), then "Más modelos…",
 * "Conectar otro proveedor…" and "Avanzado…". A ref appears once, in its first place. A model whose
 * provider is not ready (it needs a key) is never on the page, except the current one, which says so.
 */

export const FREE_ROWS = 4;
/** Page 1 shows this many local models (usable first); with more, «Ver los N de tu ordenador…» lists them all. */
export const LOCAL_ROWS = 2;
export const RECENT_ROWS = RECENT_MODELS_MAX;

export const MORE = "__more__";
export const MORE_LOCAL = "__more_local__";
export const CONNECT = "__connect__";
export const ADVANCED = "__advanced__";
export const UNUSABLE_PREFIX = "__unusable__:";
/** The inert row that says why "En tu ordenador" has no model (Ollama off, another user's, nothing installed). */
export const LOCAL_INFO = "__local_info__";
/** The inert first row when the session holds a route the team off cannot run (no free model anywhere). */
export const NO_MODEL = "__no_model__";
/** Avanzado's first row: the model team switch. */
export const TEAM_SWITCH = "team";

/** The commands Avanzado runs with the team on (typed, they keep working either way). */
export const ADVANCED_COMMANDS = ["/roles", "/plan-uso", "/esfuerzo", "/advisor", "/subtareas", "/pensar"] as const;

/** Box borders, the "› 10. " prefix and a spare cell: what a page row may not use of the terminal width. */
const ROW_CHROME = 12;
const MIN_NAME = 8;
/** A command name in Avanzado (/subtareas). */
const MAX_COMMAND = 20;

/** What "En tu ordenador" shows: nothing (no local provider is on), its rows, or why it has none. */
export type LocalSection =
  | { readonly kind: "hidden" }
  | { readonly kind: "rows"; readonly rows: readonly LocalModelRow[] }
  | { readonly kind: "empty"; readonly why: LocalEmpty };

export type LocalEmpty = "off" | "other-user" | "no-models" | "no-answer";

export interface SimplePageInput {
  /** The session model (a provider/model ref or a route). */
  readonly current: string;
  /** The model team is on: a provider-side router may come back as a recent model, and any route may be the current one. */
  readonly team: boolean;
  /** The routes to offer after the current model (empty with the team off; Solo local already gated). */
  readonly routes: readonly AgentRoute[];
  readonly live: readonly LiveModelInfo[];
  /** True when the provider can be used now (a key is set, or it needs none: keyless and local providers). */
  readonly ready: (providerId: string) => boolean;
  readonly recent: readonly string[];
  readonly local: LocalSection;
  readonly ctx: ViewContext;
}

const COPY = {
  current: { en: "current", es: "actual" },
  free: { en: "free", es: "gratis" },
  cheap: { en: "paid · cheap", es: "de pago · barato" },
  premium: { en: "paid · expensive", es: "de pago · caro" },
  local: { en: "local", es: "local" },
  needsKey: { en: "needs a key", es: "necesita clave" },
  freeSection: { en: "Free and ready", es: "Gratis y listos" },
  localSection: { en: "On your computer", es: "En tu ordenador" },
  moreLocal: { en: "See all {n} on your computer…", es: "Ver los {n} de tu ordenador…" },
  more: { en: "More models…", es: "Más modelos…" },
  connect: { en: "Connect another provider…", es: "Conectar otro proveedor…" },
  advanced: { en: "Advanced…", es: "Avanzado…" },
  tooBigShort: { en: "does not fit in memory", es: "no cabe en la memoria" },
  noInfoShort: { en: "Ollama did not describe it", es: "Ollama no lo describió" },
  off: { en: "Ollama is not running · open it and come back to /model", es: "Ollama no está en marcha · ábrelo y vuelve a /modelo" },
  otherUser: { en: "Another user of this computer runs Ollama", es: "Ollama lo usa otro usuario de este ordenador" },
  noModels: { en: "No model installed · install one with tools in Ollama", es: "Ningún modelo instalado · instala uno con herramientas en Ollama" },
  noAnswer: { en: "Your local server does not answer", es: "Tu servidor local no responde" },
  noModel: { en: "No model yet · pick one below", es: "Sin modelo · elige uno de la lista" },
  noModelHint: {
    en: "No model yet: pick one from the list, or connect another provider (/connect).",
    es: "Aún no hay modelo: elige uno de la lista o conecta otro proveedor (/conectar).",
  },
  title: { en: "Model", es: "Modelo" },
  hint: { en: "↑↓ move · Enter select · Esc back", es: "↑↓ mover · Intro elegir · Esc volver" },
  localTitle: { en: "Models on your computer", es: "Modelos en tu ordenador" },
  advancedTitle: { en: "Model · Advanced", es: "Modelo · Avanzado" },
  teamOn: { en: "Model team: On", es: "Equipo de modelos: Activado" },
  teamOff: { en: "Model team: Off", es: "Equipo de modelos: Desactivado" },
  teamOnDetail: { en: "Each task can use another model, with routes and a fallback when one fails", es: "Cada tarea puede usar otro modelo, con rutas y otro modelo si uno falla" },
  teamOffDetail: { en: "One model does everything; turn it on for roles, routes and fallbacks", es: "Un solo modelo para todo; actívalo para roles, rutas y otro modelo si uno falla" },
} as const;

const SEPARATOR = (): SafeText => ui({ en: " · ", es: " · " });

/** "automático" → "Automático": a route row starts with a capital, like every other row. */
function capitalized(text: SafeText): SafeText {
  return stripTerminal(text.charAt(0).toLocaleUpperCase() + text.slice(1));
}

/** The words a model row ends with: gratis, de pago · barato/caro (CHEAP_MAX_OUTPUT_PER_1M), or local. */
export function priceTag(model: Pick<LiveModelInfo, "isFree" | "outputPer1M" | "keyState">): SafeText {
  if (model.keyState === "local") return ui(COPY.local);
  switch (groupOf(model)) {
    case "free": return ui(COPY.free);
    case "cheap": return ui(COPY.cheap);
    case "premium": return ui(COPY.premium);
  }
}

/** Why a local model cannot be used, short enough for one page row (the full reason prints when it is picked). */
function shortReason(reason: LocalUnusable): SafeText {
  switch (reason.kind) {
    case "no-tools": return localUnusableText(reason);
    case "too-big": return ui(COPY.tooBigShort);
    case "no-info": return ui(COPY.noInfoShort);
  }
}

/** One row: the name cut to what is left of the width, then its words (styled by the caller, never cut). */
function row(name: string, words: readonly SafeText[], ctx: ViewContext): SafeText {
  const tail = joinSafe(words.flatMap((word) => [ctx.theme.style.dim(SEPARATOR()), word]));
  const room = Math.max(MIN_NAME, ctx.width - ROW_CHROME - textWidth(tail));
  return joinSafe([truncateCells(safeLabel(name, 200), room, ctx.theme), tail]);
}

const dimWord = (text: SafeText, ctx: ViewContext): SafeText => ctx.theme.style.dim(text);

function localLabel(id: string): string {
  return id.replace(/:latest$/u, "").replace(/^hf[.]co\//iu, "");
}

function localWords(item: LocalModelRow, ctx: ViewContext): SafeText[] {
  return [dimWord(ui(COPY.local), ctx), ...(item.unusable ? [dimWord(shortReason(item.unusable), ctx)] : [])];
}

/** A local row: usable ones pick the model; an unusable one is dim and only says why. */
export function localOption(item: LocalModelRow, ctx: ViewContext): ChoiceOption<string | undefined> {
  const label = row(localLabel(item.id), localWords(item, ctx), ctx);
  if (item.unusable) return { label: ctx.theme.style.dim(label), value: `${UNUSABLE_PREFIX}${item.ref}` };
  return { label, value: item.ref, ...(item.toolsUnknown ? { detail: localToolsUnknownText() } : {}) };
}

/** Usable rows first, each group in the listing's order. */
export function usableFirst(rows: readonly LocalModelRow[]): LocalModelRow[] {
  return [...rows.filter((item) => item.unusable === undefined), ...rows.filter((item) => item.unusable !== undefined)];
}

/** What the inert no-model row says when it is picked. */
export function noModelText(): SafeText {
  return ui(COPY.noModelHint);
}

/** Why "En tu ordenador" is empty, in words. */
export function localEmptyText(why: LocalEmpty): SafeText {
  switch (why) {
    case "off": return ui(COPY.off);
    case "other-user": return ui(COPY.otherUser);
    case "no-models": return ui(COPY.noModels);
    case "no-answer": return ui(COPY.noAnswer);
  }
}

/** The local section from a listing: rows, or why there are none ("hidden" is decided by the caller). */
export function localSectionOf(listed: LocalModelsState, ollamaOn: boolean): LocalSection {
  if (listed.models.length > 0) return { kind: "rows", rows: listed.models };
  if (listed.otherUser === true) return { kind: "empty", why: "other-user" };
  if (!ollamaOn) return { kind: "empty", why: "no-answer" };
  return { kind: "empty", why: listed.running ? "no-models" : "off" };
}

/** A usable free model for "Gratis y listos": ready, with tools, not a router, not on its way out, not local. */
function readyFree(model: LiveModelInfo, ready: (providerId: string) => boolean): boolean {
  return model.isFree && model.supportsTools && model.eligible && !model.expiresSoon && !model.superseded
    && model.keyState !== "local" && !isRouterId(model.modelId) && ready(model.providerId);
}

const byScore = (a: LiveModelInfo, b: LiveModelInfo): number => b.coding - a.coding || b.general - a.general;

function currentOption(input: SimplePageInput, localRows: readonly LocalModelRow[]): ChoiceOption<string | undefined> {
  const { current, ctx } = input;
  const mark = ctx.theme.style.accent(ui(COPY.current));
  // With the team off only Privado and Solo local run; another route the session holds means there is no model to run.
  if (isAgentRoute(current) && !input.team && !allowedWithoutTeam(current)) return { label: ctx.theme.style.dim(ui(COPY.noModel)), value: NO_MODEL };
  if (isAgentRoute(current)) return { label: row(capitalized(routeName(current)), [mark], ctx), value: current };
  const localRow = localRows.find((item) => item.ref === current);
  if (localRow) return { label: row(localLabel(localRow.id), [dimWord(ui(COPY.local), ctx), mark], ctx), value: current };
  const live = input.live.find((model) => model.ref === current);
  const provider = current.slice(0, Math.max(0, current.indexOf("/")));
  const needsKey = live?.keyState !== "local" && provider !== "" && !input.ready(provider);
  const words = [...(live ? [dimWord(priceTag(live), ctx)] : []), mark, ...(needsKey ? [ctx.theme.style.yellow(ui(COPY.needsKey))] : [])];
  return { label: row(live ? shownModelName(live) : current, words, ctx), value: current };
}

function routeOption(route: AgentRoute): ChoiceOption<string | undefined> {
  return { label: capitalized(routeName(route)), value: route };
}

function modelOption(model: LiveModelInfo, ctx: ViewContext, section?: SafeText): ChoiceOption<string | undefined> {
  return { label: row(shownModelName(model), [dimWord(priceTag(model), ctx)], ctx), value: model.ref, ...(section ? { section } : {}) };
}

/** A recent ref that can be used now: a ready live model or a usable local model; never a router with the team off. */
function recentOption(ref: string, input: SimplePageInput, localRows: readonly LocalModelRow[]): ChoiceOption<string | undefined> | undefined {
  const local = localRows.find((item) => item.ref === ref);
  if (local) return local.unusable === undefined ? { label: row(localLabel(local.id), [dimWord(ui(COPY.local), input.ctx)], input.ctx), value: ref } : undefined;
  const live = input.live.find((model) => model.ref === ref);
  if (!live || live.keyState === "local" || !input.ready(live.providerId)) return undefined;
  return input.team || !isRouterId(live.modelId) ? modelOption(live, input.ctx) : undefined;
}

function localSectionOptions(input: SimplePageInput, seen: ReadonlySet<string>): ChoiceOption<string | undefined>[] {
  const section = ui(COPY.localSection);
  const { local, ctx } = input;
  if (local.kind === "hidden") return [];
  if (local.kind === "empty") return [{ label: ctx.theme.style.dim(localEmptyText(local.why)), value: LOCAL_INFO, section }];
  const rows = usableFirst(local.rows).filter((item) => !seen.has(item.ref));
  if (rows.length === 0) return [];
  const shown = rows.slice(0, LOCAL_ROWS);
  const more: ChoiceOption<string | undefined>[] = rows.length > LOCAL_ROWS
    ? [{ label: uiFormat(COPY.moreLocal, { n: count(local.rows.length) }), value: MORE_LOCAL }]
    : [];
  return [...shown.map((item) => localOption(item, ctx)), ...more].map((option) => ({ ...option, section }));
}

/** Page 1's options, in order, each ref once. */
export function simpleModelOptions(input: SimplePageInput): readonly ChoiceOption<string | undefined>[] {
  const localRows = input.local.kind === "rows" ? input.local.rows : [];
  const seen = new Set<string>([input.current]);
  /** The first `max` options whose ref was not shown yet; only those count as shown. */
  const take = (options: readonly (ChoiceOption<string | undefined> | undefined)[], max: number): ChoiceOption<string | undefined>[] => {
    const kept: ChoiceOption<string | undefined>[] = [];
    for (const option of options) {
      if (kept.length >= max) break;
      if (option?.value === undefined || seen.has(option.value)) continue;
      seen.add(option.value);
      kept.push(option);
    }
    return kept;
  };
  const routes = take(input.routes.map(routeOption), input.routes.length);
  const recent = take(input.recent.map((ref) => recentOption(ref, input, localRows)), RECENT_ROWS);
  // Reserve room for local models and the three actions, even on a short terminal.
  const local = localSectionOptions(input, seen);
  const freeSlots = Math.max(1, Math.min(FREE_ROWS, 6 - routes.length - recent.length - local.length));
  const freeSection = ui(COPY.freeSection);
  const free = take(input.live.filter((model) => readyFree(model, input.ready)).sort(byScore).map((model) => modelOption(model, input.ctx, freeSection)), freeSlots);
  return [
    currentOption(input, localRows), ...routes, ...recent, ...free, ...local,
    { label: ui(COPY.more), value: MORE },
    { label: ui(COPY.connect), value: CONNECT },
    { label: ui(COPY.advanced), value: ADVANCED },
  ];
}

/** The rows that only open another list or say something: never a model to switch to. */
const NOT_A_MODEL: ReadonlySet<string | undefined> = new Set([NO_MODEL, LOCAL_INFO, MORE, MORE_LOCAL, CONNECT, ADVANCED, undefined]);

/** The current model; with no model to run, the first model row, else Conectar otro proveedor…. */
function highlighted(options: readonly ChoiceOption<string | undefined>[]): number {
  if (options[0]?.value !== NO_MODEL) return 0;
  const model = options.findIndex((option) => !NOT_A_MODEL.has(option.value) && option.value?.startsWith(UNUSABLE_PREFIX) !== true);
  return model >= 0 ? model : Math.max(0, options.findIndex((option) => option.value === CONNECT));
}

/** Page 1 as a prompt: no Cancel row, Esc closes it. */
export function simplePagePrompt(input: SimplePageInput): ChoicePrompt<string | undefined> {
  const options = simpleModelOptions(input);
  return { title: ui(COPY.title), body: [], options, initialIndex: highlighted(options), cancelValue: undefined, tone: "normal", hint: ui(COPY.hint) };
}

/** Every local model (/local and "Ver los n de tu ordenador…"): not capped, usable first. */
export function localModelsPrompt(rows: readonly LocalModelRow[], ctx: ViewContext): ChoicePrompt<string | undefined> {
  const options = usableFirst(rows).map((item) => {
    const option = localOption(item, ctx);
    // Here every unusable row says why in full: this list has the room.
    return item.unusable ? { ...option, label: ctx.theme.style.dim(row(localLabel(item.id), [ui(COPY.local), localUnusableText(item.unusable)].map((word) => dimWord(word, ctx)), ctx)) } : option;
  });
  return { title: ui(COPY.localTitle), body: [], options, initialIndex: 0, cancelValue: undefined, tone: "normal", hint: ui(COPY.hint) };
}

/** Avanzado: the model team switch first; with the team on, the commands that tune the team. */
export function advancedPrompt(team: boolean): ChoicePrompt<string | undefined> {
  const toggle: ChoiceOption<string | undefined> = {
    label: team ? ui(COPY.teamOn) : ui(COPY.teamOff),
    value: TEAM_SWITCH,
    detail: team ? ui(COPY.teamOnDetail) : ui(COPY.teamOffDetail),
  };
  const commands = team
    ? ADVANCED_COMMANDS.flatMap((id): ChoiceOption<string | undefined>[] => {
        const entry = HELP_COMMANDS.find((item) => item.id === id);
        const name = { en: entry?.names.en[0] ?? id, es: entry?.names.es[0] ?? id };
        return [{ label: localized(name, MAX_COMMAND), value: id, ...(entry ? { detail: localized(entry.summary) } : {}) }];
      })
    : [];
  return { title: ui(COPY.advancedTitle), body: [], options: [toggle, ...commands], initialIndex: 0, cancelValue: undefined, tone: "normal", hint: ui(COPY.hint) };
}
