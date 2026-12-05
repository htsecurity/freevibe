import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ProgressEvent, RequestGate, RouteSnapshot } from "../src/agent/sandbox/types.js";
import { createUnattendedHost, type UnattendedHostOptions } from "../src/agent/unattended/host.js";
import { EventLog } from "../src/usage/event-log.js";
import type { UsageEvent } from "../src/usage/types.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const hour = 3_600_000;
const now = Date.UTC(2026, 11, 5, 0, 30);
const budget = { preset: "custom", deadline: now + hour, maxAttempts: 1_000, commandTimeoutMs: 120_000 } as const;
const route: RouteSnapshot = {
  alias: "freevibe/agent",
  candidates: [{ provider: "kilo", model: "kilo-auto/free" }, { provider: "groq", model: "fixture" }],
  providers: [
    { id: "kilo", billing: "never", keyless: true, privacy: "unknown" },
    { id: "groq", billing: "never", keyless: false, privacy: "no" },
  ],
  billingAccepted: false,
};
const gate: RequestGate = { step: 1, startedAt: now, now, appRequests: 0, attemptsUsed: 0 };

let project: TempProject;
let writer: EventLog;
beforeEach(async () => {
  project = await createTempProject({});
  writer = new EventLog(join(project.root, "usage"));
});
afterEach(async () => { await project.cleanup(); });

const hostFor = (extra: Partial<UnattendedHostOptions> = {}) => createUnattendedHost({
  executor: fakeSandboxExecutor().executor, route, budget, now: () => now, usageLogDir: writer.dir, ...extra,
});

const req = (t: number, p: string, src: "app" | "daemon" = "daemon"): Extract<UsageEvent, { k: "req" }> => ({
  v: 1, k: "req", t, p, m: "fixture", src, o: "rate_limited",
});
const bench = (p: string, until: number, m?: string): UsageEvent => ({
  v: 1, k: "bench", t: now - 2 * hour, p, ...(m ? { m } : {}), until, reason: "rate_limited", exhausted: true,
});

async function append(...events: UsageEvent[]): Promise<void> {
  for (const event of events) writer.append(event);
  await writer.flush();
}

describe("rolling unattended pace", () => {
  it("counts failed and successful requests across processes, ignoring expired and future lines", async () => {
    const host = hostFor({ budget: { ...budget, pacePerHour: 2 } });
    await append(req(now - hour, "kilo"), req(now + 60_000, "kilo"), req(now - 45 * 60_000, "groq"));
    expect(await host.beforeRequest(gate)).toEqual({ kind: "allow", landingNote: false });
    await append({ ...req(now, "other", "app"), o: "ok" });
    expect(await host.beforeRequest(gate)).toEqual({ kind: "wait", until: now + 15 * 60_000, reason: "pace" });
    expect(await host.beforeRequest({ ...gate, now: now + 15 * 60_000 })).toEqual({ kind: "wait", until: now + hour, reason: "pace" });
  });

  it("uses the shared 180-attempt Kilo hour only on keyless Kilo routes", async () => {
    await append(...Array.from({ length: 179 }, (_, i) => req(now - 1000 - i, "kilo")), req(now, "groq"));
    const host = hostFor();
    expect(await host.beforeRequest(gate)).toEqual({ kind: "allow", landingNote: false });
    await append(req(now, "kilo", "app"));
    expect(await host.beforeRequest(gate)).toEqual({ kind: "wait", until: now + hour - 1_178, reason: "shared-hour" });
    const keyed = { ...route, providers: route.providers.map((provider) => ({ ...provider, keyless: false })) };
    expect(await hostFor({ route: keyed }).beforeRequest(gate)).toEqual({ kind: "allow", landingNote: false });
  });

  it("enforces this run's Kilo-only 60-attempt pace with Groq still in the route", async () => {
    const replay: ProgressEvent[] = Array.from({ length: 59 }, (_, i) => ({
      v: 1, k: "attempt", t: now - 1000 - i, provider: "kilo", model: "kilo-auto/free",
    }));
    const host = hostFor({ replay });
    host.emit({ type: "attempt", n: 1, provider: "groq", model: "fixture" });
    expect(await host.beforeRequest(gate)).toEqual({ kind: "allow", landingNote: false });
    host.emit({ type: "attempt", n: 1, provider: "kilo", model: "kilo-auto/free" });
    expect(await host.beforeRequest(gate)).toEqual({ kind: "wait", until: now + hour - 1058, reason: "shared-hour" });
  });

  it("only waits for external benches when every route candidate is covered", async () => {
    const host = hostFor();
    await append(bench("kilo", now + 120_000), bench("groq", now + 30_000, "other-model"));
    expect(await host.beforeRequest(gate)).toEqual({ kind: "allow", landingNote: false });
    await append(bench("groq", now + 60_000, "fixture"));
    expect(await host.beforeRequest(gate)).toEqual({ kind: "wait", until: now + 60_000, reason: "bench" });
    expect(await host.beforeRequest({ ...gate, now: now + 60_000 })).toEqual({ kind: "allow", landingNote: false });
  });
});
