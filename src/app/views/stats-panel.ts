import type { EffortLevel } from "../../agent/types.js";
import type { ModelStatRow, SessionStatsSnapshot } from "../../agent/stats.js";
import { formatUsd, formatUsdPrecise } from "../../agent/orchestrator/pricing.js";
import { EMPTY_SAFE, joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { repeatGlyph, spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { compact, count, dotted, elapsed, heading, indented, INDENT, label, labelled, modelName, SPACE, span, type ModelFacts, type ViewContext } from "./format.js";
import { usageRoleLabel } from "./role-labels.js";

export function effortLabel(effort: EffortLevel): SafeText {
  switch (effort) {
    case "low": return ui({ en: "low", es: "bajo" });
    case "medium": return ui({ en: "medium", es: "medio" });
    case "high": return ui({ en: "high", es: "alto" });
    case "max": return ui({ en: "max", es: "máx" });
  }
}

/** Effort on the palette: low muted, medium plain text, high accent, max warning bold. */
export function styledEffort(effort: EffortLevel, ctx: Pick<ViewContext, "theme">): SafeText {
  const text = effortLabel(effort);
  const { style } = ctx.theme;
  switch (effort) {
    case "low": return style.textMuted(text);
    case "medium": return style.text(text);
    case "high": return style.accent(text);
    case "max": return style.warning(style.bold(text));
  }
}

function progressBar(ratio: number, width: number, ctx: ViewContext): SafeText {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * width);
  const empty = Math.max(0, width - filled);
  const bar = joinSafe([repeatGlyph(ctx.theme.glyph.barFull, filled), ctx.theme.style.textFaint(repeatGlyph(ctx.theme.glyph.barEmpty, empty))]);
  if (clamped >= 0.9) return ctx.theme.style.danger(bar);
  if (clamped >= 0.7) return ctx.theme.style.warning(bar);
  return ctx.theme.style.accent(bar);
}

/** Live facts of a model by its `provider/model` ref (the controller looks them up; the view stays pure). */
export type StatsModelFacts = (ref: string) => Pick<ModelFacts, "name"> | undefined;

/** A row's model as the status bar names it: the live display name, else the tidy id. */
type RowName = (ref: string, max: number) => SafeText;

/** `liveFacts` gives each model its live display name, as in the status bar (review R6); without it the id is tidied. */
export function statsPanelLines(stats: SessionStatsSnapshot, ctx: ViewContext, liveFacts?: StatsModelFacts): SafeText[] {
  const { theme } = ctx;

  const totalTokens = stats.totalPromptTokens + stats.totalCompletionTokens;
  const latency = stats.avgLatencyMs > 0
    ? uiFormat({ en: "avg {t}", es: "media {t}" }, { t: elapsed(stats.avgLatencyMs) })
    : undefined;

  const sessionVal = dotted([
    elapsed(stats.elapsedMs),
    stats.turns === 1
      ? ui({ en: "1 turn", es: "1 turno" })
      : uiFormat({ en: "{n} turns", es: "{n} turnos" }, { n: count(stats.turns) }),
    uiFormat({ en: "{n} req.", es: "{n} pet." }, { n: count(stats.totalRequests) }),
    latency,
  ]);

  const tokensVal = dotted([
    uiFormat({ en: "{t} total ({i} in / {o} out)", es: "{t} total ({i} ent. / {o} sal.)" }, {
      t: compact(totalTokens),
      i: compact(stats.totalPromptTokens),
      o: compact(stats.totalCompletionTokens),
    }),
    stats.totalReasoningChars > 0
      ? uiFormat({ en: "reasoning {n} chars", es: "razonamiento {n} car." }, { n: compact(stats.totalReasoningChars) })
      : undefined,
  ]);

  const elapsedHours = Math.max(stats.elapsedMs / 3_600_000, 1 / 120);
  const burnPerHour = stats.totalCostUsd / elapsedHours;
  const burnRate = stats.totalCostUsd >= 0.01
    ? uiFormat({ en: "~{r}/h", es: "~{r}/h" }, { r: label(formatUsd(burnPerHour), 12) })
    : undefined;
  const runOut = stats.budgetUsd !== undefined && stats.budgetUsd > 0 && burnPerHour > 0
    ? uiFormat({ en: "ceiling in ~{t}", es: "tope en ~{t}" }, { t: span(Math.max(0, ((stats.budgetUsd - stats.totalCostUsd) / burnPerHour) * 3_600_000)) })
    : undefined;

  const cacheVal = stats.totalCachedTokens > 0
    ? joinSafe([
        theme.style.success(uiFormat({ en: "{n} tokens from cache", es: "{n} tokens desde caché" }, { n: compact(stats.totalCachedTokens) })),
        ...(stats.cacheSavingsUsd >= 0.001
          ? [theme.style.textMuted(ui({ en: " · ~", es: " · ~" })), theme.style.success(label(formatUsdPrecise(stats.cacheSavingsUsd), 12)), theme.style.textMuted(ui({ en: " saved", es: " ahorrados" }))]
          : []),
      ])
    : undefined;

  const spendText = theme.style.bold(label(`~${formatUsdPrecise(stats.totalCostUsd)}`, 18));
  let budgetVal: SafeText;
  if (stats.budgetUsd !== undefined && stats.budgetUsd > 0) {
    const pct = Math.round((stats.totalCostUsd / stats.budgetUsd) * 100);
    budgetVal = joinSafe([
      spendText,
      SPACE(),
      theme.style.textMuted(label(`/ ${formatUsdPrecise(stats.budgetUsd)}`, 20)),
      SPACE(),
      progressBar(stats.totalCostUsd / stats.budgetUsd, 12, ctx),
      SPACE(),
      theme.style.textMuted(uiFormat({ en: "{p}%", es: "{p} %" }, { p: count(pct) })),
      ...(burnRate ? [SPACE(), theme.style.textMuted(burnRate)] : []),
      ...(runOut ? [SPACE(), theme.style.warning(runOut)] : []),
    ]);
  } else {
    budgetVal = joinSafe([
      stats.totalCostUsd === 0
        ? theme.style.success(ui({ en: "$0.00 (free/local)", es: "$0.00 (gratis/local)" }))
        : spendText,
      ...(burnRate ? [SPACE(), theme.style.textMuted(burnRate)] : []),
    ]);
  }

  const savingsVal = stats.estimatedSavingsUsd >= 0.01
    ? theme.style.success(uiFormat({ en: "~{s} saved via advisor/subtasks/free tiers", es: "~{s} ahorrados usando asesor/subtareas/gratis" }, { s: label(formatUsd(stats.estimatedSavingsUsd), 16) }))
    : undefined;

  const activityVal = dotted([
    stats.filesEdited === 1
      ? uiFormat({ en: "{f} file (+{a} −{r})", es: "{f} archivo (+{a} −{r})" }, { f: count(stats.filesEdited), a: count(stats.linesAdded), r: count(stats.linesRemoved) })
      : uiFormat({ en: "{f} files (+{a} −{r})", es: "{f} archivos (+{a} −{r})" }, { f: count(stats.filesEdited), a: count(stats.linesAdded), r: count(stats.linesRemoved) }),
    uiFormat({ en: "{n} cmds", es: "{n} cmd" }, { n: count(stats.commandsRun) }),
    stats.subtasksRun > 0 ? uiFormat({ en: "{n} subtasks", es: "{n} subtareas" }, { n: count(stats.subtasksRun) }) : undefined,
    stats.advisorCalls > 0 ? uiFormat({ en: "{n} advisor", es: "{n} asesor" }, { n: count(stats.advisorCalls) }) : undefined,
    stats.webCalls > 0 ? uiFormat({ en: "{n} web", es: "{n} web" }, { n: count(stats.webCalls) }) : undefined,
    stats.loopsDetected > 0
      ? theme.style.warning(uiFormat({ en: "{n} loops detected ({r} resolved)", es: "{n} bucles detectados ({r} resueltos)" }, { n: count(stats.loopsDetected), r: count(stats.loopsResolved) }))
      : undefined,
  ]);

  const facts: readonly (readonly [SafeText, SafeText | undefined])[] = [
    [ui({ en: "Session", es: "Sesión" }), sessionVal],
    [ui({ en: "Effort", es: "Esfuerzo" }), styledEffort(stats.effort, ctx)],
    [ui({ en: "Cost", es: "Coste" }), budgetVal],
    [ui({ en: "Savings", es: "Ahorro" }), savingsVal],
    [ui({ en: "Cache", es: "Caché" }), cacheVal],
    [ui({ en: "Tokens", es: "Tokens" }), tokensVal],
    [ui({ en: "Activity", es: "Actividad" }), activityVal],
  ];
  const shown = facts.flatMap(([name, value]) => (value === undefined ? [] : [{ name, value }]));
  // Two cells between the longest label and the values (labelled adds one).
  const nameWidth = Math.max(...shown.map((fact) => textWidth(fact.name))) + 1;
  return [
    ...heading(ui({ en: "Session statistics & effort", es: "Estadísticas de sesión y esfuerzo" }), ctx),
    ...shown.flatMap((fact) => labelled(theme.style.textMuted(fact.name), fact.value, nameWidth, ctx)),
    EMPTY_SAFE,
    ...breakdownLines(stats, ctx, (ref, max) => modelName(ref, liveFacts?.(ref), max)),
  ];
}

/* ───────────────────────── Breakdown by model: one aligned row per model ───────────────────────── */

const MAX_MODEL_NAME = 24;
const MIN_MODEL_NAME = 10;
const COLUMN_GAP = 2;

interface Column {
  readonly head: SafeText;
  readonly cells: readonly SafeText[];
  readonly align: "left" | "right";
}

function columnWidth(column: Column): number {
  return Math.max(textWidth(column.head), ...column.cells.map((cell) => textWidth(cell)));
}

function tableWidth(columns: readonly Column[]): number {
  return textWidth(INDENT()) + columns.reduce((sum, column) => sum + columnWidth(column), 0) + COLUMN_GAP * Math.max(0, columns.length - 1);
}

function cell(text: SafeText, width: number, align: Column["align"]): SafeText {
  const gap = spaces(Math.max(0, width - textWidth(text)));
  return align === "left" ? joinSafe([text, gap]) : joinSafe([gap, text]);
}

/** A muted header row, then the rows; the last column is not padded, so no row ends in spaces. */
function tableLines(columns: readonly Column[], ctx: ViewContext): SafeText[] {
  const widths = columns.map(columnWidth);
  const row = (texts: readonly SafeText[]): SafeText => {
    const cells = texts.map((text, index) => {
      const column = columns[index];
      const last = index === texts.length - 1;
      return last && column?.align === "left" ? text : cell(text, widths[index] ?? 0, column?.align ?? "left");
    });
    return joinSafe([INDENT(), joinSafe(cells, spaces(COLUMN_GAP))]);
  };
  const rowCount = columns[0]?.cells.length ?? 0;
  const head = ctx.theme.style.textMuted(row(columns.map((column) => column.head)));
  return [head, ...Array.from({ length: rowCount }, (_, index) => row(columns.map((column) => column.cells[index] ?? EMPTY_SAFE)))];
}

/** Each model's share of the session's tokens (requests when no tokens were counted). */
function shares(rows: readonly ModelStatRow[]): number[] {
  const tokens = rows.map((row) => row.promptTokens + row.completionTokens);
  const total = tokens.reduce((sum, value) => sum + value, 0);
  if (total > 0) return tokens.map((value) => value / total);
  const requests = rows.reduce((sum, row) => sum + row.requests, 0);
  return rows.map((row) => (requests > 0 ? row.requests / requests : 0));
}

function shareCell(ratio: number, barWidth: number, ctx: ViewContext): SafeText {
  const percent = cell(uiFormat({ en: "{p}%", es: "{p} %" }, { p: count(Math.round(ratio * 100)) }), 5, "right");
  return barWidth > 0 ? joinSafe([progressBar(ratio, barWidth, ctx), SPACE(), percent]) : percent;
}

/** The columns at one level of detail: a share bar of `barWidth` (0 = percent only), share and latency optional. */
function breakdownColumns(rows: readonly ModelStatRow[], nameMax: number, detail: { readonly barWidth: number; readonly share: boolean; readonly latency: boolean }, ctx: ViewContext, name: RowName): Column[] {
  const { style } = ctx.theme;
  const ratios = shares(rows);
  const columns: readonly (Column | undefined)[] = [
    { head: ui({ en: "Model", es: "Modelo" }), cells: rows.map((row) => style.bold(name(row.ref, nameMax))), align: "left" },
    { head: ui({ en: "Role", es: "Rol" }), cells: rows.map((row) => style.info(usageRoleLabel(row.role))), align: "left" },
    { head: ui({ en: "Req.", es: "Pet." }), cells: rows.map((row) => count(row.requests)), align: "right" },
    { head: ui({ en: "Tokens", es: "Tokens" }), cells: rows.map((row) => uiFormat({ en: "{i}/{o}", es: "{i}/{o}" }, { i: compact(row.promptTokens), o: compact(row.completionTokens) })), align: "right" },
    detail.latency
      ? { head: ui({ en: "Latency", es: "Latencia" }), cells: rows.map((row) => (row.requests > 0 ? elapsed(Math.round(row.totalLatencyMs / row.requests)) : ui({ en: "0 s", es: "0 s" }))), align: "right" }
      : undefined,
    { head: ui({ en: "Cost", es: "Coste" }), cells: rows.map((row) => (row.isFree ? style.success(ui({ en: "free", es: "gratis" })) : style.warning(label(`~${formatUsd(row.costUsd)}`, 14)))), align: "left" },
    detail.share
      ? { head: ui({ en: "Share", es: "Parte" }), cells: ratios.map((ratio) => shareCell(ratio, detail.barWidth, ctx)), align: "left" }
      : undefined,
  ];
  return columns.flatMap((column) => (column === undefined ? [] : [column]));
}

/** Most detail first; the first level that fits the width wins. */
const DETAIL_LEVELS = [
  { barWidth: 10, share: true, latency: true },
  { barWidth: 5, share: true, latency: true },
  { barWidth: 0, share: true, latency: true },
  { barWidth: 0, share: true, latency: false },
  { barWidth: 0, share: false, latency: false },
] as const;

function breakdownTable(rows: readonly ModelStatRow[], ctx: ViewContext, name: RowName): SafeText[] {
  for (const detail of DETAIL_LEVELS) {
    const columns = breakdownColumns(rows, MAX_MODEL_NAME, detail, ctx, name);
    if (tableWidth(columns) <= ctx.width) return tableLines(columns, ctx);
  }
  // The model name gives way down to MIN_MODEL_NAME; narrower terminals stack each model.
  const bare = { barWidth: 0, share: false, latency: false } as const;
  const full = breakdownColumns(rows, MAX_MODEL_NAME, bare, ctx, name);
  const nameMax = (full[0] ? columnWidth(full[0]) : MAX_MODEL_NAME) - (tableWidth(full) - ctx.width);
  if (nameMax >= MIN_MODEL_NAME) return tableLines(breakdownColumns(rows, nameMax, bare, ctx, name), ctx);
  return stackedLines(rows, ctx, name);
}

/** Narrow terminals: the model name, then its role, requests, tokens and cost on an indented line. */
function stackedLines(rows: readonly ModelStatRow[], ctx: ViewContext, name: RowName): SafeText[] {
  const { style } = ctx.theme;
  const deeper = joinSafe([INDENT(), spaces(2)]);
  return rows.flatMap((row) => [
    ...indented(style.bold(name(row.ref, MAX_MODEL_NAME)), ctx),
    ...indented(dotted([
      style.info(usageRoleLabel(row.role)),
      uiFormat({ en: "{n} req.", es: "{n} pet." }, { n: count(row.requests) }),
      uiFormat({ en: "{i}/{o} tok", es: "{i}/{o} tok" }, { i: compact(row.promptTokens), o: compact(row.completionTokens) }),
      row.isFree ? style.success(ui({ en: "free", es: "gratis" })) : style.warning(label(`~${formatUsd(row.costUsd)}`, 14)),
    ]), ctx, deeper),
  ]);
}

function breakdownLines(stats: SessionStatsSnapshot, ctx: ViewContext, name: RowName): SafeText[] {
  const title = heading(ui({ en: "Breakdown by model", es: "Desglose por modelo" }), ctx);
  if (stats.byModel.length === 0) return [...title, ...indented(ctx.theme.style.textMuted(ui({ en: "No model requests yet this session.", es: "Aún no hay peticiones en esta sesión." })), ctx)];
  return [...title, ...breakdownTable(stats.byModel.slice(0, 8), ctx, name)];
}
