/**
 * The session lifecycle the service owns (web spec §1.4 newSession/resume/continueLatest/transcript/
 * requestRestart/close/start and the ChangeTracker [WT] rules; S3 units "dirty-card allow-session calls
 * acceptRisk and /nuevo forgets it" and "ChangeTracker survives reopen and restores from state()"), at
 * service level (S3-R1-01): service copies of tests/controller-change-tracker-lifetime. Building the
 * AgentSession stays the client's (SessionPort.open); the rules around it are the service's.
 */
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentServiceDeps } from "../src/agent/service/agent-service.js";
import type { SessionPort } from "../src/agent/service/session-lifecycle.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { LoadedSession, ResumeResult, SessionSummary, SessionWriter } from "../src/agent/session-store.js";
import type { HistoryEntry, Redactor } from "../src/agent/types.js";

const SECRET = "SECRETvalue1234567890";
const redactor: Redactor = { redact: (text) => text.replaceAll(SECRET, "[redacted]"), redactCommandOutput: (text) => text, longestSecret: SECRET.length };
const ORIGIN = { provider: "kilo", model: "m" } as const;

const writerOf = (id: string): SessionWriter => ({
  id, projectRoot: "/p",
  append: async () => undefined, recordTurn: async () => undefined, recordHandoff: async () => undefined, flush: async () => undefined, release: async () => undefined,
} as unknown as SessionWriter);

const wrote: readonly HistoryEntry[] = [
  { role: "user", text: `crea a.txt ${SECRET}` },
  { role: "assistant", text: "", origin: ORIGIN, toolCalls: [{ id: "c1", name: "write_file", arguments: "{}" }] },
] as unknown as readonly HistoryEntry[];

const loaded = (id: string, entries: readonly HistoryEntry[]): LoadedSession => ({
  id, projectRoot: "/p", createdAt: 0, updatedAt: 0, entries, requests: 0, unansweredCallIds: [], skippedLines: 0, truncatedTail: false,
});

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  /** Every open the port was asked for: the history length and whether grants were kept. */
  readonly opens: { readonly history: number; readonly preserve: boolean; readonly writer?: string }[];
  readonly local: ServiceEvent[];
  readonly restarts: () => number;
}

interface RigOptions {
  readonly chatOnly?: boolean;
  readonly resume?: (id: string) => ResumeResult;
  readonly list?: readonly SessionSummary[];
  /** The client's sandbox entry: it opens its own session when it succeeds. */
  readonly sandbox?: boolean;
  /** Every step of start() in order, as the port and the mode port see it. */
  readonly steps?: string[];
}

function rig(options: RigOptions = {}, extra: Partial<AgentServiceDeps> = {}): Rig {
  const opens: { history: number; preserve: boolean; writer?: string }[] = [];
  let current: { id: string | undefined; history: readonly HistoryEntry[] } | undefined;
  let restarts = 0;
  const local: ServiceEvent[] = [];
  const port: SessionPort = {
    root: "/p",
    chatOnly: options.chatOnly === true,
    async open(history, writer, preserveGrants) {
      options.steps?.push(`open:${writer?.id ?? "new"}`);
      opens.push({ history: history.length, preserve: preserveGrants, ...(writer ? { writer: writer.id } : {}) });
      current = { id: writer?.id ?? `new-${opens.length}`, history };
    },
    current: () => current,
    store: () => ({
      resume: async (id) => options.resume?.(id) ?? { ok: false, reason: "not-found" },
      list: async () => options.list ?? [],
    }),
    restart: async () => { restarts += 1; },
    ...(options.sandbox === undefined ? {} : {
      enterSandbox: async () => {
        options.steps?.push("sandbox");
        if (options.sandbox === true) await port.open([], undefined, false);
        return options.sandbox === true;
      },
    }),
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    sessions: port,
    modes: { current: () => "auto", apply: () => undefined, executor: () => "host", chatOnly: options.chatOnly === true, clearGrants: () => 0 },
    ...extra,
  });
  return { service, opens, local, restarts: () => restarts };
}

describe("one ChangeTracker per service; /nuevo forgets the accepted risk", () => {
  it("every open gets the same tracker; a write stays written; a reopen keeps the risk, newSession forgets it", async () => {
    const { service, opens } = rig();
    const tracker = service.changes;
    await service.newSession();
    tracker.note();
    tracker.acceptRisk();
    expect(tracker.changed()).toBe(false);
    await service.openSession([], undefined, true);
    expect(service.changes).toBe(tracker);
    expect(tracker.changed()).toBe(false);
    await expect(service.newSession()).resolves.toEqual({ status: "applied" });
    expect(service.changes).toBe(tracker);
    expect(tracker.changed()).toBe(true);
    expect(tracker.state()).toMatchObject({ written: true, riskAccepted: false });
    expect(opens.map((open) => open.preserve)).toEqual([false, true, false]);
  });

  it("a new session forgets the hosts approved for this session", async () => {
    const { service } = rig();
    await service.newSession();
    const fetch = service.host.askPermission({ kind: "web", tool: "web_fetch", url: "https://example.org/a", host: "example.org", requestedBy: ORIGIN });
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no card");
    service.answer(prompt.id, { value: "allow-session" }, { id: "tui", kind: "tui" });
    await fetch;
    expect(service.allowsWebHost("example.org")).toBe(true);
    await service.openSession([], undefined, true);
    expect(service.allowsWebHost("example.org")).toBe(true);
    await service.newSession();
    expect(service.allowsWebHost("example.org")).toBe(false);
  });

  it("close() returns the tracker's state, and a service created from it restores it", async () => {
    const { service } = rig();
    await service.newSession();
    service.changes.note();
    service.changes.acceptRisk();
    const closed = await service.close();
    expect(closed.changes).toEqual({ written: true, riskAccepted: true, epochs: {} });
    const restored = rig({}, { changes: { initial: closed.changes } });
    expect(restored.service.changes.state()).toEqual(closed.changes);
    expect(restored.service.changes.changed()).toBe(false);
  });

  it("session-opened reaches clients with the session id", async () => {
    const { service, local } = rig();
    await service.newSession();
    expect(local.filter((event) => event.type === "session-opened")).toEqual([{ type: "session-opened", id: "new-1", resumed: false }]);
  });
});

