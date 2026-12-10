import type { StatusMeter, StatusSnapshot } from "../../agent/service/status.js";
import { NOTICE_COPY } from "../../agent/service/copy.js";
import type { Notice, PermissionMode, TurnSummary } from "../../agent/types.js";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { repeatGlyph } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells } from "../../tui/wrap.js";
import type { PrivacyClass } from "../../usage/types.js";
import { clock, compact, count, isAliasModel, label, meterText, modelBadge, SEP, SPACE, unreachable, type ViewContext } from "./format.js";
import { isAgentRoute, routeName } from "./model-picker.js";
import { styledEffort } from "./stats-panel.js";

/** The footer renders the shared status snapshot (agent/service/status.ts), the same data the web gets. */
export type FooterMeter = StatusMeter;
export type FooterModel = StatusSnapshot;

const MAX_METERS = 2;

interface Segment {
  readonly text: SafeText;
  /** Higher drops first when the line is too narrow; 0 never drops. */
  readonly drop: number;
  /** When its turn to drop comes, it moves to the second line instead of disappearing. */
  readonly spill?: boolean;
}

export function modeLabel(mode: PermissionMode): SafeText {
  switch (mode) {
    case "ask":
      return ui({ en: "Ask", es: "Preguntar" });
    case "auto-edit":
      return ui({ en: "Auto-edit", es: "Auto-editar" });
    case "auto":
      return ui({ en: "Auto", es: "Auto" });
    case "full":
      return ui({ en: "Full permissions", es: "Permisos completos" });
    case "plan":
      return ui({ en: "Plan", es: "Solo plan" });
    default:
      return unreachable(mode);
  }
}

export function footerNotice(notice: Notice, ctx: ViewContext): SafeText | undefined {
  const { style } = ctx.theme;
  switch (notice.kind) {
    case "waiting":
      return style.warning(uiFormat({ en: "paused until {t}", es: "en pausa hasta {t}" }, { t: clock(notice.until, ctx.timeZone) }));
    case "landing":
      return style.warning(ui({ en: "finishing (near the limit)", es: "terminando (cerca del límite)" }));
    case "sandbox-lost":
      return style.danger(joinSafe([ctx.theme.glyph.fail, SPACE(), ui({ en: "sandbox lost", es: "copia aislada perdida" })]));
    case "loop-detected":
      return style.warning(ui({ en: "loop broken", es: "bucle corregido" }));
    case "escalated":
      return style.warning(ui({ en: "stronger model", es: "modelo más potente" }));
    case "advisor-unavailable":
      return style.warning(uiFormat(NOTICE_COPY.advisorUnavailable, { r: label(notice.reason, 12) }));
    case "premium-window":
    case "no-tools-used":
    case "suggest-model-switch":
    case "pruned":
    case "silent-truncation":
    case "provider-switch":
    case "near-quota":
    case "chat-only":
    case "length-cut":
    case "retrying":
    case "context-full":
    case "fork-tool-call":
      return undefined;
    default:
      return unreachable(notice);
  }
}

export function footerStop(stoppedBy: TurnSummary["stoppedBy"], ctx: ViewContext): SafeText | undefined {
  const { style } = ctx.theme;
  switch (stoppedBy) {
    case undefined:
    case "done":
      return undefined;
    case "step-cap":
      return style.warning(ui({ en: "step limit", es: "límite de pasos" }));
    case "user":
      return style.textMuted(ui({ en: "stopped", es: "parado" }));
    case "error":
      return style.danger(ui({ en: "error", es: "error" }));
    case "quota":
      return style.warning(ui({ en: "quota reached", es: "sin cupo" }));
    case "requests":
      return style.warning(ui({ en: "request limit", es: "límite de pet." }));
    case "deadline":
      return style.warning(ui({ en: "time limit", es: "hora límite" }));
    case "stuck":
      return style.warning(ui({ en: "loop stopped", es: "bucle detenido" }));
    case "sandbox-lost":
      return style.danger(ui({ en: "sandbox lost", es: "sandbox perdido" }));
    case "budget":
      return style.warning(ui({ en: "cost limit reached", es: "tope de gasto alcanzado" }));
    default:
      return unreachable(stoppedBy);
  }
}

function contextText(context: NonNullable<FooterModel["context"]>): SafeText {
  // "Memory" is how much of the conversation the model can still hold (its context window); /contexto has the detail.
  if (context.limit === undefined || context.limit <= 0) return uiFormat({ en: "memory ~{e}", es: "memoria ~{e}" }, { e: compact(context.estimate) });
  const percent = Math.min(999, Math.round((context.estimate / context.limit) * 100));
  return uiFormat({ en: "memory {p}% of {l}", es: "memoria {p}% de {l}" }, { p: percent, l: compact(context.limit) });
}

