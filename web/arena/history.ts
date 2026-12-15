/**
 * The history tab: the personal leaderboard per model, then the past runs (each opens its results). Once
 * any run has an AI judge's verdict, the leaderboard gains a «Juez IA» column (the AI's picks per model,
 * kept apart from your wins, which only your votes give) and each judged run names the AI's pick.
 */
import { el } from "../dom.js";
import { lang, t } from "../i18n.js";
import type { ArenaHistoryWire, ArenaLeaderRowWire, ArenaRunSummaryWire } from "../../src/web/protocol-arena.js";
import { clock, shortModel, usd } from "./model.js";

/** "67 %" in Spanish (a no-break space, es-ES style), "67%" in English. */
const percent = (rate: number): string => `${Math.round(rate * 100)}${lang() === "es" ? "\u00a0" : ""}%`;

function leaderRow(row: ArenaLeaderRowWire, index: number, withJudge: boolean): HTMLElement {
  return el("tr", { dataset: { first: String(index === 0 && row.wins > 0) } }, [
    el("th", { scope: "row" }, [el("span", { className: "ar-rank ar-num", text: String(index + 1) }), el("span", { className: "ar-lb-model", text: shortModel(row.model), title: row.model })]),
    el("td", { className: "ar-num", text: String(row.wins) }),
    withJudge && el("td", { className: "ar-num ar-lb-judge", text: String(row.judgeWins) }),
    el("td", { className: "ar-num", text: String(row.runs) }),
    el("td", { className: "ar-num", text: percent(row.finishRate) }),
    // Medians are over finished lanes only: none finished, nothing to show.
    el("td", { className: "ar-num", text: row.model.startsWith("account/") ? t("arPlanShort") : row.finished > 0 ? usd(row.medianCostUsd) : "—" }),
    el("td", { className: "ar-num", text: row.finished > 0 ? clock(row.medianMs) : "—" }),
  ]);
}

/** A judged run's AI pick, beside (never instead of) the user's own winner. */
function judgePick(run: ArenaRunSummaryWire): HTMLElement | false {
  if (run.judge === undefined) return false;
  const text = run.judge.pick !== undefined ? t("arJudgePick", { model: shortModel(run.judge.pick) }) : t("arJudgeNoPick");
  return el("span", { className: "ar-judge-pick", text, title: run.judge.model });
}

export function renderHistory(history: ArenaHistoryWire, locale: string): HTMLElement {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const withJudge = history.runs.some((run) => run.judge !== undefined) || history.leaderboard.some((row) => row.judgeWins > 0);
  const heads = ["arLbModel", "arLbWins", ...(withJudge ? ["arLbJudge"] as const : []), "arLbRuns", "arLbFinish", "arLbCost", "arLbTime"] as const;
  const board = history.leaderboard.length === 0
    ? el("p", { className: "ar-muted", text: t("arNoBoard") })
    : el("div", { className: "ar-table-wrap" }, [el("table", { className: "ar-table" }, [
      el("thead", null, [el("tr", null, heads.map((key) => el("th", { scope: "col", text: t(key) })))]),
      el("tbody", null, history.leaderboard.map((row, index) => leaderRow(row, index, withJudge))),
    ])]);
  const runs = history.runs.length === 0
    ? el("p", { className: "ar-muted", text: t("arNoRuns") })
    : el("ul", { className: "ar-runs" }, history.runs.map((run) => el("li", null, [
      el("a", { className: "ar-run-link", href: `#/arena/${run.runId}` }, [
        el("span", { className: "ar-run-task", text: run.task, title: run.task }),
        el("span", { className: "ar-run-meta ar-muted" }, [
          el("span", { text: date.format(new Date(run.createdAt)) }),
          el("span", { text: run.models.map(shortModel).join(" · ") }),
          el("span", { className: "ar-num", text: run.models.every(ref => ref.startsWith("account/")) ? t("arQuota")
            : run.models.some(ref => ref.startsWith("account/")) ? t("arTotalApi") + " " + usd(run.totalCostUsd) : usd(run.totalCostUsd) }),
          run.winner !== undefined && el("span", { className: "ar-winner", text: t("arWinner", { model: shortModel(run.winner) }) }),
          judgePick(run),
          !run.done && el("span", { className: run.live === true ? "ar-live" : "ar-unfinished", text: t(run.live === true ? "arRunning" : "arUnfinished") }),
        ]),
      ]),
    ])));
  return el("div", { className: "ar-history" }, [
    el("section", { className: "ar-section", "aria-labelledby": "ar-lb-h" }, [
      el("h2", { className: "ar-h2", id: "ar-lb-h", text: t("arLeaderboard") }),
      withJudge && el("p", { className: "ar-muted", text: t("arLeaderboardNote") }),
      board,
    ]),
    el("section", { className: "ar-section", "aria-labelledby": "ar-runs-h" }, [el("h2", { className: "ar-h2", id: "ar-runs-h", text: t("arPastRuns") }), runs]),
  ]);
}
