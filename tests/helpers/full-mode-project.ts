/**
 * A real project on disk for Full mode tests: the closed grammar (full-grammar.ts) checks operands
 * with realpath, and package.json scripts and Makefile targets must exist, so a fake root asks for
 * everything. Synchronous, so a test file can build it at load time for `it.each`.
 *
 * Layout: package.json (scripts test, lint, build, typecheck, test:unit, check, format; dev dependencies
 * vitest, typescript, eslint, prettier, tsup), Makefile (test, build), tsconfig.json, README.md, a.txt,
 * b.txt, data.txt, a.test.ts, src/a.ts, scripts/x.sh, scripts/build.js, tests/x.py, and a valid `.git`
 * folder (helpers/git-repository.ts: Full runs git unasked only in the project's own repository, recheck
 * C-R1-3 and polish 2026-12-07).
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeGitRepository } from "./git-repository.js";

export interface FullModeProject {
  /** realpath of the project folder. */
  readonly root: string;
  /** Package names from its package.json, as run-command.ts passes them to the classifier. */
  readonly packages: ReadonlySet<string>;
  cleanup(): void;
}

const PACKAGE_JSON = {
  name: "fixture",
  scripts: { test: "vitest run", lint: "eslint .", build: "tsc", typecheck: "tsc --noEmit", "test:unit": "vitest run unit", check: "tsc --noEmit", format: "prettier --write ." },
  devDependencies: { vitest: "*", typescript: "*", eslint: "*", prettier: "*", tsup: "*" },
};

const FILES: Readonly<Record<string, string>> = {
  "package.json": `${JSON.stringify(PACKAGE_JSON, null, 2)}\n`,
  Makefile: ".PHONY: test build\ntest:\n\t@echo test\nbuild:\n\t@echo build\n",
  "tsconfig.json": "{}\n",
  "README.md": "# fixture\n",
  "a.txt": "a\n",
  "b.txt": "b\n",
  "data.txt": "x\n",
  "a.test.ts": "export {};\n",
  "src/a.ts": "export const a = 1;\n",
  "scripts/x.sh": "echo x\n",
  "scripts/build.js": "console.log(1);\n",
  "tests/x.py": "print(1)\n",
};

export function createFullModeProject(): FullModeProject {
  // The native realpath, as projectRoot gives freevibe's root: on Windows the plain one keeps the 8.3
  // short name of the temp folder (RUNNER~1), which the classifier's realpath checks never match.
  const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "fv-full-")));
  for (const [relative, content] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  }
  writeGitRepository(root);
  return {
    root,
    packages: new Set(Object.keys(PACKAGE_JSON.devDependencies)),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}
