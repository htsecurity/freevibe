/**
 * The results (design "Web"): a podium strip (finished first, then a passed check, cheapest, fastest), then
 * one card per lane with its figures, a sandboxed preview of its page (`sandbox="allow-scripts"`, served
 * from the preview port, never this origin), the changed files with +/− counts and a diff viewer, the check
 * result, the model that really answered when it was another, and "Pick as winner". Above the cards, the
 * «Juez IA» panel (judge-panel.ts); each card shows the AI judge's score once there is a verdict.
 */
import { blindResults } from "./blind.js";
import { el } from "../dom.js";
import { localized, t } from "../i18n.js";
import type { MessageKey } from "../i18n-strings.js";
import type { ArenaLaneResultWire, ArenaRunWire } from "../../src/web/protocol-arena.js";
import { arenaApi } from "./api.js";
import { diffViewer } from "./diff.js";
import { judgeChip, renderJudgePanel, type JudgeHooks } from "./judge-panel.js";
import { clock, hasWinner, podiumOrder, REASON_KEY, shortModel, STATUS_KEY, tokens, usd, usdCap } from "./model.js";
import { slotOf } from "./race.js";

/** Whether this page may frame the preview origin: its CSP allows it, it needs a reload, or no server yet. */
export type FrameState = { readonly kind: "ready"; readonly origin: string } | { readonly kind: "reload" } | { readonly kind: "none" };

export interface ResultsContext {
  readonly blind?: boolean;
  readonly frames: FrameState;
  readonly reload: () => void;
  readonly vote: (lane: number) => Promise<boolean>;
  /** The AI judge panel's state and actions (page.ts). */
  readonly judge: JudgeHooks;
}

const CHECK_KEY: Readonly<Record<string, MessageKey>> = { passed: "arCheckPassed", failed: "arCheckFailed", timeout: "arCheckTimeout", skipped: "arCheckSkipped" };
const PODIUM_PLACES = 3;

function podium(lanes: readonly ArenaLaneResultWire[]): HTMLElement {
  // Every lane stopped or failed: no gold for anyone.
  if (!hasWinner(lanes)) return el("p", { className: "ar-no-winner ar-muted", text: t("arNoWinner") });
  const ranked = podiumOrder(lanes).slice(0, PODIUM_PLACES);
  return el("ol", { className: "ar-podium", "aria-label": t("arPodium") }, ranked.map((lane, index) =>
    el("li", { className: "ar-step", dataset: { place: String(index + 1), slot: slotOf(lane.lane), status: lane.status } }, [
      el("span", { className: "ar-place", text: t("arPlace", { n: index + 1 }) }),
      el("span", { className: "ar-step-model", text: shortModel(lane.model), title: lane.model }),
      el("span", { className: "ar-money ar-step-cost", text: lane.model.startsWith("account/") ? t("arPlanShort") : usd(lane.costUsd) }),
      el("span", { className: "ar-step-meta ar-num", text: `${clock(lane.ms)} · ${t(STATUS_KEY[lane.status])}` }),
    ])));
}

function preview(lane: ArenaLaneResultWire, context: ResultsContext, title?: string): HTMLElement {
  if (lane.preview === undefined) return el("p", { className: "ar-preview-none ar-muted", text: t("arNoPreview") });
  const url = lane.previewUrl;
  if (context.frames.kind !== "ready" || url === undefined || !url.startsWith(`${context.frames.origin}/`)) {
    const reload = el("button", { type: "button", className: "btn", text: t("arReload") });
    reload.addEventListener("click", context.reload);
    return el("div", { className: "ar-preview-none" }, [el("p", { className: "ar-muted", text: t("arPreviewReload") }), reload]);
  }
  const frame = el("iframe", { className: "ar-frame", sandbox: "allow-scripts", src: url, title: title ?? t("arPreviewTitle", { model: lane.model }), loading: "lazy", referrerpolicy: "no-referrer" });
  return el("figure", { className: "ar-preview" }, [el("div", { className: "ar-frame-wrap" }, [frame])]);
}

