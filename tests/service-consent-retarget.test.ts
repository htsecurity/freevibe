/**
 * ui consents follow their target (S3-R2-02; web spec §1.5 "cancels the prompt if the target changed (a
 * different model, …)", §11 S3 unit "ui prompt expiry and target change"): a paid-model consent left open
 * is cancelled when any client switches to another model, a Full consent when the mode is set or cycled to
 * something else, and both when a new session opens or another one is resumed. A late "activate" or "yes"
 * then gets 409 and changes nothing.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { ModelPort } from "../src/agent/service/model-control.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { PermissionMode, Redactor } from "../src/agent/types.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { catalog, NOW } from "./app-views-fixtures.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const TAB_A = { id: "tab-a", kind: "web" } as const;
const TAB_B = { id: "tab-b", kind: "web" } as const;
const FREE = "kilo/acme/free-a:free";
const FREE_B = "kilo/acme/free-b:free";
const PAID = "openrouter/acme/opus-like";

function model(ref: string, isFree: boolean): LiveModelInfo {
  const [providerId = "openrouter", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: isFree ? 0 : 15, outputPer1M: isFree ? 0 : 75, isFree, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: NOW, general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
  };
}

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  readonly model: () => string;
  readonly mode: () => PermissionMode;
}

function rig(): Rig {
  let current = FREE;
  let mode: PermissionMode = "ask";
  const models: ModelPort = {
    current: () => current,
    live: () => [model(FREE, true), model(FREE_B, true), model(PAID, false)],
    offers: () => [],
    runtime: () => ({ catalog }),
    apply: async (ref) => { current = ref; },
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    // Past every key guard: only the target decides here.
    clock: (() => { let now = 0; return () => (now += 10_000); })(),
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    models,
    modes: { current: () => mode, apply: (next) => { mode = next; }, executor: () => "host", chatOnly: false, clearGrants: () => 0 },
    sessions: {
      root: "/tmp/p", chatOnly: false,
      open: async () => undefined,
      current: () => ({ id: "s1", history: [] }),
      store: () => ({
        resume: async (id) => ({ ok: true, session: { id, entries: [] } as never, writer: { id } as never }),
        list: async () => [],
      }),
      restart: async () => undefined,
    },
  });
  return { service, model: () => current, mode: () => mode };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
const promptId = (result: Awaited<ReturnType<ReturnType<typeof createAgentService>["setModel"]>>): string => {
  if (result.status !== "awaiting-consent") throw new Error(`expected a consent, got ${result.status}`);
  return result.promptId;
};

describe("a set-model consent is cancelled when the model is switched elsewhere", () => {
  it("paid consent in tab A, a free switch in tab B: the late activate gets 409 and the free model stays", async () => {
    const r = rig();
    const id = promptId(await r.service.setModel(PAID, TAB_A));
    expect(await r.service.setModel(FREE_B, TAB_B)).toEqual({ status: "applied" });
    expect(r.service.pending()).toEqual([]);
    expect(r.service.answer(id, { value: "activate" }, TAB_A)).toEqual({ ok: false, status: 409, code: "already-answered" });
    await settle();
    expect(r.model()).toBe(FREE_B);
  });

  it("the TUI's own switch cancels a web tab's open consent too", async () => {
    const r = rig();
    const id = promptId(await r.service.setModel(PAID, TAB_A));
    await r.service.setModel(FREE_B, TUI_CLIENT);
    expect(r.service.answer(id, { value: "activate" }, TAB_A)).toMatchObject({ ok: false, status: 409 });
    await settle();
    expect(r.model()).toBe(FREE_B);
  });

  it("a refused switch (unknown model) leaves the consent open", async () => {
    const r = rig();
    const id = promptId(await r.service.setModel(PAID, TAB_A));
    expect(await r.service.setModel("nobody/model", TAB_B)).toEqual({ status: "refused", code: "unknown-model" });
    expect(r.service.answer(id, { value: "activate" }, TAB_A)).toEqual({ ok: true });
    await settle();
    expect(r.model()).toBe(PAID);
  });
});

describe("a Full consent is cancelled when the mode changes elsewhere", () => {
  it("setMode('ask') after the Full consent opened: a late yes gets 409 and the mode stays ask", async () => {
    const r = rig();
    const opened = await r.service.setMode("full", TAB_A);
    if (opened.status !== "awaiting-consent") throw new Error("no consent");
    await r.service.setMode("auto-edit", TAB_B);
    await r.service.setMode("ask", TAB_B);
    expect(r.service.answer(opened.promptId, { value: "yes" }, TAB_A)).toMatchObject({ ok: false, status: 409 });
    await settle();
    expect(r.mode()).toBe("ask");
  });

  it("Shift+Tab (cycleMode) cancels it too", async () => {
    const r = rig();
    await r.service.setMode("full", TAB_A);
    r.service.cycleMode();
    expect(r.service.pending()).toEqual([]);
  });
});

describe("a new or resumed session cancels every open consent", () => {
  it("newSession(): the paid and the Full consents both close; late answers get 409", async () => {
    const r = rig();
    const paid = promptId(await r.service.setModel(PAID, TAB_A));
    const full = await r.service.setMode("full", TAB_A);
    if (full.status !== "awaiting-consent") throw new Error("no consent");
    await r.service.newSession();
    expect(r.service.pending()).toEqual([]);
    expect(r.service.answer(paid, { value: "activate" }, TAB_A)).toMatchObject({ status: 409 });
    expect(r.service.answer(full.promptId, { value: "yes" }, TAB_A)).toMatchObject({ status: 409 });
    await settle();
    expect(r.model()).toBe(FREE);
    expect(r.mode()).toBe("ask");
  });

  it("resume() too", async () => {
    const r = rig();
    await r.service.setModel(PAID, TAB_A);
    await r.service.setMode("full", TAB_A);
    expect(await r.service.resume("s2")).toMatchObject({ status: "resumed" });
    expect(r.service.pending()).toEqual([]);
  });
});
