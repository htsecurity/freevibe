import { chmod, mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FailureKind } from "../gateway/retry.js";
import type { QuotaUnit, UsageEvent } from "./types.js";

/**
 * The append-only usage event log (spec §8.2): `<dir>/<UTC-YYYY-MM-DD>.jsonl`, folder 0700,
 * files 0600, kept 35 days. Every freevibe process (the app and the daemon) appends whole lines
 * with O_APPEND, one write per line, so lines from two processes never interleave. Nothing is
 * ever rewritten. This module imports only Node built-ins and zod at runtime, so a test can load
 * it in a child process.
 */

export const USAGE_RETENTION_DAYS = 35;
/** One line, newline included, never exceeds this many bytes (§8.2). */
export const MAX_LINE_BYTES = 1024;
/**
 * Text fields are cut to this many bytes as written (UTF-8, after JSON escaping); at most three
 * free-text fields per event, so a line always stays under 1 KB.
 */
const MAX_FIELD_BYTES = 200;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const DAY_MS = 24 * 60 * 60 * 1000;
const FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const NEWLINE = 0x0a;

const FAILURE_KINDS = ["rate_limited", "auth", "not_found", "bad_request", "upstream", "network", "timeout", "empty"] as const;
const QUOTA_UNITS = ["requests", "tokens", "input-tokens", "output-tokens", "neurons", "calls"] as const;
// Compile-time guards: the runtime lists must name every member of the contract types.
const failureKindsComplete: [FailureKind] extends [(typeof FAILURE_KINDS)[number]] ? true : never = true;
const quotaUnitsComplete: [QuotaUnit] extends [(typeof QUOTA_UNITS)[number]] ? true : never = true;
void failureKindsComplete;
void quotaUnitsComplete;

const field = z.string().min(1).refine((text) => escapedBytes(text) <= MAX_FIELD_BYTES);
const time = z.number().int().nonnegative();
const count = z.number().int().nonnegative();

/** Bytes a string takes inside a JSON line (escapes such as `\u001b` included). */
function escapedBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
}

/**
 * Validates one parsed line. Unknown keys are dropped; an unknown `v` or `k` fails, and so does a
 * live reading whose `remaining` exceeds its `limit` (the pair is inconsistent, §8.4 rule 2).
 */
export const usageEventSchema = z.discriminatedUnion("k", [
  z.object({
    v: z.literal(1),
    k: z.literal("req"),
    t: time,
    src: z.enum(["app", "daemon"]),
    p: field,
    m: field,
    o: z.enum(["ok", "rate_limited", "failed"]),
    pt: count.optional(),
    ct: count.optional(),
  }),
  z.object({ v: z.literal(1), k: z.literal("tok"), t: time, p: field, m: field, served: field.optional(), pt: count.optional(), ct: count.optional() }),
  z.object({
    v: z.literal(1),
    k: z.literal("bench"),
    t: time,
    p: field,
    m: field.optional(),
    until: time,
    reason: z.enum(FAILURE_KINDS),
    exhausted: z.boolean(),
    resetsAt: time.optional(),
  }),
  z.object({
    v: z.literal(1),
    k: z.literal("live"),
    t: time,
    p: field,
    m: field.optional(),
    parser: field,
    unit: z.enum(QUOTA_UNITS),
    window: z.enum(["minute", "day"]),
    limit: count.optional(),
    remaining: count.optional(),
    resetsAt: time.optional(),
  }),
]).refine((event) => event.k !== "live" || event.limit === undefined || event.remaining === undefined || event.remaining <= event.limit);

/** UTC calendar day of an epoch-ms time, YYYY-MM-DD. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function eventFileName(ms: number): string {
  return `${utcDay(ms)}.jsonl`;
}

/** Cuts a string so its JSON-escaped UTF-8 form is at most `maxBytes`, without splitting a code point. */
function clampBytes(text: string, maxBytes: number): string {
  if (escapedBytes(text) <= maxBytes) return text;
  let result = "";
  let size = 0;
  for (const char of text) {
    size += escapedBytes(char);
    if (size > maxBytes) break;
    result += char;
  }
  return result;
}

const OPTIONAL_COUNTS = ["pt", "ct", "limit", "remaining", "resetsAt"] as const;

/**
 * The event as it is stored: text fields cut to 200 escaped bytes (so a line always fits in 1 KB) and
 * optional numbers that are not non-negative integers dropped (an upstream may report 1.5 or -1
 * tokens; the attempt still counts). Undefined only when a required field is unusable.
 */
export function normalizeEvent(event: UsageEvent): UsageEvent | undefined {
  const entries = Object.entries(event)
    .filter(([key, value]) => !(OPTIONAL_COUNTS as readonly string[]).includes(key) || (Number.isSafeInteger(value) && (value as number) >= 0))
    .map(([key, value]) => [key, typeof value === "string" ? clampBytes(value, MAX_FIELD_BYTES) : value]);
  const parsed = usageEventSchema.safeParse(Object.fromEntries(entries));
  return parsed.success ? parsed.data : undefined;
}

/** The line written for an event (with its newline), or undefined when it is unusable. */
export function serializeEvent(event: UsageEvent): string | undefined {
  const normalized = normalizeEvent(event);
  if (!normalized) return undefined;
  const line = `${JSON.stringify(normalized)}\n`;
  return Buffer.byteLength(line, "utf8") <= MAX_LINE_BYTES ? line : undefined;
}

