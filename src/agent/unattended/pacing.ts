import { EventLog, USAGE_RETENTION_DAYS, utcDay } from "../../usage/event-log.js";
import type { UsageEvent } from "../../usage/types.js";
import type { GateDecision } from "../sandbox/types.js";
import { HOUR_MS } from "./budget.js";

type Bench = Extract<UsageEvent, { k: "bench" }>;
type Request = Extract<UsageEvent, { k: "req" }>;
type Wait = Extract<GateDecision, { kind: "wait" }>;

const SHARED_KILO_LIMIT = 180;

interface PaceOptions {
  readonly now: number;
  readonly pacePerHour?: number;
  readonly kiloPacePerHour?: number;
  readonly candidates: readonly { readonly provider: string; readonly model: string }[];
}

function waitForHour(timestamps: readonly number[], now: number, cap: number | undefined): number | undefined {
  if (cap === undefined) return undefined;
  let count = 0;
  let oldest = Infinity;
  for (const t of timestamps) {
    if (t <= now - HOUR_MS || t > now) continue;
    count += 1;
    oldest = Math.min(oldest, t);
  }
  return count >= cap ? oldest + HOUR_MS : undefined;
}

/** Reads the same append-only log as the app and daemon, with a separate cursor for this run. */
export class UnattendedPacing {
  readonly #log: EventLog;
  #requests: Request[] = [];
  #benches: Bench[] = [];
  #ownKilo: number[] = [];

  constructor(dir: string, previousKilo: readonly number[]) {
    this.#log = new EventLog(dir);
    this.#ownKilo = [...previousKilo];
  }

  recordKilo(t: number): void {
    this.#ownKilo.push(t);
  }

  async decide({ now, pacePerHour, kiloPacePerHour, candidates }: PaceOptions): Promise<Wait | undefined> {
    const from = utcDay(Math.max(0, now - USAGE_RETENTION_DAYS * 24 * HOUR_MS));
    for (const event of await this.#log.readNew(from)) {
      if (event.k === "req") this.#requests.push(event);
      if (event.k === "bench") this.#benches.push(event);
    }
    const since = now - HOUR_MS;
    this.#requests = this.#requests.filter(({ t }) => t > since);
    this.#ownKilo = this.#ownKilo.filter((t) => t > since);
    this.#benches = this.#benches.filter(({ until }) => until > now);

    const pace = waitForHour(this.#requests.map(({ t }) => t), now, pacePerHour);
    if (pace !== undefined) return { kind: "wait", until: pace, reason: "pace" };
    if (kiloPacePerHour !== undefined && candidates.some(({ provider }) => provider === "kilo")) {
      const shared = waitForHour(this.#requests.filter(({ p }) => p === "kilo").map(({ t }) => t), now, SHARED_KILO_LIMIT);
      const own = waitForHour(this.#ownKilo, now, kiloPacePerHour);
      const until = Math.min(shared ?? Infinity, own ?? Infinity);
      if (Number.isFinite(until)) return { kind: "wait", until, reason: "shared-hour" };
    }

    const until = this.#benchExpiry(candidates, now);
    return until === undefined ? undefined : { kind: "wait", until, reason: "bench" };
  }

  #benchExpiry(candidates: PaceOptions["candidates"], now: number): number | undefined {
    if (candidates.length === 0) return undefined;
    let earliest = Infinity;
    for (const { provider, model } of candidates) {
      let coveredUntil = now;
      for (const bench of this.#benches) {
        if (bench.p === provider && (bench.m === undefined || bench.m === model) && bench.t <= now) {
          coveredUntil = Math.max(coveredUntil, bench.until);
        }
      }
      if (coveredUntil === now) return undefined;
      earliest = Math.min(earliest, coveredUntil);
    }
    return earliest;
  }
}
