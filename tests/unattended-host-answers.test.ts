import { describe, expect, it } from "vitest";
import type { RouteSnapshot } from "../src/agent/sandbox/types.js";
import type { LoopQuestion, PermissionRequest } from "../src/agent/types.js";
import { createUnattendedHost } from "../src/agent/unattended/host.js";
import { fakeSandboxExecutor } from "./helpers/fake-sandbox-executor.js";

const start = 1_000_000;
const route: RouteSnapshot = {
  alias: "freevibe/agent",
  candidates: [{ provider: "kilo", model: "kilo-auto/free" }],
  providers: [{ id: "kilo", billing: "never", keyless: true, privacy: "unknown" }],
  billingAccepted: false,
};
const origin = { provider: "kilo", model: "kilo-auto/free" };
const quota = { kind: "quota", attempts: [], localAvailable: false } as const;
const repeating = { kind: "repeating", tool: "read_file", times: 3 } as const;
const markup = { kind: "markup-leak", origin } as const;

const hostFor = (snapshot: RouteSnapshot = route, now = () => start, duration = 12 * 3_600_000) => createUnattendedHost({
  executor: fakeSandboxExecutor().executor, route: snapshot, now,
  budget: { preset: "custom", deadline: start + duration, maxAttempts: 10, commandTimeoutMs: 120_000 },
  usageLogDir: "/fixture-usage-log",
});

describe("unattended answers", () => {
  it("denies permission for files and commands without a prompt", async () => {
    const host = hostFor();
    const file: PermissionRequest = { kind: "file", tool: "write_file", diff: { path: "a.txt", added: 1, removed: 0, isNewFile: true, lines: [] }, requestedBy: origin };
    const command = { kind: "command", command: "npm test", requestedBy: origin } as PermissionRequest;
    for (const request of [file, command]) {
      expect(await host.askPermission(request)).toEqual({ kind: "deny", note: "Nobody can approve this now." });
    }
  });

  it("answers the first repeated or markup failure and stops on the second", async () => {
    const host = hostFor();
    expect(await host.ask(repeating)).toEqual({ kind: "tell", note: "You repeated the same call 3 times. Change approach, or finish and say what is blocking you." });
    expect(await host.ask(markup)).toEqual({ kind: "retry-other-model" });
    expect(await host.ask(repeating)).toEqual({ kind: "stop" });
    expect(await host.ask(markup)).toEqual({ kind: "stop" });
  });

  it("waits for a known quota reset through the deadline", async () => {
    const host = hostFor(route, () => start, 3_600_000);
    const known = (resetsAt: number): LoopQuestion => ({ ...quota, resetsAt });
    expect(await host.ask(known(start + 3_600_000))).toEqual({ kind: "wait-until", at: start + 3_600_000 });
    expect(await host.ask(known(start + 3_600_001))).toEqual({ kind: "stop" });
  });

  it("backs off for unknown quota resets and bounds waits by the deadline", async () => {
    let now = start;
    const host = hostFor(route, () => now, 3 * 3_600_000);
    for (const minutes of [15, 30, 60, 60]) {
      const expected = now + minutes * 60_000;
      expect(await host.ask(quota)).toEqual({ kind: "wait-until", at: expected });
      now = expected;
    }
    expect(await host.ask(quota)).toEqual({ kind: "stop" });
  });

  it("only switches to an accepted and currently ready local fallback, and does it once", async () => {
    const localQuestion = { ...quota, localAvailable: true };
    expect(await hostFor().ask(localQuestion)).toEqual({ kind: "wait-until", at: start + 900_000 });
    const withLocal: RouteSnapshot = {
      ...route, localModel: "small-coder:3b",
      providers: [...route.providers, { id: "ollama", billing: "never", keyless: true, privacy: "local" }],
    };
    const host = hostFor(withLocal);
    expect(await host.ask(quota)).toEqual({ kind: "wait-until", at: start + 900_000 });
    expect(await host.ask(localQuestion)).toEqual({ kind: "use-local" });
    expect(await host.ask(localQuestion)).toEqual({ kind: "wait-until", at: start + 1_800_000 });
  });
});
