/**
 * Premium cost recheck R4-3: the direct Anthropic adapter sent `thinking: {type: "enabled", budget_tokens}` at
 * effort high or max for every model, a 400 on Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5 and the Fable
 * and Mythos models. It also forwarded a client's temperature, forced tool_choice and assistant prefill, which
 * newer models reject. The body is now shaped per model: live `capabilities` (Models API) when known, else a
 * family + version rule where an unknown newer id gets the modern shape (adaptive thinking + output_config.effort,
 * no sampling parameters, no forced tool_choice, no prefill). The OpenRouter path gets the same sampling,
 * tool_choice and prefill rules for anthropic/* models. Request bodies only; no network.
 *
 * The 400 shapes below are Anthropic's current API reference (2026-12), as given in the round 5 brief.
 */
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { anthropicModelShape } from "../src/gateway/anthropic-models.js";
import { toAnthropicBody } from "../src/gateway/anthropic.js";
import type { Target, TargetContext } from "../src/gateway/targets.js";
import { sendChat, upstreamBody } from "../src/gateway/upstream.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { clearLiveCatalogCache, discoverAllReadyModels, lastModelCapabilities } from "../src/providers/live-catalog.js";
import { fakeFetch, jsonResponse } from "./helpers/catalog-files.js";

type Body = Record<string, unknown> & {
  readonly thinking?: { readonly type?: string; readonly budget_tokens?: number };
  readonly output_config?: { readonly effort?: string };
  readonly tool_choice?: { readonly type?: string };
  readonly messages: readonly { readonly role: string }[];
  readonly max_tokens: number;
};

const FAMILIES = {
  modern: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5", "claude-opus-4-8", "claude-mythos-5-1", "claude-opus-7", "claude-zephyr-1"],
  adaptive46: ["claude-opus-4-6", "claude-sonnet-4-6"],
  budget: ["claude-haiku-4-5", "claude-3-7-sonnet", "claude-sonnet-4-5-20250929", "claude-opus-4-20250514"],
  none: ["claude-3-5-haiku-20241022", "claude-3-opus-20240229"],
} as const;
const ALL = Object.values(FAMILIES).flat();

/** Rejects `thinking: {type: "enabled"}` (budget_tokens). */
const REJECTS_BUDGET = new Set<string>(FAMILIES.modern);
/** Rejects temperature / top_p / top_k (non-default values on Sonnet 5.5 and Haiku 5.5). */
const REJECTS_SAMPLING = new Set<string>(FAMILIES.modern);
/** Rejects forced tool_choice (`any` / `tool`). */
const REJECTS_FORCED = new Set<string>(["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-mythos-5-1", "claude-opus-7", "claude-zephyr-1"]);
/** Rejects an assistant message last (prefill): every 4.6+ model. */
const REJECTS_PREFILL = new Set<string>([...FAMILIES.modern, ...FAMILIES.adaptive46]);
/** Effort levels each model takes in output_config (undefined: output_config.effort errors). */
const EFFORTS: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(FAMILIES.modern.map((model) => [model, ["low", "medium", "high", "xhigh", "max"]])),
  "claude-opus-4-6": ["low", "medium", "high", "max"],
  "claude-sonnet-4-6": ["low", "medium", "high", "max"],
};

const request = (effort?: string): Record<string, unknown> => ({
  messages: [
    { role: "system", content: "You are a coder." },
    { role: "user", content: "Write the function." },
    { role: "assistant", content: "Here it is:" },
  ],
  tools: [{ type: "function", function: { name: "read_file", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } }],
  tool_choice: "required",
  temperature: 0.2,
  top_p: 0.9,
  max_tokens: 4_096,
  stream: true,
  ...(effort === undefined ? {} : { freevibe_effort: effort }),
});

/** The 400s a body would get on `model`, per the API reference; [] when it is accepted. */
function rejections(model: string, body: Body): readonly string[] {
  const problems: string[] = [];
  const thinkingOn = body.thinking !== undefined;
  if (body.thinking?.type === "enabled" && REJECTS_BUDGET.has(model)) problems.push("budget_tokens");
  if (body.thinking?.type === "disabled") problems.push("disabled thinking");
  if (body.thinking?.type === "enabled") {
    const budget = body.thinking.budget_tokens ?? 0;
    if (budget < 1_024 || budget >= body.max_tokens) problems.push("budget range");
  }
  if (body.thinking?.type === "adaptive" && !(model in EFFORTS)) problems.push("adaptive on an old model");
  if (["temperature", "top_p", "top_k"].some((key) => key in body) && (REJECTS_SAMPLING.has(model) || thinkingOn)) problems.push("sampling");
  const forced = body.tool_choice?.type === "any" || body.tool_choice?.type === "tool";
  if (forced && (REJECTS_FORCED.has(model) || thinkingOn || REJECTS_BUDGET.has(model))) problems.push("forced tool_choice");
  if (body.messages.at(-1)?.role === "assistant" && REJECTS_PREFILL.has(model)) problems.push("prefill");
  const effort = body.output_config?.effort;
  if (effort !== undefined && !(EFFORTS[model] ?? []).includes(effort)) problems.push(`effort ${effort}`);
  return problems;
}

