/**
 * The AI judge in the terminal (docs/superpowers/specs/2026-12-10-arena-judge-design.md, "Terminal"): the
 * plan line and the paid-judge questions before it runs, and the verdict after: the winner in its lane
 * colour with its score, the summary, then every other lane best score first with what it gets wrong.
 * Every text in a verdict was written by a model, so it is untrusted: it reaches the screen only through
 * label(), after its entry letters (`[A]`, "entry A", "entrada A") are turned back into lane numbers;
 * each lane also shows its letter, so a bare one the judge wrote can still be matched. Pure, like every view.
 */
import type { JudgeEstimate } from "../../arena/judge-model.js";
import type { CostEstimate } from "../../arena/models.js";
import { JUDGE_LINE_CHARS, JUDGE_SUMMARY_CHARS, type JudgeLane, type JudgeVerdict, type RunRecord } from "../../arena/types.js";
import { tr } from "../../lib/lang.js";
import { joinSafe, safeNumber, ui, uiFormat, type SafeText } from "../../lib/safe-text.js";
import { spaces } from "../../tui/theme.js";
import { capUsd, fitModel, laneMarker, laneStyle, usd } from "./arena-format.js";
import { confirmQuestion, needsYesText } from "./arena-plan.js";
import { dotted, heading, indented, label, MAX_MODEL, SPACE, type ViewContext } from "./format.js";

const INDENT_WIDTH = 3;
/** Strengths and problems hang under their lane line. */
const ITEM_INDENT = 5;
const MODEL_WIDTH = 40;

/** What the judge will cost, as the plan and the questions show it. */
export interface JudgePlan {
  readonly model: string;
  readonly estimate: JudgeEstimate;
  /** The judge's spend ceiling. */
  readonly capUsd: number;
  /** Entries it reads (known for a saved run; absent before a race). */
  readonly entries?: number;
  /** The judge model of the verdict this run already has: the new one replaces it. */
  readonly replaces?: string;
}

/** Most the judge can spend: its worst case, never more than its cap (judgeRun refuses a prompt over it). */
export const judgeWorstUsd = (plan: Pick<JudgePlan, "estimate" | "capUsd">): number => Math.min(plan.estimate.worstCaseUsd, plan.capUsd);

/** Whether the judge can cost anything, so it must be confirmed like a paid race. */
export const judgeIsPaid = (plan: Pick<JudgePlan, "estimate" | "capUsd">): boolean => !plan.estimate.isFree && judgeWorstUsd(plan) > 0;

function priceText(plan: JudgePlan): SafeText {
  if (plan.estimate.isFree) return ui({ en: "free", es: "gratis" });
  return uiFormat({ en: "up to {c} (cap {cap})", es: "hasta {c} (tope {cap})" }, { c: usd(judgeWorstUsd(plan)), cap: capUsd(plan.capUsd) });
}

/** `freevibe arena judge`: "AI judge: model · reads 2 results, about 1,234 tokens · up to $0.0123 (cap $0.25)". */
export function judgePlanLines(plan: JudgePlan, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const tokens = safeNumber(plan.estimate.promptTokens);
  const reads = plan.entries === undefined
    ? undefined
    : plan.entries === 1
      ? uiFormat({ en: "reads 1 result, about {t} tokens", es: "lee 1 resultado, unos {t} tokens" }, { t: tokens })
      : uiFormat({ en: "reads {n} results, about {t} tokens", es: "lee {n} resultados, unos {t} tokens" }, { n: plan.entries, t: tokens });
  const price = plan.estimate.isFree ? theme.style.success(priceText(plan)) : theme.style.bold(priceText(plan));
  const line = joinSafe([theme.style.bold(ui({ en: "AI judge:", es: "Juez IA:" })), SPACE(), dotted([theme.style.bold(label(plan.model, MAX_MODEL)), reads, price])]);
  const replaces = plan.replaces === undefined
    ? []
    : indented(theme.style.warning(uiFormat({ en: "This run already has a verdict from {m}: the new one replaces it.", es: "Esta carrera ya tiene un veredicto de {m}: el nuevo lo sustituye." }, { m: label(plan.replaces, MAX_MODEL) })), ctx);
  return [...indented(line, ctx), ...replaces];
}

/** The race's plan: the judge that reads the entries once the race ends. */
export function raceJudgePlanLines(plan: JudgePlan, ctx: ViewContext): SafeText[] {
  const { theme } = ctx;
  const price = plan.estimate.isFree ? theme.style.success(priceText(plan)) : theme.style.bold(priceText(plan));
  const line = joinSafe([theme.style.bold(ui({ en: "AI judge after the race:", es: "Juez IA al terminar:" })), SPACE(), dotted([theme.style.bold(label(plan.model, MAX_MODEL)), price])]);
  return [
    ...indented(line, ctx),
    ...indented(theme.style.textMuted(ui({ en: "It reads each model's code and check output, not the page in a browser. If reading them would cost more than its cap, it is skipped.", es: "Lee el código y la salida de la comprobación de cada modelo; no ve la página en el navegador. Si leerlos costara más que su tope, no se juzga." })), ctx),
  ];
}

