import { spawn } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventLog, MAX_LINE_BYTES, completeLines, eventFileName, parseEventLine, serializeEvent, utcDay } from "../src/usage/event-log.js";
import type { UsageEvent } from "../src/usage/types.js";

const T0 = Date.UTC(2026, 11, 4, 10, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function req(t: number, extra: Partial<Extract<UsageEvent, { k: "req" }>> = {}): UsageEvent {
  return { v: 1, k: "req", t, src: "app", p: "kilo", m: "kilo-auto/free", o: "ok", ...extra };
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "fv-usage-log-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("lines", () => {
  it("round-trips every event kind", () => {
    const events: UsageEvent[] = [
      req(T0, { pt: 5, ct: 7 }),
      { v: 1, k: "tok", t: T0, p: "kilo", m: "kilo-auto/free", served: "x/y", pt: 1, ct: 2 },
      { v: 1, k: "bench", t: T0, p: "cloudflare", until: T0 + 1000, reason: "rate_limited", exhausted: true, resetsAt: T0 + 1000 },
      { v: 1, k: "live", t: T0, p: "groq", m: "a", parser: "groq-ratelimit", unit: "requests", window: "day", limit: 1000, remaining: 988 },
    ];
    for (const event of events) {
      const line = serializeEvent(event);
      expect(line?.endsWith("\n")).toBe(true);
      expect(parseEventLine((line ?? "").trimEnd())).toEqual(event);
    }
  });

  it("keeps every line under 1 KB by cutting long text fields", () => {
    const line = serializeEvent(req(T0, { m: "m".repeat(5000), p: "p".repeat(5000) }));
    expect(line).toBeDefined();
    expect(Buffer.byteLength(line ?? "", "utf8")).toBeLessThanOrEqual(MAX_LINE_BYTES);
  });

  it("cuts multi-byte text by bytes, so even three long accented fields fit in 1 KB", () => {
    const wide = "ñ😀".repeat(400);
    const line = serializeEvent({ v: 1, k: "tok", t: T0, p: wide, m: wide, served: wide });
    expect(line).toBeDefined();
    expect(Buffer.byteLength(line ?? "", "utf8")).toBeLessThanOrEqual(MAX_LINE_BYTES);
    expect(parseEventLine((line ?? "").trimEnd())).toBeDefined();
  });

  it("bounds text fields as written, after JSON escaping, so escapable characters still fit in 1 KB", () => {
    const escapable = "\x1b".repeat(200);
    const event: UsageEvent = { v: 1, k: "tok", t: T0, p: escapable, m: escapable, served: escapable, pt: 5, ct: 5 };
    const line = serializeEvent(event);
    expect(line).toBeDefined();
    expect(Buffer.byteLength(line ?? "", "utf8")).toBeLessThanOrEqual(MAX_LINE_BYTES);
    const parsed = parseEventLine((line ?? "").trimEnd());
    expect(parsed).toBeDefined();
    expect(serializeEvent(parsed ?? event)).toBe(line);
  });

  it("rejects a live reading whose remaining exceeds its limit, from the log or from a recorder", () => {
    const inconsistent: UsageEvent = { v: 1, k: "live", t: T0, p: "groq", m: "a", parser: "groq-ratelimit", unit: "requests", window: "day", limit: 10, remaining: 50 };
    expect(serializeEvent(inconsistent)).toBeUndefined();
    expect(parseEventLine(JSON.stringify(inconsistent))).toBeUndefined();
    expect(parseEventLine(JSON.stringify({ ...inconsistent, remaining: 10 }))).toBeDefined();
  });

  it("drops unusable optional numbers but keeps the event", () => {
    const line = serializeEvent(req(T0, { pt: 1.5, ct: -2 }));
    expect(parseEventLine((line ?? "").trimEnd())).toEqual(req(T0));
    expect(serializeEvent(req(T0, { p: "" }))).toBeUndefined();
  });

  it("rejects malformed, unknown-version and unknown-kind lines", () => {
    expect(parseEventLine("not json")).toBeUndefined();
    expect(parseEventLine(JSON.stringify({ ...req(T0), v: 2 }))).toBeUndefined();
    expect(parseEventLine(JSON.stringify({ ...req(T0), k: "other" }))).toBeUndefined();
    expect(parseEventLine(JSON.stringify({ ...req(T0), o: "maybe" }))).toBeUndefined();
    expect(parseEventLine(JSON.stringify({ ...req(T0), t: -1 }))).toBeUndefined();
    expect(parseEventLine("x".repeat(MAX_LINE_BYTES + 1))).toBeUndefined();
  });

  it("splits complete lines and leaves a partial tail unread", () => {
    const chunk = Buffer.from('{"a":1}\n{"b":2}\n{"c":', "utf8");
    expect(completeLines(chunk)).toEqual({ lines: ['{"a":1}', '{"b":2}'], consumed: 16 });
    expect(completeLines(Buffer.from("partial", "utf8"))).toEqual({ lines: [], consumed: 0 });
  });

  it("names files by UTC day", () => {
    expect(utcDay(Date.UTC(2026, 11, 4, 23, 59))).toBe("2026-12-04");
    expect(eventFileName(Date.UTC(2026, 11, 5, 0, 0))).toBe("2026-12-05.jsonl");
  });
});

