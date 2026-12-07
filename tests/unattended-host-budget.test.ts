import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentSession } from "../src/agent/loop.js";
import { LANDING_NOTE } from "../src/agent/guards.js";
import type { ProgressEvent, RequestGate, RouteSnapshot } from "../src/agent/sandbox/types.js";
import { createUnattendedBudget } from "../src/agent/unattended/budget.js";
import { createUnattendedHost, type UnattendedHostOptions } from "../src/agent/unattended/host.js";
import { errorAnswer, fakeClock, scriptedTransport, textAnswer, toolAnswer } from "./helpers/agent-fixtures.js";
import type { EscalationSignal } from "../src/agent/types.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";
import { mkdir, truncate, writeFile } from "node:fs/promises";

let project: TempProject;
const start = 1_000_000;
const budget = { preset: "custom", maxAttempts: 12, deadline: start + 900_000, commandTimeoutMs: 120_000 } as const;
const route: RouteSnapshot = {
  alias: "freevibe/coder",
  candidates: [{ provider: "kilo", model: "kilo-auto/free" }],
  providers: [{ id: "kilo", keyless: true, privacy: "unknown", billing: "never" }],
  billingAccepted: false,
};

const gate = (extra: Partial<RequestGate> = {}): RequestGate => ({
  step: 1, now: start, startedAt: start, attemptsUsed: 0, appRequests: 0, ...extra,
});

const hostFor = (extra: Partial<UnattendedHostOptions> = {}) => createUnattendedHost({
  executor: fakeSandboxExecutor().executor, budget, route, usageLogDir: join(project.root, "usage"), now: () => start, ...extra,
});

beforeEach(async () => { project = await createTempProject({ "src/file.txt": "sample" }); });
afterEach(async () => { await project.cleanup(); });

