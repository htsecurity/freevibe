/**
 * What `freevibe arena` shows before it starts: the contestants with their price, the caps and, when a
 * model costs money, the worst case it asks you to confirm (design "Terminal", paid models).
 */
import type { CostEstimate } from "../../arena/models.js";
import type { ArenaSpec } from "../../arena/types.js";
import { joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { padCells } from "../../tui/wrap.js";
import { textWidth } from "../../tui/width.js";
import { spaces } from "../../tui/theme.js";
import { capUsd, laneMarker, modelLabel } from "./arena-format.js";
import { heading, indented, priceBadge, SPACE, type ViewContext } from "./format.js";

function capsText(spec: ArenaSpec): SafeText {
  return uiFormat({
    en: "Caps: {total} in total, {lane} per lane, {req} requests and {min} min per lane.",
    es: "Topes: {total} en total, {lane} por carril, {req} peticiones y {min} min por carril.",
  }, { total: capUsd(spec.caps.maxCostUsd), lane: capUsd(spec.caps.maxCostPerLaneUsd), req: spec.caps.maxRequests, min: safeNumber(spec.caps.minutes, { maximumFractionDigits: 1 }) });
}

/**
 * `judgePaid`: a paid AI judge runs after the race (its own line follows), so a race of free models no
 * longer says "nothing will be charged".
 */
export function arenaPlanLines(spec: ArenaSpec, estimate: CostEstimate, ctx: ViewContext, options: { readonly judgePaid?: boolean } = {}): SafeText[] {
  const { theme } = ctx;
  const names = estimate.lanes.map((lane) => modelLabel(lane.model));
  const width = Math.max(...names.map((name) => textWidth(name)));
  const lanes = estimate.lanes.map((lane, index) => joinSafe([
    spaces(3), laneMarker(index + 1, theme), SPACE(), padCells(theme.style.bold(names[index] ?? modelLabel(lane.model)), width), spaces(2),
    priceBadge({ isFree: lane.isFree, inputPer1M: lane.inputPer1M, outputPer1M: lane.outputPer1M, priceGuessed: false }, theme),
    ...(lane.isFree ? [] : [theme.style.textMuted(uiFormat({ en: " per 1M tokens · up to {c}", es: " por 1M tokens · hasta {c}" }, { c: capUsd(lane.capUsd) }))]),
  ]));
  const worst = estimate.needsConfirmation
    ? [
        ...indented(theme.style.bold(uiFormat({ en: "New requests stop at {c}.", es: "Las peticiones nuevas se paran al llegar a {c}." }, { c: capUsd(estimate.worstCaseUsd) })), ctx),
        // Caps are checked between requests, and a request sets no output limit: one request of a model that thinks
        // a lot cost $0.063 against a $0.01 lane cap in a real race (2026-12-10). Say so instead of a "worst case".
        ...indented(theme.style.textMuted(ui({ en: "One already running is paid in full, and a single request can cost more than its lane's cap (a model that thinks a lot).", es: "La que ya esté en curso se paga entera, y una sola petición puede costar más que el tope de su carril (un modelo que piensa mucho)." })), ctx),
      ]
    : options.judgePaid === true
      ? indented(theme.style.success(ui({ en: "Every racing model is free: the race itself charges nothing.", es: "Todos los modelos de la carrera son gratis: la carrera en sí no cobra nada." })), ctx)
      : indented(theme.style.success(ui({ en: "Every model here is free: nothing will be charged.", es: "Todos estos modelos son gratis: no se cobrará nada." })), ctx);
  const check = spec.check === undefined ? [] : indented(theme.style.warning(ui({
    en: "The check command runs in each copy at the end, and the models may run it too: it runs code the models wrote, on this computer, with your permissions.",
    es: "El comando de comprobación se ejecuta en cada copia al terminar, y los modelos también pueden usarlo: ejecuta código que han escrito los modelos, en este ordenador y con tus permisos.",
  })), ctx);
  return [
    ...heading(spec.models.length === 1 ? ui({ en: "Arena: 1 model", es: "Arena: 1 modelo" }) : uiFormat({ en: "Arena: {n} models, the same task", es: "Arena: {n} modelos, la misma tarea" }, { n: spec.models.length }), ctx),
    ...lanes,
    ...indented(theme.style.textMuted(capsText(spec)), ctx),
    ...check,
    ...worst,
  ];
}

/** The confirmation question for paid models. */
export function confirmQuestion(estimate: CostEstimate): SafeText {
  return uiFormat({ en: "Start? New requests stop at {c} (one already running is paid in full).", es: "¿Empezar? Las peticiones nuevas se paran en {c} (la que ya esté en curso se paga entera)." }, { c: capUsd(estimate.worstCaseUsd) });
}

/** Why a paid arena did not start without a terminal to ask in. */
export function needsYesText(estimate: CostEstimate): SafeText {
  return uiFormat({
    en: "These models cost money (worst case {c}) and there is no terminal to ask in. Add --yes to start anyway.",
    es: "Estos modelos cuestan dinero (peor caso {c}) y no hay terminal para preguntar. Añade --yes para empezar igualmente.",
  }, { c: capUsd(estimate.worstCaseUsd) });
}
