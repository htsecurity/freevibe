/**
 * A tool another command runs by name (review 2026-12-07 M2, L2): `python -m pylint …`, `npx tsup …`,
 * `pnpm vitest …` (pnpm, yarn and bun run a dependency's bin by its name).
 * Its own arguments are read for code like the tool run directly (code-args.ts), so `python3 -m mypy
 * --python-executable ./x` or `npx tsup --onSuccess ./x` is hidden like `mypy …` and `tsup …`.
 */
import type { InterpreterFamily } from "./interpreters.js";

export interface InnerTool {
  readonly name: string;
  readonly args: readonly string[];
}

const isFlag = (word: string): boolean => word.startsWith("-");

/** The package's bin, without a version (`vitest@3` → vitest, `@scope/x@1` → @scope/x). */
const withoutVersion = (word: string): string => {
  const at = word.indexOf("@", 1);
  return at > 0 ? word.slice(0, at) : word;
};

/** Bins whose package has another name (`tsc` comes from `typescript`); any other bin is its package's name. */
const BIN_PACKAGE: ReadonlyMap<string, string> = new Map([
  ["tsc", "typescript"], ["tsserver", "typescript"], ["biome", "@biomejs/biome"], ["swc", "@swc/cli"], ["babel", "@babel/cli"],
  ["playwright", "@playwright/test"], ["webpack", "webpack-cli"],
]);

/** Whether `bin` is the bin of one of the project's dependencies. */
export function isProjectBin(bin: string, packages: ReadonlySet<string>): boolean {
  const owner = BIN_PACKAGE.get(bin);
  return packages.has(bin) || (owner !== undefined && packages.has(owner));
}

const PM_BINS = new Set(["pnpm", "yarn", "bun"]);
const PM_EXEC = new Set(["exec", "dlx", "x"]);

/** The tool `name args` runs by name, or undefined. */
export function innerTool(name: string, family: InterpreterFamily | undefined, args: readonly string[]): InnerTool | undefined {
  if (family === "python") {
    const module = args.indexOf("-m");
    const inner = module < 0 ? undefined : args[module + 1];
    return inner === undefined ? undefined : { name: inner.toLowerCase(), args: args.slice(module + 2) };
  }
  if (PM_BINS.has(name)) {
    const at = args.findIndex((arg) => !isFlag(arg));
    const execAt = PM_EXEC.has(args[at] ?? "") ? at + 1 : at;
    const inner = at < 0 ? undefined : args[execAt];
    return inner === undefined ? undefined : { name: inner.toLowerCase(), args: args.slice(execAt + 1) };
  }
  if (name === "npx" || name === "bunx") {
    const at = args.findIndex((arg) => !isFlag(arg));
    const inner = at < 0 ? undefined : args[at];
    return inner === undefined ? undefined : { name: withoutVersion(inner).toLowerCase(), args: args.slice(at + 1) };
  }
  return undefined;
}
