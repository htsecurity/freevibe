/**
 * AgentService core (web spec §1.4, §1.5; S3 part 1): the session's AgentHost turns every permission
 * request and loop question into a broker prompt whose card the service builds from the raw request.
 * The in-process TUI gets the raw prompt (an invisible character still marks it dangerous); remote
 * subscribers get the redacted `prompt-open` frame, whose card was computed before redaction. Only a
 * broker-accepted answer counts: a forged session option on a dangerous card is refused, and a web host
 * is approved for the session only after an accepted allow-session. Abort resolves turn prompts to their
 * cancel values; quota add-key stops and sends `action open-keys`; every subscriber frame was redacted.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentServiceDeps } from "../src/agent/service/agent-service.js";
import type { PendingPrompt } from "../src/agent/service/prompt-broker.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { SeqEvent, ServiceEvent } from "../src/agent/service/service-event.js";
import type { CommandClassification, PermissionRequest, Redactor } from "../src/agent/types.js";

const ORIGIN = { provider: "kilo", model: "m" } as const;
const WEB = { id: "tab-1", kind: "web" } as const;
const SECRET = "SECRETvalue1234567890";
const CLASSIFICATION: CommandClassification = {
  level: "other", compound: false, reasons: [], runsProjectCode: false, invisible: false, grantable: true, network: false, runsHiddenCommand: false, projectTask: false,
};

const command = (text: string, overrides: Partial<CommandClassification> = {}): PermissionRequest => ({
  kind: "command", command: text, cwd: "/p", shell: "bash", timeoutSeconds: 60, requestedBy: ORIGIN, classification: { ...CLASSIFICATION, ...overrides },
});
const file: PermissionRequest = { kind: "file", tool: "write_file", requestedBy: ORIGIN, diff: { path: "a.ts", isNewFile: true, added: 1, removed: 0, lines: [{ kind: "add", line: 1, text: "x" }] } };
const web: PermissionRequest = { kind: "web", tool: "web_fetch", url: "https://example.org/a", host: "example.org", requestedBy: ORIGIN };

interface Harness {
  readonly service: ReturnType<typeof createAgentService>;
  readonly prompts: PendingPrompt[];
  readonly frames: SeqEvent[];
  readonly local: ServiceEvent[];
  readonly redactCalls: () => number;
  readonly advance: (ms: number) => void;
}

function harness(overrides: Partial<AgentServiceDeps> = {}): Harness {
  let now = 5_000;
  let calls = 0;
  const redactor: Redactor = {
    redact: (text) => { calls += 1; return text.replaceAll(SECRET, "[redacted]"); },
    redactCommandOutput: (text) => text.replaceAll(SECRET, "[redacted]"),
    longestSecret: SECRET.length,
  };
  const prompts: PendingPrompt[] = [];
  const local: ServiceEvent[] = [];
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" },
    redactor: () => redactor,
    timeZone: "UTC",
    clock: () => now,
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at: at + 60_000, basis: "freevibe" }, addKeySuggestions: ["groq"] }),
    local: { onPrompt: (prompt) => prompts.push(prompt), onServiceEvent: (event) => local.push(event) },
    ...overrides,
  });
  const frames: SeqEvent[] = [];
  service.subscribe((frame) => frames.push(frame));
  return { service, prompts, frames, local, redactCalls: () => calls, advance: (ms) => { now += ms; } };
}

const opened = (frames: readonly SeqEvent[]): PendingPrompt[] =>
  frames.flatMap((frame) => (frame.e.type === "prompt-open" ? [frame.e.prompt] : []));

describe("permission prompts", () => {
  it("the TUI gets the raw prompt; subscribers the redacted frame; the answer decodes", async () => {
    const { service, prompts, frames, advance } = harness();
    const decision = service.host.askPermission(command(`echo ${SECRET}`));
    const [raw] = prompts;
    if (raw === undefined) throw new Error("no prompt");
    expect(raw.kind).toBe("permission/command");
    expect(raw.detail?.request).toMatchObject({ command: `echo ${SECRET}` });
    expect(JSON.stringify(opened(frames))).not.toContain(SECRET);
    expect(opened(frames)[0]?.id).toBe(raw.id);
    advance(300);
    expect(service.answer(raw.id, { value: "allow-session" }, WEB)).toEqual({ ok: true });
    await expect(decision).resolves.toEqual({ kind: "allow-session" });
    expect(frames.map((frame) => frame.e.type)).toContain("prompt-closed");
  });

  it("a zero-width or bidi command is dangerous in the raw prompt and the redacted frame alike, with no session option", async () => {
    for (const text of ["rm -rf build​", "echo ‮abc"]) {
      const { service, prompts, frames, advance } = harness();
      const decision = service.host.askPermission(command(text, { invisible: true, grantable: false }));
      const raw = prompts[0];
      const wire = opened(frames)[0];
      if (raw === undefined || wire === undefined) throw new Error("no prompt");
      for (const prompt of [raw, wire]) {
        expect(prompt.card.tone).toBe("danger");
        expect(prompt.card.title.es).toContain("PELIGROSO");
        expect(prompt.card.options.map((option) => option.value)).not.toContain("allow-session");
      }
      expect(raw.detail?.request).toMatchObject({ command: text });
      advance(300);
      expect(service.answer(raw.id, { value: "allow-session" }, WEB)).toEqual({ ok: false, status: 422, code: "not-offered" });
      service.answer(raw.id, { value: "deny" }, WEB);
      await expect(decision).resolves.toEqual({ kind: "deny" });
    }
  });

  it("a file card's session option needs the whole diff for a web client, not for the TUI (F17)", async () => {
    const { service, prompts, advance } = harness();
    void service.host.askPermission(file);
    const raw = prompts[0];
    if (raw === undefined) throw new Error("no prompt");
    expect(raw.card.options.find((option) => option.value === "allow-session")?.requires).toBe("full-diff");
    advance(300);
    expect(service.answer(raw.id, { value: "allow-session" }, WEB)).toMatchObject({ code: "not-offered" });
    expect(service.answer(raw.id, { value: "allow-session" }, TUI_CLIENT)).toEqual({ ok: true });
  });

  it("a web host is approved for the session only after an accepted allow-session", async () => {
    const { service, prompts, advance } = harness();
    const first = service.host.askPermission(web);
    const raw = prompts[0];
    if (raw === undefined) throw new Error("no prompt");
    expect(service.answer(raw.id, { value: "allow-session" }, WEB)).toMatchObject({ status: 425 });
    expect(service.allowsWebHost("example.org")).toBe(false);
    advance(300);
    service.answer(raw.id, { value: "allow-session" }, WEB);
    await expect(first).resolves.toEqual({ kind: "allow-session" });
    expect(service.allowsWebHost("example.org")).toBe(true);
    expect(service.allowsWebHost("other.example.org")).toBe(false);
    service.clearSessionGrants();
    expect(service.allowsWebHost("example.org")).toBe(false);
  });

  it("abort resolves the open permission and question prompts to their cancel values", async () => {
    const { service } = harness();
    const permission = service.host.askPermission(command("ls"));
    const question = service.host.ask({ kind: "repeating", tool: "grep", times: 3 });
    service.abort();
    await expect(permission).resolves.toEqual({ kind: "deny" });
    await expect(question).resolves.toEqual({ kind: "stop" });
    expect(service.pending()).toEqual([]);
  });
});

describe("questions", () => {
  it("quota: the facts are computed once with the service clock; wait-until carries that time", async () => {
    const { service, prompts } = harness();
    const answer = service.host.ask({ kind: "quota", attempts: [], localAvailable: false });
    const raw = prompts[0];
    if (raw === undefined) throw new Error("no prompt");
    expect(raw.kind).toBe("question/quota");
    expect(raw.detail?.quota?.waitUntil.at).toBe(65_000);
    service.answer(raw.id, { value: "wait-until" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "wait-until", at: 65_000 });
  });

  it("quota add-key stops and sends action open-keys to subscribers and the TUI", async () => {
    const { service, prompts, frames, local } = harness();
    const answer = service.host.ask({ kind: "quota", attempts: [], localAvailable: false });
    service.answer(prompts[0]?.id ?? "", { value: "add-key" }, TUI_CLIENT);
    await expect(answer).resolves.toEqual({ kind: "stop" });
    const action = { type: "action", kind: "open-keys", suggestions: ["groq"] };
    expect(frames.map((frame) => frame.e)).toContainEqual(action);
    expect(local).toContainEqual(action);
  });

  it("tell with a note goes to the model; an empty note stops", async () => {
    const { service, prompts } = harness();
    const told = service.host.ask({ kind: "repeating", tool: "grep", times: 3 });
    service.answer(prompts[0]?.id ?? "", { value: "tell", note: "usa rg" }, TUI_CLIENT);
    await expect(told).resolves.toEqual({ kind: "tell", note: "usa rg" });
    const empty = service.host.ask({ kind: "repeating", tool: "grep", times: 3 });
    service.answer(prompts[1]?.id ?? "", { value: "tell", note: "" }, TUI_CLIENT);
    await expect(empty).resolves.toEqual({ kind: "stop" });
  });
});

describe("events", () => {
  it("core events reach the TUI raw and synchronously, and subscribers redacted", () => {
    const seen: string[] = [];
    const { service, frames, redactCalls } = harness({ local: { onAgentEvent: (event) => seen.push(event.type === "advisor" ? event.advice : event.type) } });
    const before = redactCalls();
    service.host.emit({ type: "advisor", model: "m", reason: "r", advice: `use ${SECRET}` });
    expect(seen).toEqual([`use ${SECRET}`]);
    expect(redactCalls()).toBeGreaterThan(before);
    expect(JSON.stringify(frames)).not.toContain(SECRET);
    expect(frames.at(-1)?.e).toMatchObject({ type: "agent", event: { type: "advisor", advice: "use [redacted]" } });
  });

  it("subscribe replays the log after a seq and unsubscribes", () => {
    const { service } = harness();
    service.host.emit({ type: "step-start", step: 1 });
    service.host.emit({ type: "step-start", step: 2 });
    const replayed: SeqEvent[] = [];
    const stop = service.subscribe((frame) => replayed.push(frame), 1);
    expect(replayed.map((frame) => frame.seq)).toEqual([2]);
    stop();
    service.host.emit({ type: "step-start", step: 3 });
    expect(replayed).toHaveLength(1);
  });

  it("close resolves every prompt to its cancel value", async () => {
    const { service } = harness();
    const decision = service.host.askPermission(web);
    service.close();
    await expect(decision).resolves.toEqual({ kind: "deny" });
  });
});

describe("language", () => {
  it("nothing under src/agent/service reads the process language (getLang)", () => {
    const dir = path.join(import.meta.dirname, "../src/agent/service");
    const offenders = readdirSync(dir).filter((name) => name.endsWith(".ts") && readFileSync(path.join(dir, name), "utf8").includes("getLang("));
    expect(offenders).toEqual([]);
  });
});

describe("the dirty card while another agent works on the folder (F4)", () => {
  it("names the other agent's client in the card and the detail, and offers no option 3", async () => {
    const { service, prompts, advance } = harness({ otherAgent: () => ({ client: "tui", since: 42 }) });
    const request = { ...command("npm test", { projectTask: true }), afterChanges: true, otherAgent: true } as PermissionRequest;
    const decision = service.host.askPermission(request);
    const [raw] = prompts;
    if (raw === undefined) throw new Error("no prompt");
    expect(raw.detail?.otherAgent).toEqual({ client: "tui", since: 42 });
    expect(raw.card.options.map((option) => option.value)).toEqual(["deny", "allow"]);
    expect(raw.card.body.map((line) => line.es).join(" ")).toContain("Otro agente de freevibe (terminal)");
    advance(300);
    expect(service.answer(raw.id, { value: "allow-session" }, WEB)).toMatchObject({ ok: false, status: 422 });
    expect(service.answer(raw.id, { value: "deny" }, WEB)).toEqual({ ok: true });
    await expect(decision).resolves.toMatchObject({ kind: "deny" });
  });

  it("a dirty card with no other agent carries no otherAgent detail", async () => {
    const { service, prompts } = harness({ otherAgent: () => ({ client: "web", since: 1 }) });
    void service.host.askPermission({ ...command("npm test", { projectTask: true }), afterChanges: true } as PermissionRequest);
    expect(prompts[0]?.detail?.otherAgent).toBeUndefined();
    service.abort();
  });
});

describe("publish", () => {
  it("sends a sandbox-progress event to the local client and, as a frame, to subscribers", () => {
    const { service, frames, local } = harness();
    service.publish({ type: "sandbox-progress", event: { kind: "probe-start" } });
    expect(local).toContainEqual({ type: "sandbox-progress", event: { kind: "probe-start" } });
    expect(frames.map((frame) => frame.e)).toContainEqual({ type: "sandbox-progress", event: { kind: "probe-start" } });
  });
});