const shaped = (model: string, effort?: string, capabilities?: unknown): Body => toAnthropicBody(request(effort), model, capabilities) as Body;

describe("R4-3: direct Anthropic bodies never carry a 400 shape", () => {
  for (const model of ALL) {
    for (const effort of [undefined, "low", "medium", "high", "max"]) {
      it(`${model} at effort ${effort ?? "default"}`, () => {
        expect(rejections(model, shaped(model, effort))).toEqual([]);
      });
    }
  }
});

describe("R4-3: per-family thinking and effort", () => {
  it("modern models: adaptive thinking with output_config.effort at high and max, effort alone at low, nothing at the default", () => {
    for (const model of FAMILIES.modern) {
      expect(shaped(model, "high")).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
      expect(shaped(model, "max")).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "max" } });
      expect(shaped(model, "low")).toMatchObject({ output_config: { effort: "low" } });
      expect(shaped(model, "low").thinking).toBeUndefined();
      expect(shaped(model)).not.toHaveProperty("thinking");
      expect(shaped(model)).not.toHaveProperty("output_config");
    }
  });

  it("Opus 4.6 and Sonnet 4.6: adaptive thinking and effort (no xhigh); temperature only with thinking off", () => {
    for (const model of FAMILIES.adaptive46) {
      expect(shaped(model, "max")).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "max" } });
      expect(shaped(model, "max")).not.toHaveProperty("temperature");
      expect(shaped(model)).toMatchObject({ temperature: 0.2 });
    }
  });

  it("Haiku 4.5, Sonnet 4.5, Opus 4 and Claude 3.7 Sonnet keep budget_tokens and never get output_config", () => {
    for (const model of FAMILIES.budget) {
      expect(shaped(model, "high").thinking).toEqual({ type: "enabled", budget_tokens: 5_000 });
      expect(shaped(model, "max").thinking).toEqual({ type: "enabled", budget_tokens: 12_000 });
      for (const effort of [undefined, "low", "high", "max"]) expect(shaped(model, effort)).not.toHaveProperty("output_config");
      expect(shaped(model)).toMatchObject({ temperature: 0.2, tool_choice: { type: "any" } });
    }
  });

  it("Claude 3.5 and older: no thinking at any effort", () => {
    for (const model of FAMILIES.none) {
      expect(shaped(model, "max")).not.toHaveProperty("thinking");
      expect(shaped(model, "max")).toMatchObject({ temperature: 0.2 });
    }
  });

  it("a forced tool_choice becomes auto where it would 400; `none` is passed on", () => {
    expect(shaped("claude-opus-5-5").tool_choice).toEqual({ type: "auto" });
    expect(shaped("claude-haiku-4-5", "high").tool_choice).toEqual({ type: "auto" });
    expect(toAnthropicBody({ ...request(), tool_choice: "none" }, "claude-opus-5-5").tool_choice).toEqual({ type: "none" });
  });

  it("prefill: a trailing assistant message is dropped on 4.6+ models and kept on older ones", () => {
    expect(shaped("claude-opus-4-6").messages.at(-1)?.role).toBe("user");
    expect(shaped("claude-haiku-4-5").messages.at(-1)?.role).toBe("assistant");
  });

  it("ids parse with dates, `-latest`, dots, OpenRouter prefixes and suffixes", () => {
    expect(anthropicModelShape("claude-opus-4-20250514").thinking).toBe("budget");
    expect(anthropicModelShape("claude-3-7-sonnet-latest").thinking).toBe("budget");
    expect(anthropicModelShape("anthropic/claude-sonnet-4.6").thinking).toBe("adaptive");
    expect(anthropicModelShape("anthropic/claude-opus-4.8:beta").sampling).toBe(false);
    expect(anthropicModelShape("claude-haiku-4-5-20251001").efforts).toEqual([]);
    expect(anthropicModelShape("claude-opus-4-6").efforts).not.toContain("xhigh");
    expect(anthropicModelShape("claude-opus-4-7").efforts).toContain("xhigh");
  });

  it("a two-digit minor is a newer version, not a date or an older one", () => {
    expect(anthropicModelShape("claude-opus-4-10")).toMatchObject({ thinking: "adaptive", sampling: false });
    expect(anthropicModelShape("claude-opus-4-10").efforts).toContain("xhigh");
    expect(anthropicModelShape("claude-sonnet-4-12").thinking).toBe("adaptive");
    expect(anthropicModelShape("claude-haiku-4-10").thinking).toBe("budget");
    expect(anthropicModelShape("claude-opus-4-10-20270101").sampling).toBe(false);
  });
});

