import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Localized } from "../src/catalog/schema.js";
import { TARGETS, findTarget } from "../src/configure/registry.js";
import { UNSUPPORTED_TARGETS } from "../src/configure/targets/unsupported.js";

// The configure registry and the bundled catalog must name the same tools.
const catalog = await loadCatalogFrom(bundledCatalogDir());
const toolIds = new Set(catalog.tools.map((tool) => tool.id));

/** `freevibe configure <word>` subcommands that are not a tool. */
const CONFIGURE_SUBCOMMANDS: readonly string[] = ["env"];
const CONFIGURE_MENTION = /freevibe configure ([a-z0-9][a-z0-9-]*)/g;

function mentionedIds(text: string): string[] {
  return [...text.matchAll(CONFIGURE_MENTION)].map((match) => match[1] ?? "");
}

function catalogTexts(): { where: string; text: string }[] {
  const localized = (where: string, value: Localized | undefined): { where: string; text: string }[] =>
    value ? [{ where: `${where}.en`, text: value.en }, { where: `${where}.es`, text: value.es }] : [];
  return [
    ...catalog.tools.flatMap((tool) => [
      ...localized(`${tool.id}.free`, tool.free),
      ...localized(`${tool.id}.notes`, tool.notes),
      ...(tool.install ? [{ where: `${tool.id}.install`, text: tool.install }] : []),
    ]),
    ...catalog.services.flatMap((service) => [...localized(`${service.id}.free`, service.free), ...localized(`${service.id}.gotchas`, service.gotchas)]),
    ...catalog.localModels.flatMap((model) => localized(`${model.id}.bestFor`, model.bestFor)),
  ];
}

describe("configure targets and catalog ids", () => {
  it("every configure target, unsupported ones included, is a tool in catalog/tools.json", () => {
    const targetIds = new Set([...TARGETS, ...UNSUPPORTED_TARGETS].map((target) => target.id));
    const missing = [...targetIds].filter((id) => !toolIds.has(id));
    expect(missing).toEqual([]);
  });

  it("every catalog configurator is a target that can set the tool up", () => {
    const configurators = catalog.tools.flatMap((tool) => (tool.configurator ? [{ tool: tool.id, id: tool.configurator }] : []));
    expect(configurators.length).toBeGreaterThan(0);
    for (const { tool, id } of configurators) {
      const target = findTarget(id);
      expect(target, `${tool} → freevibe configure ${id}`).toBeDefined();
      expect(target?.mode, `${tool} → freevibe configure ${id}`).not.toBe("unsupported");
    }
  });

  it("every `freevibe configure X` in catalog text names a real target", () => {
    const texts = catalogTexts();
    const mentions = texts.flatMap(({ where, text }) => mentionedIds(text).map((id) => ({ where, id })));
    expect(mentions.length).toBeGreaterThan(0);
    const unknown = mentions.filter(({ id }) => !CONFIGURE_SUBCOMMANDS.includes(id) && findTarget(id) === undefined);
    expect(unknown).toEqual([]);
  });

  it("the mention scanner catches a made-up target", () => {
    expect(mentionedIds("run freevibe configure not-a-tool, then freevibe configure env")).toEqual(["not-a-tool", "env"]);
    expect(findTarget("not-a-tool")).toBeUndefined();
  });
});