describe("resume and continue", () => {
  it("a resumed session whose AI wrote marks the tracker, forgets the risk and opens with its history and writer", async () => {
    const { service, opens, local } = rig({ resume: (id) => ({ ok: true, session: loaded(id, wrote), writer: writerOf(id) }) });
    await service.newSession();
    service.changes.acceptRisk();
    const outcome = await service.resume("s-old");
    expect(outcome).toMatchObject({ status: "resumed", id: "s-old" });
    expect(opens.at(-1)).toEqual({ history: 2, preserve: false, writer: "s-old" });
    expect(service.changes.changed()).toBe(true);
    expect(local.filter((event) => event.type === "session-opened").at(-1)).toEqual({ type: "session-opened", id: "s-old", resumed: true });
  });

  it("another process writing it, or chat-only, refuses and opens nothing", async () => {
    const busy = rig({ resume: () => ({ ok: false, reason: "other-process" }) });
    await expect(busy.service.resume("s")).resolves.toEqual({ status: "refused", code: "other-process" });
    expect(busy.opens).toEqual([]);
    const chat = rig({ chatOnly: true, resume: (id) => ({ ok: true, session: loaded(id, []), writer: writerOf(id) }) });
    await expect(chat.service.resume("s")).resolves.toEqual({ status: "refused", code: "chat-only" });
    expect(chat.opens).toEqual([]);
  });

  it("continueLatest resumes the newest session other than the open one, or reports none", async () => {
    const list: SessionSummary[] = [
      { id: "new-1", createdAt: 3, updatedAt: 3, firstPrompt: "", requests: 0 },
      { id: "s-2", createdAt: 2, updatedAt: 2, firstPrompt: "", requests: 0 },
    ];
    const { service, opens } = rig({ list, resume: (id) => ({ ok: true, session: loaded(id, []), writer: writerOf(id) }) });
    await service.newSession();
    await expect(service.continueLatest()).resolves.toMatchObject({ status: "resumed", id: "s-2" });
    expect(opens.at(-1)?.writer).toBe("s-2");
    const empty = rig();
    await expect(empty.service.continueLatest()).resolves.toEqual({ status: "none" });
  });

  it("transcript() is the open session's history as redacted items", async () => {
    const { service } = rig({ resume: (id) => ({ ok: true, session: loaded(id, wrote), writer: writerOf(id) }) });
    await service.resume("s-old");
    const items = service.transcript();
    expect(items).toEqual([{ id: "h0", kind: "user", text: "crea a.txt [redacted]" }]);
  });
});

describe("requestRestart", () => {
  it("idle: restarts now, as the one activity", async () => {
    const { service, restarts, local } = rig();
    expect(service.requestRestart("settings")).toBe("now");
    await service.restarted();
    expect(restarts()).toBe(1);
    expect(local.filter((event) => event.type === "activity")).toEqual([
      { type: "activity", kind: "restart", state: "start" },
      { type: "activity", kind: "restart", state: "end" },
    ]);
  });

  it("while an activity runs: after it ends, once however often it was asked", async () => {
    const { service, restarts } = rig();
    let release: () => void = () => undefined;
    const turn = service.runActivity("turn", () => new Promise<void>((resolve) => { release = resolve; }));
    expect(service.requestRestart("settings")).toBe("after-turn");
    expect(service.requestRestart("providers")).toBe("after-turn");
    expect(restarts()).toBe(0);
    release();
    await turn;
    await service.restarted();
    expect(restarts()).toBe(1);
  });
});

describe("start", () => {
  const notices = (local: readonly ServiceEvent[]): number => local.filter((event) => event.type === "notice").length;

  it("opens a session when none is open, then announces the mode", async () => {
    const { service, opens, local } = rig();
    await expect(service.start()).resolves.toEqual({ sandbox: undefined, resumed: { status: "none" } });
    expect(opens).toEqual([{ history: 0, preserve: false }]);
    expect(notices(local)).toBe(1);
  });

  it("enters the sandbox first (which opens the session), continues the latest one, and can leave the announcement to the client", async () => {
    const steps: string[] = [];
    const list: SessionSummary[] = [{ id: "s-2", createdAt: 2, updatedAt: 2, firstPrompt: "", requests: 0 }];
    const { service, local } = rig({ sandbox: true, steps, list, resume: (id) => ({ ok: true, session: loaded(id, []), writer: writerOf(id) }) });
    const started = await service.start({ enterSandbox: true, continueLast: true, announce: false });
    expect(started).toMatchObject({ sandbox: true, resumed: { status: "resumed", id: "s-2" } });
    expect(steps).toEqual(["sandbox", "open:new", "open:s-2"]);
    expect(notices(local)).toBe(0);
  });

  it("a sandbox that cannot start still opens a host session", async () => {
    const steps: string[] = [];
    const { service } = rig({ sandbox: false, steps });
    await expect(service.start({ enterSandbox: true })).resolves.toMatchObject({ sandbox: false });
    expect(steps).toEqual(["sandbox", "open:new"]);
  });
});
