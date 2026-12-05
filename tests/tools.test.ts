import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import type { Tool } from "../src/catalog/schema.js";
import { byokHint, cardPhoneLabel, configurableToolIds, groupItems, ideExtensionIds, isToolGroup, TOOL_GROUPS } from "../src/commands/tools.js";
import { richCatalog } from "./helpers/catalog-files.js";

const catalog = richCatalog();

describe("tools catalog groups", () => {
  it("knows every category", () => {
    expect(TOOL_GROUPS).toEqual(["apis", "agents", "ides", "extensions", "builders", "local", "hosting", "models"]);
    expect(isToolGroup("agents")).toBe(true);
    expect(isToolGroup("nope")).toBe(false);
  });

  it("maps categories to catalog items", () => {
    expect(groupItems(catalog, "apis").map((item) => item.name)[0]).toBe("ALPHA");
    expect(groupItems(catalog, "apis")).toHaveLength(catalog.providers.length);
    expect(groupItems(catalog, "agents").map((item) => item.name)).toEqual(["OPENCODE", "AIDER"]);
    expect(groupItems(catalog, "ides").map((item) => item.name)).toEqual(["VSCODIUM"]);
    expect(groupItems(catalog, "extensions")).toEqual([]);
    expect(groupItems(catalog, "local").map((item) => item.name)).toEqual(["OLLAMA"]);
    expect(groupItems(catalog, "hosting").map((item) => item.name)).toEqual(["Pages"]);
    expect(groupItems(catalog, "models").map((item) => item.name)).toEqual(["Small Coder 3B", "Mid Coder 14B", "Big Coder 32B"]);
  });
});

describe("card/phone column", () => {
  it("shows yes, unknown (with ?) and no", () => {
    expect(cardPhoneLabel("no", "no")).toBe("no");
    expect(cardPhoneLabel("yes", "no")).toBe("card");
    expect(cardPhoneLabel("yes", "unknown")).toBe("card, phone?");
  });
});

const real = await loadCatalogFrom(bundledCatalogDir());

describe("BYOK configure hint", () => {
  const inCategory = (category: string): Tool[] => real.tools.filter((tool) => tool.category === category);

  it("suggests freevibe configure only for tools that have a configure target", () => {
    expect(configurableToolIds(inCategory("ide"))).toEqual(["vscode-copilot", "zed"]);
    // The `kilo` row is the Kilo Code extension; `freevibe configure kilo` sets up the Kilo CLI instead.
    expect(configurableToolIds(inCategory("extension"))).toEqual(["cline", "continue"]);
    expect(ideExtensionIds(inCategory("extension"))).toEqual(["kilo"]);
    for (const id of ["trae", "qoder", "theia", "visual-studio", "jetbrains-ai", "llama-vscode", "dyad", "bolt-diy"]) {
      expect(configurableToolIds(real.tools)).not.toContain(id);
    }
    expect(configurableToolIds(inCategory("app-builder"))).toEqual([]);
    expect(configurableToolIds(inCategory("local-runtime"))).toEqual([]);
  });

  it("skips tools without BYOK and targets that only explain why they are unsupported", () => {
    const base = inCategory("ide")[0];
    if (!base) throw new Error("no ide in the catalog");
    expect(configurableToolIds([{ ...base, id: "cursor", byok: true, configurator: "cursor" }])).toEqual([]);
    expect(configurableToolIds([{ ...base, id: "zed", byok: false, configurator: "zed" }])).toEqual([]);
  });
});

describe("BYOK hint text", () => {
  const hint = (category: Tool["category"], tools: readonly Tool[] = real.tools): string => byokHint({ tools }, category) ?? "";
  const base = real.tools.find((tool) => tool.category === "agent-cli");
  if (!base) throw new Error("no agent in the catalog");

  it("lists the configure ids, ending with a period, when every BYOK tool has a target", () => {
    const tools = [{ ...base, id: "opencode", byok: true, configurator: "opencode" }, { ...base, id: "pi", byok: true, configurator: "pi" }];
    expect(hint("agent-cli", tools)).toBe("BYOK ✓: it accepts your own endpoint, so freevibe can power it. Ready-made setup: freevibe configure <tool> (opencode, pi).");
  });

  it("adds configure env for the rest when only some have a target", () => {
    expect(hint("ide")).toBe("BYOK ✓: it accepts your own endpoint, so freevibe can power it. Ready-made setup: freevibe configure <tool> (vscode-copilot, zed); for the rest: freevibe configure env.");
  });

  it("points only to configure env when none has a target", () => {
    expect(hint("app-builder")).toBe("BYOK ✓: it accepts your own endpoint, so freevibe can power it. Get the URL and key with: freevibe configure env");
  });

  it("sends the Kilo Code extension to freevibe ide, not to the Kilo CLI setup", () => {
    const text = hint("extension");
    expect(text).toContain("freevibe configure <tool> (cline, continue)");
    expect(text).toContain("Kilo Code: freevibe ide --extension kilo");
    expect(text).not.toContain("(kilo,");
  });

  it("shows nothing for categories without BYOK tools", () => {
    expect(byokHint({ tools: [{ ...base, byok: false }] }, "agent-cli")).toBeUndefined();
  });
});
