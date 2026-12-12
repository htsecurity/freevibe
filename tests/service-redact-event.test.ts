import { describe, expect, it } from "vitest";
import { redactArgs, redactEvent, redactText, redactValue } from "../src/agent/service/event-redact.js";
import type { AgentEventWire, ServiceEvent } from "../src/agent/service/service-event.js";
import type { SandboxEvent } from "../src/agent/sandbox/types.js";
import type { LoopError, Notice, Redactor } from "../src/agent/types.js";

/**
 * redactEvent strips terminal escapes from every string field of every event kind, and redacts secrets
 * (web spec §3.3 SC-13, S2). The fixture tables are keyed by every kind, so adding an AgentEvent,
 * Notice, SandboxEvent, LoopError or ServiceEvent kind without a fixture fails to compile.
 */

const SECRET = "SECRETvalue1234567890";
const ENV_SECRET = "envOnlyValue987654";
const redactor: Redactor = {
  redact: (text) => text.replaceAll(SECRET, "[redacted]"),
  redactCommandOutput: (text) => text.replaceAll(SECRET, "[redacted]").replaceAll(ENV_SECRET, "[redacted]"),
  longestSecret: SECRET.length,
};

/** What a client sees after reading JSON text: its \\uXXXX escapes decoded. */
const unescapeJson = (text: string): string =>
  text.replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));

/** A field value an attacker controls: colours, an OSC title, a bidi override, a secret split by an escape. */
const P = (tag: string): string => `\x1b[31m${tag}\x1b]0;pwn\x07 ‮${SECRET.slice(0, 6)}\x1b[0m${SECRET.slice(6)} \x9b2J\r`;
/** Command output also carries a project .env value. */
const OUT = (tag: string): string => `${P(tag)} ${ENV_SECRET}`;

const origin = { provider: P("provider"), model: P("model"), served: P("served") };
const attempts = [{ provider: P("p"), model: P("m"), kind: "rate_limited" as const, status: 429, message: P("attempt message") }];

const NOTICES: { readonly [K in Notice["kind"]]: Extract<Notice, { readonly kind: K }> } = {
  "no-tools-used": { kind: "no-tools-used", provider: P("provider"), served: P("served") },
  "suggest-model-switch": { kind: "suggest-model-switch" },
  pruned: { kind: "pruned", messages: 3 },
  "silent-truncation": { kind: "silent-truncation" },
  "provider-switch": { kind: "provider-switch", from: origin, to: origin, privacyWorse: true },
  "near-quota": { kind: "near-quota", provider: P("provider"), used: 9, limit: 10, window: P("window"), shared: false },
  "chat-only": { kind: "chat-only" },
  "length-cut": { kind: "length-cut", calls: 2 },
  retrying: { kind: "retrying", reason: "stall" },
  "context-full": { kind: "context-full", estimate: 10, limit: 5 },
  waiting: { kind: "waiting", until: 1, reason: "pace" },
  landing: { kind: "landing" },
  "sandbox-lost": { kind: "sandbox-lost", reason: "vm-stopped" },
  "loop-detected": { kind: "loop-detected", loopKind: P("loop"), summary: P("summary"), advisorUsed: P("advisor") },
  "premium-window": { kind: "premium-window", promptTokens: 1, costUsd: 0.1, stepCapUsd: 0.05 },
  "advisor-unavailable": { kind: "advisor-unavailable", reason: P("reason"), fallback: P("fallback") },
  escalated: { kind: "escalated", from: P("from"), to: P("to"), reason: "loop" },
  "fork-tool-call": { kind: "fork-tool-call", fork: "summary", action: "retry" },
};

const SANDBOX: { readonly [K in SandboxEvent["kind"]]: Extract<SandboxEvent, { readonly kind: K }> } = {
  "probe-start": { kind: "probe-start" },
  "probe-done": { kind: "probe-done", ok: false, failed: "P7" },
  "command-container": { kind: "command-container", state: "started" },
  lost: { kind: "lost", reason: "timeout" },
  budget: { kind: "budget", attemptsUsed: 1, maxAttempts: 3, deadline: 5 },
};

