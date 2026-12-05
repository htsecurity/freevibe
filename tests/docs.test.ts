import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bundledCatalogDir, loadCatalogFrom } from "../src/catalog/load.js";
import { cell, generateDocs, renderCatalogDoc } from "../src/docs/generate.js";

const root = join(import.meta.dirname, "..");
const catalog = await loadCatalogFrom(bundledCatalogDir());

describe("generated catalog docs", () => {
  it("are up to date with catalog/*.json (run `pnpm run docs` if this fails)", async () => {
    for (const doc of generateDocs(catalog)) {
      const committed = await readFile(join(root, doc.path), "utf8");
      expect(committed, doc.path).toBe(doc.content);
    }
  });

  it("list every gateway provider and alias in both languages", () => {
    for (const lang of ["en", "es"] as const) {
      const doc = renderCatalogDoc(catalog, lang);
      for (const provider of catalog.providers) expect(doc).toContain(`\`${provider.id}\``);
      for (const route of catalog.routes) expect(doc).toContain(`\`${route.alias}\``);
    }
  });

  it("name `pnpm run docs`: a bare `pnpm docs` runs npm's docs command instead of the script", async () => {
    for (const doc of generateDocs(catalog)) expect(doc.content).toContain("`pnpm run docs`");
    for (const file of ["RUN.md", "CONTRIBUTING.md", "scripts/gen-docs.mjs", "src/docs/generate.ts"]) {
      expect(await readFile(join(root, file), "utf8"), file).not.toMatch(/pnpm docs(?!`: pnpm passes)/);
    }
  });

  it("keeps table cells on one line with pipes escaped", () => {
    expect(cell("a | b\nc")).toBe("a \\| b c");
  });
});
