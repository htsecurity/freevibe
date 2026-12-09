/**
 * The only path to switch the session's model (web spec §1.4 setModel, §8.4), at service level
 * (S3-R1-01): a web client's free model applies at once; a priced paid model opens `consent/paid-model`
 * and an unlisted one of a provider that may charge opens `consent/unknown-price` (Activate preselected,
 * as in the TUI); either applies only on a binding-checked "activate". A market model whose key is
 * missing answers `needs-key`; a model no provider serves is refused. The in-process TUI drew the same
 * cards itself (commands/model-select.ts) before it calls, so its switch applies at once.
 */
import { describe, expect, it } from "vitest";
import { createAgentService } from "../src/agent/service/agent-service.js";
import type { ModelPort } from "../src/agent/service/model-control.js";
import { TUI_CLIENT } from "../src/agent/service/prompt-broker.js";
import type { ServiceEvent } from "../src/agent/service/service-event.js";
import type { StatusSnapshot } from "../src/agent/service/status.js";
import type { Redactor } from "../src/agent/types.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { catalog, NOW } from "./app-views-fixtures.js";

const redactor: Redactor = { redact: (text) => text, redactCommandOutput: (text) => text, longestSecret: 0 };
const WEB = { id: "tab-1", kind: "web" } as const;
const SNAPSHOT = { marker: "status" } as unknown as StatusSnapshot;

function model(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "openrouter", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: 1.5, outputPer1M: 6, isFree: false, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: NOW, general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

const LIVE = [model("kilo/acme/free-a:free", { isFree: true, inputPer1M: 0, outputPer1M: 0 }), model("openrouter/acme/paid-a")];
const OFFERS = [model("openrouter/acme/market-a")];

interface Rig {
  readonly service: ReturnType<typeof createAgentService>;
  readonly applied: { readonly ref: string; readonly pin: boolean }[];
  readonly statuses: () => number;
}

function rig(options: { readonly session?: boolean } = {}): Rig {
  const applied: { ref: string; pin: boolean }[] = [];
  const local: ServiceEvent[] = [];
  const port: ModelPort = {
    current: () => (options.session === false ? undefined : applied.at(-1)?.ref ?? "kilo/acme/free-a:free"),
    live: () => LIVE,
    offers: () => OFFERS,
    runtime: () => ({ catalog }),
    apply: async (ref, pin) => { applied.push({ ref, pin }); },
  };
  const service = createAgentService({
    scope: { kind: "project", pid: "p1" }, redactor: () => redactor, timeZone: "UTC",
    quotaFacts: (_question, at) => ({ model: "kilo/m", waitUntil: { at, basis: "freevibe" }, addKeySuggestions: [] }),
    local: { onServiceEvent: (event) => local.push(event) },
    models: port,
    snapshot: () => SNAPSHOT,
  });
  return { service, applied, statuses: () => local.filter((event) => event.type === "status").length };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 3; i += 1) await Promise.resolve(); };

describe("setModel from a web client", () => {
  it("a free model, an agent route or a local model applies at once and refreshes the status", async () => {
    const { service, applied, statuses } = rig();
    await expect(service.setModel("kilo/acme/free-a:free", WEB)).resolves.toEqual({ status: "applied" });
    await expect(service.setModel("freevibe/agent", WEB)).resolves.toEqual({ status: "applied" });
    await expect(service.setModel("ollama/qwen3:8b", WEB)).resolves.toEqual({ status: "applied" });
    expect(applied).toEqual([
      { ref: "kilo/acme/free-a:free", pin: true }, { ref: "freevibe/agent", pin: true }, { ref: "ollama/qwen3:8b", pin: true },
    ]);
    expect(statuses()).toBe(3);
    expect(service.pending()).toEqual([]);
  });

  it("a priced paid model opens consent/paid-model with the price; activate applies it", async () => {
    const { service, applied } = rig();
    const result = await service.setModel("openrouter/acme/paid-a", WEB);
    const [prompt] = service.pending();
    expect(result).toEqual({ status: "awaiting-consent", promptId: prompt?.id });
    expect(prompt?.kind).toBe("consent/paid-model");
    expect(prompt?.lifetime).toBe("ui");
    expect(prompt?.card.defaultValue).toBe("cancel"); // §8.4: Cancelar is the default, so a stray Enter never spends.
    expect(prompt?.card.body.map((line) => line.es).join(" ")).toContain("$1.50");
    expect(applied).toEqual([]);
    if (!prompt) return;
    expect(service.answer(prompt.id, { value: "activate" }, WEB)).toEqual({ ok: true });
    await settle();
    expect(applied).toEqual([{ ref: "openrouter/acme/paid-a", pin: true }]);
  });

  it("cancel keeps the model", async () => {
    const { service, applied } = rig();
    await service.setModel("openrouter/acme/paid-a", WEB);
    const [prompt] = service.pending();
    if (!prompt) throw new Error("no consent");
    service.answer(prompt.id, { value: "cancel" }, WEB);
    await settle();
    expect(applied).toEqual([]);
  });

  it("an unlisted model of a provider that may charge opens consent/unknown-price", async () => {
    const { service, applied } = rig();
    await expect(service.setModel("anthropic/claude-x", WEB)).resolves.toMatchObject({ status: "awaiting-consent" });
    const [prompt] = service.pending();
    expect(prompt?.kind).toBe("consent/unknown-price");
    expect(prompt?.card.title.es).toContain("claude-x");
    if (!prompt) return;
    service.answer(prompt.id, { value: "activate" }, WEB);
    await settle();
    expect(applied).toEqual([{ ref: "anthropic/claude-x", pin: true }]);
  });

  it("a market model without its key answers needs-key; no provider refuses; neither opens a prompt", async () => {
    const { service, applied } = rig();
    await expect(service.setModel("openrouter/acme/market-a", WEB)).resolves.toEqual({ status: "needs-key", provider: "openrouter" });
    await expect(service.setModel("nobody/model", WEB)).resolves.toEqual({ status: "refused", code: "unknown-model" });
    expect(service.pending()).toEqual([]);
    expect(applied).toEqual([]);
  });

  it("an abort (Esc) does not cancel the consent: it is a ui prompt", async () => {
    const { service } = rig();
    void service.setModel("openrouter/acme/paid-a", WEB);
    service.abort();
    expect(service.pending()).toHaveLength(1);
  });
});

describe("setModel from the TUI and without a session", () => {
  it("the TUI drew the price card itself: any model applies at once, pin as asked", async () => {
    const { service, applied } = rig();
    await expect(service.setModel("openrouter/acme/paid-a", TUI_CLIENT)).resolves.toEqual({ status: "applied" });
    await expect(service.setModel("kilo/acme/free-a:free", TUI_CLIENT, { pin: false })).resolves.toEqual({ status: "applied" });
    expect(applied).toEqual([{ ref: "openrouter/acme/paid-a", pin: true }, { ref: "kilo/acme/free-a:free", pin: false }]);
    expect(service.pending()).toEqual([]);
  });

  it("without a session it refuses", async () => {
    const { service, applied } = rig({ session: false });
    await expect(service.setModel("kilo/acme/free-a:free", WEB)).resolves.toEqual({ status: "refused", code: "no-session" });
    expect(applied).toEqual([]);
  });
});
