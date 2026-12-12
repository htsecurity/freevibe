import type { StatusMeter, StatusSnapshot } from "../../agent/service/status.js";
import { NOTICE_COPY } from "../../agent/service/copy.js";
import type { Notice, PermissionMode, TurnSummary } from "../../agent/types.js";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { repeatGlyph } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells } from "../../tui/wrap.js";
import { clock, label, modelName, SEP, SPACE, unreachable, type ModelFacts, type ViewContext } from "./format.js";
import { isAgentRoute, routeName } from "./model-picker.js";

/** The footer renders the shared status snapshot (agent/service/status.ts), the same data the web gets. */
export type FooterMeter = StatusMeter;
export type FooterModel = StatusSnapshot;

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
      return ui({ en: "Edit without asking", es: "Editar sin preguntar" });
    case "auto":
      return ui({ en: "Auto", es: "Auto" });
    case "full":
      return ui({ en: "Full permissions", es: "Permisos completos" });
    case "accept-all":
      return ui({ en: "Accept all", es: "Aceptar todo" });
    case "plan":
      return ui({ en: "Plan only", es: "Solo planear" });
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
      return style.warning(ui({ en: "request limit", es: "límite de peticiones" }));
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

/** The footer names how full the conversation memory is only from this share of the model's window on (spec: "memory in words only when it runs low"). */
export const LOW_MEMORY_PCT = 80;

/** "memoria casi llena · /compactar" once the conversation fills LOW_MEMORY_PCT of the window; nothing before, or with no known window. */
function lowMemoryText(context: NonNullable<FooterModel["context"]>): SafeText | undefined {
  if (context.limit === undefined || context.limit <= 0) return undefined;
  if ((context.estimate / context.limit) * 100 < LOW_MEMORY_PCT) return undefined;
  return ui({ en: "memory almost full · /compact", es: "memoria casi llena · /compactar" });
}

function modeSegment(mode: PermissionMode, ctx: ViewContext): SafeText {
  const { style, glyph } = ctx.theme;
  const text = modeLabel(mode);
  // Accept all is the danger colour (spec 2026-12-11): it runs every command but the red ones unasked.
  const shown = mode === "accept-all"
    ? style.danger(text)
    : mode === "full"
    ? style.warning(text)
    : mode === "auto-edit" || mode === "auto"
      ? style.success(text)
      : mode === "plan" ? style.info(text) : style.text(text);
  return joinSafe([style.accent(glyph.mode), SPACE(), shown]);
}

/** True when the last answer came from the session's own model, so its facts (display name) are that model's. */
function answeredByChosen(model: FooterModel): boolean {
  const origin = model.last?.origin;
  if (!origin) return true;
  return `${origin.provider}/${origin.model}` === model.model && (origin.served === undefined || origin.served === origin.model);
}

/**
 * The model the status line names: always the session's choice (/modelo), never the model that answered
 * last. A route says its name (Privado); a model its display name from `sessionFacts` (the session model's
 * own live facts, as /modelo and /ajustes name it), else from the snapshot's facts when they are its own,
 * else its tidy id.
 */
function modelSegment(model: FooterModel, ctx: ViewContext, sessionFacts: ModelFacts | undefined): SafeText {
  const { theme } = ctx;
  if (isAgentRoute(model.model)) return theme.style.bold(routeName(model.model));
  return theme.style.bold(modelName(model.model, sessionFacts ?? (answeredByChosen(model) ? model.facts : undefined), 28));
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

/**
 * The key hints that end the line: /ayuda always, and while a turn runs Esc as well; Esc outlasts /ayuda
 * on a narrow line (F5). Shortcuts (Mayús+Tab, Ctrl+C twice) are in /modo and /ayuda todo.
 */
function hintSegments(model: FooterModel, ctx: ViewContext): Segment[] {
  const { style } = ctx.theme;
  const help: Segment = { text: style.textMuted(ui({ en: "/help", es: "/ayuda" })), drop: 10 };
  return model.running ? [help, { text: style.textMuted(ui({ en: "Esc stop", es: "Esc parar" })), drop: 2 }] : [help];
}

function sandboxSegment(sandbox: NonNullable<FooterModel["sandbox"]>, ctx: ViewContext): Segment {
  const text = sandbox === "online" ? ui({ en: "sandbox online", es: "sandbox con red" }) : ui({ en: "sandbox offline", es: "sandbox sin red" });
  return { text: ctx.theme.style.info(text), drop: 4 };
}

/**
 * `modo · modelo · /ayuda` (spec 2026-12-11 Goal 5): effort, requests, the privacy token and provider meters
 * live in /estado, /uso and /privacidad. Only a state the user chose (chat only, a spending cap, the sandbox)
 * or a memory that runs low adds a word.
 */
function statusSegments(model: FooterModel, ctx: ViewContext, sessionFacts: ModelFacts | undefined): Segment[] {
  const { style } = ctx.theme;
  const memory = model.context ? lowMemoryText(model.context) : undefined;
  const cost = costSegment(model, ctx);
  return [
    { text: modeSegment(model.mode, ctx), drop: 0 },
    { text: modelSegment(model, ctx, sessionFacts), drop: 1 },
    ...(model.chatOnly ? [{ text: style.warning(ui({ en: "chat only", es: "solo chat" })), drop: 3, spill: true }] : []),
    ...(memory ? [{ text: style.warning(memory), drop: 5 }] : []),
    ...(cost ? [cost] : []),
    ...(model.sandbox ? [sandboxSegment(model.sandbox, ctx)] : []),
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
 * The status line: `⏵ Preguntar · Nemotron 3 Ultra · /ayuda` (+ `Esc parar` while a turn runs). A second
 * line appears only for a notice, a stop reason, or a chosen state that did not fit.
 */
export function footerLines(model: FooterModel, ctx: ViewContext, sessionFacts?: ModelFacts): SafeText[] {
  const width = ctx.width - 1;
  const { kept, spilled } = fitSegments(statusSegments(model, ctx, sessionFacts), width);
  const status = model.notice ? footerNotice(model.notice, ctx) : undefined;
  const stop = footerStop(model.stoppedBy, ctx);
  // On the second line a spilled segment (spilled last on line one) is the one kept longest.
  const second: Segment[] = [
    ...spilled.map((item) => ({ ...item, drop: SPILL_RANK - item.drop })),
    ...(status ? [{ text: status, drop: 1 }] : []),
    ...(stop ? [{ text: stop, drop: 1 }] : []),
  ];
  return [joinLine(kept, ctx), ...(second.length > 0 ? [joinLine(fitSegments(second, width).kept, ctx)] : [])];
}