const ERRORS: { readonly [K in LoopError["kind"]]: Extract<LoopError, { readonly kind: K }> } = {
  rate_limited: { kind: "rate_limited", retryAfterMs: 5, attempts },
  all_failed: { kind: "all_failed", attempts },
  no_providers: { kind: "no_providers" },
  http: { kind: "http", status: 400, message: P("message") },
  stream_broken: { kind: "stream_broken", partialText: P("partial") },
  stall: { kind: "stall" },
  aborted: { kind: "aborted" },
  network: { kind: "network", message: P("message") },
  malformed: { kind: "malformed", provider: P("provider"), model: P("model") },
  empty: { kind: "empty", provider: P("provider"), model: P("model") },
};

const result = { content: P("content"), ok: true, summary: { en: P("summary en"), es: P("summary es") }, diff: { path: P("path"), added: 1, removed: 0, isNewFile: true, lines: [{ kind: "add" as const, line: 1, text: P("line") }] } };

const AGENT: { readonly [K in AgentEventWire["type"]]: readonly Extract<AgentEventWire, { readonly type: K }>[] } = {
  "step-start": [{ type: "step-start", step: 1 }],
  attempt: [{ type: "attempt", n: 1, provider: P("provider"), model: P("model") }],
  upstream: [{ type: "upstream", provider: P("provider"), model: P("model"), status: 500 }],
  "served-model": [{ type: "served-model", provider: P("provider"), model: P("model"), served: P("served") }],
  answer: [{ type: "answer", origin, privacy: "yes" }],
  reasoning: [{ type: "reasoning", chars: 4, text: P("thought") }],
  "tool-progress": [{ type: "tool-progress", index: 0, name: P("name"), chars: 3, path: P("path") }],
  "tool-start": [{ type: "tool-start", call: { id: P("id"), name: P("name"), args: P("raw args") }, name: P("name") }],
  "tool-output": [{ type: "tool-output", callId: P("call"), line: OUT("line") }],
  "tool-end": [
    { type: "tool-end", callId: P("call"), name: "run_command", result: { ...result, content: OUT("content"), fullOutput: OUT("full"), command: { text: P("command"), exitCode: 1, ms: 2 } }, declined: false },
    { type: "tool-end", callId: P("call"), name: P("read_file"), result, declined: true },
  ],
  notice: Object.values(NOTICES).map((notice) => ({ type: "notice" as const, notice })),
  countdown: [{ type: "countdown", secondsLeft: 3, reason: "rate_limited" }],
  "turn-end": [{ type: "turn-end", summary: { requests: 1, byProvider: { [P("provider key")]: 1 }, filesChanged: [{ path: P("file"), added: 1, removed: 2 }], commandsRun: 1, ms: 9, stoppedBy: "done" } }],
  sandbox: Object.values(SANDBOX).map((event) => ({ type: "sandbox" as const, event })),
  advisor: [{ type: "advisor", model: P("model"), reason: P("reason"), advice: P("advice") }],
  "subtask-start": [{ type: "subtask-start", role: P("role"), model: P("model"), task: P("task") }],
  "subtask-end": [{ type: "subtask-end", role: P("role"), model: P("model"), ok: true, summary: P("summary") }],
  "request-done": [{ type: "request-done", origin, promptTokens: 1, completionTokens: 2, estimated: false, reasoningChars: 0, latencyMs: 3, cachedTokens: 0 }],
  error: Object.values(ERRORS).map((error) => ({ type: "error" as const, error })),
};

const CLASSIFICATION = { level: "red", compound: true, reasons: [], runsProjectCode: false, invisible: true, grantable: false, network: false, runsHiddenCommand: false, projectTask: false } as const;
const L = (tag: string) => ({ en: P(`${tag} en`), es: P(`${tag} es`) });

