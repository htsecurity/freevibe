/**
 * Accept all through the service (spec 2026-12-11), the only path to change the mode: a web client on the
 * host gets `consent/accept-all` (danger tone, Cancel preselected) every time, from Full too, and the mode
 * applies only after "yes"; a sandbox session refuses it (`host-only`) for every client; chat-only needs
 * no card; Shift+Tab leaves it for Ask; the web audit log records it; `/modo` reads its names.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import { acceptAllCard } from "../src/agent/service/cards.js";
import { ACCEPT_ALL_COPY } from "../src/agent/service/copy.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import { sessionModeFor } from "../src/agent/service/slash-dispatch.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { PermissionMode, Redactor } from "../src/agent/types.js";
import { auditModeChange, type AuditLog } from "../src/web/audit.js";
import { modeBodySchema } from "../src/web/schemas.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const SNAPSHOT = { marker: "status" } as unknown as StatusSnapshot;

function rig(options: { readonly start?: PermissionMode; readonly sandbox?: boolean; readonly chatOnly?: boolean } = {}) {
  let mode: PermissionMode = options.start ?? "ask";
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: () => undefined },
    modes: { current: () => mode, apply: (next) => { mode = next; }, executor: () => (options.sandbox === true ? "sandbox" : "host"), chatOnly: options.chatOnly === true, clearGrants: () => 0 },
    snapshot: () => SNAPSHOT,
  });
  return { service, mode: () => mode };
}

describe("setMode accept-all", () => {
  it("a web client on the host gets consent/accept-all, danger tone, Cancel preselected; cancel keeps the mode", async () => {
    const { service, mode } = rig();
    const result = await service.setMode("accept-all", WEB);
    const [prompt] = service.pending();
    expect(result).toEqual({ status: "awaiting-consent", promptId: prompt?.id });
    expect(prompt?.kind).toBe("consent/accept-all");
    expect(prompt?.lifetime).toBe("ui");
    expect(prompt?.card.defaultValue).toBe("cancel");
    expect(prompt?.card.tone).toBe("danger");
    expect(prompt?.card.title.es).toBe("¿Aceptar todo sin preguntar durante esta sesión?");
    expect(prompt?.card.title.en).toBe("Accept everything without asking for this session?");
    if (!prompt) return;
    service.answer(prompt.id, { value: "cancel" }, WEB);
    await Promise.resolve();
    expect(mode()).toBe("ask");
  });

  it("\"yes\" applies it, and only it", async () => {
    const { service, mode } = rig();
    await service.setMode("accept-all", WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    service.answer(prompt.id, { value: "yes" }, WEB);
    await Promise.resolve();
    expect(mode()).toBe("accept-all");
  });

  it("asks from Full too: Full's consent does not cover it", async () => {
    const { service, mode } = rig({ start: "full" });
    const result = await service.setMode("accept-all", WEB);
    expect(result.status).toBe("awaiting-consent");
    expect(mode()).toBe("full");
  });

  it("the session moved into the sandbox while its card was open: a yes applies nothing and says why (review 2026-12-11)", async () => {
    let mode: PermissionMode = "ask";
    let where: "host" | "sandbox" = "host";
    const events: unknown[] = [];
    const service = createAgentService({
      scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
      quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
      local: { onServiceEvent: (event) => { events.push(event); } },
      modes: { current: () => mode, apply: (next) => { mode = next; }, executor: () => where, chatOnly: false, clearGrants: () => 0 },
      snapshot: () => SNAPSHOT,
    });
    await service.setMode("accept-all", WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    where = "sandbox";
    service.answer(prompt.id, { value: "yes" }, WEB);
    await Promise.resolve();
    await Promise.resolve();
    expect(mode).toBe("ask");
    expect(JSON.stringify(events)).toContain("Accept all is only for your computer");
  });

  it("a mode picked while its card is open cancels the card: a late yes applies nothing", async () => {
    const { service, mode } = rig();
    await service.setMode("accept-all", WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    await service.setMode("plan", WEB);
    expect(service.pending()).toEqual([]);
    service.answer(prompt.id, { value: "yes" }, WEB);
    await Promise.resolve();
    expect(mode()).toBe("plan");
  });

  it("a Full card left open does not apply Full after Accept all was confirmed", async () => {
    const { service, mode } = rig();
    await service.setMode("full", WEB);
    await service.setMode("accept-all", WEB);
    const full = service.pending().find((prompt) => prompt.kind === "consent/full-mode");
    const accept = service.pending().find((prompt) => prompt.kind === "consent/accept-all");
    if (!full || !accept) throw new Error("no consents");
    service.answer(accept.id, { value: "yes" }, WEB);
    await Promise.resolve();
    expect(mode()).toBe("accept-all");
    expect(service.pending().some((prompt) => prompt.id === full.id)).toBe(false);
    service.answer(full.id, { value: "yes" }, WEB);
    await Promise.resolve();
    expect(mode()).toBe("accept-all");
  });

  it("the TUI draws the card itself, so its call applies at once", async () => {
    const { service, mode } = rig();
    expect(await service.setMode("accept-all", TUI_CLIENT)).toEqual({ status: "applied" });
    expect(mode()).toBe("accept-all");
  });

  it("chat-only runs no command: no card", async () => {
    const { service, mode } = rig({ chatOnly: true });
    expect(await service.setMode("accept-all", WEB)).toEqual({ status: "applied" });
    expect(mode()).toBe("accept-all");
  });

  it("a sandbox session refuses it for every client, with no card", async () => {
    for (const by of [WEB, TUI_CLIENT]) {
      const { service, mode } = rig({ sandbox: true, start: "auto-edit" });
      expect(await service.setMode("accept-all", by)).toEqual({ status: "refused", code: "host-only" });
      expect(service.pending()).toEqual([]);
      expect(mode()).toBe("auto-edit");
    }
  });

  it("Shift+Tab leaves it for Ask", () => {
    const { service, mode } = rig({ start: "accept-all" });
    expect(service.cycleMode(WEB)).toEqual({ status: "applied" });
    expect(mode()).toBe("ask");
  });
});

describe("the accept-all card", () => {
  it("says what runs, what still asks, what never happens, that it is no barrier, and how to go back, in es and en", () => {
    const card = acceptAllCard();
    expect(card.tone).toBe("danger");
    expect(card.defaultValue).toBe("cancel");
    const es = card.body.map((line) => line.es).join(" ");
    const en = card.body.map((line) => line.en).join(" ");
    for (const word of ["cualquier comando", "rm -rf", "git push", "sudo", ".env", "~/.freevibe", "fuera del proyecto", "modelos de pago", "/sandbox", "Shift+Tab", "echo … | bash", "argumento calculado"]) expect(es).toContain(word);
    for (const word of ["any command", "rm -rf", "git push", "sudo", ".env", "~/.freevibe", "outside the project", "paid models", "/sandbox", "Shift+Tab", "echo … | bash", "computed argument"]) expect(en).toContain(word);
    expect(card.body).toBe(ACCEPT_ALL_COPY.body);
  });
});

describe("/modo names and the web body", () => {
  it.each(["aceptar-todo", "todo", "accept-all", "all", "bypass", "ACEPTAR-TODO"])("/modo %s is accept-all", (name) => {
    expect(sessionModeFor(name)).toBe("accept-all");
  });

  it("the web's mode body accepts it", () => {
    expect(modeBodySchema.parse({ mode: "accept-all" })).toEqual({ mode: "accept-all" });
  });
});

describe("the web audit log", () => {
  it("records a change to accept-all, as for Auto and Full", async () => {
    const lines: { event: string; fields: Readonly<Record<string, unknown>> }[] = [];
    const audit: AuditLog = { write: (event, fields) => { lines.push({ event, fields }); return Promise.resolve(); }, flush: () => Promise.resolve() };
    auditModeChange(audit, "p1", { from: "ask", to: "accept-all", via: "consent", by: "web" });
    auditModeChange(audit, "p1", { from: "accept-all", to: "ask", via: "cycle", by: "web" });
    expect(lines).toEqual([{ event: "mode.change", fields: { pid: "p1", from: "ask", to: "accept-all", via: "consent", by: "web" } }]);
  });
});
