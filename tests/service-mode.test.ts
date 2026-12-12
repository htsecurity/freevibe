/**
 * The only path to change the mode (web spec §1.4 setMode/cycleMode; S3 units "setMode full needs consent
 * on the host and not in the sandbox" and "Auto outside the sandbox emits the notice from all five
 * triggers"), at service level (S3-R1-01): service copies of tests/controller-auto-host-triggers.
 * A web client's Full on the host answers `awaiting-consent` with the id of the `consent/full-mode` prompt
 * it opened (Cancel preselected) and applies only after "yes"; the in-process TUI draws that card itself (commands/mode.ts) before it calls setMode. Shift+Tab's
 * cycle never reaches Full. Auto outside the sandbox emits `notice auto-host` from setMode, cycleMode and
 * announceMode (a saved or flag mode at startup, leaving the sandbox); never inside the sandbox or in
 * chat-only. A mode change and an accepted answer refresh the status.
 */
import { describe, expect, it } from "vitest";
import { createAgentService, type AgentServiceDeps } from "../src/agent/service/agent-service.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { PermissionMode, Redactor } from "../src/agent/types.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const SNAPSHOT = { marker: "status" } as unknown as StatusSnapshot;

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  readonly mode: () => PermissionMode;
  readonly local: ServiceEvent[];
  readonly notices: () => number;
  readonly statuses: () => number;
  readonly sandbox: (on: boolean) => void;
}

function rig(options: { readonly start?: PermissionMode; readonly sandbox?: boolean; readonly chatOnly?: boolean; readonly clock?: () => number } = {}, extra: Partial<AgentServiceDeps> = {}): Rig {
  let mode: PermissionMode = options.start ?? "ask";
  let sandbox = options.sandbox === true;
  const local: ServiceEvent[] = [];
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    modes: { current: () => mode, apply: (next) => { mode = next; }, executor: () => (sandbox ? "sandbox" : "host"), chatOnly: options.chatOnly === true, clearGrants: () => 0 },
    snapshot: () => SNAPSHOT,
    ...(options.clock ? { clock: options.clock } : {}),
    ...extra,
  });
  return {
    service, mode: () => mode, local,
    notices: () => local.filter((event) => event.type === "notice" && event.notice.kind === "auto-host").length,
    statuses: () => local.filter((event) => event.type === "status").length,
    sandbox: (on) => { sandbox = on; },
  };
}