/** The status line's privacy token: short, shown while the model that answered may keep prompts. */
export function privacyToken(privacy: PrivacyClass, ctx: ViewContext): SafeText | undefined {
  const { style, glyph } = ctx.theme;
  const short = ((): SafeText | undefined => {
    switch (privacy) {
      case "yes":
      case "opt-out":
        return ui({ en: "may train on what you send", es: "puede entrenar con lo que envías" });
      case "unknown":
        return ui({ en: "privacy unclear", es: "privacidad dudosa" });
      case "leaves-machine":
        return ui({ en: "Ollama Cloud: leaves your computer", es: "Ollama Cloud: sale de tu ordenador" });
      case "no":
      case "local":
        return undefined;
      default:
        return unreachable(privacy);
    }
  })();
  return short === undefined ? undefined : style.warning(joinSafe([glyph.warn, SPACE(), short]));
}

function modeSegment(mode: PermissionMode, ctx: ViewContext): SafeText {
  const { style, glyph } = ctx.theme;
  const text = modeLabel(mode);
  const shown = mode === "full"
    ? style.warning(text)
    : mode === "auto-edit" || mode === "auto"
      ? style.success(text)
      : mode === "plan" ? style.info(text) : style.text(text);
  return joinSafe([style.accent(glyph.mode), SPACE(), shown]);
}

/** The model the status line names: the one that answered last, else the session's choice. */
function modelSegment(model: FooterModel, ctx: ViewContext): SafeText {
  const { theme } = ctx;
  const origin = model.last?.origin;
  if (!origin) {
    if (isAgentRoute(model.model)) return theme.style.bold(routeName(model.model));
    return modelBadge(model.model, model.facts, theme, 28);
  }
  const raw = origin.served ?? origin.model;
  const badge = modelBadge(raw, model.facts, theme, 28);
  return origin.served === undefined && isAliasModel(origin.model)
    ? joinSafe([badge, SPACE(), theme.style.textMuted(ui({ en: "(requested)", es: "(pedido)" }))])
    : badge;
}

const BUDGET_BAR = 4;
/** Reverses spill order: a segment that left line one late is kept long on line two. */
const SPILL_RANK = 10;

function budgetBar(ratio: number, ctx: ViewContext): SafeText {
  const { style, glyph } = ctx.theme;
  const filled = Math.round(Math.max(0, Math.min(1, ratio)) * BUDGET_BAR);
  const bar = joinSafe([repeatGlyph(glyph.barFull, filled), style.textFaint(repeatGlyph(glyph.barEmpty, BUDGET_BAR - filled))]);
  return ratio >= 0.9 ? style.danger(bar) : ratio >= 0.7 ? style.warning(bar) : style.accent(bar);
}

function costSegment(model: FooterModel, ctx: ViewContext): Segment | undefined {
  const { style } = ctx.theme;
  const spent = model.sessionCostUsd ?? 0;
  // /maxcost 0: free models only, paid requests stop (the welcome card and /maxcost say the same).
  if (model.budgetUsd === 0) return { text: style.success(ui({ en: "free only", es: "solo gratis" })), drop: 3 };
  if (model.budgetUsd !== undefined && model.budgetUsd > 0) {
    const ratio = spent / model.budgetUsd;
    const text = label(`${formatUsd(spent)}/${formatUsd(model.budgetUsd)}`, 22);
    return { text: joinSafe([ratio >= 0.9 ? style.danger(text) : style.text(text), SPACE(), budgetBar(ratio, ctx)]), drop: 3 };
  }
  return spent >= 0.005 ? { text: style.textMuted(label(`~${formatUsd(spent)}`, 14)), drop: 5 } : undefined;
}

/** A provider meter earns a place only near its limit (≥ 70 %); the rest live in /uso. */
const METER_SHOWN_AT = 0.7;

function meterSegments(model: FooterModel, ctx: ViewContext): Segment[] {
  const { style } = ctx.theme;
  return model.meters
    .filter((item) => item.meter.limit !== undefined && item.meter.limit > 0 && item.meter.used / item.meter.limit >= METER_SHOWN_AT)
    .slice(0, MAX_METERS)
    .map((item, index) => ({ text: style.warning(joinSafe([label(item.provider), SPACE(), meterText(item.meter, ctx, item.quota, false)])), drop: 7 + index }));
}

/**
 * The key hints that end the line. While a turn runs: Esc, the one hint on screen (F5), so it outlasts
 * the other facts on a narrow line. Idle: how to change mode, then, when the line has room, where the
 * commands are and how to quit; those two are the first segments to go on a narrow terminal.
 */