function files(lane: ArenaLaneResultWire, runId: string): HTMLElement {
  const list = lane.files.length === 0
    ? el("p", { className: "ar-muted", text: t("arNoFiles") })
    : el("ul", { className: "ar-files" }, lane.files.map((file) => el("li", { dataset: { change: file.change } }, [
      el("span", { className: "ar-path", text: file.path, title: file.path }),
      el("span", { className: "ar-plus", text: `+${file.added}` }),
      el("span", { className: "ar-minus", text: `−${file.removed}` }),
    ])));
  const panel = el("div", { className: "ar-diff-panel" });
  panel.hidden = true;
  const toggle = el("button", { type: "button", className: "btn btn-ghost ar-diff-toggle", "aria-expanded": "false", text: t("arShowDiff") });
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = t(open ? "arHideDiff" : "arShowDiff");
    panel.hidden = !open;
    if (!open || panel.childElementCount > 0) return;
    panel.replaceChildren(el("p", { className: "ar-muted", text: t("arDiffLoading") }));
    void arenaApi.diffs(runId, lane.lane).then((result) => {
      panel.replaceChildren(result.ok ? diffViewer(result.data.files) : el("p", { className: "ar-muted", text: t("arDiffEmpty") }));
    });
  });
  return el("section", { className: "ar-section" }, [
    el("h4", { className: "ar-section-title", text: t("arFiles") }),
    list,
    lane.filesTruncated && el("p", { className: "ar-muted", text: t("arTruncated") }),
    lane.files.length > 0 && toggle,
    panel,
  ]);
}

function check(lane: ArenaLaneResultWire): HTMLElement | undefined {
  const result = lane.check;
  if (result === undefined) return undefined;
  return el("details", { className: "ar-check", dataset: { status: result.status } }, [
    el("summary", null, [el("span", { className: "ar-check-badge", text: t(CHECK_KEY[result.status] ?? "arCheckFailed") }), el("code", { text: result.command })]),
    el("pre", { className: "ar-check-out", text: result.outputTail || "—" }),
  ]);
}

function figures(lane: ArenaLaneResultWire): HTMLElement {
  const item = (label: MessageKey, value: string): HTMLElement => el("div", null, [el("dt", { text: t(label) }), el("dd", { className: "ar-num", text: value })]);
  return el("dl", { className: "ar-stats" }, [
    item("arTime", clock(lane.ms)),
    item("arRequests", String(lane.requests)),
    item("arTokensLabel", t("arTokens", { in: tokens(lane.promptTokens), out: tokens(lane.completionTokens) })),
  ]);
}

/** Marks the voted card in place (the previews keep running; nothing is re-rendered). */
function markWinner(cards: HTMLElement | null, winner: number): void {
  for (const item of cards?.querySelectorAll<HTMLElement>(".ar-result") ?? []) {
    const won = item.dataset.lane === String(winner);
    item.dataset.winner = String(won);
    const button = item.querySelector<HTMLButtonElement>(".ar-pick");
    if (button === null) continue;
    button.setAttribute("aria-pressed", String(won));
    button.className = won ? "btn btn-primary ar-pick" : "btn ar-pick";
    button.textContent = t(won ? "arPicked1" : "arPick");
  }
}

function card(run: ArenaRunWire, lane: ArenaLaneResultWire, place: number | undefined, context: ResultsContext): HTMLElement {
  const voted = run.vote?.lane === lane.lane;
  const pick = el("button", { type: "button", className: voted ? "btn btn-primary ar-pick" : "btn ar-pick", "aria-pressed": String(voted), text: t(voted ? "arPicked1" : "arPick") });
  pick.addEventListener("click", () => {
    pick.disabled = true;
    void context.vote(lane.lane).then((saved) => {
      pick.disabled = false;
      if (saved) markWinner(pick.closest<HTMLElement>(".ar-cards"), lane.lane);
    });
  });
  const reason = lane.status === "finished" ? "" : ` · ${t(REASON_KEY[lane.stopReason])}`;
  const others = lane.servedBy.filter((who) => who !== lane.model);
  return el("article", { className: "ar-result", dataset: { slot: slotOf(lane.lane), lane: String(lane.lane), status: lane.status, winner: String(voted) }, "aria-label": lane.model }, [
    el("header", { className: "ar-lane-head" }, [
      el("span", { className: "ar-swatch", "aria-hidden": "true" }),
      el("div", { className: "ar-names" }, [el("h3", { className: "ar-model", text: shortModel(lane.model), title: lane.model }), el("span", { className: "ar-provider", text: lane.model.startsWith("account/") ? t("arQuota") : lane.provider })]),
      place !== undefined && el("span", { className: "ar-place-chip", text: t("arPlace", { n: place }) }),
      judgeChip(run.judge, lane.lane),
    ]),
    el("div", { className: "ar-result-top" }, [
      el("span", { className: "ar-money ar-lane-cost", text: lane.model.startsWith("account/") ? t("arPlanShort") : usd(lane.costUsd) }),
      el("span", { className: "ar-status", text: `${t(STATUS_KEY[lane.status])}${reason}` }),
    ]),
    figures(lane),
    lane.mismatch && el("p", { className: "ar-mismatch", role: "note", text: t("arMismatch", { who: others.join(", ") || lane.servedBy.join(", ") }) }),
    lane.error !== undefined && el("p", { className: "ar-mismatch", text: t("arError", { r: localized(lane.error.message) }) }),
    preview(lane, context),
    check(lane),
    files(lane, run.runId),
    el("p", { className: "ar-copy ar-muted", text: t("arCopyAt", { path: lane.copyPath }), title: lane.copyPath }),
    pick,
  ]);
}