describe("setMode full needs consent on the host and not in the sandbox", () => {
  it("a web client's Full on the host opens consent/full-mode with Cancel preselected; cancel keeps the mode", async () => {
    const { service, mode } = rig();
    const result = await service.setMode("full", WEB);
    const [prompt] = service.pending();
    expect(result).toEqual({ status: "awaiting-consent", promptId: prompt?.id });
    expect(prompt?.kind).toBe("consent/full-mode");
    expect(prompt?.lifetime).toBe("ui");
    expect(prompt?.card.defaultValue).toBe("cancel");
    expect(prompt?.card.title.es).toBe("¿Activar permisos completos durante esta sesión?");
    expect(mode()).toBe("ask");
    if (!prompt) return;
    expect(service.answer(prompt.id, { value: "cancel" }, WEB)).toEqual({ ok: true });
    await Promise.resolve();
    expect(mode()).toBe("ask");
  });

  it("\"yes\" applies Full", async () => {
    const { service, mode } = rig();
    await service.setMode("full", WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    expect(mode()).toBe("ask");
    service.answer(prompt.id, { value: "yes" }, WEB);
    await Promise.resolve();
    expect(mode()).toBe("full");
  });

  it("an abort (Esc) does not cancel the consent: it is a ui prompt, not a turn prompt", async () => {
    const { service } = rig();
    void service.setMode("full", WEB);
    service.abort();
    expect(service.pending()).toHaveLength(1);
  });

  it("in the sandbox and in chat-only Full needs no consent", async () => {
    for (const options of [{ sandbox: true }, { chatOnly: true }]) {
      const { service, mode } = rig(options);
      await expect(service.setMode("full", WEB)).resolves.toEqual({ status: "applied" });
      expect(service.pending()).toEqual([]);
      expect(mode()).toBe("full");
    }
  });

  it("the TUI drew the same card itself before calling: Full applies at once, synchronously", () => {
    const { service, mode } = rig();
    void service.setMode("full", TUI_CLIENT);
    expect(mode()).toBe("full");
    expect(service.pending()).toEqual([]);
  });

  it("a second Full request replaces the first open consent (one per scope)", () => {
    const { service } = rig();
    void service.setMode("full", WEB);
    void service.setMode("full", WEB);
    expect(service.pending()).toHaveLength(1);
  });
});

describe("cycleMode (Shift+Tab) never reaches Full", () => {
  it("walks ask → auto-edit → plan → ask, and from Auto or Full goes to ask", () => {
    const { service, mode } = rig();
    const seen: PermissionMode[] = [];
    for (let i = 0; i < 5; i += 1) { service.cycleMode(); seen.push(mode()); }
    expect(seen).toEqual(["auto-edit", "plan", "ask", "auto-edit", "plan"]);
    const full = rig({ start: "full" });
    full.service.cycleMode();
    expect(full.mode()).toBe("ask");
    const auto = rig({ start: "auto" });
    auto.service.cycleMode();
    expect(auto.mode()).toBe("ask");
  });
});

describe("Auto outside the sandbox emits notice auto-host", () => {
  it("from setMode and announceMode (startup, leaving the sandbox), once per turn-on; cycleMode never turns Auto on", () => {
    const { service, notices, mode } = rig();
    void service.setMode("auto", TUI_CLIENT);
    expect(notices()).toBe(1);
    void service.setMode("auto", TUI_CLIENT);
    expect(notices()).toBe(1);
    void service.setMode("plan", WEB);
    service.cycleMode();
    expect(notices()).toBe(1);
    void service.setMode("auto-edit", WEB);
    service.cycleMode();
    expect(mode()).toBe("plan");
    expect(notices()).toBe(1);
    void service.setMode("auto", WEB);
    expect(notices()).toBe(2);
    service.announceMode();
    expect(notices()).toBe(3);
  });

  it("the notice carries the auto-host words in both languages", () => {
    const { service, local } = rig();
    void service.setMode("auto", WEB);
    const notice = local.find((event) => event.type === "notice");
    expect(notice).toMatchObject({ type: "notice", notice: { kind: "auto-host" } });
    if (notice?.type !== "notice") return;
    expect(notice.notice.text.es).toContain("Auto fuera del sandbox");
    expect(notice.notice.text.en).toContain("Auto outside the sandbox");
  });

  it("never inside the sandbox nor in chat-only", () => {
    for (const options of [{ sandbox: true }, { chatOnly: true }]) {
      const { service, notices } = rig(options);
      void service.setMode("auto", WEB);
      service.announceMode();
      expect(notices()).toBe(0);
    }
  });

  it("announceMode is silent when the mode is not Auto", () => {
    const { service, notices } = rig({ start: "auto-edit" });
    service.announceMode();
    expect(notices()).toBe(0);
  });
});

describe("status refreshes", () => {
  it("after a mode change and after an accepted answer", async () => {
    const { service, statuses } = rig();
    void service.setMode("plan", WEB);
    expect(statuses()).toBe(1);
    await service.setMode("full", WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    service.answer(prompt.id, { value: "yes" }, WEB);
    await Promise.resolve();
    // One for the accepted answer, one for the mode it applied.
    expect(statuses()).toBe(3);
    expect(service.snapshot()).toBe(SNAPSHOT);
  });

  it("a refused answer does not", () => {
    const { service, statuses } = rig();
    void service.setMode("full", WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    expect(service.answer(prompt.id, { value: "maybe" }, WEB)).toMatchObject({ ok: false });
    expect(statuses()).toBe(0);
  });
});