function hintSegments(model: FooterModel, ctx: ViewContext): Segment[] {
  const { style, glyph } = ctx.theme;
  if (model.running) return [{ text: style.textMuted(ui({ en: "Esc stop", es: "Esc parar" })), drop: 2 }];
  // Line mode has no Shift+Tab: it names the command instead.
  const modeHint = ctx.theme.options.plain
    ? ui({ en: "change mode: /mode", es: "cambiar modo: /modo" })
    : joinSafe([glyph.shift, ui({ en: "Tab mode", es: "Tab modo" })]);
  return [
    { text: style.textMuted(modeHint), drop: 9 },
    { text: style.textMuted(ui({ en: "/help", es: "/ayuda" })), drop: 10 },
    { text: style.textMuted(ui({ en: "Ctrl+C twice: quit", es: "Ctrl+C dos veces: salir" })), drop: 11 },
  ];
}

function sandboxSegment(sandbox: NonNullable<FooterModel["sandbox"]>, ctx: ViewContext): Segment {
  const text = sandbox === "online" ? ui({ en: "sandbox online", es: "sandbox con red" }) : ui({ en: "sandbox offline", es: "sandbox sin red" });
  return { text: ctx.theme.style.info(text), drop: 4 };
}

function statusSegments(model: FooterModel, ctx: ViewContext): Segment[] {
  const { style } = ctx.theme;
  const showCtx = model.context !== undefined && model.context.estimate > 0;
  const privacy = model.last ? privacyToken(model.last.privacy, ctx) : undefined;
  const cost = costSegment(model, ctx);
  return [
    { text: modeSegment(model.mode, ctx), drop: 0 },
    { text: modelSegment(model, ctx), drop: 1 },
    ...(privacy ? [{ text: privacy, drop: 6, spill: true }] : []),
    ...(model.chatOnly ? [{ text: style.warning(ui({ en: "chat only", es: "solo chat" })), drop: 3, spill: true }] : []),
    ...(model.effort ? [{ text: joinSafe([style.textMuted(ui({ en: "effort ", es: "esf. " })), styledEffort(model.effort, ctx)]), drop: 4 }] : []),
    ...(showCtx && model.context ? [{ text: style.textMuted(contextText(model.context)), drop: 5 }] : []),
    ...(cost ? [cost] : []),
    ...(model.sandbox ? [sandboxSegment(model.sandbox, ctx)] : []),
    ...(model.running && model.turnRequests > 0 ? [{ text: style.textMuted(uiFormat({ en: "{n} req.", es: "{n} pet." }, { n: count(model.turnRequests) })), drop: 8 }] : []),
    ...meterSegments(model, ctx),
    ...hintSegments(model, ctx),
  ];
}

const widthOf = (items: readonly Segment[]): number => textWidth(joinSafe(items.map((item) => item.text), SEP()));

/** Drops the most droppable segment until the line fits; a `spill` segment moves to line two instead. */
function fitSegments(segments: readonly Segment[], width: number): { readonly kept: Segment[]; readonly spilled: Segment[] } {
  let kept = [...segments];
  let spilled: Segment[] = [];
  while (widthOf(kept) > width) {
    const worst = kept.reduce<Segment | undefined>((top, item) => (item.drop > 0 && (!top || item.drop >= top.drop) ? item : top), undefined);
    if (!worst) break;
    kept = kept.filter((item) => item !== worst);
    if (worst.spill) spilled = [...spilled, worst];
  }
  return { kept, spilled: [...spilled].sort((a, b) => b.drop - a.drop) };
}

function joinLine(segments: readonly Segment[], ctx: ViewContext): SafeText {
  const line = joinSafe([SPACE(), joinSafe(segments.map((item) => item.text), SEP())]);
  return textWidth(line) <= ctx.width ? line : truncateCells(line, ctx.width, ctx.theme);
}

/**
 * The status line (spec §6): `⏵ Preguntar · Nemotron 3 Ultra gratis · esf. medio · memoria 1% de 1M ·
 * $0.00/$20 ████ · ⇧Tab modo · /ayuda · Ctrl+C dos veces: salir`. A second line appears only for a notice, a stop reason, or a privacy
 * warning that did not fit.
 */
export function footerLines(model: FooterModel, ctx: ViewContext): SafeText[] {
  const width = ctx.width - 1;
  const { kept, spilled } = fitSegments(statusSegments(model, ctx), width);
  const status = model.notice ? footerNotice(model.notice, ctx) : undefined;
  const stop = footerStop(model.stoppedBy, ctx);
  // On the second line the privacy warning (spilled last on line one) is the one kept longest.
  const second: Segment[] = [
    ...spilled.map((item) => ({ ...item, drop: SPILL_RANK - item.drop })),
    ...(status ? [{ text: status, drop: 1 }] : []),
    ...(stop ? [{ text: stop, drop: 1 }] : []),
  ];
  return [joinLine(kept, ctx), ...(second.length > 0 ? [joinLine(fitSegments(second, width).kept, ctx)] : [])];
}
