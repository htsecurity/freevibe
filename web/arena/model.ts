/**
 * The Arena page's figures, with no DOM (so vitest covers them): money and token text, the podium order,
 * each lane's share of the total, the bar scale against the most expensive lane, the tweened counter, and
 * the message parts of a lane's status and activity. Pure.
 */
import type { MessageKey } from "../i18n-strings.js";
import type { ArenaActivityWire, ArenaLaneResultWire, ArenaLaneStatusWire, ArenaStopReasonWire } from "../../src/web/protocol-arena.js";

/** Lane colours cycle through this many CSS slots (`data-slot`). */
export const LANE_SLOTS = 6;
/** How long a counter takes to glide to a new value. */
export const TWEEN_MS = 650;

/**
 * A spend figure: four decimals under $10 and two from $10 up, like the terminal board's counters, so
 * lanes side by side always read at the same precision and a counter never switches mid-run; never `-$0`.
 */
export function usd(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  return `$${safe < 10 ? safe.toFixed(4) : safe.toFixed(2)}`;
}

/** A limit the user set (a cap, a worst case): `$1.00`, `$0.005` under a cent. */
export function usdCap(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  return `$${safe > 0 && safe < 0.01 ? safe.toFixed(4) : safe.toFixed(2)}`;
}

/** `value` rounded up to `decimals` places; a sliver of floating-point error (0.07 * 100) is not rounded up. */
const ceilTo = (value: number, decimals: number): number => {
  const scale = 10 ** decimals;
  return Math.ceil(value * scale - 1e-9) / scale;
};

/**
 * An upper bound the user says yes to (a judge's worst case), like usdCap but rounded up: the judge may
 * spend up to the unrounded figure, so the one shown is never below it. The route's confirmPaid text
 * (src/web/arena/judge-route.ts usdUpToText) rounds the same way.
 */
export function usdUpTo(value: number): string {
  const safe = Number.isFinite(value) && value > 0 ? value : 0;
  if (safe === 0) return "$0.00";
  return safe < 0.01 ? `$${ceilTo(safe, 4).toFixed(4)}` : `$${ceilTo(safe, 2).toFixed(2)}`;
}

/** Per-million prices as the provider lists them: `$0.15`, `$1.25`, `$12`, `$0.075`. */
export function perMillion(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return value >= 100 ? String(Math.round(value)) : String(Number(value.toPrecision(4)));
}

/** `950`, `12.3k`, `1.2M`. */
export function tokens(value: number): string {
  if (!Number.isFinite(value) || value < 1_000) return String(Math.max(0, Math.round(Number.isFinite(value) ? value : 0)));
  if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

/** `0:07`, `2:05`, `1:02:09`. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** A lane's elapsed time now: ticking from `startedAt` while it works, its own figure once it stopped. */
export function laneElapsed(lane: { readonly status: ArenaLaneStatusWire; readonly startedAt?: number; readonly elapsedMs: number }, now: number): number {
  if (lane.status === "running" && lane.startedAt !== undefined) return Math.max(lane.elapsedMs, now - lane.startedAt);
  return lane.elapsedMs;
}

/** 0 finished, 1 worked but stopped (a cap, a limit, the user), 2 failed or never answered. */
export function laneTier(lane: { readonly status: ArenaLaneStatusWire; readonly requests: number }): number {
  if (lane.status === "finished") return 0;
  return lane.status !== "failed" && lane.requests > 0 ? 1 : 2;
}

/**
 * Finished, then worked, then failed; then a passed check, then the cheapest, then the fastest (the engine
 * does not rank). Same rule as the terminal's `rankLanes`: a failed, skipped or missing check counts the same.
 */
export function podiumOrder(lanes: readonly ArenaLaneResultWire[]): readonly ArenaLaneResultWire[] {
  const rank = (lane: ArenaLaneResultWire): readonly number[] => [
    laneTier(lane),
    lane.check?.status === "passed" ? 0 : 1,
    lane.costUsd,
    lane.ms,
    lane.lane,
  ];
  return [...lanes].sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    const index = left.findIndex((value, at) => value !== right[at]);
    return index < 0 ? 0 : (left[index] ?? 0) - (right[index] ?? 0);
  });
}

/** Whether a podium is earned: at least one lane finished (no gold for a run where every lane stopped). */
export const hasWinner = (lanes: readonly { readonly status: ArenaLaneStatusWire }[]): boolean => lanes.some((lane) => lane.status === "finished");

export interface Share {
  readonly lane: number;
  /** 0..1 of the whole bar. */
  readonly fraction: number;
}

