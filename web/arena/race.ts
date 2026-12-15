/**
 * The live race (design "Web"): a board with the task, the total against the cap and a timer; a stacked
 * bar of each lane's share of the spend; and one card per lane with a tweened $ counter, a cost bar
 * scaled to the most expensive lane, tokens, requests, a ticking timer and the activity with a pulsing
 * dot. Built once per run and updated in place from the stream, so counters and bars animate.
 */
import { el } from "../dom.js";
import { localized, t } from "../i18n.js";
import type { ArenaLaneWire, ArenaRunWire } from "../../src/web/protocol-arena.js";
import { createCounter, type Counter } from "./counter.js";
import {
  activityText, barScale, cheapestLanes, clock, isWorking, LANE_SLOTS, laneElapsed, REASON_KEY, shares, shortModel, STATUS_KEY, tokens, usd, usdCap,
} from "./model.js";

const TICK_MS = 250;

export interface RaceView {
  readonly root: HTMLElement;
  /** A lane changed (lane-update or lane-done) with the run's new total. */
  lane(lane: ArenaLaneWire, totalCostUsd: number): void;
  /** The arena stopped every lane (cap or user). */
  stopped(reason: "cap" | "user", totalCostUsd: number): void;
  /** Every lane is done: the board shows its final state (the results follow). */
  finished(): void;
  /** The stream is up or reconnecting. */
  link(up: boolean): void;
  /** Re-renders every text (a language switch). */
  relabel(): void;
  destroy(): void;
}

interface LaneParts {
  readonly card: HTMLElement;
  readonly cost: Counter;
  readonly fill: HTMLElement;
  readonly status: HTMLElement;
  readonly badge: HTMLElement;
  readonly tokens: HTMLElement;
  readonly requests: HTMLElement;
  readonly time: HTMLElement;
  readonly activity: HTMLElement;
  readonly mismatch: HTMLElement;
  readonly segment: HTMLElement;
  readonly labels: readonly [HTMLElement, HTMLElement, HTMLElement];
}

export const slotOf = (lane: number): string => String(((lane - 1) % LANE_SLOTS) + 1);

function activityLine(lane: ArenaLaneWire): string {
  const [key, vars] = activityText(lane.activity);
  if (lane.activity.kind === "stopped") return t(key, { reason: t(REASON_KEY[lane.activity.reason]) });
  return t(key, vars);
}

function stat(label: string): { readonly wrap: HTMLElement; readonly label: HTMLElement; readonly value: HTMLElement } {
  const labelNode = el("dt", { text: label });
  const value = el("dd", { className: "ar-num" });
  return { wrap: el("div", null, [labelNode, value]), label: labelNode, value };
}

function laneCard(lane: ArenaLaneWire): LaneParts {
  const status = el("span", { className: "ar-status" });
  const badge = el("span", { className: "ar-badge", text: t("arCheapest") });
  badge.hidden = true;
  const costNode = el("div", { className: "ar-money ar-lane-cost", "aria-hidden": "true" });
  const fill = el("span", { className: "ar-fill" });
  const tokenStat = stat(t("arTokensLabel"));
  const requestStat = stat(t("arRequests"));
  const timeStat = stat(t("arTime"));
  const activity = el("span", { className: "ar-activity-text" });
  const mismatch = el("p", { className: "ar-mismatch", role: "note" });
  mismatch.hidden = true;
  const card = el("article", { className: "ar-lane", dataset: { slot: slotOf(lane.lane), status: lane.status }, "aria-label": lane.model }, [
    el("header", { className: "ar-lane-head" }, [
      el("span", { className: "ar-swatch", "aria-hidden": "true" }),
      el("div", { className: "ar-names" }, [el("h3", { className: "ar-model", text: shortModel(lane.model), title: lane.model }), el("span", { className: "ar-provider", text: lane.model.startsWith("account/") ? t("arQuota") : lane.provider })]),
      badge,
      status,
    ]),
    costNode,
    el("div", { className: "ar-bar", "aria-hidden": "true" }, [fill]),
    el("dl", { className: "ar-stats" }, [tokenStat.wrap, requestStat.wrap, timeStat.wrap]),
    el("p", { className: "ar-activity" }, [el("span", { className: "ar-dot", "aria-hidden": "true" }), activity]),
    mismatch,
  ]);
  const segment = el("span", { className: "ar-seg", dataset: { slot: slotOf(lane.lane) }, title: lane.model });
  return {
    card, cost: createCounter(costNode, lane.model.startsWith("account/") ? () => t("arPlanShort") : usd, lane.costUsd), fill, status, badge, tokens: tokenStat.value, requests: requestStat.value, time: timeStat.value,
    activity, mismatch, segment, labels: [tokenStat.label, requestStat.label, timeStat.label],
  };
}