describe("EventLog", () => {
  it("appends one line per event into the UTC day file, folder 0700 and files 0600", async () => {
    const log = new EventLog(join(dir, "usage"));
    log.append(req(T0));
    log.append(req(T0 + DAY));
    await log.flush();
    expect((await readdir(join(dir, "usage"))).sort()).toEqual(["2026-12-04.jsonl", "2026-12-05.jsonl"]);
    const text = await readFile(join(dir, "usage", "2026-12-04.jsonl"), "utf8");
    expect(text.split("\n").filter(Boolean)).toHaveLength(1);
    if (process.platform !== "win32") {
      expect((await stat(join(dir, "usage"))).mode & 0o777).toBe(0o700);
      expect((await stat(join(dir, "usage", "2026-12-04.jsonl"))).mode & 0o777).toBe(0o600);
    }
  });

  it("reads only bytes appended since the last offset, and skips its own lines", async () => {
    const usageDir = join(dir, "usage");
    const mine = new EventLog(usageDir);
    const other = new EventLog(usageDir);
    mine.append(req(T0, { m: "mine" }));
    await mine.flush();
    other.append(req(T0, { m: "other-1" }));
    await other.flush();
    expect((await mine.readNew("2026-12-01")).map((event) => event.k === "req" && event.m)).toEqual(["other-1"]);
    expect(await mine.readNew("2026-12-01")).toEqual([]);
    other.append(req(T0 + 1, { m: "other-2" }));
    await other.flush();
    expect((await mine.readNew("2026-12-01")).map((event) => event.k === "req" && event.m)).toEqual(["other-2"]);
  });

  it("counts an identical line from another process once (multiset, not a set)", async () => {
    const usageDir = join(dir, "usage");
    const mine = new EventLog(usageDir);
    const other = new EventLog(usageDir);
    other.append(req(T0));
    await other.flush();
    mine.append(req(T0));
    await mine.flush();
    expect(await mine.readNew("2026-12-01")).toHaveLength(1);
  });

  it("waits for a partial line to be completed and skips garbage lines", async () => {
    const usageDir = join(dir, "usage");
    await mkdir(usageDir, { recursive: true });
    const file = join(usageDir, "2026-12-04.jsonl");
    const line = serializeEvent(req(T0)) ?? "";
    await writeFile(file, `garbage\n${line}${line.slice(0, 10)}`);
    const log = new EventLog(usageDir);
    expect(await log.readNew("2026-12-01")).toHaveLength(1);
    await appendFile(file, line.slice(10));
    expect(await log.readNew("2026-12-01")).toHaveLength(1);
  });

  it("serializes overlapping reads so no line is read twice", async () => {
    const usageDir = join(dir, "usage");
    const writer = new EventLog(usageDir);
    for (let index = 0; index < 50; index += 1) writer.append(req(T0 + index));
    await writer.flush();
    const reader = new EventLog(usageDir);
    const [first, second] = await Promise.all([reader.readNew("2026-12-01"), reader.readNew("2026-12-01")]);
    expect(first.length + second.length).toBe(50);
  });

  it("deletes day files older than 35 days", async () => {
    const usageDir = join(dir, "usage");
    const log = new EventLog(usageDir);
    log.append(req(T0 - 36 * DAY));
    log.append(req(T0 - 34 * DAY));
    await log.flush();
    await log.prune(T0);
    expect(await readdir(usageDir)).toEqual([eventFileName(T0 - 34 * DAY)]);
  });

  it("recreates the folder when it is deleted while running", async () => {
    const usageDir = join(dir, "usage");
    const log = new EventLog(usageDir);
    log.append(req(T0));
    await log.flush();
    await rm(usageDir, { recursive: true, force: true });
    log.append(req(T0 + 1));
    await log.flush();
    expect((await readFile(join(usageDir, eventFileName(T0)), "utf8")).split("\n").filter(Boolean)).toHaveLength(1);
  });

  it("never throws when the folder cannot be created", async () => {
    const blocker = join(dir, "file");
    await writeFile(blocker, "x");
    const log = new EventLog(join(blocker, "usage"));
    log.append(req(T0));
    await expect(log.flush()).resolves.toBeUndefined();
    expect(await log.readNew("2026-12-01")).toEqual([]);
  });
});

