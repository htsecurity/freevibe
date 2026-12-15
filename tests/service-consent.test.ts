import { describe, expect, it } from "vitest";
import { autoHostNoticeNeeded, consentFor, fullConsentNeeded, mayCharge, type ConsentNeed, type ExecutorKind } from "../src/agent/service/consent.js";
import type { PermissionMode } from "../src/agent/types.js";
import type { LiveModelInfo } from "../src/providers/live-catalog.js";
import { catalog, NOW } from "./app-views-fixtures.js";

function model(ref: string, over: Partial<LiveModelInfo> = {}): LiveModelInfo {
  const [providerId = "openrouter", ...rest] = ref.split("/");
  const modelId = rest.join("/");
  return {
    ref, providerId, providerName: providerId, modelId, displayName: modelId, inputPer1M: 1, outputPer1M: 2, isFree: false, contextLength: 128_000,
    supportsTools: true, isChinese: false, quality: 0.5, speed: 0.5, keyState: "key", vendor: "acme", createdMs: NOW, general: 40, coding: 40, confidence: 1,
    capabilitySource: "measured", isNew: false, expiresSoon: false, superseded: false, eligible: true, reasoning: false, ...over,
  };
}

const LIVE = [model("kilo/acme/free-a:free", { isFree: true, inputPer1M: 0, outputPer1M: 0 }), model("openrouter/acme/paid-a"), model("openrouter/acme/both")];
const OFFERS = [model("openrouter/acme/market-a"), model("openrouter/acme/both")];
const runtime = { catalog };

const kindOf = (need: ConsentNeed): string => need.kind;

/** Web spec §8.4 step 1: the consent a model switch needs, from confirmPaidSwitch + mayCharge. */
describe("consentFor table", () => {
  it.each([
    ["an agent route", "freevibe/agent", "none"],
    ["the private route", "freevibe/agent-private", "none"],
    ["a free live model", "kilo/acme/free-a:free", "none"],
    ["a priced paid live model", "openrouter/acme/paid-a", "paid"],
    ["a connected model that is also a market offer", "openrouter/acme/both", "paid"],
    ["an OpenRouter market offer that needs the key", "openrouter/acme/market-a", "needs-key"],
    ["an unlisted model from a mixed provider", "gemini/gemini-9-pro", "unknown-price"],
    ["a paid Gemini API model without discovery", "gemini/gemini-4-neon", "unknown-price"],
    ["an unlisted free-only provider model", "nvidia/model-x", "none"],
    ["an unlisted model of a local provider", "ollama/qwen3:8b", "none"],
    ["an unlisted :free model", "openrouter/acme/x:free", "none"],
    ["an unlisted model of a provider with free and paid models", "openrouter/acme/unlisted", "unknown-price"],
    ["an unlisted model of a paid provider", "anthropic/claude-x", "unknown-price"],
    ["a model of no known provider", "nobody/model", "refused"],
    ["a bare id", "model-without-provider", "refused"],
  ])("%s → %s", (_name, ref, kind) => {
    expect(kindOf(consentFor(ref, LIVE, runtime, OFFERS))).toBe(kind);
  });

  it("carries what the card needs", () => {
    expect(consentFor("openrouter/acme/paid-a", LIVE, runtime)).toEqual({ kind: "paid", model: LIVE[1] });
    expect(consentFor("openrouter/acme/market-a", LIVE, runtime, OFFERS)).toEqual({ kind: "needs-key", model: OFFERS[0] });
    const unknown = consentFor("anthropic/claude-x", LIVE, runtime);
    expect(unknown.kind === "unknown-price" ? [unknown.provider.id, unknown.modelId] : []).toEqual(["anthropic", "claude-x"]);
  });

  it("without offers a market model is just unlisted", () => {
    expect(kindOf(consentFor("openrouter/acme/market-a", LIVE, runtime))).toBe("unknown-price");
  });

  it("mayCharge: local, :free and give-everything-away providers never charge", () => {
    const provider = (id: string) => catalog.providers.find((item) => item.id === id);
    const charge = (id: string, ref: string): boolean | undefined => { const found = provider(id); return found ? mayCharge(found, ref) : undefined; };
    expect([charge("ollama", "ollama/x"), charge("openrouter", "openrouter/x:free"), charge("gemini", "gemini/x"), charge("openrouter", "openrouter/x"), charge("anthropic", "anthropic/x")])
      .toEqual([false, false, true, true, true]);
  });
});

describe("Full and Auto on the host", () => {
  const cases: readonly [ExecutorKind, boolean][] = [["host", false], ["host", true], ["sandbox", false], ["sandbox", true]];

  it("Full asks only on the host outside chat-only", () => {
    expect(cases.map(([executor, chatOnly]) => fullConsentNeeded(executor, chatOnly))).toEqual([true, false, false, false]);
  });

  it("the Auto notice shows only for Auto on the host outside chat-only", () => {
    const modes: readonly PermissionMode[] = ["ask", "auto-edit", "auto", "full", "plan"];
    const table = modes.map((mode) => cases.map(([executor, chatOnly]) => autoHostNoticeNeeded(mode, executor, chatOnly)));
    expect(table).toEqual([
      [false, false, false, false],
      [false, false, false, false],
      [true, false, false, false],
      [false, false, false, false],
      [false, false, false, false],
    ]);
  });
});