export function mountRace(run: ArenaRunWire, onStop: () => void): RaceView {
  let lanes: ReadonlyMap<number, ArenaLaneWire> = new Map(run.lanes.map((lane) => [lane.lane, lane]));
  let total = run.totalCostUsd;
  let stoppedBy = run.stoppedBy;
  const parts = new Map(run.lanes.map((lane) => [lane.lane, laneCard(lane)]));

  const totalNode = el("span", { className: "ar-money ar-total-value" });
  const totalCounter = createCounter(totalNode, usd, total);
  const capText = el("span", { className: "ar-cap" });
  const capFill = el("span", { className: "ar-capfill" });
  const boardClock = el("span", { className: "ar-clock ar-num" });
  const totalLabel = el("span", { className: "ar-total-label", text: t(run.models.some(ref => ref.startsWith("account/")) ? "arTotalApi" : "arTotal") });
  const stop = el("button", { type: "button", className: "btn btn-danger ar-stop", text: t("arStop") });
  stop.addEventListener("click", () => {
    stop.disabled = true;
    stop.textContent = t("arStopping");
    onStop();
  });
  const shareLabel = el("span", { className: "ar-share-label" });
  const shareBar = el("div", { className: "ar-sharebar" }, [...parts.values()].map((lane) => lane.segment));
  const banner = el("p", { className: "banner ar-banner", role: "status" });
  banner.hidden = true;
  const linkNote = el("span", { className: "ar-link", text: t("arLink") });
  linkNote.hidden = true;
  const root = el("div", { className: "ar-race" }, [
    el("div", { className: "ar-board" }, [
      el("div", { className: "ar-board-task" }, [el("p", { className: "ar-task", text: run.task, title: run.task }), linkNote]),
      el("div", { className: "ar-total" }, [totalLabel, totalNode, capText, el("div", { className: "ar-capbar", "aria-hidden": "true" }, [capFill])]),
      boardClock,
      stop,
    ]),
    el("div", { className: "ar-share", "aria-hidden": "true" }, [shareLabel, shareBar]),
    banner,
    el("div", { className: "ar-lanes", dataset: { count: String(parts.size) } }, [...parts.values()].map((lane) => lane.card)),
  ]);

  const renderTicking = (): void => {
    const now = Date.now();
    boardClock.textContent = clock(Math.max(0, now - run.startedAt));
    for (const lane of lanes.values()) {
      const part = parts.get(lane.lane);
      if (part !== undefined) part.time.textContent = clock(laneElapsed(lane, now));
    }
  };

  const renderBoard = (): void => {
    const list = [...lanes.values()];
    totalCounter.set(total);
    capText.textContent = t("arCap", { usd: usdCap(run.capUsd) });
    capFill.style.setProperty("--w", String(run.capUsd > 0 ? Math.min(1, total / run.capUsd) : total > 0 ? 1 : 0));
    const split = shares(list);
    shareLabel.textContent = split.basis === "tokens" ? t("arShareTokens") : t("arShareCost");
    for (const share of split.parts) parts.get(share.lane)?.segment.style.setProperty("--share", String(share.fraction));
    const cheapest = list.some(lane => lane.model.startsWith("account/")) ? new Set<number>() : cheapestLanes(list);
    for (const lane of list) {
      const part = parts.get(lane.lane);
      if (part === undefined) continue;
      part.fill.style.setProperty("--w", String(barScale(lane.costUsd, list)));
      part.badge.hidden = !cheapest.has(lane.lane);
    }
    if (stoppedBy !== undefined) {
      banner.hidden = false;
      banner.textContent = t(stoppedBy === "cap" ? "arStoppedByCap" : "arStoppedByUser");
    }
  };

  const renderLane = (lane: ArenaLaneWire): void => {
    const part = parts.get(lane.lane);
    if (part === undefined) return;
    part.card.dataset.status = lane.status;
    part.card.dataset.working = String(isWorking(lane.status));
    part.cost.set(lane.costUsd);
    part.status.textContent = t(STATUS_KEY[lane.status]);
    part.tokens.textContent = t("arTokens", { in: tokens(lane.promptTokens), out: tokens(lane.completionTokens) });
    part.requests.textContent = String(lane.requests);
    part.activity.textContent = lane.error !== undefined && !isWorking(lane.status) ? t("arError", { r: localized(lane.error.message) }) : activityLine(lane);
    const others = lane.servedBy.filter((who) => who !== lane.model);
    part.mismatch.hidden = !lane.mismatch;
    part.mismatch.textContent = lane.mismatch ? t("arMismatch", { who: others.join(", ") || lane.servedBy.join(", ") }) : "";
  };

  for (const lane of lanes.values()) renderLane(lane);
  renderBoard();
  renderTicking();
  const ticker = window.setInterval(renderTicking, TICK_MS);

  return {
    root,
    lane(lane, totalCostUsd) {
      lanes = new Map([...lanes, [lane.lane, lane]]);
      total = totalCostUsd;
      renderLane(lane);
      renderBoard();
    },
    stopped(reason, totalCostUsd) {
      stoppedBy = reason;
      total = totalCostUsd;
      stop.disabled = true;
      renderBoard();
    },
    finished() {
      root.dataset.done = "true";
      stop.hidden = true;
      window.clearInterval(ticker);
      renderTicking();
    },
    link(up) {
      linkNote.hidden = up;
    },
    relabel() {
      totalLabel.textContent = t(run.models.some(ref => ref.startsWith("account/")) ? "arTotalApi" : "arTotal");
      stop.textContent = t(stop.disabled ? "arStopping" : "arStop");
      linkNote.textContent = t("arLink");
      for (const part of parts.values()) {
        part.badge.textContent = t("arCheapest");
        part.labels[0].textContent = t("arTokensLabel");
        part.labels[1].textContent = t("arRequests");
        part.labels[2].textContent = t("arTime");
      }
      for (const lane of lanes.values()) renderLane(lane);
      renderBoard();
    },
    destroy() {
      window.clearInterval(ticker);
      totalCounter.stop();
      for (const part of parts.values()) part.cost.stop();
    },
  };
}
