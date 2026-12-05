import type { Quota } from "../../catalog/schema.js";
import type { AnswerOrigin, Notice, PermissionMode, TurnSummary } from "../../agent/types.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells } from "../../tui/wrap.js";
import type { Meter, PrivacyClass } from "../../usage/types.js";
import { clock, compact, count, label, MAX_MODEL, meterText, originLabel, privacyBadge, SEP, SPACE, unreachable, type ViewContext } from "./format.js";

/**
 * The 2-line footer (spec §7.9), already cut to the width. Line 1: the last answer, its privacy
 * badge, the context and this turn's requests. Line 2: up to 3 meters, the mode, `solo chat`, a
 * short status (A13.11: the waiting / landing / sandbox-lost notices and every stoppedBy), hints.
 * Narrow terminals drop whole segments: other meters, then context, then hints. The answering
 * provider and the privacy badge are never dropped, and a number is never cut away from its mark.
 */

export interface FooterMeter {
  /** Provider id as shown (kilo). */
  readonly provider: string;
  readonly meter: Meter;
  /** The catalog quota behind the meter, for the shared scope (look it up with quotaOf). */
  readonly quota?: Quota;
}

export interface FooterModel {
  readonly last?: { readonly origin: AnswerOrigin; readonly privacy: PrivacyClass };
  /** The route or model chosen, shown until the first answer. */
  readonly model: string;
  /** Context: our estimate in tokens (always `~`), and the window when known. */
  readonly context?: { readonly estimate: number; readonly limit?: number };
  readonly turnRequests: number;
  /** Ready providers of the active route; the answering provider's first. At most 3 are shown. */
  readonly meters: readonly FooterMeter[];
  readonly mode: PermissionMode;
  readonly chatOnly: boolean;
  /** A turn is running (the hint says Esc interrupts). */
  readonly running: boolean;
  readonly notice?: Notice;
  readonly stoppedBy?: TurnSummary["stoppedBy"];
}

const MAX_METERS = 3;

interface Segment {
  readonly text: SafeText;
  /** 0 = never dropped; higher numbers are dropped first. */
  readonly drop: number;
}

export function modeLabel(mode: PermissionMode): SafeText {
  switch (mode) {
    case "ask":
      return ui({ en: "Ask", es: "Preguntar" });
    case "auto-edit":
      return ui({ en: "Auto-edit", es: "Editar sin preguntar" });
    case "plan":
      return ui({ en: "Plan only", es: "Solo plan" });
    default:
      return unreachable(mode);
  }
}

/** A13.11: the footer's short status for the three sandbox-era notices; other notices are committed lines only. */
export function footerNotice(notice: Notice, ctx: ViewContext): SafeText | undefined {
  const { style } = ctx.theme;
  switch (notice.kind) {
    case "waiting":
      return style.yellow(uiFormat({ en: "paused until {t}", es: "en pausa hasta {t}" }, { t: clock(notice.until, ctx.timeZone) }));
    case "landing":
      return style.yellow(ui({ en: "finishing (near the limit)", es: "terminando (cerca del límite)" }));
    case "sandbox-lost":
      return style.red(joinSafe([ctx.theme.glyph.fail, SPACE(), ui({ en: "sandbox lost", es: "copia aislada perdida" })]));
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
      return undefined;
    default:
      return unreachable(notice);
  }
}

/** A13.11: how the last turn ended, in a few words (nothing for a normal finish). */
export function footerStop(stoppedBy: TurnSummary["stoppedBy"], ctx: ViewContext): SafeText | undefined {
  const { style } = ctx.theme;
  switch (stoppedBy) {
    case undefined:
    case "done":
      return undefined;
    case "step-cap":
      return style.yellow(ui({ en: "stopped: step limit", es: "parado: límite de pasos" }));
    case "user":
      return style.dim(ui({ en: "stopped by you", es: "parado por ti" }));
    case "error":
      return style.red(ui({ en: "stopped: error", es: "parado: error" }));
    case "quota":
      return style.yellow(ui({ en: "stopped: no free AI", es: "parado: sin IA gratis" }));
    case "requests":
      return style.yellow(ui({ en: "stopped: request limit", es: "parado: límite de peticiones" }));
    case "deadline":
      return style.yellow(ui({ en: "stopped: time limit", es: "parado: hora límite" }));
    case "stuck":
      return style.yellow(ui({ en: "stopped: no progress", es: "parado: no avanzaba" }));
    case "sandbox-lost":
      return style.red(ui({ en: "stopped: sandbox lost", es: "parado: copia aislada perdida" }));
    default:
      return unreachable(stoppedBy);
  }
}

function contextText(context: NonNullable<FooterModel["context"]>): SafeText {
  const est = joinSafe([ui({ en: "~", es: "~" }), compact(context.estimate)]);
  if (context.limit === undefined || context.limit <= 0) return uiFormat({ en: "ctx ? ({e})", es: "ctx ? ({e})" }, { e: est });
  const percent = Math.min(999, Math.round((context.estimate / context.limit) * 100));
  return uiFormat({ en: "ctx ~{p}% of {l}", es: "ctx ~{p}% de {l}" }, { p: percent, l: compact(context.limit) });
}