const SERVICE: { readonly [K in ServiceEvent["type"]]: readonly Extract<ServiceEvent, { readonly type: K }>[] } = {
  agent: Object.values(AGENT).flat().map((event) => ({ type: "agent" as const, event })),
  text: [{ type: "text", text: P("text") }],
  "user-message": [{ type: "user-message", text: P("typed"), clientMsgId: P("msg") }],
  status: [{ type: "status", status: { model: P("model"), facts: { name: P("name"), isFree: true, inputPer1M: 0, outputPer1M: 0 }, turnRequests: 1, meters: [], mode: "ask", chatOnly: false, running: true, notice: NOTICES["near-quota"], last: { origin, privacy: "local" } } }],
  activity: [{ type: "activity", kind: "turn", state: "start" }],
  "prompt-open": [
    {
      type: "prompt-open",
      prompt: {
        id: P("id"), kind: "permission/command", scope: { kind: "project", pid: P("pid") }, lifetime: "turn", createdAt: 1,
        card: { title: L("title"), body: [L("body")], tone: "danger", options: [{ value: P("deny"), label: L("no"), note: { prompt: L("note"), required: false } }], defaultValue: P("deny"), cancelValue: P("deny"), keyGuardMs: 250, links: [{ label: L("link"), url: P("url") }] },
        detail: {
          request: { kind: "command", command: P("command"), cwd: P("cwd"), shell: P("bash"), timeoutSeconds: 60, why: P("why"), requestedBy: origin, classification: { ...CLASSIFICATION, reasons: [L("reason")] }, afterChanges: true, otherAgent: true },
          otherAgent: { client: "tui", since: 1 },
        },
      },
    },
    {
      type: "prompt-open",
      prompt: {
        id: P("id"), kind: "permission/file", scope: { kind: "hub" }, lifetime: "ui", createdAt: 1, expiresAt: 2,
        card: { title: L("title"), body: [], tone: "normal", options: [{ value: "allow-session", label: L("yes"), requires: "full-diff" }], defaultValue: "allow-session", cancelValue: "deny", keyGuardMs: 0 },
        detail: { request: { kind: "file", tool: "write_file", requestedBy: origin, diff: result.diff }, question: { kind: "markup-leak", origin } },
      },
    },
  ],
  "prompt-closed": [{ type: "prompt-closed", id: P("id"), value: P("value"), by: "client" }],
  notice: [{ type: "notice", notice: { kind: "privacy-once", text: L("notice"), provider: P("provider") } }],
  "sandbox-progress": Object.values(SANDBOX).map((event) => ({ type: "sandbox-progress" as const, event })),
  "shell-output": [{ type: "shell-output", command: P("command"), output: OUT("output"), sentToModel: false, where: "host" }],
  queue: [{ type: "queue", items: [{ id: "q1", text: P("queued") }] }],
  "held-draft": [{ type: "held-draft", text: P("draft") }],
  info: [{ type: "info", text: L("info"), tone: "warn" }],
  action: [{ type: "action", kind: "open-keys", suggestions: [P("groq")] }, { type: "action", kind: "connect", provider: P("openrouter"), consentId: P("consent") }, { type: "action", kind: "open-models" }],
  "session-opened": [{ type: "session-opened", id: P("session"), resumed: true, handoff: L("handoff") }],
  reset: [{ type: "reset" }],
  "ui-open": [{ type: "ui-open", panel: "/reanudar", arg: P("arg") }],
  card: [{ type: "card", card: { kind: "output", title: L("title"), lines: [{ label: L("label"), text: L("line"), tone: "warn" }], text: OUT("output") } }],
};

// eslint-disable-next-line no-control-regex -- control characters are what this test looks for
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/u;

/** Every string leaf and key of a value. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === "object") return Object.entries(value).flatMap(([key, item]) => [key, ...strings(item)]);
  return [];
}

/** The fixture at `index` of a table row (the tables are fixed, so a missing one is a test bug). */
function at<T>(items: readonly T[], index = 0): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no fixture #${index}`);
  return item;
}

const allFixtures = Object.entries(SERVICE).flatMap(([type, events]) => events.map((event, index) => [`${type} #${index}`, event] as const));