/** Transpiles the real event-log module for a plain `node` child (no TS loader on Node 22.0). */
async function childModule(workDir: string): Promise<string> {
  const root = join(import.meta.dirname, "..");
  const source = await readFile(join(root, "src", "usage", "event-log.ts"), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
  }).outputText;
  const zodUrl = pathToFileURL(createRequire(join(root, "package.json")).resolve("zod")).href;
  const modulePath = join(workDir, "event-log.mjs");
  await writeFile(modulePath, output.replace('from "zod"', `from ${JSON.stringify(zodUrl)}`));
  const driver = join(workDir, "driver.mjs");
  await writeFile(
    driver,
    [
      `import { EventLog } from ${JSON.stringify(pathToFileURL(modulePath).href)};`,
      "const [dir, name, count, t] = process.argv.slice(2);",
      "const log = new EventLog(dir);",
      "for (let i = 0; i < Number(count); i += 1) {",
      "  log.append({ v: 1, k: 'req', t: Number(t), src: 'daemon', p: name, m: `model-${i}`, o: 'ok', pt: i, ct: i });",
      "  if (i % 50 === 0) await new Promise((resolve) => setImmediate(resolve));",
      "}",
      "await log.flush();",
    ].join("\n"),
  );
  return driver;
}

function runChild(driver: string, args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [driver, ...args], { stdio: ["ignore", "ignore", "inherit"] });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? -1));
  });
}

describe("two processes", () => {
  it("2 × 1,000 appends from two processes give 2,000 parseable lines", async () => {
    const driver = await childModule(dir);
    const usageDir = join(dir, "usage");
    const codes = await Promise.all([runChild(driver, [usageDir, "alpha", "1000", String(T0)]), runChild(driver, [usageDir, "beta", "1000", String(T0)])]);
    expect(codes).toEqual([0, 0]);
    const text = await readFile(join(usageDir, eventFileName(T0)), "utf8");
    const lines = text.split("\n");
    expect(lines.pop()).toBe("");
    const events = lines.map((line) => parseEventLine(line));
    expect(events.filter((event) => event !== undefined)).toHaveLength(2000);
    expect(events.filter((event) => event?.p === "alpha")).toHaveLength(1000);
    expect(events.filter((event) => event?.p === "beta")).toHaveLength(1000);
    expect(await new EventLog(usageDir).readNew("2026-12-01")).toHaveLength(2000);
  }, 30_000);
});
