/**
 * The session tools at service level (web spec §1.4, S6 "Service"): changed files with opaque indexes that
 * are never reused (F13), new/resume/continue refused while an activity runs, undo through two consents
 * bound to the turn shown (host only, noting the tracker before it writes, F2), output, thoughts and grants
 * redacted, compact as the one activity, the session list, loops and security defaults.
 */
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentServiceDeps } from "../src/agent/service/agent-service.js";
import type { SessionPort } from "../src/agent/service/session-lifecycle.js";
import type { SessionToolsPort } from "../src/agent/service/session-tools.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { SessionSummary } from "../src/agent/session-store.js";
import type { AgentEvent, FileDiff, HistoryEntry, Redactor, TurnSummary } from "../src/agent/types.js";
import type { UndoPlan } from "../src/agent/undo.js";

const SECRET = "SECRETvalue1234567890";
const redactor: Redactor = { redact: (text) => text.replaceAll(SECRET, "[redacted]"), redactCommandOutput: (text) => text, longestSecret: SECRET.length };
const WEB = { id: "tab-1", kind: "web" } as const;

const summary = (files: TurnSummary["filesChanged"]): AgentEvent => ({
  type: "turn-end",
  summary: { requests: 1, filesChanged: files, commandsRun: 0, ms: 1 } as unknown as TurnSummary,
});
const diffOf = (path: string): FileDiff => ({ path, added: 1, removed: 0, isNewFile: true, lines: [{ kind: "add", line: 1, text: "x" }] } as unknown as FileDiff);
const toolStart = (id: string, name = "write_file"): AgentEvent => ({ type: "tool-start", call: { id, name, args: "{}" } } as unknown as AgentEvent);
const toolEnd = (id: string, result: Record<string, unknown>, name = "write_file"): AgentEvent => ({ type: "tool-end", callId: id, name, declined: false, result: { ok: true, content: "", ...result } } as unknown as AgentEvent);

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  readonly events: ServiceEvent[];
  readonly undone: { planId: string; overwrite: boolean; notedBefore: boolean }[];
  readonly revoked: string[];
}

interface RigOptions {
  readonly plan?: UndoPlan;
  readonly executor?: "host" | "sandbox";
  readonly chatOnly?: boolean;
  readonly grants?: readonly string[];
  readonly list?: readonly SessionSummary[];
  readonly tokens?: () => number;
}

function rig(options: RigOptions = {}, extra: Partial<AgentServiceDeps> = {}): Rig {
  let current: { id: string | undefined; history: readonly HistoryEntry[] } | undefined;
  const events: ServiceEvent[] = [];
  const undone: Rig["undone"] = [];
  const revoked: string[] = [];
  let plan = options.plan;
  const port: SessionPort = {
    root: "/p", chatOnly: options.chatOnly === true,
    async open(history, writer) { current = { id: writer?.id ?? "new", history }; },
    current: () => current,
    store: () => ({ resume: async () => ({ ok: false, reason: "not-found" }), list: async () => options.list ?? [] }),
    restart: async () => undefined,
  };
  const tools: SessionToolsPort = {
    chatOnly: options.chatOnly === true,
    executor: () => options.executor ?? "host",
    journal: () => ({
      plan: async () => plan,
      undo: async (planId, { overwriteChanged }) => {
        undone.push({ planId, overwrite: overwriteChanged, notedBefore: service.changes.state().written === true });
        const restored = (plan?.files ?? []).filter((file) => overwriteChanged || file.state !== "changed").map((file) => file.rel);
        plan = undefined;
        return { restored, skipped: [] };
      },
    }),
    grants: () => ({ list: () => options.grants ?? [], revoke: (command) => { revoked.push(command); } }),
    compact: async () => true,
    historyTokens: options.tokens ?? (() => 1_000),
    contextWindow: () => 8_000,
    inputHistory: async () => [`npm test ${SECRET}`],
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => events.push(event) },
    sessions: port, tools,
    modes: { current: () => "ask", apply: () => undefined, executor: () => options.executor ?? "host", chatOnly: options.chatOnly === true, clearGrants: () => 0 },
    ...extra,
  });
  return { service, events, undone, revoked };
}

const PLAN: UndoPlan = { id: "202612080000000-aaaaaaaa", createdAt: 0, files: [{ rel: "a.txt", state: "unchanged", action: "restore" }] };
const PLAN_CHANGED: UndoPlan = { ...PLAN, files: [...PLAN.files, { rel: "b.txt", state: "changed", action: "restore" }] };

/** Resolves when a microtask chain has run (consent callbacks are promise continuations). */
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

/** An activity that runs until `release()` is called. */
function holdActivity(service: Rig["service"]): { release: () => void; done: Promise<void> } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const done = service.runActivity("turn", () => gate);
  return { release, done };
}