describe("redactEvent: every event kind", () => {
  it.each(allFixtures)("%s: no escape, control or bidi character and no secret survives", (_name, event) => {
    const before = strings(event);
    const after = strings(redactEvent(event, redactor));
    expect(after).toHaveLength(before.length);
    for (const text of after) {
      expect(text).not.toMatch(UNSAFE);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("pwn");
    }
  });

  it("has at least one fixture for every kind", () => {
    for (const [type, events] of [...Object.entries(SERVICE), ...Object.entries(AGENT)]) expect(events.length, type).toBeGreaterThan(0);
  });

  it("every fixture with a free-form field carries the poisoned value", () => {
    const poisoned = allFixtures.filter(([, event]) => strings(event).some((text) => text.includes("\x1b[31m")));
    expect(poisoned.length).toBeGreaterThanOrEqual(40);
  });

  it("redacts the project's .env values only in command output", () => {
    const flat = (event: ServiceEvent): string => JSON.stringify(redactEvent(event, redactor));
    const runCommand = at(AGENT["tool-end"], 0);
    const readFile = at(AGENT["tool-end"], 1);
    expect(flat({ type: "agent", event: at(AGENT["tool-output"]) })).not.toContain(ENV_SECRET);
    expect(flat({ type: "agent", event: runCommand })).not.toContain(ENV_SECRET);
    expect(flat(at(SERVICE["shell-output"]))).not.toContain(ENV_SECRET);
    expect(flat({ type: "agent", event: { ...readFile, result: { ...readFile.result, content: ENV_SECRET } } })).toContain(ENV_SECRET);
  });

  it("keeps numbers, booleans and the shape", () => {
    const event = SERVICE["agent"].find((item) => item.event.type === "request-done");
    const out = event && redactEvent(event, redactor);
    expect(out?.type === "agent" && out.event.type === "request-done" ? [out.event.promptTokens, out.event.estimated, out.event.origin.provider] : []).toEqual([1, false, "provider [redacted] 2J"]);
  });

  it("returns new objects and leaves the input alone", () => {
    const event = at(SERVICE["user-message"]);
    const copy = JSON.stringify(event);
    expect(redactEvent(event, redactor)).not.toBe(event);
    expect(JSON.stringify(event)).toBe(copy);
  });
});

describe("redactText, redactValue and tool-call args", () => {
  it("joins a secret an escape was hiding, then strips again", () => {
    expect(redactText(`a${SECRET.slice(0, 4)}\x1b[1m${SECRET.slice(4)}b`, redactor)).toBe("a[redacted]b");
  });

  it("decodes JSON args before redacting, so JSON escapes cannot hide a secret", () => {
    const hidden = JSON.stringify({ command: `echo ${SECRET.slice(0, 3)}\x1b[0m${SECRET.slice(3)}`, n: 2 }).replace("S", "\\u0053");
    expect(redactArgs(hidden, redactor)).toBe(JSON.stringify({ command: "echo [redacted]", n: 2 }));
    expect(redactArgs(`{"broken": "${SECRET}`, redactor)).toBe('{"broken": "[redacted]');
  });

  it("never throws on deeply nested args from the model, and still redacts them", () => {
    const deep = `${"[".repeat(100)}"${SECRET}"${"]".repeat(100)}`;
    expect(() => redactArgs(deep, redactor)).not.toThrow();
    expect(redactArgs(deep, redactor)).not.toContain(SECRET);
  });

  it("fails closed on valid args nested too deeply: JSON escapes cannot hide a secret there either", () => {
    const escaped = `\\u0053${SECRET.slice(1)}`;
    const deep = `${"[".repeat(100)}"${escaped}"${"]".repeat(100)}`;
    expect(unescapeJson(redactArgs(deep, redactor))).not.toContain(SECRET);
  });

  it("decodes JSON escapes in args that do not parse before redacting them", () => {
    expect(unescapeJson(redactArgs(`{"broken": "\\u0053${SECRET.slice(1)}`, redactor))).not.toContain(SECRET);
  });

  it("redacts object keys too", () => {
    expect(redactValue({ [SECRET]: 1 }, redactor)).toEqual({ "[redacted]": 1 });
  });
});
