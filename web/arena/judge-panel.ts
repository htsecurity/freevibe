/**
 * The results page's «Juez IA» panel (judge-design "Web"): the judge model picker with what it can cost,
 * «Que lo juzgue una IA», the paid confirmation, a busy line while the judge reads, an error, and the
 * verdict card (the winner with ★ in its lane colour, the summary, each lane's score, verdict and
 * problems, the winner's strengths, the judge's model and cost). Plus the score chip each result card
 * shows. Every model string is plain text (`el` + textContent). page.ts owns the state and redraws only
 * this panel and the chips, so the previews keep running. The options mark the models that raced in this
 * run, each verdict lane shows the letter the judge knew it by, and the buttons, the busy line, the error
 * and the verdict heading have ids, so page.ts can put the keyboard focus back after a redraw.
 */
import { el, iconSpan } from "../dom.js";
import { t } from "../i18n.js";
import type { ArenaJudgeLaneWire, ArenaJudgeWire, ArenaLaneResultWire } from "../../src/web/protocol-arena.js";
import { judgeCost, judgeFits, judgeLaneOf, judgeLaneOrder, laneModelName, namedText, type JudgeChoices } from "./judge-format.js";
import { shortModel, usd, usdCap, usdUpTo } from "./model.js";
import { slotOf } from "./race.js";

/** The panel's id in the results; page.ts swaps it in place. */
export const JUDGE_PANEL_ID = "arena-judge";
/** Where page.ts puts the focus back after a redraw. */
export const JUDGE_FOCUS = {
  ask: "ar-judge-ask", yes: "ar-judge-yes", busy: "ar-judge-busy", error: "ar-judge-error", verdict: "ar-verdict-h", retry: "ar-judge-retry",
  loading: "ar-judge-loading", model: "ar-judge-model", none: "ar-judge-none",
} as const;

/** `checking`: a paid judge's first ask, before the server answered with its worst case (nothing runs yet). */
export type JudgePhase =
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  | { readonly kind: "confirm"; readonly worstUsd: number }
  | { readonly kind: "busy"; readonly since: number }
  | { readonly kind: "error"; readonly text: () => string };

export interface JudgePanelState {
  readonly choices: JudgeChoices | "loading" | "failed";
  readonly choice?: string;
  readonly phase: JudgePhase;
}

/** What the panel draws from and the owner's actions on it. */
export interface JudgeHooks {
  readonly state: JudgePanelState;
  readonly choose: (ref: string) => void;
  readonly ask: (confirmPaid: boolean) => void;
  readonly cancel: () => void;
  /** Loads the judge models again after the list failed. */
  readonly retry: () => void;
}

export interface JudgePanelContext extends JudgeHooks {
  readonly lanes: readonly ArenaLaneResultWire[];
  readonly verdict?: ArenaJudgeWire;
}

/** `12 s` since the judge was asked. */
export const judgeElapsed = (since: number, now: number): string => t("arJudgeElapsed", { s: Math.max(0, Math.floor((now - since) / 1_000)) });

function costText(choices: JudgeChoices, ref: string | undefined): string {
  const model = choices.judges.find((item) => item.ref === ref);
  if (model === undefined) return "";
  const cost = judgeCost(model, choices.capUsd);
  if (cost.kind === "over-cap") return t("arJudgeOverCap", { usd: usdCap(cost.capUsd) });
  return cost.kind === "free" ? t("arJudgeFree") : t("arJudgeUpTo", { usd: usdUpTo(cost.upToUsd) });
}

function picker(context: JudgePanelContext, choices: JudgeChoices, busy: boolean): HTMLElement {
  const raced = new Set(context.lanes.map((lane) => lane.model));
  const select = el("select", { id: JUDGE_FOCUS.model, disabled: busy }, choices.judges.map((model) => el("option", {
    value: model.ref, selected: model.ref === context.state.choice, disabled: !judgeFits(model, choices.capUsd),
    text: `${t("arJudgeOption", { name: model.name, provider: model.providerName, cost: costText(choices, model.ref) })}${raced.has(model.ref) ? ` · ${t("arJudgeRaced")}` : ""}`,
  })));
  select.addEventListener("change", () => context.choose(select.value));
  const ask = el("button", { type: "button", id: JUDGE_FOCUS.ask, className: "btn btn-primary ar-judge-ask", disabled: busy || context.state.choice === undefined, text: t(context.verdict !== undefined ? "arJudgeAgain" : "arJudgeAsk") });
  ask.addEventListener("click", () => context.ask(false));
  return el("div", { className: "ar-judge-controls" }, [
    el("div", { className: "ar-field ar-judge-field" }, [
      el("label", { className: "field-label", for: JUDGE_FOCUS.model, text: t("arJudgeModel") }),
      el("div", { className: "select-wrap" }, [select, iconSpan("chevron")]),
    ]),
    el("span", { className: "ar-judge-cost ar-money", text: costText(choices, context.state.choice) }),
    ask,
  ]);
}

