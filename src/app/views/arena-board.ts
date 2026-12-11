/**
 * The arena's live board (design "Terminal"): a header with the task, the elapsed time and the total
 * cost against the cap, then one lane per model with its coloured marker, status, a big $ counter, a
 * cost bar scaled to the most expensive lane, tokens, requests, time, share of the spend and what it is
 * doing now. Pure: the caller redraws it about 8 times a second in the live region.
 *
 * Layout tiers, so the block always fits the terminal: big three-row counters when the terminal is wide
 * (100+ columns), tall enough and Unicode; otherwise two rows per lane, with a blank row between lanes
 * only when there is room.
 */
import type { ArenaSnapshot, ArenaStop, LaneState } from "../../arena/types.js";
import { joinSafe, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { rule, spaces, type Theme } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { padCells, truncateCells } from "../../tui/wrap.js";
import { bigMoney, bigWidth, BIG_ROWS, moneyFigure } from "./arena-digits.js";
import {
  activityText, bar, capUsd, cheapestLanes, fitModel, isWorking, laneMarker, laneMs, laneStyle, mismatchText, modelLabel, percent,
  statusMark, statusText, stopwatch, usd,
} from "./arena-format.js";
import { compact, dotted, label, localized, SPACE, type ViewContext } from "./format.js";

export interface BoardModel {
  readonly task: string;
  readonly startedAt: number;
  readonly capUsd: number;
  readonly totalCostUsd: number;
  readonly lanes: readonly LaneState[];
  readonly stoppedBy?: ArenaStop;
  /** Every lane is done and the run is saved. */
  readonly done: boolean;
  /** The user pressed Ctrl+C: lanes are ending their current request. */
  readonly stopping: boolean;
  /** When the run ended (the header clock stops there). */
  readonly endedAt?: number;
}

export interface BoardOptions {
  /** Spinner frame counter (the caller increments it every redraw). */
  readonly frame: number;
  /** Terminal rows: the block must stay under `rows − 1`. */
  readonly rows: number;
}

export function boardModel(snapshot: ArenaSnapshot, stopping: boolean): BoardModel {
  return {
    task: snapshot.spec.task,
    startedAt: snapshot.startedAt,
    capUsd: snapshot.capUsd,
    totalCostUsd: snapshot.totalCostUsd,
    lanes: snapshot.lanes,
    done: snapshot.result !== undefined,
    stopping,
    ...(snapshot.stoppedBy !== undefined ? { stoppedBy: snapshot.stoppedBy } : {}),
    ...(snapshot.result !== undefined ? { endedAt: snapshot.result.endedAt } : {}),
  };
}

const HEADER_ROWS = 3;
const FOOTER_ROWS = 2;
/** Terminal columns from which the big counters are used (the view gets columns − 1). */
const BIG_MIN_WIDTH = 100;
const TASK_MAX = 400;

/** Left and right parts on one row: the left is cut so the right always shows. */
function spread(left: SafeText, right: SafeText, width: number, theme: Theme): SafeText {
  const room = Math.max(1, width - textWidth(right) - 2);
  const head = truncateCells(left, room, theme);
  return joinSafe([head, spaces(width - textWidth(head) - textWidth(right)), right]);
}

function costPaint(ratio: number, theme: Theme): (text: SafeText) => SafeText {
  if (ratio >= 0.9) return theme.style.danger;
  if (ratio >= 0.7) return theme.style.warning;
  return theme.style.accent;
}

function laneCounts(lanes: readonly LaneState[], theme: Theme): SafeText {
  const working = lanes.filter((lane) => isWorking(lane.status)).length;
  const finished = lanes.filter((lane) => lane.status === "finished").length;
  const other = lanes.length - working - finished;
  return theme.style.textMuted(dotted([
    working > 0 ? uiFormat({ en: "{n} working", es: "{n} trabajando" }, { n: working }) : undefined,
    finished === 1 ? ui({ en: "1 finished", es: "1 terminado" }) : finished > 1 ? uiFormat({ en: "{n} finished", es: "{n} terminados" }, { n: finished }) : undefined,
    other === 1 ? ui({ en: "1 stopped", es: "1 parado" }) : other > 1 ? uiFormat({ en: "{n} stopped", es: "{n} parados" }, { n: other }) : undefined,
  ]));
}

function headerLines(model: BoardModel, ctx: ViewContext, frame: number): SafeText[] {
  const { theme, width } = ctx;
  const { style, glyph } = theme;
  const title = joinSafe([SPACE(), style.accent(glyph.mark), style.bold(ui({ en: "freevibe arena", es: "freevibe arena" })), spaces(2), style.textMuted(label(`"${model.task}"`, TASK_MAX))]);
  const clock = stopwatch((model.endedAt ?? ctx.now) - model.startedAt);
  const mark = model.done ? (endedClean(model) ? style.success(glyph.ok) : style.warning(glyph.warn)) : statusMark("running", theme, frame);
  const first = spread(title, joinSafe([mark, SPACE(), style.bold(clock), SPACE()]), width, theme);

  const ratio = model.capUsd > 0 ? model.totalCostUsd / model.capUsd : 0;
  const capLine = model.capUsd > 0
    ? joinSafe([
        style.bold(costPaint(ratio, theme)(usd(model.totalCostUsd))), SPACE(),
        style.textMuted(uiFormat({ en: "of {c} cap", es: "de {c} de tope" }, { c: capUsd(model.capUsd) })), spaces(2),
        bar(ratio, Math.max(6, Math.min(30, Math.floor(width / 5))), theme, costPaint(ratio, theme)), SPACE(),
        style.textMuted(percent(ratio)),
      ])
    : joinSafe([style.bold(style.success(usd(model.totalCostUsd))), SPACE(), style.textMuted(ui({ en: "cap $0: free models only", es: "tope $0: solo modelos gratis" }))]);
  const right = model.stoppedBy === "cap"
    ? style.danger(joinSafe([glyph.warn, SPACE(), ui({ en: "cap reached: every lane stopped", es: "tope alcanzado: carriles parados" })]))
    : laneCounts(model.lanes, theme);
  const second = spread(joinSafe([spaces(3), capLine]), joinSafe([right, SPACE()]), width, theme);
  return [first, second, rule(width, theme)];
}

/** Rows under a lane for a mismatch or an error (they never hide). */
function laneNotes(lane: LaneState, ctx: ViewContext, indent: number): SafeText[] {
  const { theme } = ctx;
  const notes = [
    mismatchText(lane, theme),
    lane.error !== undefined ? theme.style.danger(joinSafe([theme.glyph.fail, SPACE(), localized(lane.error.message)])) : undefined,
  ];
  return notes.flatMap((note) => (note === undefined ? [] : [truncateCells(joinSafe([spaces(indent), note]), ctx.width, theme)]));
}

function laneStats(lane: LaneState, total: number, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  const share = total > 0 && lane.costUsd > 0 ? uiFormat({ en: "{p} of spend", es: "{p} del gasto" }, { p: percent(lane.costUsd / total) }) : undefined;
  return style.textMuted(dotted([
    uiFormat({ en: "{n} in", es: "{n} ent." }, { n: compact(lane.promptTokens) }),
    uiFormat({ en: "{n} out", es: "{n} sal." }, { n: compact(lane.completionTokens) }),
    lane.requests === 1 ? ui({ en: "1 req", es: "1 pet." }) : uiFormat({ en: "{n} req", es: "{n} pet." }, { n: lane.requests }),
    stopwatch(laneMs(lane, ctx.now)),
    share,
  ]));
}

function cheapTag(cheapest: boolean, theme: Theme): SafeText {
  return cheapest ? theme.style.success(joinSafe([theme.glyph.score, SPACE(), ui({ en: "cheapest", es: "más barato" })])) : spaces(0);
}

interface LaneFrame {
  readonly maxCost: number;
  readonly total: number;
  readonly cheapest: ReadonlySet<number>;
  readonly frame: number;
  /** Every lane's model, so a shortened name stays unique. */
  readonly models: readonly string[];
}

const ratioOf = (cost: number, max: number): number => (max > 0 ? cost / max : 0);

/* ───────────────────────── Compact lanes (two rows) ───────────────────────── */

const LEAD = 5;
const STATUS_WIDTH = 12;
const COST_WIDTH = 8;
const TAG_WIDTH = 12;
const MIN_BAR = 6;
/** The model column takes at most this share of a compact row, so the cost bar keeps room. */
const NAME_SHARE = 0.3;
const NAME_MAX = 32;

function compactLane(lane: LaneState, ctx: ViewContext, facts: LaneFrame, nameWidth: number): SafeText[] {
  const { theme, width } = ctx;
  const paint = laneStyle(lane.lane, theme);
  const barWidth = Math.max(MIN_BAR, width - LEAD - nameWidth - 2 - STATUS_WIDTH - 2 - COST_WIDTH - 1 - 1 - TAG_WIDTH);
  const first = joinSafe([
    SPACE(), laneMarker(lane.lane, theme), SPACE(),
    padCells(theme.style.bold(fitModel(lane.model, nameWidth, theme, facts.models)), nameWidth), spaces(2),
    padCells(statusText(lane.status, theme, facts.frame), STATUS_WIDTH), spaces(2),
    padCells(theme.style.bold(paint(usd(lane.costUsd))), COST_WIDTH), SPACE(),
    bar(ratioOf(lane.costUsd, facts.maxCost), barWidth, theme, paint), SPACE(),
    cheapTag(facts.cheapest.has(lane.lane), theme),
  ]);
  const second = joinSafe([spaces(LEAD), laneStats(lane, facts.total, ctx), spaces(3), activityText(lane.activity, theme)]);
  return [truncateCells(first, width, theme), truncateCells(second, width, theme), ...laneNotes(lane, ctx, LEAD)];
}

/* ───────────────────────── Big lanes (three rows, big $ counters) ───────────────────────── */

const BIG_LEFT_MIN = 26;
/** Cells before a big lane's model name: a space, the lane marker ("● 1") and a space. */
const LANE_TITLE_LEAD = 5;
const BIG_LEFT_MAX = 40;

function bigLane(lane: LaneState, ctx: ViewContext, facts: LaneFrame, leftWidth: number, figureWidth: number): SafeText[] {
  const { theme, width } = ctx;
  const paint = laneStyle(lane.lane, theme);
  const indent = spaces(LEAD);
  const left = [
    joinSafe([SPACE(), laneMarker(lane.lane, theme), SPACE(), theme.style.bold(fitModel(lane.model, Math.max(1, leftWidth - LANE_TITLE_LEAD), theme, facts.models))]),
    joinSafe([indent, statusText(lane.status, theme, facts.frame), theme.style.textMuted(ui({ en: " · ", es: " · " })), stopwatch(laneMs(lane, ctx.now))]),
    joinSafe([indent, activityText(lane.activity, theme)]),
  ].map((row) => padCells(truncateCells(row, leftWidth, theme), leftWidth));
  // A failed lane's counter is dimmed: its colour must not read as a live (or successful) figure.
  const moneyPaint = lane.status === "failed" ? theme.style.textMuted : (text: SafeText): SafeText => theme.style.bold(paint(text));
  const money = bigMoney(moneyFigure(lane.costUsd), theme, moneyPaint).map((row) => padCells(row, figureWidth));
  const rightWidth = Math.max(MIN_BAR, width - leftWidth - 2 - figureWidth - 3);
  const tag = cheapTag(facts.cheapest.has(lane.lane), theme);
  const share = facts.total > 0 && lane.costUsd > 0
    ? uiFormat({ en: "{p} of the spend", es: "{p} del gasto" }, { p: percent(lane.costUsd / facts.total) })
    : ui({ en: "nothing spent", es: "nada gastado" });
  const right = [
    joinSafe([bar(ratioOf(lane.costUsd, facts.maxCost), Math.max(MIN_BAR, rightWidth - TAG_WIDTH - 2), theme, paint), spaces(2), tag]),
    theme.style.textMuted(dotted([
      uiFormat({ en: "{n} tokens in", es: "{n} tokens ent." }, { n: compact(lane.promptTokens) }),
      uiFormat({ en: "{n} out", es: "{n} sal." }, { n: compact(lane.completionTokens) }),
      lane.requests === 1 ? ui({ en: "1 request", es: "1 petición" }) : uiFormat({ en: "{n} requests", es: "{n} peticiones" }, { n: lane.requests }),
    ])),
    theme.style.textMuted(share),
  ];
  const rows = Array.from({ length: BIG_ROWS }, (_, row) => truncateCells(joinSafe([left[row] ?? spaces(0), spaces(2), money[row] ?? spaces(0), spaces(3), right[row] ?? spaces(0)]), width, theme));
  return [...rows, ...laneNotes(lane, ctx, LEAD)];
}

/* ───────────────────────── The whole board ───────────────────────── */

/** The run ended on its own and some lane finished (not a stop, a cap, or every lane failing). */
const endedClean = (model: BoardModel): boolean => model.stoppedBy === undefined && model.lanes.some((lane) => lane.status === "finished");

function footerLines(model: BoardModel, ctx: ViewContext): SafeText[] {
  const { theme, width } = ctx;
  const { style, glyph } = theme;
  const hint = model.done
    ? endedClean(model)
      ? style.success(joinSafe([glyph.ok, SPACE(), ui({ en: "Every lane is done.", es: "Todos los carriles han terminado." })]))
      : style.warning(joinSafe([glyph.warn, SPACE(), ui({ en: "Stopped: the results are saved.", es: "Parado: los resultados están guardados." })]))
    : model.stopping
      ? style.warning(joinSafe([glyph.warn, SPACE(), ui({ en: "Stopping: each lane ends its current request, then the results are saved.", es: "Parando: cada carril acaba su petición y se guardan los resultados." })]))
      : style.textMuted(ui({ en: "Ctrl+C stops every lane (the results are still saved).", es: "Ctrl+C detiene todos los carriles (los resultados se guardan igual)." }));
  return [rule(width, theme), truncateCells(joinSafe([spaces(3), hint]), width, theme)];
}

type Tier = "big" | "spaced" | "tight";

function pickTier(model: BoardModel, ctx: ViewContext, rows: number): Tier {
  const notes = model.lanes.reduce((sum, lane) => sum + (lane.mismatch ? 1 : 0) + (lane.error !== undefined ? 1 : 0), 0);
  const room = Math.max(1, rows - 1) - HEADER_ROWS - FOOTER_ROWS - notes;
  const lanes = model.lanes.length;
  if (!ctx.theme.options.ascii && ctx.width + 1 >= BIG_MIN_WIDTH && lanes * (BIG_ROWS + 1) <= room) return "big";
  if (lanes * 3 <= room) return "spaced";
  return "tight";
}

export function arenaBoardLines(model: BoardModel, ctx: ViewContext, options: BoardOptions): SafeText[] {
  const { theme } = ctx;
  const maxCost = Math.max(0, ...model.lanes.map((lane) => lane.costUsd));
  const facts: LaneFrame = { maxCost, total: model.totalCostUsd, cheapest: cheapestLanes(model.lanes), frame: options.frame, models: model.lanes.map((lane) => lane.model) };
  const tier = pickTier(model, ctx, options.rows);
  const longest = Math.max(0, ...model.lanes.map((lane) => textWidth(modelLabel(lane.model))));
  const spacer = tier === "tight" ? [] : [spaces(0)];
  let body: SafeText[];
  if (tier === "big") {
    const leftWidth = Math.max(BIG_LEFT_MIN, Math.min(BIG_LEFT_MAX, longest + LEAD + 1));
    const figureWidth = 2 + Math.max(...model.lanes.map((lane) => bigWidth(moneyFigure(lane.costUsd))));
    body = model.lanes.flatMap((lane) => [...bigLane(lane, ctx, facts, leftWidth, figureWidth), ...spacer]);
  } else {
    const fixed = LEAD + 2 + STATUS_WIDTH + 2 + COST_WIDTH + 1 + 1 + TAG_WIDTH + MIN_BAR;
    const nameWidth = Math.max(10, Math.min(NAME_MAX, longest, Math.floor(ctx.width * NAME_SHARE), ctx.width - fixed));
    body = model.lanes.flatMap((lane) => [...compactLane(lane, ctx, facts, nameWidth), ...spacer]);
  }
  if (spacer.length > 0) body = [spaces(0), ...body.slice(0, -1)];
  return [...headerLines(model, ctx, options.frame), ...body, ...footerLines(model, { ...ctx, theme })];
}
