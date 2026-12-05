// Regenerates docs/catalog.md and docs/catalogo.md from catalog/*.json.
// Run with `pnpm run docs` (it builds first, because this imports the compiled generator).
// Not `pnpm docs`: pnpm passes `docs` through to npm, which opens the package homepage.
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundledCatalogDir, loadCatalogFrom } from "../dist/catalog/load.js";
import { generateDocs } from "../dist/docs/generate.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const catalog = await loadCatalogFrom(bundledCatalogDir());
for (const doc of generateDocs(catalog)) {
  await writeFile(join(root, doc.path), doc.content, "utf8");
  process.stdout.write(`wrote ${doc.path}\n`);
}