/** Line 1's answer part, with the model name shortened (never the badge) when the line is too narrow. */
function answerPart(model: FooterModel, ctx: ViewContext, room: number): SafeText {
  const { theme } = ctx;
  if (!model.last) return truncateCells(uiFormat({ en: "model: {m}", es: "modelo: {m}" }, { m: label(model.model, MAX_MODEL) }), room, theme);
  const { origin, privacy } = model.last;
  const provider = joinSafe([label(origin.provider), SPACE(), theme.glyph.prompt, SPACE()]);
  const badge = joinSafe([SEP(), privacyBadge(privacy, theme)]);
  const name = origin.served !== undefined ? label(origin.served, MAX_MODEL) : joinSafe([label(origin.model, MAX_MODEL), SPACE(), theme.style.dim(ui({ en: "(requested)", es: "(pedido)" }))]);
  const nameRoom = Math.max(1, room - textWidth(provider) - textWidth(badge));
  return joinSafe([provider, truncateCells(name, nameRoom, theme), badge]);
}

/** Drops the segment with the highest drop rank until the line fits (rank 0 stays). */
function fitSegments(segments: readonly Segment[], width: number): Segment[] {
  let kept = [...segments];
  const widthOf = (items: readonly Segment[]): number => textWidth(joinSafe(items.map((item) => item.text), SEP()));
  while (widthOf(kept) > width) {
    const worst = kept.reduce<Segment | undefined>((top, item) => (item.drop > 0 && (!top || item.drop >= top.drop) ? item : top), undefined);
    if (!worst) break;
    kept = kept.filter((item) => item !== worst);
  }
  return kept;
}

function joinLine(segments: readonly Segment[], ctx: ViewContext): SafeText {
  const line = joinSafe([SPACE(), SPACE(), joinSafe(segments.map((item) => item.text), SEP())]);
  return textWidth(line) <= ctx.width ? line : truncateCells(line, ctx.width, ctx.theme);
}

/** The badge never goes: when the provider and badge alone overflow, the badge gets a row of its own. */
function lineOne(model: FooterModel, ctx: ViewContext): SafeText[] {
  const width = ctx.width - 2;
  const last = model.last;
  if (last && textWidth(joinSafe([label(last.origin.provider), SPACE(), ctx.theme.glyph.prompt, SPACE(), ctx.theme.glyph.ellipsis, SEP(), privacyBadge(last.privacy, ctx.theme)])) > width) {
    return [joinLine([{ text: originLabel(last.origin, ctx.theme), drop: 0 }], ctx), joinLine([{ text: privacyBadge(last.privacy, ctx.theme), drop: 0 }], ctx)];
  }
  const extras: Segment[] = [
    ...(model.context ? [{ text: contextText(model.context), drop: 4 }] : []),
    { text: uiFormat({ en: "turn: {n} req.", es: "turno: {n} pet." }, { n: count(model.turnRequests) }), drop: 2 },
  ];
  const kept = fitSegments([{ text: answerPart(model, ctx, Number.POSITIVE_INFINITY), drop: 0 }, ...extras], width);
  const extrasKept = kept.slice(1);
  const room = width - textWidth(joinSafe(extrasKept.map((item) => item.text), SEP())) - (extrasKept.length > 0 ? textWidth(SEP()) : 0);
  return [joinLine([{ text: answerPart(model, ctx, room), drop: 0 }, ...extrasKept], ctx)];
}

function lineTwo(model: FooterModel, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  const meters = model.meters.slice(0, MAX_METERS).map((item, index): Segment => ({
    text: joinSafe([label(item.provider), SPACE(), meterText(item.meter, ctx, item.quota, false)]),
    drop: index === 0 ? 2 : 5,
  }));
  const status = model.notice ? footerNotice(model.notice, ctx) : undefined;
  const stop = footerStop(model.stoppedBy, ctx);
  const segments: Segment[] = [
    ...meters,
    { text: modeLabel(model.mode), drop: 0 },
    ...(model.chatOnly ? [{ text: style.yellow(ui({ en: "chat only", es: "solo chat" })), drop: 1 }] : []),
    ...(status ? [{ text: status, drop: 1 }] : []),
    ...(stop ? [{ text: stop, drop: 1 }] : []),
    ...(model.running ? [{ text: style.dim(ui({ en: "Esc interrupts", es: "Esc interrumpe" })), drop: 3 }] : []),
    { text: style.dim(ui({ en: "/usage", es: "/uso" })), drop: 3 },
    { text: style.dim(ui({ en: "/help", es: "/ayuda" })), drop: 3 },
  ];
  return joinLine(fitSegments(segments, ctx.width - 2), ctx);
}

export function footerLines(model: FooterModel, ctx: ViewContext): SafeText[] {
  return [...lineOne(model, ctx), lineTwo(model, ctx)];
}
