import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Localized } from "../src/catalog/schema.js";
import { recommendLocalModel } from "../src/providers/ollama.js";

// Content checks on the real bundled tools, services and local-models lists.
const catalog = await loadCatalogFrom(bundledCatalogDir());

const CONFIGURATOR_IDS: readonly string[] = [
  "opencode",
  "kilo",
  "copilot-cli",
  "pi",
  "qwen-code",
  "crush",
  "aider",
  "goose",
  "zed",
  "hermes",
  "continue",
  "mistral-vibe",
  "codex",
  "vscode-copilot",
  "cline",
];

const GIB = 1024 ** 3;
const MAX_TEXT_LENGTH = 280;

interface NamedTexts {
  name: string;
  texts: readonly Localized[];
}

const localizedItems: readonly NamedTexts[] = [
  ...catalog.tools.map((tool) => ({ name: tool.id, texts: [tool.free, tool.notes] })),
  ...catalog.services.map((service) => ({ name: service.id, texts: [service.free, service.gotchas] })),
  ...catalog.localModels.map((model) => ({ name: model.id, texts: [model.bestFor] })),
];

function duplicates(ids: readonly string[]): string[] {
  return ids.filter((id, index) => ids.indexOf(id) !== index);
}

describe("bundled catalog content", () => {
  it("is not empty", () => {
    expect(catalog.tools.length).toBeGreaterThan(0);
    expect(catalog.services.length).toBeGreaterThan(0);
    expect(catalog.localModels.length).toBeGreaterThan(0);
  });

  it("uses unique ids in every list", () => {
    expect(duplicates(catalog.tools.map((tool) => tool.id))).toEqual([]);
    expect(duplicates(catalog.services.map((service) => service.id))).toEqual([]);
    expect(duplicates(catalog.localModels.map((model) => model.id))).toEqual([]);
  });

  it("only offers configurators from the supported list, named after the tool", () => {
    const withConfigurator = catalog.tools.filter((tool) => tool.configurator !== undefined);
    for (const tool of withConfigurator) {
      expect(CONFIGURATOR_IDS).toContain(tool.configurator);
      expect(tool.configurator).toBe(tool.id);
    }
    expect(withConfigurator.map((tool) => tool.id).sort()).toEqual([...CONFIGURATOR_IDS].sort());
  });

  it("never offers a configurator for a tool that cannot use a custom endpoint", () => {
    const wrong = catalog.tools.filter((tool) => !tool.byok && tool.configurator !== undefined).map((tool) => tool.id);
    expect(wrong).toEqual([]);
  });

  it("only cites https sources and links", () => {
    const urls = [
      ...catalog.tools.flatMap((tool) => [tool.url, ...tool.sources]),
      ...catalog.services.flatMap((service) => [service.url, ...service.sources]),
      ...catalog.localModels.flatMap((model) => model.sources),
    ];
    expect(urls.filter((url) => !url.startsWith("https://"))).toEqual([]);
  });

  it("dates every tool and service", () => {
    for (const item of [...catalog.tools, ...catalog.services]) {
      expect(item.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("has no TODOs or empty translations", () => {
    for (const item of localizedItems) {
      for (const text of item.texts) {
        expect(text.en.trim(), item.name).not.toBe("");
        expect(text.es.trim(), item.name).not.toBe("");
        // Case-sensitive on purpose: Spanish "todos" is a normal word.
        expect(`${text.en} ${text.es}`, item.name).not.toMatch(/\b(TODO|FIXME|TBD)\b/);
      }
    }
  });

  it("translates every text into Spanish instead of copying the English", () => {
    for (const item of localizedItems) {
      for (const text of item.texts) expect(text.es, item.name).not.toBe(text.en);
    }
  });

  it("keeps every text short enough for a table cell", () => {
    const tooLong = localizedItems.flatMap((item) =>
      item.texts.flatMap((text) => (["en", "es"] as const).filter((lang) => text[lang].length > MAX_TEXT_LENGTH).map((lang) => `${item.name} (${lang})`)),
    );
    expect(tooLong).toEqual([]);
  });

  it("describes Codex as working through the gateway's Responses API and its own profile", () => {
    const notes = catalog.tools.find((tool) => tool.id === "codex")?.notes;
    expect(notes?.en).not.toMatch(/doesn't serve|yet/i);
    expect(notes?.es).not.toMatch(/aún no/i);
    for (const text of [notes?.en, notes?.es]) {
      expect(text).toContain("freevibe configure codex");
      expect(text).toContain("codex --profile freevibe");
    }
  });

  it("gives a cross-platform install command to tools that list Windows", () => {
    const crush = catalog.tools.find((tool) => tool.id === "crush");
    expect(crush?.platforms).toContain("windows");
    expect(crush?.install).toBe("npm install -g @charmland/crush");
  });

  it("keeps the ollama runtime entry that setup uses for its install hint", () => {
    const ollama = catalog.tools.find((tool) => tool.id === "ollama");
    expect(ollama?.category).toBe("local-runtime");
  });

  it("recommends a local model for 8, 16, 32 and 64 GB computers, bigger as memory grows", () => {
    const picks = [8, 16, 32, 64].map((gb) => recommendLocalModel(catalog.localModels, gb * GIB));
    for (const [index, pick] of picks.entries()) {
      expect(pick, `${[8, 16, 32, 64][index]} GB`).toBeDefined();
    }
    const sizes = picks.map((pick) => pick?.minMemoryGb ?? 0);
    expect(sizes).toEqual([8, 16, 32, 64]);
    expect(picks[2]?.id).toBe("qwen3.8:27b");
  });

  it("allows for the operating system reporting a little less than the nominal RAM", () => {
    const cases: readonly (readonly [number, string])[] = [
      [7.6, "ornith:9b"],
      [15.5, "qwen3.5:9b"],
      [31.2, "qwen3.8:27b"],
      [62.5, "qwen3-coder-next"],
    ];
    for (const [gib, expected] of cases) {
      expect(recommendLocalModel(catalog.localModels, gib * GIB)?.id, `${gib} GiB`).toBe(expected);
    }
  });

  it("recommends nothing below the smallest model's memory", () => {
    expect(recommendLocalModel(catalog.localModels, 4 * GIB)).toBeUndefined();
  });
});