/** A run with no result here: its last saved lanes, and why there is nothing more (page.ts polls it). */
function renderUnfinished(run: ArenaRunWire): HTMLElement {
  return el("section", { className: "ar-results", "aria-labelledby": "arena-results-h" }, [
    el("div", { className: "ar-results-head" }, [
      el("h2", { id: "arena-results-h", className: "ar-h2", text: t("arResults") }),
      el("span", { className: "ar-total-line" }, [
        el("span", { className: "ar-total-label", text: t(run.models.some(ref => ref.startsWith("account/")) ? "arTotalApi" : "arTotal") }),
        el("span", { className: "ar-money", text: usd(run.totalCostUsd) }),
        el("span", { className: "ar-cap", text: t("arCap", { usd: usdCap(run.capUsd) }) }),
      ]),
    ]),
    el("p", { className: "ar-task", text: run.task, title: run.task }),
    el("p", { className: "banner ar-banner", role: "status", text: t("arOrphan") }),
    el("ul", { className: "ar-orphan-lanes" }, run.lanes.map((lane) => el("li", { dataset: { slot: slotOf(lane.lane), status: lane.status } }, [
      el("span", { className: "ar-swatch", "aria-hidden": "true" }),
      el("span", { className: "ar-model", text: shortModel(lane.model), title: lane.model }),
      el("span", { className: "ar-money", text: lane.model.startsWith("account/") ? t("arPlanShort") : usd(lane.costUsd) }),
      el("span", { className: "ar-status", text: t(STATUS_KEY[lane.status]) }),
    ]))),
  ]);
}

export function renderResults(run: ArenaRunWire, context: ResultsContext): HTMLElement {
  const result = run.result;
  if (result === undefined) return renderUnfinished(run);
  const enough = result.lanes.filter((lane) => lane.preview !== undefined).length >= 2;
  if (context.blind && enough) return blindResults(run, context, preview);
  const order = podiumOrder(result.lanes);
  const winner = hasWinner(result.lanes);
  const placeOf = (lane: number): number | undefined => (winner ? order.findIndex((item) => item.lane === lane) + 1 : undefined);
  const framed = context.frames.kind === "ready" && result.lanes.some((lane) => lane.preview !== undefined);
  const stopped = result.stoppedBy === undefined ? undefined : t(result.stoppedBy === "cap" ? "arStoppedByCap" : "arStoppedByUser");
  return el("section", { className: "ar-results", "aria-labelledby": "arena-results-h" }, [
    el("div", { className: "ar-results-head" }, [
      el("h2", { id: "arena-results-h", className: "ar-h2", text: t("arResults") }),
      el("span", { className: "ar-total-line" }, [
        el("span", { className: "ar-total-label", text: t(run.models.some(ref => ref.startsWith("account/")) ? "arTotalApi" : "arTotal") }),
        el("span", { className: "ar-money", text: usd(result.totalCostUsd) }),
        el("span", { className: "ar-cap", text: t("arCap", { usd: usdCap(result.capUsd) }) }),
      ]),
    ]),
    el("p", { className: "ar-task", text: run.task, title: run.task }),
    stopped !== undefined && el("p", { className: "banner ar-banner", text: stopped }),
    context.blind && !enough && el("p", { className: "ar-muted", text: t("arBlindFew") }),
    enough && el("a", { className: "btn blind-start", href: "#/arena/" + run.runId + "/blind", text: t("arBlindView") }),
    podium(result.lanes),
    framed && el("p", { className: "ar-muted ar-preview-hint", text: t("arPreviewHint") }),
    renderJudgePanel({ ...context.judge, lanes: result.lanes, ...(run.judge !== undefined ? { verdict: run.judge } : {}) }),
    el("div", { className: "ar-cards", dataset: { count: String(result.lanes.length) } }, order.map((lane) => card(run, lane, placeOf(lane.lane), context))),
    el("div", { className: "ar-actions" }, [el("a", { className: "btn btn-primary", href: "#/arena", text: t("arAgain") })]),
  ]);
}