function confirmBox(context: JudgePanelContext, worstUsd: number): HTMLElement {
  const yes = el("button", { type: "button", id: JUDGE_FOCUS.yes, className: "btn btn-primary", text: t("arJudgeConfirmYes") });
  const no = el("button", { type: "button", id: "ar-judge-no", className: "btn", text: t("arCancel") });
  yes.addEventListener("click", () => context.ask(true));
  no.addEventListener("click", context.cancel);
  // No focus of its own: page.ts moves it to «Sí» only when it was in the panel (or nowhere), never from
  // where the user went meanwhile, and never on a redraw (a language change).
  return el("div", { className: "ar-confirm", role: "alertdialog", "aria-labelledby": "ar-judge-confirm-h", "aria-describedby": "ar-judge-confirm-d" }, [
    el("h4", { id: "ar-judge-confirm-h", className: "ar-label", text: t("arJudgeConfirmTitle") }),
    el("p", { id: "ar-judge-confirm-d", text: t("arJudgeConfirmText", { usd: usdUpTo(worstUsd) }) }),
    el("div", { className: "ar-actions" }, [yes, no]),
  ]);
}

function phaseNode(context: JudgePanelContext): HTMLElement | undefined {
  const { phase } = context.state;
  switch (phase.kind) {
    case "idle": return undefined;
    case "checking": return el("p", { id: JUDGE_FOCUS.busy, tabindex: "-1", className: "ar-judge-busy ar-muted", text: t("arJudgeChecking") });
    case "confirm": return confirmBox(context, phase.worstUsd);
    case "busy": return el("p", { id: JUDGE_FOCUS.busy, tabindex: "-1", className: "ar-judge-busy" }, [
      el("span", { className: "ar-spinner", "aria-hidden": "true" }),
      el("span", { text: t("arJudgeBusy") }),
      el("span", { className: "ar-judge-clock ar-num ar-muted", dataset: { since: String(phase.since) }, text: judgeElapsed(phase.since, Date.now()) }),
    ]);
    case "error": return el("p", { id: JUDGE_FOCUS.error, tabindex: "-1", className: "banner ar-note", dataset: { tone: "error" }, text: phase.text() });
  }
}

function points(items: readonly string[], kind: "strength" | "problem", name: (text: string) => string): HTMLElement | false {
  return items.length > 0 && el("ul", { className: "ar-verdict-points", dataset: { kind }, "aria-label": t(kind === "strength" ? "arJudgeStrengths" : "arJudgeProblems") },
    items.map((item) => el("li", null, [el("span", { className: "ar-verdict-mark", "aria-hidden": "true", text: kind === "strength" ? "✓" : "✗" }), el("span", { text: name(item) })])));
}

function verdictLane(verdict: ArenaJudgeWire, line: ArenaJudgeLaneWire, modelOf: (lane: number) => string | undefined, models: readonly string[]): HTMLElement {
  const model = modelOf(line.lane) ?? "";
  const won = line.lane === verdict.winner;
  const name = (text: string): string => namedText(text, verdict, modelOf);
  return el("li", { dataset: { slot: slotOf(line.lane), winner: String(won) } }, [
    el("div", { className: "ar-verdict-row" }, [
      el("span", { className: "ar-swatch", "aria-hidden": "true" }),
      el("span", { className: "ar-verdict-model", text: laneModelName(model, models), title: model }),
      el("span", { className: "ar-verdict-letter", text: t("arJudgeLetter", { l: line.letter }) }),
      el("span", { className: "ar-verdict-score ar-num", text: t("arJudgeScore", { n: line.score }) }),
    ]),
    el("p", { className: "ar-verdict-line", text: name(line.verdict) }),
    won && points(line.strengths, "strength", name),
    points(line.problems, "problem", name),
  ]);
}

