/**
 * A confirmed consent whose apply fails (S3-R2-04): the config write or the session switch throws after the
 * web client answered "activate" or "yes". The failure is no unhandled rejection (in the daemon Node would
 * stop the gateway); every client gets one `info` error with a localized sentence whose reason is
 * redacted, and the status is refreshed so the old model or mode shows.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { ModelPort } from "../src/agent/service/model-control.js";
import type { SeqEvent, ServiceEvent } from "../src/agent/service/service-event.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { Redactor } from "../src/agent/types.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { catalog, NOW } from "./app-views-fixtures.js";

const SECRET = "sk-or-v1-abcdefabcdefabcdefabcdef";
const redactor: Redactor = { redact: (text) => text.replaceAll(SECRET, "[oculto]"), redactCommandOutput: (text) => text, longestSecret: SECRET.length };
const WEB = { id: "tab-1", kind: "web" } as const;
const PAID = "openrouter/acme/big";
const SNAPSHOT = { marker: "status" } as unknown as StatusSnapshot;

const paid: LiveModelInfo = {
  ref: PAID, providerId: "openrouter", providerName: "OpenRouter", modelId: "acme/big", displayName: "Big", inputPer1M: 3, outputPer1M: 15, isFree: false, contextLength: 128_000,
  supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: NOW, general: 40, coding: 40, confidence: 1,
  capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
};

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
beforeEach(() => { unhandled.length = 0; process.on("unhandledRejection", onUnhandled); });
afterEach(() => { process.off("unhandledRejection", onUnhandled); });

function rig(failure: Error) {
  const local: ServiceEvent[] = [];
  const models: ModelPort = {
    current: () => "kilo/free", live: () => [paid], offers: () => [], runtime: () => ({ catalog }),
    apply: async () => { throw failure; },
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    clock: (() => { let now = 0; return () => (now += 10_000); })(),
    quotaFacts: (_question, at) => ({ model: "m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    models,
    modes: { current: () => "ask", apply: () => { throw failure; }, executor: () => "host", chatOnly: false, clearGrants: () => 0 },
    snapshot: () => SNAPSHOT,
  });
  const frames: SeqEvent[] = [];
  service.subscribe((frame) => frames.push(frame));
  return { service, local, frames };
}

const settle = async (): Promise<void> => { await new Promise((resolve) => setTimeout(resolve, 20)); };
const errors = (events: readonly ServiceEvent[]): ServiceEvent[] => events.filter((event) => event.type === "info" && event.tone === "error");

describe("a confirmed consent whose apply fails", () => {
  it("paid model: one info error (es and en, reason redacted), a status refresh, no unhandled rejection", async () => {
    const r = rig(new Error(`EACCES: config.json (${SECRET})`));
    const result = await r.service.setModel(PAID, WEB);
    if (result.status !== "awaiting-consent") throw new Error("no consent");
    expect(r.service.answer(result.promptId, { value: "activate" }, WEB)).toEqual({ ok: true });
    const statusesBefore = r.local.filter((event) => event.type === "status").length;
    await settle();
    expect(unhandled).toEqual([]);
    expect(errors(r.local)).toEqual([{ type: "info", tone: "error", text: {
      en: "Could not switch to openrouter/acme/big: EACCES: config.json ([oculto]). The status bar shows the model in use.",
      es: "No se pudo cambiar a openrouter/acme/big: EACCES: config.json ([oculto]). La barra de estado muestra el modelo en uso.",
    } }]);
    expect(errors(r.frames.map((frame) => frame.e))).toHaveLength(1);
    expect(JSON.stringify(r.frames)).not.toContain(SECRET);
    expect(r.local.filter((event) => event.type === "status").length).toBe(statusesBefore + 1);
  });

  it("Full mode: one info error, no unhandled rejection", async () => {
    const r = rig(new Error("session closed"));
    const result = await r.service.setMode("full", WEB);
    if (result.status !== "awaiting-consent") throw new Error("no consent");
    expect(r.service.answer(result.promptId, { value: "yes" }, WEB)).toEqual({ ok: true });
    await settle();
    expect(unhandled).toEqual([]);
    expect(errors(r.local)).toEqual([{ type: "info", tone: "error", text: {
      en: "Could not turn on full permissions: session closed. The status bar shows the mode in use.",
      es: "No se pudieron activar los permisos completos: session closed. La barra de estado muestra el modo en uso.",
    } }]);
  });
});