describe("changed files and diffs", () => {
  it("issues an index per file once and never reuses one; a new session forgets them, an index never issued finds nothing", async () => {
    const { service } = rig();
    await service.newSession();
    service.host.emit(toolStart("c1"));
    service.host.emit(toolEnd("c1", { diff: diffOf("a.txt") }));
    service.host.emit(summary([{ path: "a.txt", added: 1, removed: 0 }]));
    service.host.emit(summary([{ path: "a.txt", added: 3, removed: 1 }, { path: `b-${SECRET}.txt`, added: 2, removed: 0 }]));
    expect(service.changedFiles()).toEqual([
      { index: 0, path: "a.txt", added: 3, removed: 1 },
      { index: 1, path: "b-[redacted].txt", added: 2, removed: 0 },
    ]);
    expect(service.diffAt(0)?.path).toBe("a.txt");
    expect(service.diffAt(1)).toBeUndefined();
    expect(service.diffAt(7)).toBeUndefined();
    await service.newSession();
    expect(service.changedFiles()).toEqual([]);
    expect(service.diffAt(0)).toBeUndefined();
    service.host.emit(summary([{ path: "a.txt", added: 1, removed: 0 }]));
    expect(service.changedFiles()).toEqual([{ index: 2, path: "a.txt", added: 1, removed: 0 }]);
  });

  it("a reopen that keeps grants keeps the changes; a guard-rejected call (no tool-start) adds no diff", async () => {
    const { service } = rig();
    await service.newSession();
    service.host.emit(toolEnd("ghost", { diff: diffOf("x.txt") }));
    service.host.emit(summary([{ path: "x.txt", added: 1, removed: 0 }]));
    await service.openSession([], undefined, true);
    expect(service.changedFiles()).toHaveLength(1);
    expect(service.diffAt(0)).toBeUndefined();
  });
});

describe("output, thoughts, grants, history: redacted on the way out", () => {
  it("keeps the last run_command output (and a ! output), stripped and redacted; it survives a new session", async () => {
    const { service } = rig();
    await service.newSession();
    expect(service.output()).toBeUndefined();
    service.host.emit(toolStart("r1", "run_command"));
    service.host.emit(toolEnd("r1", { fullOutput: `\u001b[31mok ${SECRET}\u001b[0m` }, "run_command"));
    expect(service.output()).toBe("ok [redacted]");
    await service.newSession();
    expect(service.output()).toBe("ok [redacted]");
    service.noteOutput("listado");
    expect(service.output()).toBe("listado");
  });

  it("one thought per model step, the n-th from the end, clamped; none says undefined", async () => {
    const { service } = rig();
    expect(service.thoughts()).toBeUndefined();
    service.host.emit({ type: "attempt", provider: "kilo", model: "m" } as AgentEvent);
    service.host.emit({ type: "reasoning", chars: 4, text: "uno " } as AgentEvent);
    service.host.emit({ type: "reasoning", chars: 30, text: SECRET } as AgentEvent);
    service.host.emit(toolStart("c1"));
    service.host.emit({ type: "reasoning", chars: 3, text: "dos" } as AgentEvent);
    service.host.emit(summary([]));
    expect(service.thoughts()).toMatchObject({ index: 1, total: 2, text: "dos" });
    expect(service.thoughts(2)).toMatchObject({ index: 2, total: 2, text: "uno [redacted]", chars: 34 });
    expect(service.thoughts(9)?.index).toBe(2);
  });

  it("lists grants redacted and revokes the one shown by its redacted form; the history comes back redacted", async () => {
    const made = rig({ grants: ["npm test", `curl -H ${SECRET} x`] });
    expect(made.service.grants()).toEqual(["npm test", "curl -H [redacted] x"]);
    expect(made.service.revokeGrant("curl -H [redacted] x")).toBe(true);
    expect(made.revoked).toEqual([`curl -H ${SECRET} x`]);
    expect(made.service.revokeGrant("rm -rf /")).toBe(false);
    await expect(made.service.inputHistory()).resolves.toEqual(["npm test [redacted]"]);
  });
});

describe("one activity: what rewrites the session waits for the running one", () => {
  it("new, resume and continue answer busy while a turn runs; compact too; they work again after it", async () => {
    const { service } = rig();
    await service.newSession();
    const held = holdActivity(service);
    await expect(service.newSession()).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(service.resume("20261208-000000-aaaa")).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(service.continueLatest()).resolves.toEqual({ status: "refused", code: "busy" });
    await expect(service.compact()).resolves.toEqual({ status: "refused", code: "busy" });
    held.release();
    await held.done;
    await expect(service.newSession()).resolves.toEqual({ status: "applied" });
  });

  it("compact runs as the compact activity and reports the estimate before and after", async () => {
    let tokens = 9_000;
    const { service, events } = rig({ tokens: () => tokens }, {});
    await service.newSession();
    const compacting = service.compact();
    tokens = 1_500;
    await expect(compacting).resolves.toEqual({ status: "compacted", beforeTokens: 9_000, afterTokens: 1_500 });
    expect(events.filter((event) => event.type === "activity").map((event) => event.type === "activity" && `${event.kind}:${event.state}`)).toEqual(["session:start", "session:end", "compact:start", "compact:end"]);
    expect(service.context()).toEqual({ usedTokens: 1_500, window: 8_000, percent: 19, compactable: true });
  });

  it("sessions() lists the project's stored sessions; chat-only has none", async () => {
    const list = [{ id: "s1" }] as unknown as readonly SessionSummary[];
    await expect(rig({ list }).service.sessions()).resolves.toEqual(list);
    await expect(rig({ list, chatOnly: true }).service.sessions()).resolves.toEqual([]);
  });
});