/** The question before a paid judge of a saved run. */
export function judgeConfirmQuestion(plan: JudgePlan): SafeText {
  return uiFormat({ en: "Judge it? It can cost up to {c}.", es: "¿Lo juzgamos? Puede costar hasta {c}." }, { c: usd(judgeWorstUsd(plan)) });
}

/** Why a paid judge did not run without a terminal to ask in. */
export function judgeNeedsYesText(plan: JudgePlan): SafeText {
  return uiFormat({
    en: "The AI judge costs money (up to {c}) and there is no terminal to ask in. Add --yes to judge anyway.",
    es: "El juez IA cuesta dinero (hasta {c}) y no hay terminal para preguntar. Añade --yes para juzgar igualmente.",
  }, { c: usd(judgeWorstUsd(plan)) });
}

/** The race's one question when the judge is paid: the race's own question, or the judge alone when the models are free. */
export function raceJudgeQuestion(race: CostEstimate, plan: JudgePlan): SafeText {
  const judge = usd(judgeWorstUsd(plan));
  if (race.needsConfirmation) return joinSafe([confirmQuestion(race), SPACE(), uiFormat({ en: "The AI judge after it can cost up to {c} more.", es: "Después, el juez IA puede costar hasta {c} más." }, { c: judge })]);
  return uiFormat({ en: "Start? The models are free; the AI judge after the race can cost up to {c}.", es: "¿Empezar? Los modelos son gratis; el juez IA del final puede costar hasta {c}." }, { c: judge });
}

/** Why a race with a paid judge did not start without a terminal to ask in. */
export function raceJudgeNeedsYesText(race: CostEstimate, plan: JudgePlan): SafeText {
  const judge = usd(judgeWorstUsd(plan));
  if (!race.needsConfirmation) {
    return uiFormat({
      en: "The AI judge after the race costs money (up to {c}) and there is no terminal to ask in. Add --yes to start anyway.",
      es: "El juez IA del final cuesta dinero (hasta {c}) y no hay terminal para preguntar. Añade --yes para empezar igualmente.",
    }, { c: judge });
  }
  return joinSafe([needsYesText(race), SPACE(), uiFormat({ en: "The AI judge after it can cost up to {c} more.", es: "Después, el juez IA puede costar hasta {c} más." }, { c: judge })]);
}

/**
 * The judge's entry letters: `[B]` as the prompt asks, and "entry B" / "la entrada B" when it slipped
 * (the letter in capitals: a lone Spanish "a" is never a lane).
 */
export const JUDGE_LETTER_TAG = /\[([A-F])\]|\b(?:[Ee]ntry|ENTRY|[Ee]ntrada|ENTRADA)\s+([A-F])\b/gu;

/** "lane 2" for the judge's `[B]` or "entry B" (letters it was never told the lanes of); "Lane 2" opening a sentence. */
function untagged(raw: string, verdict: JudgeVerdict): string {
  return raw.replace(JUDGE_LETTER_TAG, (whole: string, tagged: string | undefined, bare: string | undefined, offset: number) => {
    const lane = verdict.lanes.find((item) => item.letter === (tagged ?? bare));
    if (lane === undefined) return whole;
    const name = tr({ en: `lane ${lane.lane}`, es: `carril ${lane.lane}` });
    const opens = raw.slice(0, offset).trim() === "" || /[.!?]\s*$/u.test(raw.slice(0, offset));
    return opens ? `${name.charAt(0).toUpperCase()}${name.slice(1)}` : name;
  });
}

interface Shown {
  readonly ctx: ViewContext;
  readonly verdict: JudgeVerdict;
  readonly modelOf: (lane: number) => string;
  readonly names: readonly string[];
}

/** A judge text: its letters mapped back to lanes, then cleaned and bounded like any untrusted label. */
const judgeText = (raw: string, shown: Shown, max: number): SafeText => label(untagged(raw, shown.verdict), max);

/** Rich: wrapped to the width under its indent. Line mode: one line per item, never wrapped. */
function block(text: SafeText, indent: number, ctx: ViewContext): SafeText[] {
  if (ctx.theme.options.plain === true) return [joinSafe([spaces(indent), text])];
  return indented(text, ctx, spaces(indent));
}

const score = (lane: JudgeLane): SafeText => uiFormat({ en: "{s}/10", es: "{s}/10" }, { s: lane.score });

/** "● 2 model (B)": the lane, its model, and the letter the judge knew it by. */
function laneName(lane: JudgeLane, shown: Shown): SafeText {
  const { theme } = shown.ctx;
  return joinSafe([
    laneMarker(lane.lane, theme), SPACE(), theme.style.bold(fitModel(shown.modelOf(lane.lane), MODEL_WIDTH, theme, shown.names)), SPACE(),
    theme.style.textMuted(uiFormat({ en: "({l})", es: "({l})" }, { l: label(lane.letter, 1) })),
  ]);
}

