/**
 * "Conectar OpenRouter y activar" (web spec §8.4 step 5, S7 unit and security): a market model whose key is
 * missing opens `consent/paid-model` with the connect option; only its confirm mints a consentId (single
 * use, 10 minutes, bound to {pid, ref}) and emits `action connect`. Nothing switches until S8's key route
 * consumes that consentId with a saved key; a consentId for another project or model never switches.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { ModelPort } from "../src/agent/service/model-control.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { Redactor } from "../src/agent/types.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { createModelConsentStore, MODEL_CONSENT_TTL_MS } from "../src/web/model-consents.js";
import { catalog, NOW } from "./app-views-fixtures.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const settle = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

const OFFER = {
  ref: "openrouter/acme/market-a", providerId: "openrouter", providerName: "OpenRouter", modelId: "acme/market-a", displayName: "Market A",
  inputPer1M: 1, outputPer1M: 4, isFree: false, contextLength: 128_000, supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5,
  keyState: "missing", vendor: "acme", createdMs: NOW, general: 40, coding: 40, confidence: 1, capabilitySource: "measured",
  isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false,
} as unknown as LiveModelInfo;

describe("model consent store", () => {
  it("a consentId is single use and carries its {pid, ref}", () => {
    const store = createModelConsentStore({ clock: () => 0 });
    const id = store.create("p1", "openrouter/acme/market-a");
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(store.consume(id)).toEqual({ pid: "p1", ref: "openrouter/acme/market-a" });
    expect(store.consume(id)).toBeUndefined();
  });

  it("expires after 10 minutes", () => {
    let now = 0;
    const store = createModelConsentStore({ clock: () => now });
    const id = store.create("p1", "openrouter/acme/market-a");
    now = MODEL_CONSENT_TTL_MS + 1;
    expect(store.consume(id)).toBeUndefined();
  });

  it("consumeFor only switches the project and model it was minted for (and is used up by a wrong try)", () => {
    const store = createModelConsentStore({ clock: () => 0 });
    const other = store.create("p1", "openrouter/acme/market-a");
    expect(store.consumeFor(other, "p2", "openrouter/acme/market-a")).toBe(false);
    expect(store.consume(other)).toBeUndefined();
    const model = store.create("p1", "openrouter/acme/market-a");
    expect(store.consumeFor(model, "p1", "openrouter/acme/other")).toBe(false);
    const good = store.create("p1", "openrouter/acme/market-a");
    expect(store.consumeFor(good, "p1", "openrouter/acme/market-a")).toBe(true);
  });

  it("an unknown id is refused", () => {
    expect(createModelConsentStore().consume("AAAAAAAAAAAAAAAAAAAAAA")).toBeUndefined();
  });
});

describe("needs-key through the service with a connect seam", () => {
  function rig() {
    const applied: string[] = [];
    const events: ServiceEvent[] = [];
    const minted: { pid: string; ref: string }[] = [];
    const store = createModelConsentStore();
    const models: ModelPort = {
      current: () => applied.at(-1) ?? "kilo/acme/free-a:free", live: () => [], offers: () => [OFFER], runtime: () => ({ catalog }),
      apply: async (ref) => { applied.push(ref); },
    };
    const service = createAgentService({
      scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
      quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
      local: { onServiceEvent: (event) => events.push(event) },
      models,
      connect: (ref) => { minted.push({ pid: "p1", ref }); return store.create("p1", ref); },
    });
    return { service, applied, events, minted, store };
  }

  it("opens consent/paid-model with the connect option; nothing is minted or switched yet", async () => {
    const { service, applied, minted } = rig();
    const result = await service.setModel(OFFER.ref, WEB);
    const [prompt] = service.pending();
    expect(result).toEqual({ status: "awaiting-consent", promptId: prompt?.id });
    expect(prompt?.kind).toBe("consent/paid-model");
    expect(prompt?.card.options.map((option) => option.label.es).join(" ")).toMatch(/Conectar/u);
    expect(minted).toEqual([]);
    expect(applied).toEqual([]);
  });

  it("confirm mints a consentId and emits action connect; the model is still not switched", async () => {
    const { service, applied, events, store } = rig();
    await service.setModel(OFFER.ref, WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    service.answer(prompt.id, { value: "activate" }, WEB);
    await settle();
    const action = events.find((event) => event.type === "action" && event.kind === "connect");
    expect(action).toMatchObject({ type: "action", kind: "connect", provider: "openrouter" });
    expect(applied).toEqual([]);
    if (action?.type !== "action" || action.kind !== "connect") return;
    expect(store.consume(action.consentId)).toEqual({ pid: "p1", ref: OFFER.ref });
  });

  it("cancel mints nothing", async () => {
    const { service, minted, events } = rig();
    await service.setModel(OFFER.ref, WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    service.answer(prompt.id, { value: "cancel" }, WEB);
    await settle();
    expect(minted).toEqual([]);
    expect(events.some((event) => event.type === "action")).toBe(false);
  });

  it("applyConnectedModel switches (pinned) once the key route consumed the consent", async () => {
    const { service, applied } = rig();
    await expect(service.applyConnectedModel(OFFER.ref)).resolves.toEqual({ status: "applied" });
    expect(applied).toEqual([OFFER.ref]);
  });
});