/** Each lane's share of the total cost; with nothing spent yet, of the tokens (basis says which). */
export function shares(lanes: readonly { readonly lane: number; readonly costUsd: number; readonly promptTokens: number; readonly completionTokens: number }[]): { readonly basis: "cost" | "tokens" | "none"; readonly parts: readonly Share[] } {
  const cost = lanes.reduce((sum, lane) => sum + Math.max(0, lane.costUsd), 0);
  if (cost > 0) return { basis: "cost", parts: lanes.map((lane) => ({ lane: lane.lane, fraction: Math.max(0, lane.costUsd) / cost })) };
  const used = (lane: { readonly promptTokens: number; readonly completionTokens: number }): number => Math.max(0, lane.promptTokens) + Math.max(0, lane.completionTokens);
  const all = lanes.reduce((sum, lane) => sum + used(lane), 0);
  if (all > 0) return { basis: "tokens", parts: lanes.map((lane) => ({ lane: lane.lane, fraction: used(lane) / all })) };
  return { basis: "none", parts: lanes.map((lane) => ({ lane: lane.lane, fraction: 0 })) };
}

/** A lane's cost bar, 0..1 of the most expensive lane (all empty while nothing is spent). */
export function barScale(costUsd: number, lanes: readonly { readonly costUsd: number }[]): number {
  const top = Math.max(0, ...lanes.map((lane) => lane.costUsd));
  return top > 0 ? Math.min(1, Math.max(0, costUsd) / top) : 0;
}

/**
 * Lanes marked "cheapest", the terminal board's rule (`cheapestLanes`): the lowest cost of a lane that
 * stopped working, once every other lane that answered (and did not fail) has spent more; nothing while
 * fewer than two compete, all cost the same, or a working lane is still below.
 */
export function cheapestLanes(lanes: readonly { readonly lane: number; readonly costUsd: number; readonly requests: number; readonly status: ArenaLaneStatusWire }[]): ReadonlySet<number> {
  const competing = lanes.filter((lane) => lane.requests > 0 && lane.status !== "failed");
  if (competing.length < 2) return new Set();
  const costs = competing.map((lane) => lane.costUsd);
  if (Math.max(...costs) - Math.min(...costs) < 1e-9) return new Set();
  const settled = competing.filter((lane) => !isWorking(lane.status));
  if (settled.length === 0) return new Set();
  const low = Math.min(...settled.map((lane) => lane.costUsd));
  const marked = settled.filter((lane) => lane.costUsd - low < 1e-9);
  // A lane still working can only spend more, and one on its first request may answer for less: the mark
  // waits until every other lane still in the race has spent more.
  const inRace = lanes.filter((lane) => lane.status !== "failed" && (lane.requests > 0 || isWorking(lane.status)));
  const settledLow = inRace.every((lane) => marked.includes(lane) || lane.costUsd - low > 1e-9);
  return settledLow ? new Set(marked.map((lane) => lane.lane)) : new Set();
}

/** Ease-out cubic from `from` to `to` over `TWEEN_MS`, `elapsed` ms after the target changed. */
export function tween(from: number, to: number, elapsed: number, duration = TWEEN_MS): number {
  if (duration <= 0 || elapsed >= duration) return to;
  const progress = Math.max(0, elapsed) / duration;
  return from + (to - from) * (1 - (1 - progress) ** 3);
}

export const STATUS_KEY: Readonly<Record<ArenaLaneStatusWire, MessageKey>> = {
  starting: "stStarting", running: "stRunning", finished: "stFinished", failed: "stFailed", stopped: "stStopped", budget: "stBudget", limit: "stLimit",
};

export const REASON_KEY: Readonly<Record<ArenaStopReasonWire, MessageKey>> = {
  done: "rsDone", "arena-cap": "rsArenaCap", "lane-cap": "rsLaneCap", requests: "rsRequests", time: "rsTime", user: "rsUser", error: "rsError", quota: "rsQuota", stuck: "rsStuck", crashed: "rsCrashed",
};

export type ActivityText = readonly [MessageKey, Readonly<Record<string, string | number>>?];

/** The message of an activity; a stop reason is itself a key, resolved by the caller. */
export function activityText(activity: ArenaActivityWire): ActivityText {
  switch (activity.kind) {
    case "starting": return ["acStarting"];
    case "thinking": return ["acThinking"];
    case "browsing": return ["acBrowsing"];
    case "checking": return ["acChecking"];
    case "done": return ["acDone"];
    case "writing": return ["acWriting", { path: activity.path }];
    case "reading": return ["acReading", { path: activity.path }];
    case "running": return ["acRunning", { command: activity.command }];
    case "tool": return ["acTool", { name: activity.name }];
    case "waiting": return ["acWaiting", { s: Math.round(activity.seconds) }];
    case "stopped": return ["acStopped", { reason: activity.reason }];
  }
}

/** Whether a lane is still at work (its dot pulses). */
export const isWorking = (status: ArenaLaneStatusWire): boolean => status === "starting" || status === "running";

/** The short model name a card shows: what follows the provider. */
export function shortModel(ref: string): string {
  if (ref.startsWith("account/claude/")) {
    const id = ref.slice("account/claude/".length);
    const label = id.replace(/^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/u, (_, family: string, major: string, minor: string) =>
      family.charAt(0).toUpperCase() + family.slice(1) + " " + major + "." + minor);
    return "Claude Code · " + label;
  }
  if (ref.startsWith("account/codex/")) return "Codex · " + ref.slice("account/codex/".length).replace(/^gpt-/u, "GPT-");
  const slash = ref.indexOf("/");
  return slash < 0 ? ref : ref.slice(slash + 1);
}
