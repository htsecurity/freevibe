import type { CustomPlanResult, RoleDetail } from "../../agent/orchestrator/custom-planner.js";
import { formatUsd } from "../../agent/orchestrator/pricing.js";
import { AGENT_ROLES, type AgentRole } from "../../agent/orchestrator/roles.js";
import { EMPTY_SAFE, joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { drawBox } from "../../tui/select-list.js";
import { repeatGlyph, spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { wrapText } from "../../tui/wrap.js";
import { ago, count, label, modelName as displayName, shortModel, SPACE, type ViewContext } from "./format.js";
import { roleLabel } from "./role-labels.js";
import { styledEffort } from "./stats-panel.js";

const ROLE_COL = 12;
const BAR_WIDTH = 14;
const PRICE_COL = 16;
const SCORE_COL = 4;

function pad(text: SafeText, width: number): SafeText {
  const gap = Math.max(0, width - textWidth(text));
  return joinSafe([text, spaces(gap)]);
}

function budgetBar(spent: number, budget: number, ctx: ViewContext): SafeText {
  const { glyph, style } = ctx.theme;
  const ratio = budget > 0 ? Math.max(0, Math.min(1, spent / budget)) : 0;
  const filled = Math.round(ratio * BAR_WIDTH);
  const tone = ratio >= 0.95 ? style.danger : ratio >= 0.8 ? style.warning : style.success;
  return joinSafe([tone(repeatGlyph(glyph.barFull, filled)), style.textFaint(repeatGlyph(glyph.barEmpty, BAR_WIDTH - filled))]);
}

/** "Measured" scores are shown bright; estimates dim, so nobody mistakes a guess for a benchmark. */
function scoreTag(detail: RoleDetail, role: AgentRole, ctx: ViewContext): SafeText {
  const { glyph, style } = ctx.theme;
  if (detail.source === "none") return pad(style.textFaint(glyph.gap), SCORE_COL);
  const value = role === "coder" || role === "worker" ? detail.coding : detail.general;
  const text = pad(joinSafe([glyph.score, uiFormat({ en: "{n}", es: "{n}" }, { n: value })]), SCORE_COL);
  return detail.source === "measured" || detail.source === "arena" ? ctx.theme.style.accent(text) : ctx.theme.style.textMuted(text);
}

/** formatModelPrice also calls a model with two zero prices free, whatever its isFree flag says. */
const FREE_PRICE = /^(?:gratis|free)$/u;

function costTag(detail: RoleDetail, ctx: ViewContext): SafeText {
  if (detail.isFree || FREE_PRICE.test(detail.priceLabel)) return ctx.theme.style.success(ui({ en: "free", es: "gratis" }));
  return joinSafe([
    pad(ctx.theme.style.textMuted(label(`${detail.priceLabel}/1M`, 20)), PRICE_COL),
    ctx.theme.style.warning(label(`~${formatUsd(detail.projectedUsd)}`, 10)),
  ]);
}

const MAX_NAME_COL = 34;
const MIN_NAME_COL = 12;

function modelName(plan: CustomPlanResult, role: AgentRole, max: number): SafeText | undefined {
  const ref = plan.assignments[role];
  if (!ref) return undefined;
  const detail = plan.roleDetails[role];
  return detail ? displayName(ref, { name: detail.name }, max) : shortModel(ref, max);
}

function newTag(isNew: boolean | undefined, ctx: ViewContext): SafeText {
  return isNew ? ctx.theme.style.accent(ui({ en: "NEW", es: "NUEVO" })) : EMPTY_SAFE;
}

/** The name column: as wide as the longest name, up to what the score, price and cost leave free. */
function nameColumn(plan: CustomPlanResult, inner: number, ctx: ViewContext): number {
  const tail = Math.max(0, ...AGENT_ROLES.map((role) => {
    const detail = plan.roleDetails[role];
    return detail ? SCORE_COL + 1 + textWidth(costTag(detail, ctx)) : 0;
  }));
  const room = Math.max(MIN_NAME_COL, Math.min(MAX_NAME_COL, inner - ROLE_COL - tail - 1));
  const tag = textWidth(newTag(true, ctx)) + 1;
  const widest = Math.max(0, ...AGENT_ROLES.map((role) => {
    const name = modelName(plan, role, room);
    return name ? textWidth(name) + (plan.roleDetails[role]?.isNew ? tag : 0) : 0;
  }));
  return Math.min(room, widest) + 1;
}

function nameCell(plan: CustomPlanResult, role: AgentRole, width: number, ctx: ViewContext): SafeText | undefined {
  const isNew = plan.roleDetails[role]?.isNew === true;
  const tag = textWidth(newTag(true, ctx)) + 1;
  const name = modelName(plan, role, Math.max(MIN_NAME_COL - tag, width - 1 - (isNew ? tag : 0)));
  if (!name) return undefined;
  return joinSafe([ctx.theme.style.bold(name), ...(isNew ? [SPACE(), newTag(true, ctx)] : [])]);
}

function roleLines(plan: CustomPlanResult, inner: number, ctx: ViewContext): SafeText[] {
  // Score and price start in the same column on every row.
  const nameCol = nameColumn(plan, inner, ctx);
  return AGENT_ROLES.flatMap((role) => {
    const detail = plan.roleDetails[role];
    const name = nameCell(plan, role, nameCol, ctx);
    if (!name) return [];
    const head = joinSafe([
      pad(ctx.theme.style.textMuted(roleLabel(role)), ROLE_COL),
      pad(name, nameCol),
      ...(detail ? [scoreTag(detail, role, ctx), SPACE(), costTag(detail, ctx)] : []),
    ]);
    const note = plan.roleNotes[role];
    const noteLines = note
      ? wrapText(ctx.theme.style.textMuted(label(note, 200)), Math.max(10, inner - ROLE_COL)).map((line) => joinSafe([spaces(ROLE_COL), line]))
      : [];
    return [...wrapText(head, inner), ...noteLines];
  });
}

function freshnessLine(plan: CustomPlanResult, ctx: ViewContext): SafeText {
  if (plan.marketAsOf === undefined) {
    return ctx.theme.style.warning(ui({ en: "No market data (offline): bundled catalog, may be dated.", es: "Sin datos de mercado (sin conexión): catálogo incluido, puede estar desfasado." }));
  }
  const age = ago(ctx.now - plan.marketAsOf);
  const source = plan.source === "llm"
    ? ui({ en: " · explained by the advisor model", es: " · explicado por el modelo asesor" })
    : EMPTY_SAFE;
  return ctx.theme.style.textMuted(joinSafe([
    ctx.theme.glyph.score,
    ui({ en: " = Artificial Analysis score (dim = estimate) · data: OpenRouter, ", es: " = puntuación Artificial Analysis (tenue = estimada) · datos: OpenRouter, " }),
    age,
    source,
  ]));
}

/** A one-cell marker, a space, then text whose wrapped lines hang under the text. */
function bullet(marker: SafeText, text: SafeText, inner: number): SafeText[] {
  const indent = 2;
  return wrapText(text, Math.max(10, inner - indent)).map((line, i) => joinSafe([i === 0 ? joinSafe([marker, SPACE()]) : spaces(indent), line]));
}

/** The /plan-uso result card. */
export function planCardLines(plan: CustomPlanResult, newModelNames: readonly string[], ctx: ViewContext): SafeText[] {
  const inner = Math.max(20, ctx.width - 4);
  const total = formatUsd(plan.projection.totalUsd);
  const budgetRow = plan.budgetUsd !== undefined
    ? joinSafe([
        ctx.theme.style.textMuted(ui({ en: "estimate ", es: "estimado " })),
        ctx.theme.style.bold(label(`~${total}`, 12)),
        ctx.theme.style.textMuted(uiFormat({ en: " of {b} ", es: " de {b} " }, { b: label(formatUsd(plan.budgetUsd), 12) })),
        budgetBar(plan.projection.totalUsd, plan.budgetUsd, ctx),
      ])
    : joinSafe([ctx.theme.style.textMuted(ui({ en: "estimate ", es: "estimado " })), ctx.theme.style.bold(label(`~${total}`, 12))]);
  const meta = joinSafe([
    budgetRow,
    ctx.theme.style.textMuted(ui({ en: "  ·  effort ", es: "  ·  esfuerzo " })),
    styledEffort(plan.effort, ctx),
    ctx.theme.style.textMuted(uiFormat({ en: "  ·  {h} h", es: "  ·  {h} h" }, { h: count(plan.hours) })),
  ]);
  const warn = plan.overBudget
    ? bullet(ctx.theme.style.warning(ctx.theme.glyph.warn), ctx.theme.style.warning(ui({ en: "Even the cheapest team goes over this budget: lower the hours or use free models.", es: "Ni el equipo más barato cabe en este tope: baja las horas o usa modelos gratis." })), inner)
    : [];
  const fresh = newModelNames.length > 0
    ? wrapText(joinSafe([
        ctx.theme.style.accent(ui({ en: "New this month: ", es: "Nuevos este mes: " })),
        label(newModelNames.join(", "), 200),
      ]), inner)
    : [];
  const recs = plan.recommendations.flatMap((rec) => bullet(ctx.theme.style.accent(ctx.theme.glyph.arrow), label(rec, 220), inner));
  const tips = plan.missingApiTips.flatMap((tip) => bullet(ctx.theme.style.warning(ui({ en: "+", es: "+" })), label(tip, 220), inner));
  const lines: SafeText[] = [
    ...wrapText(label(plan.summary, 320), inner),
    ...wrapText(meta, inner),
    ...warn,
    EMPTY_SAFE,
    ...roleLines(plan, inner, ctx),
    ...(fresh.length > 0 ? [EMPTY_SAFE, ...fresh] : []),
    ...(recs.length > 0 ? [EMPTY_SAFE, ...recs] : []),
    ...(tips.length > 0 ? [...tips] : []),
    EMPTY_SAFE,
    ...wrapText(freshnessLine(plan, ctx), inner),
  ];
  return drawBox({ title: label(plan.title, 76), lines, width: ctx.width, tone: "normal", theme: ctx.theme });
}