describe("unattended budgets", () => {
  it("stops a retrying router with at most four extra upstream attempts", async () => {
    const transport = scriptedTransport([], errorAnswer({ kind: "rate_limited", retryAfterMs: 1_000, attempts: [] }, { attempts: 5, provider: "kilo" }));
    const root = join(project.root, "copy");
    await mkdir(root);
    const executor = fakeSandboxExecutor({ root, projectRoot: project.root }).executor;
    const host = hostFor({ executor, budget: { ...budget, maxAttempts: 11 } });
    const clock = fakeClock(start);
    const session = await createAgentSession({
      host, executor, transport, upstream: transport.feed, clock, stepCap: 11, lang: "en", globalSecrets: [],
    });
    try {
      expect((await session.runTurn("Update the documentation.", new AbortController().signal)).stoppedBy).toBe("requests");
      expect(transport.attempts()).toBe(15);
      expect(transport.requests().filter(({ messages }) => messages.some(({ content }) => content === LANDING_NOTE))).toHaveLength(1);
    } finally {
      session.close();
    }
  });

  it("forwards a repeat's escalation signal and never stops the run on a repeat", async () => {
    const root = join(project.root, "copy");
    await mkdir(join(root, "src"), { recursive: true });
    await writeFile(join(root, "src/file.txt"), "sample");
    const executor = fakeSandboxExecutor({ root, projectRoot: project.root }).executor;
    let escalations: readonly EscalationSignal[] = [];
    const host = hostFor({ executor, onEscalate: (signal) => { escalations = [...escalations, signal]; } });
    const read = toolAnswer("kilo", [{ name: "read_file", args: { path: "src/file.txt" } }]);
    const transport = scriptedTransport([read, read, read, read, textAnswer("kilo", "Done.")]);
    const session = await createAgentSession({
      host, executor, transport, upstream: transport.feed, clock: fakeClock(start), stepCap: 11, lang: "en", globalSecrets: [],
    });
    try {
      expect((await session.runTurn("Read the file.", new AbortController().signal)).stoppedBy).toBe("done");
      expect(escalations).toEqual([expect.objectContaining({ reason: "repeat", tool: "read_file", times: 4 })]);
    } finally {
      session.close();
    }
  });

  it("stops for user, attempts and deadline in order, and emits the landing decision once", async () => {
    let stop = true;
    const host = hostFor({ shouldStop: () => stop });
    const exceeded = gate({ attemptsUsed: 12, now: budget.deadline });
    expect(await host.beforeRequest(exceeded)).toEqual({ kind: "stop", reason: "user" });
    stop = false;
    expect(await host.beforeRequest(exceeded)).toEqual({ kind: "stop", reason: "requests" });
    expect(await host.beforeRequest(gate({ now: budget.deadline }))).toEqual({ kind: "stop", reason: "deadline" });
    expect(await host.beforeRequest(gate({ attemptsUsed: 10 }))).toEqual({ kind: "allow", landingNote: false });
    expect(await host.beforeRequest(gate({ attemptsUsed: 11 }))).toEqual({ kind: "allow", landingNote: true });
    expect(await host.beforeRequest(gate({ now: budget.deadline - 1 }))).toEqual({ kind: "allow", landingNote: false });
    expect(await hostFor().beforeRequest(gate({ now: start + 810_000 }))).toEqual({ kind: "allow", landingNote: true });
  });

  it("replays attempt usage, the landing note and steady-state stuck counters", async () => {
    const events: ProgressEvent[] = [
      { v: 1, k: "attempt", t: start, provider: "kilo", model: "kilo-auto/free" },
      { v: 1, k: "note", t: start, note: "landing" },
      ...Array.from({ length: 11 }, (_, i) => ({ v: 1 as const, k: "step" as const, t: start, step: i + 1 })),
    ];
    const host = hostFor({ replay: events });
    expect(await host.beforeRequest(gate({ attemptsUsed: 10, step: 12 }))).toEqual({ kind: "allow", landingNote: false });
    expect(await host.beforeRequest(gate({ attemptsUsed: 11, step: 12 }))).toEqual({ kind: "stop", reason: "requests" });
    host.emit({ type: "step-start", step: 1 });
    expect(await host.beforeRequest(gate())).toEqual({ kind: "allow", landingNote: false });
    host.emit({ type: "step-start", step: 2 });
    expect(await host.beforeRequest(gate({ step: 2 }))).toEqual({ kind: "stop", reason: "stuck" });
  });

  it("stops after the same command exits with the same code five times", async () => {
    const host = hostFor();
    for (let i = 0; i < 4; i += 1) {
      host.emit({
        type: "tool-end", callId: `fixture-${i}`, name: "run_command", declined: false,
        result: { ok: false, summary: { en: "exit 1", es: "salida 1" }, content: "", command: { text: "npm test", exitCode: 1, ms: 10 } },
      });
    }
    expect(await host.beforeRequest(gate())).toEqual({ kind: "allow", landingNote: false });
    host.emit({
      type: "tool-end", callId: "fixture-4", name: "run_command", declined: false,
      result: { ok: false, summary: { en: "exit 1", es: "salida 1" }, content: "", command: { text: "npm test", exitCode: 1, ms: 10 } },
    });
    expect(await host.beforeRequest(gate())).toEqual({ kind: "stop", reason: "stuck" });
  });

  it("treats a file change in the sandbox as progress even without a tool diff", async () => {
    const executor = fakeSandboxExecutor({ root: project.root }).executor;
    const host = hostFor({ executor, copyBaselineBytes: 10_000 });
    for (let step = 1; step <= 12; step += 1) {
      host.emit({ type: "step-start", step });
      expect(await host.beforeRequest(gate({ step }))).toEqual({ kind: "allow", landingNote: false });
    }
    await writeFile(join(project.root, "src/file.txt"), "changed");
    host.emit({ type: "step-start", step: 13 });
    expect(await host.beforeRequest(gate({ step: 13 }))).toEqual({ kind: "allow", landingNote: false });
  });

  it("halts when the copy exceeds the disk-growth limit", async () => {
    const executor = fakeSandboxExecutor({ root: project.root }).executor;
    const host = hostFor({ executor, copyBaselineBytes: 10_000 });
    expect(await host.beforeRequest(gate())).toEqual({ kind: "allow", landingNote: false });
    await truncate(join(project.root, "src/file.txt"), 1024 ** 3 + 10_001);
    host.emit({ type: "step-start", step: 2 });
    expect(await host.beforeRequest(gate({ step: 2 }))).toEqual({ kind: "stop", reason: "stuck" });
  });

  it("sets the presets, applies the mixed-route Kilo default, and rejects invalid custom limits", () => {
    const now = new Date(2026, 11, 5, 23).getTime();
    expect(createUnattendedBudget({ preset: "two-hours", now, route })).toEqual({
      preset: "two-hours", deadline: now + 7_200_000, maxAttempts: 200, kiloPacePerHour: 60, commandTimeoutMs: 120_000,
    });
    expect(createUnattendedBudget({ preset: "until-0700", now, route })).toMatchObject({
      maxAttempts: 600, pacePerHour: 100, deadline: new Date(2026, 11, 6, 7).getTime(),
    });
    expect(() => createUnattendedBudget({ preset: "custom", now, route, durationMs: 60_000, maxAttempts: 10 })).toThrow();
    expect(() => createUnattendedBudget({ preset: "custom", now, route, durationMs: 900_000, maxAttempts: 1_001 })).toThrow();
  });
});
