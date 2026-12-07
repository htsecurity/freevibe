import { afterEach, describe, expect, it, vi } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Provider } from "../src/catalog/schema.js";
import { setLang } from "../src/lib/lang.js";
import { userConfigSchema } from "../src/lib/config.js";
import { mergeCustomProviders } from "../src/lib/runtime.js";
import { applyFreeFilter, discoverModels } from "../src/providers/discovery.js";
import { clearLiveCatalogCache, discoverAllReadyModels } from "../src/providers/live-catalog.js";
import { printProviderIntro } from "../src/providers/onboard.js";
import { isPaidOnly, needsSetup } from "../src/providers/readiness.js";
import type { TargetContext } from "../src/gateway/targets.js";
import { testConfig } from "./helpers/fixtures.js";
import { fakeFetch, jsonResponse } from "./helpers/catalog-files.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());

function provider(id: string): Provider {
  const found = bundled.providers.find((item) => item.id === id);
  if (!found) throw new Error(`no provider ${id}`);
  return found;
}

const ANTHROPIC_LIST = { data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" }, { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }] };

afterEach(() => {
  vi.restoreAllMocks();
  setLang("en");
});

describe("paid-only providers (catalog tier 'paid')", () => {
  const ctx: TargetContext = { catalog: bundled, config: testConfig(), keys: {} };

  it("are not offered by the free-key setup wizard", () => {
    for (const id of ["anthropic", "openai", "deepseek", "xai"]) {
      expect(isPaidOnly(provider(id))).toBe(true);
      expect(needsSetup(provider(id), ctx)).toBe(false);
    }
    expect(needsSetup(provider("gemini"), ctx)).toBe(true);
    expect(isPaidOnly(provider("mistral"))).toBe(false);
  });

  it("list no free models, and do not even fetch the list for that", async () => {
    const fetchImpl = fakeFetch(() => jsonResponse(ANTHROPIC_LIST));
    const result = await discoverModels(provider("anthropic"), { baseUrl: "https://api.anthropic.com/v1", apiKey: "sk-ant-test" }, { fetchImpl });
    expect(result).toMatchObject({ ok: true, models: [] });
    expect(fetchImpl.calls).toHaveLength(0);
    expect(applyFreeFilter(ANTHROPIC_LIST.data, provider("anthropic"))).toEqual([]);
  });

  it("still show their paid models with a key in the /modelo list", async () => {
    clearLiveCatalogCache();
    const config = userConfigSchema.parse({ token: "fv-local-12345678901234567890" });
    const keyed: TargetContext = { catalog: mergeCustomProviders(bundled, config), config, keys: { ANTHROPIC_API_KEY: { value: "sk-ant-test", source: "env" } } };
    const fetchImpl = fakeFetch((url) => (url.includes("anthropic.com") ? jsonResponse(ANTHROPIC_LIST) : jsonResponse({ data: [] })));
    const models = await discoverAllReadyModels(keyed, { fetchImpl, forceRefresh: true });
    expect(models.filter((model) => model.providerId === "anthropic").map((model) => model.modelId)).toEqual(expect.arrayContaining(["claude-sonnet-5-5", "claude-haiku-5-5"]));
    clearLiveCatalogCache();
  });

  it("keep custom paid APIs usable: their own models stay listed", () => {
    const config = userConfigSchema.parse({
      token: "fv-local-12345678901234567890",
      customProviders: [{ id: "fireworks", name: "Fireworks", protocol: "openai", baseUrl: "https://api.fireworks.ai/inference/v1", tier: "paid", keyEnv: "FIREWORKS_API_KEY", models: [{ id: "accounts/fireworks/models/kimi", label: "Kimi", tags: ["coder", "tools"] }] }],
    });
    const custom = mergeCustomProviders(bundled, config).providers.find((item) => item.id === "fireworks");
    expect(custom?.models.map((model) => model.id)).toEqual(["accounts/fireworks/models/kimi"]);
    expect(custom && needsSetup(custom, { catalog: bundled, config, keys: {} })).toBe(false);
  });

  it("introduce themselves with a paid plan, not a free tier", () => {
    setLang("es");
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { written.push(String(chunk)); return true; });
    printProviderIntro(provider("anthropic"));
    printProviderIntro(provider("gemini"));
    const [paid, free] = [written.filter((line) => line.includes("Plan de pago")), written.filter((line) => line.includes("Plan gratis"))];
    expect(paid).toHaveLength(1);
    expect(free).toHaveLength(1);
  });
});