describe("R4-3: live capabilities win over the id rule", () => {
  const caps = (enabled: boolean, adaptive: boolean, efforts: readonly string[]): unknown => ({
    thinking: { supported: enabled || adaptive, types: { enabled: { supported: enabled }, adaptive: { supported: adaptive } } },
    effort: { supported: efforts.length > 0, ...Object.fromEntries(["low", "medium", "high", "xhigh", "max"].map((level) => [level, { supported: efforts.includes(level) }])) },
  });

  it("an id the rule calls old but the Models API says is adaptive gets the adaptive shape, clamped to its efforts", () => {
    const body = shaped("claude-haiku-4-5", "max", caps(false, true, ["low", "medium", "high"]));
    expect(body).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
  });

  it("an unknown id the Models API says takes budget_tokens only gets budget_tokens", () => {
    expect(shaped("claude-zephyr-1", "high", caps(true, false, [])).thinking).toEqual({ type: "enabled", budget_tokens: 5_000 });
  });

  it("malformed capabilities fall back to the id rule", () => {
    expect(shaped("claude-opus-5-5", "high", { thinking: "yes" }).thinking).toEqual({ type: "adaptive" });
  });
});

const catalog = await loadCatalogFrom(bundledCatalogDir());

describe("R4-3: OpenRouter anthropic/* bodies", () => {
  const openrouter = catalog.providers.find((p) => p.id === "openrouter");
  if (openrouter === undefined) throw new Error("missing openrouter");
  const target = (model: string): Target => ({ provider: openrouter, model, baseUrl: openrouter.baseUrl, apiKey: "k" });
  const lookup = (efforts: readonly string[]) => (): readonly string[] => efforts;

  it("a modern model loses sampling parameters, forced tool_choice and prefill", () => {
    const body = upstreamBody(request("high"), target("anthropic/claude-opus-4.8"), lookup(["low", "medium", "high", "xhigh", "max"])) as Body;
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("top_p");
    expect(body.tool_choice).toBe("auto");
    expect(body.messages.at(-1)?.role).toBe("user");
    expect(body.reasoning).toEqual({ effort: "high" });
  });

  it("an older model keeps temperature and tool_choice when no reasoning is sent", () => {
    const body = upstreamBody(request(), target("anthropic/claude-3.7-sonnet"), lookup([])) as Body;
    expect(body).toMatchObject({ temperature: 0.2, tool_choice: "required" });
    expect(body.messages.at(-1)?.role).toBe("assistant");
  });

  it("other OpenRouter models are untouched", () => {
    const body = upstreamBody(request(), target("openai/gpt-6"), lookup([])) as Body;
    expect(body).toMatchObject({ temperature: 0.2, top_p: 0.9, tool_choice: "required" });
  });
});

describe("R4-3: live discovery feeds the adapter", () => {
  const adaptiveCaps = { thinking: { supported: true, types: { enabled: { supported: false }, adaptive: { supported: true } } }, effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: false }, max: { supported: false } } };

  it("discovery keeps an Anthropic model's capabilities, and sendChat shapes the request with them", async () => {
    const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
    const ctx: TargetContext = { catalog: mergeCustomProviders(catalog, config), config, keys: { ANTHROPIC_API_KEY: { value: "sk-ant-test", source: "env" } } };
    const list = { data: [{ id: "claude-haiku-4-5", display_name: "Claude Haiku 4.5", capabilities: adaptiveCaps }] };
    await discoverAllReadyModels(ctx, { fetchImpl: fakeFetch((url) => (url.includes("anthropic.com") ? jsonResponse(list) : jsonResponse({ data: [] }))), forceRefresh: true });
    expect(lastModelCapabilities("anthropic", "claude-haiku-4-5")).toEqual(adaptiveCaps);
    clearLiveCatalogCache();

    const anthropic = catalog.providers.find((p) => p.id === "anthropic");
    if (anthropic === undefined) throw new Error("missing anthropic");
    const sent = fakeFetch(() => jsonResponse({ id: "m", type: "message", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
    const target: Target = { provider: anthropic, model: "claude-haiku-4-5", baseUrl: anthropic.baseUrl, apiKey: "k" };
    await sendChat(target, { messages: [{ role: "user", content: "hi" }], freevibe_effort: "max" }, { clientSignal: new AbortController().signal, fetchImpl: sent, anthropicCapabilities: (t) => lastModelCapabilities(t.provider.id, t.model) });
    expect(JSON.parse(String(sent.calls[0]?.init.body))).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" } });
  });
});
