import { describe, expect, it } from "vitest";
import type { Provider } from "../src/catalog/schema.js";
import { isFirstRun, nextSteps } from "../src/commands/home.js";
import { aliasViews, mergeModels } from "../src/commands/models.js";
import { providerArg } from "../src/commands/setup.js";
import { isKeyless, isReady, needsSetup, readyProviders } from "../src/providers/readiness.js";
import { catalogSchema } from "../src/catalog/schema.js";
import { keysFor, testConfig } from "./helpers/fixtures.js";
import { richCatalog } from "./helpers/catalog-files.js";

const catalog = richCatalog();

describe("setup --provider", () => {
  it("reads --provider=x, --provider x (left as a positional by the CLI parser) and nothing", () => {
    expect(providerArg({ provider: "groq" }, [])).toBe("groq");
    expect(providerArg({ provider: true }, ["groq"])).toBe("groq");
    expect(providerArg({}, ["groq"])).toBeUndefined();
  });
});

describe("readiness", () => {
  it("counts cloud providers with keys, and local ones only with a local model", () => {
    const withKey = { catalog, config: testConfig(), keys: keysFor("ALPHA_API_KEY") };
    expect(readyProviders(withKey).map((p) => p.id)).toEqual(["alpha"]);
    const ollama = catalog.providers.find((p) => p.id === "ollama") as Provider;
    expect(isReady(ollama, withKey)).toBe(false);
    expect(isReady(ollama, { ...withKey, config: testConfig({ localModel: "qwen2.5:14b" }) })).toBe(true);
    expect(readyProviders({ ...withKey, config: testConfig({ disabledProviders: ["alpha"] }) })).toEqual([]);
  });
});

describe("key-optional providers", () => {
  const alpha = catalog.providers.find((p) => p.id === "alpha") as Provider;
  const kilo: Provider = { ...alpha, id: "kilo", keyEnv: "KILO_API_KEY", keyOptional: true };
  const ovh: Provider = { ...alpha, id: "ovh", keyEnv: undefined, keyOptional: true };
  const withOptional = catalogSchema.parse({ ...catalog, providers: [...catalog.providers, kilo, ovh] });

  it("are ready without a key, but the wizard still offers the optional key", () => {
    const ctx = { catalog: withOptional, config: testConfig(), keys: {} };
    expect(readyProviders(ctx).map((p) => p.id)).toEqual(["kilo", "ovh"]);
    expect(needsSetup(kilo, ctx)).toBe(true);
    expect(needsSetup(kilo, { ...ctx, keys: keysFor("KILO_API_KEY") })).toBe(false);
    expect(needsSetup(ovh, ctx)).toBe(false);
    expect(isKeyless(ovh)).toBe(true);
    expect(isKeyless(kilo)).toBe(false);
    expect(needsSetup(alpha, ctx)).toBe(true);
    expect(needsSetup(alpha, { ...ctx, config: testConfig({ disabledProviders: ["alpha"] }) })).toBe(false);
  });

  it("end setup status on their own because they can answer without keys", () => {
    expect(isFirstRun({ catalog: withOptional, config: testConfig(), keys: {} })).toBe(false);
  });
});

describe("home", () => {
  it("is a first run with no keys and no local model", () => {
    expect(isFirstRun({ catalog, config: testConfig(), keys: {} })).toBe(true);
    expect(isFirstRun({ catalog, config: testConfig({ localModel: "m" }), keys: {} })).toBe(false);
    expect(isFirstRun({ catalog, config: testConfig(), keys: keysFor("BETA_API_KEY") })).toBe(false);
  });

  it("suggests the web panel first, then starting the gateway when it is not running", () => {
    expect(nextSteps(false).map((step) => step.command)).toEqual(["freevibe web", "freevibe start", "freevibe ide", "freevibe setup"]);
    expect(nextSteps(true)).toHaveLength(4);
    expect(nextSteps(true)[0]?.command).toBe("freevibe web");
  });
});

describe("models view", () => {
  it("lists recommended models first, then the other live ones sorted", () => {
    const merged = mergeModels([{ id: "rec", tags: ["coder"] }, { id: "gone", tags: [] }], ["zeta", "rec", "alpha"]);
    expect(merged).toEqual([
      { id: "rec", recommended: true, tags: ["coder"], live: true },
      { id: "gone", recommended: true, tags: [], live: false },
      { id: "alpha", recommended: false, tags: [], live: true },
      { id: "zeta", recommended: false, tags: [], live: true },
    ]);
  });

  it("marks ready alias candidates and fills in the local model", () => {
    const views = aliasViews({ catalog, config: testConfig({ localModel: "qwen2.5:14b" }), keys: keysFor("BETA_API_KEY") });
    const coder = views.find((view) => view.alias === "freevibe/coder");
    expect(coder?.candidates.map((cand) => [cand.provider, cand.model, cand.ready])).toEqual([
      ["alpha", "alpha-coder", false],
      ["beta", "beta-coder", true],
      ["gamma", "gamma-coder", false],
      ["local", "qwen2.5:14b", true],
    ]);
  });
});