describe("undo (P22): two consents bound to the turn shown; host only; notes before it writes (F2)", () => {
  it("a remote client gets confirm/undo; yes undoes, notes the tracker first, forgets the files and reports", async () => {
    const { service, undone, events } = rig({ plan: PLAN });
    await service.newSession();
    service.host.emit(summary([{ path: "a.txt", added: 1, removed: 0 }]));
    const result = await service.undo(PLAN.id);
    expect(result.status).toBe("awaiting-consent");
    const [card] = service.pending();
    expect(card?.kind).toBe("confirm/undo");
    expect(card?.card.defaultValue).toBe("cancel");
    expect(card?.detail?.undo?.files.map((file) => file.rel)).toEqual(["a.txt"]);
    expect(service.answer(card?.id ?? "", { value: "yes" }, WEB)).toEqual({ ok: true });
    await settle();
    expect(undone).toEqual([{ planId: PLAN.id, overwrite: false, notedBefore: true }]);
    expect(service.changedFiles()).toEqual([]);
    expect(events.find((event) => event.type === "info")).toMatchObject({ tone: "ok", text: { es: "Restaurados: 1 · omitidos: 0" } });
  });

  it("files changed after the turn ask confirm/undo-overwrite; No there undoes the rest and keeps them", async () => {
    const { service, undone } = rig({ plan: PLAN_CHANGED });
    await service.newSession();
    await service.undo(PLAN.id);
    service.answer(service.pending()[0]?.id ?? "", { value: "yes" }, WEB);
    await settle();
    const [second] = service.pending();
    expect(second?.kind).toBe("confirm/undo-overwrite");
    expect(second?.detail?.undo?.files.map((file) => file.rel)).toEqual(["b.txt"]);
    service.answer(second?.id ?? "", { value: "cancel" }, WEB);
    await settle();
    expect(undone).toEqual([{ planId: PLAN.id, overwrite: false, notedBefore: true }]);
  });

  it("a turn starting cancels an open undo consent; nothing is undone", async () => {
    const { service, undone } = rig({ plan: PLAN });
    await service.newSession();
    await service.undo(PLAN.id);
    const [card] = service.pending();
    const held = holdActivity(service);
    expect(service.pending()).toEqual([]);
    expect(service.answer(card?.id ?? "", { value: "yes" }, WEB).ok).toBe(false);
    held.release();
    await held.done;
    await settle();
    expect(undone).toEqual([]);
  });

  it("refuses a turn id that is not the newest plan, a busy service, the sandbox and chat-only", async () => {
    const host = rig({ plan: PLAN });
    await host.service.newSession();
    await expect(host.service.undo("202612080000000-bbbbbbbb")).resolves.toEqual({ status: "refused", code: "stale" });
    const held = holdActivity(host.service);
    await expect(host.service.undo(PLAN.id)).resolves.toEqual({ status: "refused", code: "busy" });
    held.release();
    await held.done;
    await expect(rig({ plan: PLAN, executor: "sandbox" }).service.undo(PLAN.id)).resolves.toEqual({ status: "refused", code: "unavailable" });
    await expect(rig({ plan: PLAN, executor: "sandbox" }).service.undoPlan()).resolves.toEqual({ status: "unavailable", reason: "sandbox" });
    await expect(rig({ chatOnly: true }).service.undoPlan()).resolves.toEqual({ status: "unavailable", reason: "chat-only" });
    await expect(rig().service.undoPlan()).resolves.toEqual({ status: "unavailable", reason: "none" });
  });

  it("applyUndo (the TUI drew its own dialogs) undoes at once as the undo activity", async () => {
    const { service, undone, events } = rig({ plan: PLAN });
    await expect(service.applyUndo(PLAN.id, true)).resolves.toEqual({ restored: ["a.txt"], skipped: [] });
    expect(undone).toEqual([{ planId: PLAN.id, overwrite: true, notedBefore: true }]);
    expect(events.some((event) => event.type === "activity" && event.kind === "undo")).toBe(true);
  });
});

describe("loops and security", () => {
  it("the detectors are always on; the security model defaults to the host", () => {
    const { service } = rig();
    expect(service.loops()).toEqual({ detectors: ["exact-repeat", "oscillation", "error-thrash", "no-progress", "text-repeat"], autoAdvisor: false });
    expect(service.security()).toEqual({ kind: "host" });
  });
});
