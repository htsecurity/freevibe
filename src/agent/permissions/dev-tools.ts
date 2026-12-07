/**
 * Compilers, linters, formatters, test runners and bundlers on Full mode's list (full-allowlist.ts).
 * They load configs, plugins and code, so no argument may point outside the project (`eslint -c
 * /tmp/x.js`, `vitest --root ../x`, `gcc -B/tmp`); a `data:` URL or a response file outside it is
 * code on the command line (code-args.ts).
 */

export const DEV_TOOLS: ReadonlySet<string> = new Set([
  "tsc", "eslint", "prettier", "biome", "vitest", "jest", "mocha", "ava", "stylelint", "oxlint", "tsup", "esbuild", "rollup",
  "webpack", "swc", "babel", "svelte-check", "vue-tsc", "knip", "mypy", "ruff", "black", "isort", "flake8", "pylint", "pyright",
  "pycodestyle", "pydocstyle", "bandit", "autopep8", "yapf", "pyflakes", "pytest", "coverage", "ninja", "gcc", "g++", "cc",
  "c++", "clang", "clang++", "javac", "java", "rustc", "rustfmt", "gofmt",
]);
