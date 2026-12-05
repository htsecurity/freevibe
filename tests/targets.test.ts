import { describe, expect, it } from "vitest";
import { providerAvailability, resolveModel } from "../src/gateway/targets.js";
import { keysFor, testCatalog, testConfig } from "./helpers/fixtures.js";

const catalog = testCatalog({ alpha: "https://alpha.test/v1", beta: "https://beta.test/v1" });

describe("resolveModel", () => {
  it("expands an alias into the providers that have keys, in order", () => {
    const ctx = { catalog, config: testConfig(), keys: keysFor("ALPHA_API_KEY", "GAMMA_API_KEY") };
    const result = resolveModel("freevibe/coder", ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.targets.map((target) => `${target.provider.id}/${target.model}`)).toEqual(["alpha/alpha-coder", "gamma/gamma-coder"]);
    expect(result.targets[0]?.apiKey).toBe("sk-alpha_api_key-secret-value");
  });

  it("accepts the alias without the freevibe/ prefix", () => {
    const ctx = { catalog, config: testConfig(), keys: keysFor("BETA_API_KEY") };
    const result = resolveModel("coder", ctx);
    expect(result.ok && result.alias).toBe("freevibe/coder");
  });

  it("uses the configured local model for @local candidates", () => {
    const ctx = { catalog, config: testConfig({ localModel: "qwen3-coder:30b" }), keys: {} };
    const result = resolveModel("freevibe/local", ctx);
    expect(result.ok && result.targets.map((target) => target.model)).toEqual(["qwen3-coder:30b"]);
  });

  it("explains how to fix an alias with no ready provider", () => {
    const ctx = { catalog, config: testConfig(), keys: {} };
    const result = resolveModel("freevibe/coder", ctx);
    expect(result).toMatchObject({ ok: false, status: 503, code: "no_providers" });
  });

  it("routes <provider>/<model> straight to that provider, keeping slashes in the model id", () => {
    const ctx = { catalog, config: testConfig(), keys: keysFor("BETA_API_KEY") };
    const result = resolveModel("beta/qwen/qwen3-coder:free", ctx);
    expect(result.ok && result.targets.map((target) => [target.provider.id, target.model])).toEqual([["beta", "qwen/qwen3-coder:free"]]);
  });

  it("tells the user to add a key for a provider without one", () => {
    const ctx = { catalog, config: testConfig(), keys: {} };
    const result = resolveModel("alpha/alpha-coder", ctx);
    expect(result).toMatchObject({ ok: false, status: 400, code: "provider_not_configured" });
    if (!result.ok) expect(result.message).toContain("freevibe keys add alpha");
  });

  it("returns 404 with the list of aliases for unknown models", () => {
    const ctx = { catalog, config: testConfig(), keys: {} };
    const result = resolveModel("gpt-4o", ctx);
    expect(result).toMatchObject({ ok: false, status: 404, code: "model_not_found" });
    if (!result.ok) expect(result.message).toContain("freevibe/coder");
  });

  it("lets a config route override the catalog order", () => {
    const config = testConfig({ routes: { "freevibe/coder": [{ provider: "beta", model: "beta-big" }] } });
    const ctx = { catalog, config, keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") };
    const result = resolveModel("freevibe/coder", ctx);
    expect(result.ok && result.targets.map((target) => target.model)).toEqual(["beta-big"]);
  });

  it("skips disabled providers", () => {
    const ctx = { catalog, config: testConfig({ disabledProviders: ["alpha"] }), keys: keysFor("ALPHA_API_KEY", "BETA_API_KEY") };
    const result = resolveModel("freevibe/coder", ctx);
    expect(result.ok && result.targets.map((target) => target.provider.id)).toEqual(["beta"]);
  });
});

describe("providerAvailability", () => {
  it("treats keyOptional providers as ready without a key, and sends the key when there is one", () => {
    const base = catalog.providers.find((item) => item.id === "beta");
    if (!base) throw new Error("fixture missing beta");
    const anonymous = { ...base, keyOptional: true };
    expect(providerAvailability(anonymous, { catalog, config: testConfig(), keys: {} })).toEqual({ available: true, baseUrl: "https://beta.test/v1", apiKey: undefined });
    expect(providerAvailability(anonymous, { catalog, config: testConfig(), keys: keysFor("BETA_API_KEY") })).toMatchObject({ available: true, apiKey: "sk-beta_api_key-secret-value" });
  });

  it("fills {PLACEHOLDER} settings in the base URL", () => {
    const provider = catalog.providers.find((item) => item.id === "cf");
    if (!provider) throw new Error("fixture missing cf");
    const ctx = { catalog, config: testConfig(), keys: { CF_API_KEY: { value: "k".repeat(20), source: "file" as const }, CF_ACCOUNT_ID: { value: "abc123", source: "file" as const } } };
    expect(providerAvailability(provider, ctx)).toMatchObject({ available: true, baseUrl: "https://api.example.com/accounts/abc123/ai/v1" });
  });

  it("reports the missing setting", () => {
    const provider = catalog.providers.find((item) => item.id === "cf");
    if (!provider) throw new Error("fixture missing cf");
    const ctx = { catalog, config: testConfig(), keys: { CF_API_KEY: { value: "k".repeat(20), source: "file" as const } } };
    expect(providerAvailability(provider, ctx)).toEqual({ available: false, reason: "missing_setting", missing: "CF_ACCOUNT_ID" });
  });
});
