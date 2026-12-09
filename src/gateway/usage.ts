import { dirname, join } from "node:path";
import { EventLog, USAGE_RETENTION_DAYS, normalizeEvent, utcDay } from "../usage/event-log.js";
import { liveEvent, type LiveReading } from "../usage/live-parsers.js";
import { EMPTY_TALLY, addToTally, type DailyAggregate, type Tally } from "../usage/meters.js";
import type { UsageEvent } from "../usage/types.js";
import type { Clock } from "./cooldown.js";
import type { FailureKind } from "./retry.js";

export type UsageOutcome = "ok" | "rate_limited" | "failed";

export interface UsageRow {
  day: string;
  provider: string;
  model: string;
  requests: number;
  ok: number;
  rateLimited: number;
  failed: number;
  promptTokens: number;
  completionTokens: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Raw events kept in memory: enough for any local, UTC or Pacific day and rolling 24 h (§8.2). */
export const RAW_EVENTS_MS = 48 * HOUR_MS;
/** How often other processes' new lines are read (§8.2). */
export const REFRESH_INTERVAL_MS = 10_000;

/** Who wrote a usage event: an app's embedded gateway or the serve/start daemon (§8.2). One per store. */
export type UsageSource = "app" | "daemon";

/** Local calendar day, YYYY-MM-DD. */
export function localDay(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export interface TokenReport {
  readonly served?: string;
  readonly prompt?: number;
  readonly completion?: number;
}

export interface BenchReport {
  readonly until: number;
  readonly reason: FailureKind;
  readonly exhausted: boolean;
  readonly resetsAt?: number;
}

function dailyKey(day: string, provider: string, model: string): string {
  return `${day}\u0000${provider}\u0000${model}`;
}

/**
 * Usage counters backed by the append-only event log in `join(dirname(path), "usage")` (§8.2, A2).
 * `path` itself (the old `usage.json`) is never read or written. Without a path the store is
 * memory-only: no file, no folder and no timer. Memory keeps raw events for 48 h and per
 * (UTC day, provider, model) aggregates for 35 days.
 */
export class UsageStore {
  readonly #log: EventLog | undefined;
  readonly #clock: Clock;
  readonly #source: UsageSource;
  #raw: readonly UsageEvent[] = [];
  #daily: ReadonlyMap<string, DailyAggregate> = new Map();
  #timer: NodeJS.Timeout | undefined;
  /** Between `load()` and `flush()`: only then may a record (re)start the refresh timer. */
  #open = false;
  /** UTC day of the last prune of old day files. */
  #prunedDay: string | undefined;

  constructor(path: string | undefined, clock: Clock = Date.now, source: UsageSource = "daemon") {
    this.#log = path ? new EventLog(join(dirname(path), "usage")) : undefined;
    this.#clock = clock;
    this.#source = source;
  }

  /** Reads the last 35 days of the log and deletes older day files. */
  async load(): Promise<void> {
    if (!this.#log) return;
    const now = this.#clock();
    await this.#pruneFiles(now);
    this.#ingest(await this.#log.readNew(utcDay(now - USAGE_RETENTION_DAYS * DAY_MS)));
    this.#open = true;
    this.#startTimer();
  }

  /** One upstream attempt (the router calls this for every attempt, failures included). */
  record(provider: string, model: string, outcome: UsageOutcome, tokens?: { prompt: number; completion: number }): void {
    this.#add({
      v: 1,
      k: "req",
      t: this.#clock(),
      src: this.#source,
      p: provider,
      m: model,
      o: outcome,
      ...(tokens ? { pt: tokens.prompt, ct: tokens.completion } : {}),
    });
  }

  /** Tokens and the served model from the interceptor's tap. */
  recordTokens(provider: string, model: string, report: TokenReport): void {
    this.#add({
      v: 1,
      k: "tok",
      t: this.#clock(),
      p: provider,
      m: model,
      ...(report.served !== undefined ? { served: report.served } : {}),
      ...(report.prompt !== undefined ? { pt: report.prompt } : {}),
      ...(report.completion !== undefined ? { ct: report.completion } : {}),
    });
  }

  /** A bench the app applied; `exhausted` + `resetsAt` when the provider said when its quota returns. */
  recordBench(provider: string, model: string | undefined, report: BenchReport): void {
    this.#add({
      v: 1,
      k: "bench",
      t: this.#clock(),
      p: provider,
      ...(model !== undefined ? { m: model } : {}),
      until: report.until,
      reason: report.reason,
      exhausted: report.exhausted,
      ...(report.resetsAt !== undefined ? { resetsAt: report.resetsAt } : {}),
    });
  }

  /** A live reading from headers, an error body or the OpenRouter key endpoint. */
  recordLive(provider: string, model: string | undefined, parser: string, reading: LiveReading): void {
    this.#add(liveEvent(provider, model, parser, reading, this.#clock()));
  }

  /** Memory and the log always hold the same, validated event: what the log refuses is not counted either. */
  #add(raw: UsageEvent): void {
    const event = normalizeEvent(raw);
    if (!event || (this.#log && !this.#log.append(event))) return;
    this.#ingest([event]);
    if (this.#open) this.#startTimer();
  }

  /** Reads lines other processes appended since the last read. Also runs every 10 s after `load()`. */
  async refresh(): Promise<void> {
    if (!this.#log) return;
    const now = this.#clock();
    if (this.#prunedDay !== utcDay(now)) await this.#pruneFiles(now);
    this.#ingest(await this.#log.readNew(utcDay(now - USAGE_RETENTION_DAYS * DAY_MS)));
    this.#prune(now);
  }

  /** Deletes day files older than 35 days; a long-running daemon does it again once per UTC day. */
  async #pruneFiles(now: number): Promise<void> {
    await this.#log?.prune(now);
    this.#prunedDay = utcDay(now);
  }

  #ingest(events: readonly UsageEvent[]): void {
    if (events.length === 0) return;
    const cutoff = this.#clock() - RAW_EVENTS_MS;
    this.#raw = [...this.#raw, ...events.filter((event) => event.t >= cutoff)];
    const daily = new Map(this.#daily);
    for (const event of events) {
      if (event.k !== "req" && event.k !== "tok") continue;
      const day = utcDay(event.t);
      const key = dailyKey(day, event.p, event.m);
      const base: DailyAggregate = daily.get(key) ?? { day, provider: event.p, model: event.m, ...EMPTY_TALLY };
      daily.set(key, { ...base, ...addToTally(base, event) });
    }
    this.#daily = daily;
  }

  #prune(now: number): void {
    const cutoff = now - RAW_EVENTS_MS;
    const firstDay = utcDay(now - USAGE_RETENTION_DAYS * DAY_MS);
    this.#raw = this.#raw.filter((event) => event.t >= cutoff);
    this.#daily = new Map([...this.#daily].filter(([, row]) => row.day >= firstDay));
  }

  /** Raw events (any process) with `t >= since`, oldest first as read. At most 48 h back. */
  events(since: number): readonly UsageEvent[] {
    return this.#raw.filter((event) => event.t >= since);
  }

  /** Per (UTC day, provider, model) aggregates for monthly windows. */
  daily(): readonly DailyAggregate[] {
    return [...this.#daily.values()];
  }

  /** Today's rows (local day), every process included, in the shape `/api/status` has always used. */
  today(): UsageRow[] {
    const day = localDay(this.#clock());
    const rows = new Map<string, Tally>();
    for (const event of this.#raw) {
      if ((event.k !== "req" && event.k !== "tok") || localDay(event.t) !== day) continue;
      const key = `${event.p}\u0000${event.m}`;
      rows.set(key, addToTally(rows.get(key) ?? EMPTY_TALLY, event));
    }
    return [...rows].map(([key, tally]) => {
      const [provider = "", model = ""] = key.split("\u0000");
      return toRow(day, provider, model, tally);
    }).filter((row) => row.requests > 0 || row.promptTokens > 0 || row.completionTokens > 0);
  }

  #startTimer(): void {
    if (!this.#log || this.#timer) return;
    this.#timer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS);
    this.#timer.unref();
  }

  /** Make this process's most recent usage events visible to other log readers. */
  async drainEventLog(): Promise<void> {
    await this.#log?.flush();
  }

  /**
   * Drains the append queue and stops the refresh timer for good (the gateway's `close()` calls
   * this). A late record still reaches memory and the log, but restarts no timer; only `load()` does.
   */
  async flush(): Promise<void> {
    this.#open = false;
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    await this.drainEventLog();
  }
}

function toRow(day: string, provider: string, model: string, tally: Tally): UsageRow {
  return {
    day,
    provider,
    model,
    requests: tally.requests,
    ok: tally.ok,
    rateLimited: tally.rateLimited,
    failed: tally.failed,
    promptTokens: tally.promptTokens,
    completionTokens: tally.completionTokens,
  };
}
