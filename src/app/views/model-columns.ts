import type { LiveModelInfo } from "../../providers/live-catalog.js";
import { EMPTY_SAFE, joinSafe, ui, type SafeText } from "../../lib/safe-text.js";
import { spaces } from "../../tui/theme.js";
import { textWidth } from "../../tui/width.js";
import { truncateCells } from "../../tui/wrap.js";
import { CHEAP_MAX_OUTPUT_PER_1M } from "../model-recommendations.js";
import { compact, label, type ViewContext } from "./format.js";

/**
 * /modelo rows as fixed columns: name | context | in $ | out $ | ★score | tags. The right part has
 * the same width on every row, so the columns line up; narrow terminals drop columns from the right.
 */

export type ColumnLayout = "wide" | "medium" | "narrow";

const CONTEXT_W = 5;
const PRICE_W = 7;
const SCORE_W = 4;
const TAGS_W = 24;
/** Room for one tag ("se retira", "NUEVO") when the terminal is not wide. */
const TAGS_MEDIUM_W = 9;
const GAP = 1;
/** Box borders and the "› " marker around a row. */
const ROW_CHROME = 6;
const WIDE_MIN_INNER = 78;
const MEDIUM_MIN_INNER = 58;
/** Scores at or above this are shown in the success colour, above CAPABLE_SCORE in cyan. */
const TOP_SCORE = 50;
const CAPABLE_SCORE = 30;
const MID_OUTPUT = 16;

export function columnLayout(width: number): ColumnLayout {
  const inner = width - ROW_CHROME;
  if (inner >= WIDE_MIN_INNER) return "wide";
  return inner >= MEDIUM_MIN_INNER ? "medium" : "narrow";
}

function rightAligned(text: SafeText, width: number): SafeText {
  return joinSafe([spaces(Math.max(0, width - textWidth(text))), text]);
}

function leftAligned(text: SafeText, width: number, ctx: ViewContext): SafeText {
  const cut = truncateCells(text, width, ctx.theme);
  return joinSafe([cut, spaces(Math.max(0, width - textWidth(cut)))]);
}

/** "$0.075", "$2.50", "$15": short enough for a 7-cell column. */
export function priceText(perMillion: number): string {
  if (perMillion <= 0) return "0";
  if (perMillion < 0.1) return `$${Number(perMillion.toFixed(3))}`;
  if (perMillion < 10) return `$${perMillion.toFixed(2)}`;
  return `$${Number(perMillion.toFixed(1))}`;
}

function priceCell(model: LiveModelInfo, perMillion: number, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  if (model.isFree) return style.green(ui({ en: "free", es: "gratis" }));
  const text = label(priceText(perMillion), PRICE_W);
  if (model.outputPer1M <= CHEAP_MAX_OUTPUT_PER_1M) return text;
  return model.outputPer1M <= MID_OUTPUT ? style.yellow(text) : style.red(text);
}

/** ★ + score on the Artificial Analysis scale; dim when it is an estimate, "·" when unknown. */
export function scoreCell(model: Pick<LiveModelInfo, "coding" | "capabilitySource">, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  if (model.capabilitySource === "none") return style.dim(ui({ en: "·", es: "·" }));
  const text = label(`★${Math.round(model.coding)}`, SCORE_W);
  if (model.capabilitySource !== "measured" && model.capabilitySource !== "arena") return style.dim(text);
  if (model.coding >= TOP_SCORE) return style.green(text);
  return model.coding >= CAPABLE_SCORE ? style.cyan(text) : text;
}

export function tagsCell(model: LiveModelInfo, current: boolean, ctx: ViewContext): SafeText {
  const { style } = ctx.theme;
  const tags: SafeText[] = [
    ...(current ? [style.accent(ui({ en: "current", es: "actual" }))] : []),
    ...(model.isNew ? [style.accent(ui({ en: "NEW", es: "NUEVO" }))] : []),
    ...(model.expiresSoon ? [style.yellow(ui({ en: "retiring", es: "se retira" }))] : []),
    ...(model.reasoning ? [style.cyan(ui({ en: "reasons", es: "razona" }))] : []),
    ...(model.isFree ? [style.green(ui({ en: "free", es: "gratis" }))] : []),
  ];
  return joinSafe(tags, spaces(1));
}

function cells(layout: ColumnLayout, parts: { context: SafeText; input: SafeText; output: SafeText; score: SafeText; tags: SafeText }, ctx: ViewContext): SafeText {
  const gap = spaces(GAP);
  const context = rightAligned(parts.context, CONTEXT_W);
  const input = rightAligned(parts.input, PRICE_W);
  const output = rightAligned(parts.output, PRICE_W);
  const score = rightAligned(parts.score, SCORE_W);
  if (layout === "narrow") return joinSafe([output, gap, score]);
  if (layout === "medium") return joinSafe([context, gap, input, gap, output, gap, score, gap, leftAligned(parts.tags, TAGS_MEDIUM_W, ctx)]);
  return joinSafe([context, gap, input, gap, output, gap, score, spaces(2), leftAligned(parts.tags, TAGS_W, ctx)]);
}

/** The right-hand columns of one model row. Same width for every row of a layout. */
export function modelColumns(model: LiveModelInfo, layout: ColumnLayout, current: boolean, ctx: ViewContext): SafeText {
  return cells(layout, {
    context: model.contextLength ? ctx.theme.style.dim(compact(model.contextLength)) : ctx.theme.style.dim(ui({ en: "–", es: "–" })),
    input: priceCell(model, model.inputPer1M, ctx),
    output: priceCell(model, model.outputPer1M, ctx),
    score: scoreCell(model, ctx),
    tags: tagsCell(model, current, ctx),
  }, ctx);
}

/** The muted column titles that sit above the rows. */
export function modelColumnsHeader(layout: ColumnLayout, ctx: ViewContext): { readonly label: SafeText; readonly right: SafeText } {
  const { style } = ctx.theme;
  const right = cells(layout, {
    context: ui({ en: "ctx", es: "ctx" }),
    input: ui({ en: "in $/1M", es: "ent $/M" }),
    output: ui({ en: "out $", es: "sal $" }),
    score: ui({ en: "★", es: "★" }),
    tags: EMPTY_SAFE,
  }, ctx);
  return { label: style.muted(ui({ en: "Model", es: "Modelo" })), right: style.muted(right) };
}

function idTail(model: Pick<LiveModelInfo, "modelId">): string {
  return model.modelId.replace(/:free$/iu, "").split("/").at(-1) ?? model.modelId;
}

/**
 * Display names, with the id (or provider) added where two rows would otherwise read the same,
 * e.g. "DeepSeek V4 Flash · deepseek-v4-flash-0917".
 */
export function displayNames(models: readonly LiveModelInfo[]): ReadonlyMap<string, string> {
  const countBy = (keyOf: (model: LiveModelInfo) => string): Map<string, number> =>
    models.reduce((acc, model) => acc.set(keyOf(model), (acc.get(keyOf(model)) ?? 0) + 1), new Map<string, number>());
  const plain = (model: LiveModelInfo): string => model.displayName.toLowerCase();
  const withId = (model: LiveModelInfo): string => `${model.displayName} · ${idTail(model)}`;
  const names = countBy(plain);
  const ids = countBy((model) => withId(model).toLowerCase());
  return new Map(models.map((model) => {
    if ((names.get(plain(model)) ?? 0) <= 1) return [model.ref, model.displayName];
    if ((ids.get(withId(model).toLowerCase()) ?? 0) <= 1) return [model.ref, withId(model)];
    return [model.ref, `${withId(model)} · ${model.providerId}`];
  }));
}