function itemLines(lane: JudgeLane, shown: Shown, strengths: boolean): SafeText[] {
  const { theme } = shown.ctx;
  const good = strengths ? lane.strengths.map((item) => joinSafe([theme.style.success(theme.glyph.ok), SPACE(), judgeText(item, shown, JUDGE_LINE_CHARS)])) : [];
  const bad = lane.problems.map((item) => joinSafe([theme.style.danger(theme.glyph.fail), SPACE(), judgeText(item, shown, JUDGE_LINE_CHARS)]));
  return [...good, ...bad].flatMap((line) => block(line, ITEM_INDENT, shown.ctx));
}

function winnerLines(winner: JudgeLane, shown: Shown): SafeText[] {
  const { theme } = shown.ctx;
  const paint = laneStyle(winner.lane, theme);
  const head = joinSafe([
    theme.style.bold(paint(theme.glyph.score)), SPACE(), theme.style.bold(ui({ en: "Best:", es: "Mejor:" })), SPACE(),
    dotted([laneName(winner, shown), theme.style.bold(paint(score(winner))), judgeText(winner.verdict, shown, JUDGE_LINE_CHARS)]),
  ]);
  return [
    ...block(head, INDENT_WIDTH, shown.ctx),
    ...block(judgeText(shown.verdict.summary, shown, JUDGE_SUMMARY_CHARS), ITEM_INDENT, shown.ctx),
    ...itemLines(winner, shown, true),
  ];
}

function noWinnerLines(shown: Shown): SafeText[] {
  const { theme } = shown.ctx;
  return [
    ...block(theme.style.warning(joinSafe([theme.glyph.warn, SPACE(), ui({ en: "No result is usable: the judge picked no winner.", es: "Ningún resultado sirve: el juez no elige ganador." })])), INDENT_WIDTH, shown.ctx),
    ...block(judgeText(shown.verdict.summary, shown, JUDGE_SUMMARY_CHARS), ITEM_INDENT, shown.ctx),
  ];
}

function otherLines(lanes: readonly JudgeLane[], shown: Shown): SafeText[] {
  const ranked = [...lanes].sort((a, b) => b.score - a.score || a.lane - b.lane);
  return ranked.flatMap((lane) => [
    ...block(dotted([laneName(lane, shown), shown.ctx.theme.style.bold(score(lane)), judgeText(lane.verdict, shown, JUDGE_LINE_CHARS)]), INDENT_WIDTH, shown.ctx),
    ...itemLines(lane, shown, false),
  ]);
}

function footLines(record: RunRecord, shown: Shown): SafeText[] {
  const { theme } = shown.ctx;
  const { verdict } = shown;
  const servedBy = verdict.servedBy !== verdict.model ? uiFormat({ en: "answered by {m}", es: "respondió {m}" }, { m: label(verdict.servedBy, MAX_MODEL) }) : undefined;
  return [
    ...block(theme.style.textMuted(ui({ en: "The judge read each model's code and check output; it did not see the page in a browser.", es: "El juez ha leído el código y la salida de la comprobación de cada modelo; no ha visto la página en el navegador." })), INDENT_WIDTH, shown.ctx),
    ...(verdict.truncated ? block(theme.style.textMuted(ui({ en: "Some results were too long: the judge read them cut short.", es: "Algunos resultados eran demasiado largos: el juez los leyó recortados." })), INDENT_WIDTH, shown.ctx) : []),
    ...block(dotted([joinSafe([theme.style.textMuted(ui({ en: "Judge cost:", es: "Coste del juez:" })), SPACE(), theme.style.bold(usd(verdict.costUsd))]), servedBy === undefined ? undefined : theme.style.textMuted(servedBy)]), INDENT_WIDTH, shown.ctx),
    // The lane is left for the user to fill: a command pre-filled with the judge's pick would cast it as their vote.
    ...block(theme.style.textMuted(uiFormat({ en: "You pick the winner: freevibe arena vote {id} <lane>", es: "Tú decides el ganador: freevibe arena vote {id} <carril>" }, { id: label(record.runId, 40) })), INDENT_WIDTH, shown.ctx),
  ];
}

/** The saved verdict on `record` (the lanes' models come from the record; the judge never saw them). */
export function arenaJudgeLines(record: RunRecord, verdict: JudgeVerdict, ctx: ViewContext): SafeText[] {
  const results = record.result?.lanes ?? [];
  const modelOf = (lane: number): string => results.find((item) => item.lane === lane)?.model ?? "?";
  const shown: Shown = { ctx, verdict, modelOf, names: verdict.lanes.map((lane) => modelOf(lane.lane)) };
  const winner = verdict.lanes.find((lane) => lane.lane === verdict.winner);
  const others = verdict.lanes.filter((lane) => lane !== winner);
  return [
    ...heading(uiFormat({ en: "AI judge · {m}", es: "Juez IA · {m}" }, { m: label(verdict.model, MAX_MODEL) }), ctx),
    ...(winner === undefined ? noWinnerLines(shown) : winnerLines(winner, shown)),
    ...(others.length > 0 ? [spaces(0), ...otherLines(others, shown)] : []),
    spaces(0),
    ...footLines(record, shown),
  ];
}
