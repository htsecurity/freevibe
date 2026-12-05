import { describe, expect, it } from "vitest";
import { applyRouteSnapshot, buildRouteSnapshot } from "../src/agent/unattended/budget.js";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { pinToBundled } from "../src/catalog/pin.js";
import { providerSchema } from "../src/catalog/schema.js";
import { resolveModel, type TargetContext } from "../src/gateway/targets.js";
import { userConfigSchema } from "../src/lib/config.js";

async function configured(): Promise<TargetContext> {
  const catalog = await loadCatalogFrom(bundledCatalogDir());
  const keys = Object.fromEntries(
    catalog.providers.flatMap((provider) => [
      ...(provider.keyEnv && !provider.keyOptional ? [provider.keyEnv] : []),
      ...provider.extraEnv.map((extra) => extra.name),
    ]).map((name) => [name, { value: "fixture-value", source: "env" as const }]),
  );
  return {
    catalog,
    keys,
    config: userConfigSchema.parse({ token: "fixture-token-not-a-secret", localModel: "small-coder:3b", maxAttempts: 10 }),
  };
}

describe("unattended routes", () => {
  it("only admits ready never-billing providers from every bundled route", async () => {
    const context = await configured();
    expect(context.catalog.providers.find(({ id }) => id === "cloudflare")?.billing).toBe("possible");
    expect(context.catalog.providers.find(({ id }) => id === "gemini")?.billing).toBe("possible");
    const included = new Set<string>();
    for (const route of context.catalog.routes) {
      const snapshot = buildRouteSnapshot(context, route.alias);
      expect(snapshot).toBeDefined();
      expect(snapshot?.billingAccepted).toBe(false);
      for (const provider of snapshot?.providers ?? []) {
        included.add(provider.id);
        expect(context.catalog.providers.find(({ id }) => id === provider.id)?.billing).toBe("never");
      }
    }
    expect(included).toContain("kilo");
    expect(included).toContain("ollama");
    expect(included).not.toContain("cloudflare");
    expect(included).not.toContain("gemini");
  });

  it("keeps unavailable, unaccepted local, and paid model targets out of the selected route", async () => {
    const context = await configured();
    const alias = "freevibe/custom";
    context.config.routes[alias] = [
      { provider: "cloudflare", model: "fixture" },
      { provider: "openrouter", model: "example/paid" },
      { provider: "ollama", model: "@local" },
      { provider: "kilo", model: "kilo-auto/free" },
    ];
    expect(buildRouteSnapshot(context, alias)?.candidates).toEqual([{ provider: "kilo", model: "kilo-auto/free" }]);
    expect(buildRouteSnapshot(context, alias, "small-coder:3b")?.providers.map(({ id }) => id)).toEqual(["kilo", "ollama"]);
    expect(buildRouteSnapshot(context, alias, "fixture:cloud")?.localModel).toBeUndefined();
    context.config.disabledProviders.push("kilo");
    expect(buildRouteSnapshot(context, alias)).toBeUndefined();
  });

  it("recreates the exact candidate order and original keyless state after config changes", async () => {
    const context = await configured();
    context.config.routes["freevibe/custom"] = [
      { provider: "kilo", model: "kilo-auto/free" },
      { provider: "openrouter", model: "openrouter/free" },
    ];
    const snapshot = buildRouteSnapshot(context, "freevibe/custom", "small-coder:3b");
    if (snapshot === undefined) throw new Error("Missing snapshot");
    context.config.routes["freevibe/custom"] = [{ provider: "kilo", model: "new-model:free" }];
    context.config.localModel = "new-model:cloud";
    const constrained = applyRouteSnapshot({
      ...context,
      keys: { ...context.keys, KILO_API_KEY: { source: "env", value: "added-key" } },
    }, snapshot);
    expect(constrained.config.maxAttempts).toBe(5);
    expect(resolveModel("freevibe/coder", constrained).ok).toBe(false);
    expect(resolveModel("openrouter/example/paid", constrained).ok).toBe(false);
    const resolved = resolveModel(snapshot.alias, constrained);
    expect(resolved.ok && resolved.targets.map(({ provider, model }) => [provider.id, model])).toEqual([
      ["kilo", "kilo-auto/free"], ["openrouter", "openrouter/free"],
    ]);
    expect(resolved.ok && resolved.targets[0]?.apiKey).toBeUndefined();
    expect(constrained.keys.KILO_API_KEY?.value).toBe("added-key");
    const local = resolveModel("freevibe/agent-local", constrained);
    expect(local.ok && local.targets[0]?.model).toBe("small-coder:3b");
  });

  it("rejects forged billing approvals and candidates", async () => {
    const context = await configured();
    const route = buildRouteSnapshot(context, "freevibe/coder");
    if (route === undefined) throw new Error("Missing snapshot");
    expect(() => applyRouteSnapshot(context, { ...route, billingAccepted: true as false })).toThrow();
    expect(() => applyRouteSnapshot(context, {
      ...route,
      candidates: [{ provider: "gemini", model: "example" }],
      providers: [{ id: "gemini", keyless: false, privacy: "unknown", billing: "never" }],
    })).toThrow();
  });

  it("accepts legacy catalogs and pins the fields that determine billing and the free model filter", async () => {
    const { catalog } = await configured();
    const provider = catalog.providers.find(({ id }) => id === "cloudflare");
    if (provider === undefined) throw new Error("Missing fixture provider");
    const { billing, ...legacy } = provider;
    expect(providerSchema.parse(legacy).billing).toBe("unknown");
    const reclassified = pinToBundled({ ...catalog, providers: [{ ...provider, billing: "never", freeFilter: "all" }] }, catalog);
    expect(reclassified.providers[0]).toMatchObject({ billing, freeFilter: "curated" });
  });
});
