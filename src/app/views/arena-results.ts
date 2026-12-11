/**
 * What `freevibe arena` prints when every lane is done (design "Terminal"): a podium of the best three,
 * a table with every figure, what did not go to plan (another model answering, errors, refused commands,
 * the cap), each copy's folder and the commands to open, vote and see the history. In line mode (--plain,
 * pipes) the podium becomes a ranked list, so screen readers get the same facts without box art.
 */
import type { ArenaResult, LaneResult } from "../../arena/types.js";
import { joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { repeatGlyph, spaces, type Theme } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { padCells, truncateCells } from "../../tui/wrap.js";
import {
  capUsd, checkText, filesSummary, fitModel, laneMarker, laneStyle, mismatchText, place, rankLanes, statusText, stopReasonText, stopwatch, usd,
} from "./arena-format.js";
import { compact, dotted, heading, indented, label, localized, shortFolder, SPACE, type ViewContext } from "./format.js";

const PODIUM_HEIGHTS: readonly number[] = [3, 2, 1];
const PODIUM_COLUMN_MAX = 30;
const INDENT_WIDTH = 3;

function centre(text: SafeText, width: number, theme: Theme): SafeText {
  const cut = truncateCells(text, width, theme);
  const left = Math.max(0, Math.floor((width - textWidth(cut)) / 2));
  return padCells(joinSafe([spaces(left), cut]), width);
}

function laneFigures(result: LaneResult, theme: Theme): SafeText {
  return dotted([theme.style.bold(usd(result.costUsd)), stopwatch(result.ms), result.status === "finished" ? undefined : statusText(result.status, theme, 0)]);
}

/** The best three on steps: 2nd, 1st, 3rd, each named above its step, painted in its lane colour. */
function podiumLines(ranked: readonly LaneResult[], ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const top = ranked.slice(0, 3);
  const order = top.length === 1 ? [0] : top.length === 2 ? [1, 0] : [1, 0, 2];
  const gap = 2;
  const columnWidth = Math.max(8, Math.min(PODIUM_COLUMN_MAX, Math.floor((ctx.width - INDENT_WIDTH - gap * (order.length - 1)) / order.length)));
  const tallest = PODIUM_HEIGHTS[0] ?? 3;
  const columns = order.map((index) => {
    const result = top[index];
    if (result === undefined) return [];
    const paint = laneStyle(result.lane, theme);
    const height = PODIUM_HEIGHTS[index] ?? 1;
    const winner = index === 0;
    const title = winner ? theme.style.bold(theme.style.accent(joinSafe([theme.glyph.score, SPACE(), place(1), SPACE(), theme.glyph.score]))) : theme.style.bold(place(index + 1));
    const labels = [title, theme.style.bold(paint(fitModel(result.model, columnWidth, theme, ranked.map((item) => item.model)))), laneFigures(result, theme)].map((text) => centre(text, columnWidth, theme));
    const step = joinSafe([SPACE(), paint(repeatGlyph(theme.glyph.barFull, columnWidth - 2)), SPACE()]);
    return [...Array.from({ length: tallest - height }, () => spaces(columnWidth)), ...labels, ...Array.from({ length: height }, () => step)];
  });
  const rows = Math.max(0, ...columns.map((column) => column.length));
  return Array.from({ length: rows }, (_, row) => truncateCells(joinSafe([spaces(INDENT_WIDTH), joinSafe(columns.map((column) => column[row] ?? spaces(columnWidth)), spaces(gap))]), ctx.width, theme));
}

/** Every lane stopped or failed: no podium and no places, only this line. */
function noWinnerLines(ctx: ViewContext): SafeText[] {
  return indented(ctx.theme.style.warning(joinSafe([ctx.theme.glyph.warn, SPACE(), ui({ en: "No lane finished: there is no winner.", es: "Ningún carril terminó: no hay ganador." })])), ctx);
}

/** Line mode: the ranking as one line per lane (a dash for the place when no lane finished). */
function rankedLines(ranked: readonly LaneResult[], ctx: ViewContext, winner: boolean): SafeText[] {
  const { theme } = ctx;
  return ranked.map((result, index) => truncateCells(joinSafe([
    spaces(INDENT_WIDTH),
    theme.style.bold(winner ? place(index + 1) : ui({ en: "-", es: "-" })), SPACE(),
    uiFormat({ en: "lane {n}", es: "carril {n}" }, { n: result.lane }), SPACE(),
    theme.style.bold(label(result.model, 120)), ui({ en: " · ", es: " · " }),
    dotted([statusText(result.status, theme, 0), usd(result.costUsd), stopwatch(result.ms), checkText(result, theme)]),
  ]), ctx.width * 4, theme));
}

/* ───────────────────────── The table ───────────────────────── */

interface Column {
  readonly title: SafeText;
  readonly cells: readonly SafeText[];
  /** Dropped first when the table is too wide (higher goes first); 0 never goes. */
  readonly drop: number;
  readonly right?: boolean;
  /** The model column, which shrinks before any column is dropped. */
  readonly model?: boolean;
}

const MODEL_COLUMN_MIN = 16;
/** The table's model column starts at this width (the copies list below has the full names). */
const MODEL_COLUMN_START = 28;

function tableColumns(ranked: readonly LaneResult[], theme: Theme, modelWidth: number = Number.POSITIVE_INFINITY): Column[] {
  return [
    { title: ui({ en: "#", es: "#" }), cells: ranked.map((_, index) => safeNumber(index + 1)), drop: 0, right: true },
    { title: ui({ en: "Lane", es: "Carril" }), cells: ranked.map((result) => laneMarker(result.lane, theme)), drop: 0 },
    { title: ui({ en: "Model", es: "Modelo" }), cells: ranked.map((result) => fitModel(result.model, modelWidth, theme, ranked.map((item) => item.model))), drop: 0, model: true },
    { title: ui({ en: "Status", es: "Estado" }), cells: ranked.map((result) => statusText(result.status, theme, 0)), drop: 0 },
    { title: ui({ en: "Cost", es: "Coste" }), cells: ranked.map((result) => theme.style.bold(usd(result.costUsd))), drop: 0, right: true },
    { title: ui({ en: "Time", es: "Tiempo" }), cells: ranked.map((result) => stopwatch(result.ms)), drop: 0, right: true },
    { title: ui({ en: "Req", es: "Pet." }), cells: ranked.map((result) => safeNumber(result.requests)), drop: 3, right: true },
    { title: ui({ en: "Tokens in/out", es: "Tokens ent./sal." }), cells: ranked.map((result) => joinSafe([compact(result.promptTokens), ui({ en: " / ", es: " / " }), compact(result.completionTokens)])), drop: 4, right: true },
    { title: ui({ en: "Files", es: "Archivos" }), cells: ranked.map((result) => filesSummary(result, theme)), drop: 2 },
    ...(ranked.some((result) => result.check !== undefined)
      ? [{ title: ui({ en: "Check", es: "Comprob." }), cells: ranked.map((result) => checkText(result, theme, true)), drop: 1 }]
      : []),
  ];
}

const columnWidth = (column: Column): number => Math.max(textWidth(column.title), ...column.cells.map((cell) => textWidth(cell)));
const tableWidth = (columns: readonly Column[]): number => INDENT_WIDTH + columns.reduce((sum, column) => sum + columnWidth(column), 0) + 2 * Math.max(0, columns.length - 1);

/** Keeps the columns of drop level ≤ `level`. */
const keepUpTo = (columns: readonly Column[], level: number): readonly Column[] => columns.filter((column) => column.drop <= level);

/**
 * The table for `width`: the model column shrinks first (down to MODEL_COLUMN_MIN), and only when that is
 * not enough the least useful columns go (tokens, then requests, files, the check).
 */
function fitTable(ranked: readonly LaneResult[], theme: Theme, width: number): readonly Column[] {
  const levels = [...new Set(tableColumns(ranked, theme).map((column) => column.drop))].sort((a, b) => b - a);
  for (const level of levels) {
    const columns = keepUpTo(tableColumns(ranked, theme, MODEL_COLUMN_START), level);
    const over = tableWidth(columns) - width;
    if (over <= 0) return columns;
    const model = columns.find((column) => column.model === true);
    const shrunk = model === undefined ? MODEL_COLUMN_MIN - 1 : columnWidth(model) - over;
    if (shrunk >= MODEL_COLUMN_MIN) return keepUpTo(tableColumns(ranked, theme, shrunk), level);
  }
  return keepUpTo(tableColumns(ranked, theme, MODEL_COLUMN_MIN), 0);
}

function tableLines(ranked: readonly LaneResult[], ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const columns = fitTable(ranked, theme, ctx.width);
  const widths = columns.map(columnWidth);
  const cell = (text: SafeText, index: number): SafeText => {
    const width = widths[index] ?? 0;
    if (columns[index]?.right !== true) return padCells(text, width);
    return joinSafe([spaces(width - textWidth(text)), text]);
  };
  const row = (cells: readonly SafeText[]): SafeText => truncateCells(joinSafe([spaces(INDENT_WIDTH), joinSafe(cells.map(cell), spaces(2))]), ctx.width, theme);
  return [
    row(columns.map((column) => theme.style.textMuted(column.title))),
    ...ranked.map((_, index) => row(columns.map((column) => column.cells[index] ?? spaces(0)))),
  ];
}

/* ───────────────────────── Notes, copies, next steps ───────────────────────── */

function noteLines(result: ArenaResult, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const { style, glyph } = theme;
  const lead = (lane: LaneResult): SafeText => joinSafe([laneMarker(lane.lane, theme), SPACE()]);
  const stop = result.stoppedBy === "cap"
    ? [style.warning(joinSafe([glyph.warn, SPACE(), uiFormat({ en: "The arena cap ({c}) was reached, so every lane was stopped. A request already running was still paid.", es: "Se alcanzó el tope de la arena ({c}) y se pararon todos los carriles. Una petición que ya estaba en curso se pagó igualmente." }, { c: capUsd(result.capUsd) })]))]
    : result.stoppedBy === "user"
      ? [style.warning(joinSafe([glyph.warn, SPACE(), ui({ en: "You stopped the run; the results so far are saved.", es: "Has parado la carrera; los resultados hasta ese momento están guardados." })]))]
      : [];
  const perLane = result.lanes.flatMap((lane) => [
    ...(mismatchText(lane, theme) !== undefined ? [joinSafe([lead(lane), mismatchText(lane, theme) ?? spaces(0)])] : []),
    ...(lane.error !== undefined ? [joinSafe([lead(lane), style.danger(joinSafe([glyph.fail, SPACE(), localized(lane.error.message)]))])] : []),
    ...(lane.status !== "finished" && lane.error === undefined ? [joinSafe([lead(lane), style.textMuted(stopReasonText(lane.stopReason))])] : []),
    ...(lane.refused.length > 0 ? [joinSafe([lead(lane), style.textMuted(uiFormat({ en: "not allowed: {list}", es: "no permitido: {list}" }, { list: label(lane.refused.join(", "), 200) }))])] : []),
  ]);
  return [...stop, ...perLane].flatMap((line) => indented(line, ctx));
}

function copyLines(ranked: readonly LaneResult[], ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  return ranked.flatMap((lane) => indented(joinSafe([
    laneMarker(lane.lane, theme), spaces(2), shortFolder(lane.copyPath),
    ...(lane.preview !== undefined ? [theme.style.textMuted(uiFormat({ en: "  · preview {p}", es: "  · vista previa {p}" }, { p: label(lane.preview, 40) }))] : []),
  ]), ctx));
}

/**
 * The hints name a lane worth opening: the best one that finished or left a page to preview. `judgeHint`
 * adds the AI judge (the race passes it when no judge ran already).
 */
function nextLines(runId: string, ranked: readonly LaneResult[], ctx: ViewContext, judgeHint: boolean): SafeText[] {
  const { theme } = ctx;
  const id = label(runId, 40);
  const best = ranked.find((lane) => lane.status === "finished" || lane.preview !== undefined);
  const commands: readonly (readonly [SafeText, SafeText])[] = [
    ...(best === undefined ? [] : [
      [uiFormat({ en: "freevibe arena open {id} {n}", es: "freevibe arena open {id} {n}" }, { id, n: best.lane }), ui({ en: "preview a result", es: "abre un resultado" })] as const,
      [uiFormat({ en: "freevibe arena vote {id} {n}", es: "freevibe arena vote {id} {n}" }, { id, n: best.lane }), ui({ en: "pick the winner", es: "elige el ganador" })] as const,
    ]),
    ...(judgeHint && best !== undefined ? [[uiFormat({ en: "freevibe arena judge {id}", es: "freevibe arena judge {id}" }, { id }), ui({ en: "ask an AI which is best and why", es: "pregunta a una IA cuál es mejor y por qué" })] as const] : []),
    [ui({ en: "freevibe arena history", es: "freevibe arena history" }), ui({ en: "runs and leaderboard", es: "historial y clasificación" })],
  ];
  const width = Math.max(...commands.map(([command]) => textWidth(command)));
  return commands.map(([command, why]) => truncateCells(joinSafe([spaces(INDENT_WIDTH + 2), padCells(theme.style.accent(command), width), spaces(3), theme.style.textMuted(why)]), Math.max(ctx.width, INDENT_WIDTH + 2 + width), theme));
}

function section(title: SafeText, ctx: ViewContext): SafeText {
  return joinSafe([spaces(INDENT_WIDTH), ctx.theme.style.bold(title)]);
}

export function arenaResultLines(result: ArenaResult, ctx: ViewContext, options: { readonly judgeHint?: boolean } = {}): SafeText[] {
  const ranked = rankLanes(result.lanes);
  const plain = ctx.theme.options.plain === true;
  const winner = ranked.some((lane) => lane.status === "finished");
  const podium = winner ? podiumLines(ranked, ctx) : noWinnerLines(ctx);
  const total = joinSafe([ctx.theme.style.bold(usd(result.totalCostUsd)), ctx.theme.style.textMuted(uiFormat({ en: " spent in total · {t}", es: " gastados en total · {t}" }, { t: stopwatch(result.endedAt - result.startedAt) }))]);
  const notes = noteLines(result, ctx);
  return [
    ...heading(uiFormat({ en: "Arena results · {id}", es: "Resultados de la arena · {id}" }, { id: label(result.runId, 40) }), ctx),
    joinSafe([spaces(INDENT_WIDTH), total]),
    spaces(0),
    ...(plain ? [...(winner ? [] : noWinnerLines(ctx)), ...rankedLines(ranked, ctx, winner)] : [...podium, spaces(0), ...tableLines(ranked, ctx)]),
    ...(notes.length > 0 ? [spaces(0), ...notes] : []),
    spaces(0),
    section(ui({ en: "Copies (each model's work, your project is untouched)", es: "Copias (el trabajo de cada modelo; tu proyecto no se toca)" }), ctx),
    ...copyLines(ranked, ctx),
    spaces(0),
    section(ui({ en: "Next", es: "Siguiente" }), ctx),
    ...nextLines(result.runId, ranked, ctx, options.judgeHint === true),
  ];
}