function verdictCard(verdict: ArenaJudgeWire, lanes: readonly ArenaLaneResultWire[]): HTMLElement {
  const modelOf = (lane: number): string | undefined => lanes.find((item) => item.lane === lane)?.model;
  const models = lanes.map((lane) => lane.model);
  const best = judgeLaneOf(verdict, verdict.winner ?? 0);
  const bestModel = best === undefined ? undefined : modelOf(best.lane);
  const cost = verdict.costUsd > 0 ? usd(verdict.costUsd) : t("arJudgeCostFree");
  return el("section", { className: "ar-verdict", "aria-labelledby": "ar-verdict-h" }, [
    el("div", { className: "ar-verdict-head" }, [
      el("h4", { id: JUDGE_FOCUS.verdict, tabindex: "-1", className: "ar-label", text: t("arJudgeVerdict") }),
      el("span", { className: "ar-muted", text: t("arJudgeBy", { model: shortModel(verdict.model), cost }), title: verdict.servedBy }),
    ]),
    best !== undefined && bestModel !== undefined
      ? el("p", { className: "ar-verdict-best", dataset: { slot: slotOf(best.lane) } }, [
        el("span", { className: "ar-verdict-star", "aria-hidden": "true", text: "★" }),
        el("span", { className: "ar-verdict-best-name", text: t("arJudgeBest", { model: laneModelName(bestModel, models) }), title: bestModel }),
        el("span", { className: "ar-verdict-score ar-num", text: t("arJudgeScore", { n: best.score }) }),
      ])
      : el("p", { className: "ar-muted", text: t("arJudgeNoWinner") }),
    el("p", { className: "ar-verdict-summary", text: namedText(verdict.summary, verdict, modelOf) }),
    verdict.truncated && el("p", { className: "ar-muted", text: t("arJudgeTruncated") }),
    el("ol", { className: "ar-verdict-lanes" }, judgeLaneOrder(verdict).map((line) => verdictLane(verdict, line, modelOf, models))),
    el("p", { className: "ar-muted", text: t("arJudgeVoteNote") }),
  ]);
}

function body(context: JudgePanelContext): readonly (HTMLElement | false | undefined)[] {
  const { choices, phase } = context.state;
  if (choices === "loading") return [el("p", { id: JUDGE_FOCUS.loading, tabindex: "-1", className: "ar-muted", text: t("arJudgeLoading") })];
  if (choices === "failed") {
    const retry = el("button", { type: "button", id: JUDGE_FOCUS.retry, className: "btn", text: t("arJudgeRetry") });
    retry.addEventListener("click", context.retry);
    return [el("p", { className: "banner ar-note", dataset: { tone: "error" } }, [el("span", { text: t("arJudgeListFailed") }), " ", retry])];
  }
  if (choices.judges.length === 0) return [el("p", { id: JUDGE_FOCUS.none, tabindex: "-1", className: "ar-muted", text: t("arJudgeNone") })];
  return [picker(context, choices, phase.kind === "busy" || phase.kind === "confirm" || phase.kind === "checking"), phaseNode(context)];
}

export function renderJudgePanel(context: JudgePanelContext): HTMLElement {
  return el("section", { id: JUDGE_PANEL_ID, className: "ar-judge", "aria-labelledby": "ar-judge-h", "aria-busy": String(context.state.phase.kind === "busy") }, [
    el("div", { className: "ar-judge-head" }, [
      el("h3", { id: "ar-judge-h", className: "ar-h2", text: t("arJudgeTitle") }),
      el("p", { className: "ar-muted", text: t("arJudgeLede") }),
    ]),
    ...body(context),
    context.verdict !== undefined && verdictCard(context.verdict, context.lanes),
  ]);
}

/** A result card's chip: the judge's score for that lane (★ on the winner), or nothing when it was not judged. */
export function judgeChip(verdict: ArenaJudgeWire | undefined, lane: number): HTMLElement | undefined {
  const line = judgeLaneOf(verdict, lane);
  if (line === undefined || verdict === undefined) return undefined;
  const won = verdict.winner === lane;
  return el("span", { className: "ar-judge-chip ar-num", dataset: { winner: String(won) }, title: t("arJudgeChipTitle") }, [
    won && el("span", { "aria-hidden": "true", text: "★ " }),
    t("arJudgeChip", { n: line.score }),
  ]);
}

/** Puts each card's chip for a new verdict in place (the previews keep running; nothing else is redrawn). */
export function markJudgeScores(cards: Element | null, verdict: ArenaJudgeWire | undefined): void {
  for (const card of cards?.querySelectorAll<HTMLElement>(".ar-result") ?? []) {
    card.querySelector(".ar-judge-chip")?.remove();
    const chip = judgeChip(verdict, Number(card.dataset.lane));
    if (chip !== undefined) card.querySelector(".ar-lane-head")?.append(chip);
  }
}
