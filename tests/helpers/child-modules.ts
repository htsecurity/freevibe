/**
 * Real src modules for a plain `node` child process (cross-process lock tests). Transpiles the entry
 * files and every relative module they import, keeping the src layout under `outDir`, and points bare
 * `zod` imports at the repo's copy. No TS loader is needed, so it works on every Node the repo supports.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const REPO = resolve(import.meta.dirname, "..", "..");
const RELATIVE_IMPORT = /(from\s+|import\s*\(\s*|import\s+)"(\.{1,2}\/[^"]+)\.js"/g;

/** Transpiles `entries` (repo-relative .ts paths) and their relative imports; returns the file URL of each entry's output. */
export async function transpileForChild(outDir: string, entries: readonly string[]): Promise<readonly string[]> {
  const zodUrl = pathToFileURL(createRequire(join(REPO, "package.json")).resolve("zod")).href;
  const done = new Set<string>();
  const queue = entries.map((entry) => resolve(REPO, entry));
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (done.has(file)) continue;
    done.add(file);
    const source = await readFile(file, "utf8");
    const output = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText.replaceAll('from "zod"', `from ${JSON.stringify(zodUrl)}`);
    // Type-only imports are gone from the output, so only modules the child really loads are followed.
    for (const match of output.matchAll(RELATIVE_IMPORT)) queue.push(resolve(dirname(file), `${match[2]}.ts`));
    const target = join(outDir, relative(REPO, file)).replace(/\.ts$/, ".js");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, output);
  }
  return entries.map((entry) => pathToFileURL(join(outDir, entry).replace(/\.ts$/, ".js")).href);
}
