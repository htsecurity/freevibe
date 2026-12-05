import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { LOCAL_MODEL } from "../src/gateway/targets.js";

// Validates the real bundled catalog against the current schema in src/ (not a built copy).
const catalog = await loadCatalogFrom(bundledCatalogDir());

describe("bundled catalog", () => {
  it("has the four standard routes", () => {
    expect(catalog.routes.map((route) => route.alias)).toEqual([
      "freevibe/coder",
      "freevibe/fast",
      "freevibe/reasoning",
      "freevibe/local",
    ]);
  });

  it("only routes to models its providers list (except the configured local model)", () => {
    const missing: string[] = [];
    for (const route of catalog.routes) {
      for (const candidate of route.candidates) {
        if (candidate.model === LOCAL_MODEL) continue;
        const provider = catalog.providers.find((item) => item.id === candidate.provider);
        if (!provider?.models.some((model) => model.id === candidate.model)) {
          missing.push(`${route.alias}: ${candidate.provider}/${candidate.model}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("ends every route with the local model so nothing is ever a dead end offline", () => {
    for (const route of catalog.routes) {
      expect(route.candidates.at(-1)).toEqual({ provider: "ollama", model: LOCAL_MODEL });
    }
  });

  it("keeps at least one keyless cloud provider in the coder route, so it answers before any signup", () => {
    const keyless = new Set(catalog.providers.filter((item) => item.kind === "cloud" && item.keyOptional).map((item) => item.id));
    const coder = catalog.routes.find((route) => route.alias === "freevibe/coder");
    expect(coder?.candidates.some((candidate) => keyless.has(candidate.provider))).toBe(true);
  });

  it("gives every provider bilingual text and a source", () => {
    for (const provider of catalog.providers) {
      expect(provider.summary.es).not.toBe(provider.summary.en);
      expect(provider.sources.length).toBeGreaterThan(0);
    }
  });

  it("only uses {PLACEHOLDERS} that the provider declares as extra settings", () => {
    for (const provider of catalog.providers) {
      const declared = new Set(provider.extraEnv.map((item) => item.name));
      const used = [...`${provider.baseUrl} ${provider.modelsUrl ?? ""}`.matchAll(/\{([A-Z0-9_]+)\}/g)].map((match) => match[1]);
      for (const name of used) expect(declared.has(name ?? "")).toBe(true);
    }
  });
});