/** Parses one line (without its newline). Returns undefined for anything that is not a valid event. */
export function parseEventLine(line: string): UsageEvent | undefined {
  if (line.length === 0 || Buffer.byteLength(line, "utf8") >= MAX_LINE_BYTES) return undefined;
  try {
    const parsed = usageEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Complete lines in a chunk: everything up to the last newline. `consumed` is in bytes. */
export function completeLines(chunk: Buffer): { lines: string[]; consumed: number } {
  const last = chunk.lastIndexOf(NEWLINE);
  if (last < 0) return { lines: [], consumed: 0 };
  const text = chunk.subarray(0, last).toString("utf8");
  return { lines: text.split("\n"), consumed: last + 1 };
}

/**
 * Appends events through a serialized queue and reads lines other processes appended, from the
 * byte offset reached last time. Lines this instance wrote are skipped on read (by exact text, as a
 * multiset), because the caller already counted them when it recorded them.
 */
export class EventLog {
  readonly #dir: string;
  #queue: Promise<void> = Promise.resolve();
  #reads: Promise<unknown> = Promise.resolve();
  #dirReady = false;
  #offsets: ReadonlyMap<string, number> = new Map();
  #own: ReadonlyMap<string, number> = new Map();

  constructor(dir: string) {
    this.#dir = dir;
  }

  get dir(): string {
    return this.#dir;
  }

  /** Queues one event. Never throws: a full or read-only disk only loses the line. */
  append(event: UsageEvent): boolean {
    const line = serializeEvent(event);
    if (!line) return false;
    const file = join(this.#dir, eventFileName(event.t));
    const key = line.slice(0, -1);
    this.#own = withCount(this.#own, key, 1);
    this.#queue = this.#queue.then(() => this.#write(file, line, key));
    return true;
  }

  /** Resolves when every queued line has been written (or has failed). */
  async flush(): Promise<void> {
    await this.#queue;
  }

  async #write(file: string, line: string, key: string): Promise<void> {
    try {
      await this.#writeOnce(file, line);
    } catch {
      // The folder may have been deleted while running: create it again and retry once.
      this.#dirReady = false;
      try {
        await this.#writeOnce(file, line);
      } catch {
        this.#dirReady = false;
        this.#own = withCount(this.#own, key, -1);
      }
    }
  }

  async #writeOnce(file: string, line: string): Promise<void> {
    await this.#ensureDir();
    const handle = await open(file, "a", FILE_MODE);
    try {
      await handle.write(Buffer.from(line, "utf8"));
    } finally {
      await handle.close();
    }
  }

  async #ensureDir(): Promise<void> {
    if (this.#dirReady) return;
    await mkdir(this.#dir, { recursive: true, mode: DIR_MODE });
    await chmod(this.#dir, DIR_MODE).catch(() => undefined);
    this.#dirReady = true;
  }

  /** Day files from `fromDay` (inclusive), oldest first. */
  async #dayFiles(fromDay: string): Promise<string[]> {
    try {
      const names = await readdir(this.#dir);
      return names.filter((name) => (FILE_PATTERN.exec(name)?.[1] ?? "") >= fromDay).sort();
    } catch {
      return [];
    }
  }

  /**
   * Events appended since the last read, in files from `fromDay` on; skips this instance's own
   * lines. Calls are serialized, so two overlapping refreshes never read the same bytes twice.
   */
  readNew(fromDay: string): Promise<UsageEvent[]> {
    const run = this.#reads.then(() => this.#readNewNow(fromDay));
    this.#reads = run.catch(() => undefined);
    return run;
  }

  async #readNewNow(fromDay: string): Promise<UsageEvent[]> {
    const events: UsageEvent[] = [];
    for (const name of await this.#dayFiles(fromDay)) {
      for (const line of await this.#readFileTail(name)) {
        const ownCount = this.#own.get(line) ?? 0;
        if (ownCount > 0) {
          this.#own = withCount(this.#own, line, -1);
          continue;
        }
        const event = parseEventLine(line);
        if (event) events.push(event);
      }
    }
    return events;
  }

  async #readFileTail(name: string): Promise<string[]> {
    const file = join(this.#dir, name);
    try {
      const size = (await stat(file)).size;
      const known = this.#offsets.get(name) ?? 0;
      const offset = size < known ? 0 : known;
      if (size <= offset) return [];
      const handle = await open(file, "r");
      try {
        const buffer = Buffer.alloc(size - offset);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
        const { lines, consumed } = completeLines(buffer.subarray(0, bytesRead));
        this.#offsets = new Map([...this.#offsets, [name, offset + consumed]]);
        return lines;
      } finally {
        await handle.close();
      }
    } catch {
      return [];
    }
  }

  /** Deletes day files older than the retention window. Best effort. */
  async prune(now: number): Promise<void> {
    const cutoff = utcDay(now - USAGE_RETENTION_DAYS * DAY_MS);
    try {
      const names = await readdir(this.#dir);
      const old = names.filter((name) => {
        const day = FILE_PATTERN.exec(name)?.[1];
        return day !== undefined && day < cutoff;
      });
      await Promise.all(old.map((name) => rm(join(this.#dir, name), { force: true })));
    } catch {
      // A missing folder has nothing to prune.
    }
  }
}

function withCount(map: ReadonlyMap<string, number>, key: string, delta: number): ReadonlyMap<string, number> {
  const next = (map.get(key) ?? 0) + delta;
  const copy = new Map(map);
  if (next > 0) copy.set(key, next);
  else copy.delete(key);
  return copy;
}
