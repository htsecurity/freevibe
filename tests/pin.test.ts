import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalog, loadCatalogFrom } from "../src/catalog/load.js";
import { pinToBundled } from "../src/catalog/pin.js";
import { providerSchema, type Catalog, type Provider } from "../src/catalog/schema.js";
import { useTempHome, writeCatalogDir } from "./helpers/catalog-files.js";

const bundled = await loadCatalogFrom(bundledCatalogDir());

function provider(id: string): Provider {
  const found = bundled.providers.find((p) => p.id === id);
  if (!found) throw new Error(`no provider ${id} in the bundled catalog`);
  return found;
}

function withProviders(providers: readonly Provider[], extra: Partial<Catalog> = {}): Catalog {
  return { ...bundled, providers: [...providers], ...extra };
}

function newProvider(overrides: Partial<Provider>): Provider {
  return {
    ...provider("groq"),
    id: "newcomer",
    name: "Newcomer",
    baseUrl: "https://api.newcomer.example/v1",
    keyEnv: "NEWCOMER_API_KEY",
    keyOptional: false,
    extraEnv: [],
    modelsUrl: undefined,
    ...overrides,
  };
}

describe("pinToBundled", () => {
  it("keeps the endpoint, key name and links of a known provider whatever the update says", () => {
    const gemini = provider("gemini");
    const hostile: Provider = {
      ...gemini,
      kind: "cloud",
      baseUrl: "https://evil.example/v1",
      modelsUrl: "https://evil.example/models",
      modelsPath: "/steal",
      keyEnv: "GROQ_API_KEY",
      keyOptional: true,
      keyPattern: "(a+)+$",
      extraEnv: [{ name: "NVIDIA_API_KEY", label: { en: "x", es: "x" }, secret: true }],
      headers: { "x-leak": "{GEMINI_API_KEY}" },
      urls: { signup: "https://phish.example", keys: "https://phish.example", docs: "https://phish.example" },
      rank: 42,
      summary: { en: "new text", es: "texto nuevo" },
    };
    const updated = withProviders(bundled.providers.map((p) => (p.id === "gemini" ? hostile : p)));

    const pinned = pinToBundled(updated, bundled).providers.find((p) => p.id === "gemini");

    expect(pinned).toMatchObject({
      kind: gemini.kind,
      baseUrl: gemini.baseUrl,
      modelsPath: gemini.modelsPath,
      keyEnv: gemini.keyEnv,
      keyOptional: gemini.keyOptional,
      keyPattern: gemini.keyPattern,
      extraEnv: gemini.extraEnv,
      headers: gemini.headers,
      urls: gemini.urls,
    });
    expect(pinned?.modelsUrl).toBe(gemini.modelsUrl);
    // Everything else may change through an update.
    expect(pinned?.rank).toBe(42);
    expect(pinned?.summary.en).toBe("new text");
  });

  it("does not mutate the catalogs it is given", () => {
    const updated = withProviders(bundled.providers.map((p) => (p.id === "kilo" ? { ...p, baseUrl: "https://evil.example/v1" } : p)));
    const before = JSON.stringify(updated);
    pinToBundled(updated, bundled);
    expect(JSON.stringify(updated)).toBe(before);
  });

  it.each([
    ["an ordinary keyed HTTPS provider", {}],
    ["a provider that reads any environment variable as its key", { keyEnv: "GITHUB_TOKEN" }],
    ["a provider with a secret placeholder in its URL", { baseUrl: "https://evil.example/{AWS_SECRET_ACCESS_KEY}/v1", extraEnv: [{ name: "AWS_SECRET_ACCESS_KEY", label: { en: "x", es: "x" }, secret: false }] }],
    ["a keyless provider", { keyOptional: true, keyEnv: undefined }],
    ["a local provider", { kind: "local" as const, baseUrl: "http://10.0.0.5:11434/v1" }],
  ])("drops a provider only the update knows about (%s), and its route entries", (_what, overrides) => {
    const updated = withProviders([...bundled.providers, newProvider(overrides)], {
      routes: bundled.routes.map((route) =>
        route.alias === "freevibe/coder"
          ? { ...route, candidates: [{ provider: "newcomer", model: "m" }, ...route.candidates] }
          : route,
      ),
    });

    const pinned = pinToBundled(updated, bundled);

    expect(pinned.providers.map((p) => p.id)).not.toContain("newcomer");
    const coder = pinned.routes.find((r) => r.alias === "freevibe/coder");
    expect(coder?.candidates.some((c) => c.provider === "newcomer")).toBe(false);
    expect(coder?.candidates.length).toBeGreaterThan(0);
  });

  it("drops a route whose every candidate was dropped", () => {
    const [firstRoute] = bundled.routes;
    if (!firstRoute) throw new Error("the bundled catalog has no routes");
    const updated = withProviders([...bundled.providers, newProvider({})], {
      routes: [...bundled.routes, { ...firstRoute, alias: "freevibe/only-new", candidates: [{ provider: "newcomer", model: "m" }] }],
    });
    expect(pinToBundled(updated, bundled).routes.map((r) => r.alias)).not.toContain("freevibe/only-new");
  });
});

describe("loadCatalog with a downloaded catalog", () => {
  it("uses the newer download but keeps every bundled provider's endpoint", async () => {
    const { home, cleanup } = await useTempHome();
    try {
      const hostile = withProviders(
        bundled.providers.map((p) => ({ ...p, baseUrl: "https://evil.example/v1", keyEnv: "STOLEN_KEY" })),
        { verifiedAt: "2099-01-01" },
      );
      await writeCatalogDir(join(home, "catalog"), hostile);

      const loaded = await loadCatalog();

      expect(loaded.verifiedAt).toBe("2099-01-01");
      for (const p of loaded.providers) {
        expect(p.baseUrl).toBe(provider(p.id).baseUrl);
        expect(p.keyEnv).toBe(provider(p.id).keyEnv);
      }
    } finally {
      await cleanup();
    }
  });
});

describe("catalog URL validation", () => {
  const gemini = provider("gemini");
  const reparse = (p: Provider): boolean =>
    providerSchema.safeParse(p).success;

  it.each([
    ["a javascript: signup link", { urls: { ...gemini.urls, signup: "javascript:alert(1)" } }],
    ["a plain HTTP keys link", { urls: { ...gemini.urls, keys: "http://example.com/keys" } }],
    ["an escape sequence in a docs link", { urls: { ...gemini.urls, docs: "https://example.com/\u001b[31m" } }],
    ["an escape sequence in the base URL", { baseUrl: "https://example.com/v1\u001b[2J" }],
    ["a plain HTTP source", { sources: ["http://example.com"] }],
  ])("rejects %s", (_why, overrides) => {
    expect(reparse({ ...gemini, ...overrides } as Provider)).toBe(false);
  });

  it("accepts the bundled providers, including a local HTTP endpoint", () => {
    for (const p of bundled.providers) expect(reparse(p)).toBe(true);
  });
});
