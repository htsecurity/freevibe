/**
 * `called-by-hook` (spec §15.9.2, S18): the paths the real project runs on its own at install or
 * commit time. Over-matches on purpose (A13.12 Risk 16): every non-option argument after an
 * interpreter counts, interpreters match by basename, `npm|pnpm|yarn|bun [run] <name>` follows to
 * `scripts[name]` (a few hops, cycles end), workspace packages' install scripts count from their own
 * folder, and every line of a hook file or hook config file is read as a command. Pure.
 */
import path from "node:path";
import { z } from "zod";
import { canonicalKey } from "../canonical.js";

export interface HookFile {
  /** Relative POSIX path, e.g. `.husky/pre-commit` or `prisma/schema.prisma`. */
  readonly path: string;
  readonly text: string;
}

/** The real project's files the tables read (through the hardened read, by the caller). */
export interface RealProjectFiles {
  /** The root `package.json`. */
  readonly packageJson: string | null;
  /**
   * Every other real `package.json` below the root (workspace packages, `packages/*`, `apps/*`…):
   * npm, pnpm and yarn run their install scripts too, from the package's own folder.
   */
  readonly workspaceManifests: readonly HookFile[];
  /**
   * Every real `.husky/*` file, `prisma/schema.prisma`, and the hook config files: `.lintstagedrc*`,
   * `lint-staged.config.*`, `.simple-git-hooks.*`, `simple-git-hooks.*`, `.pre-commit-config.yaml`,
   * `lefthook.yml` / `.yaml` and `.lefthook.yml`. Each line is read as a command.
   */
  readonly hookFiles: readonly HookFile[];
}

const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "prepare", "preprepare", "postprepare", "prepublish", "dependencies"];
const HOOK_CONFIG_KEYS = ["husky", "simple-git-hooks", "pre-commit", "lint-staged"];
/** Matched on the basename, without `.exe`: `/bin/bash`, `python3.12` and `node.exe` count. */
const INTERPRETER = /^(node|nodejs|sh|bash|zsh|dash|ksh|fish|tsx|ts-node|bun|deno|ruby|perl|php|python[0-9.]*)$/;
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun"]);
/** How many `npm run` hops are followed from a hook. */
const MAX_SCRIPT_HOPS = 4;
const COMMAND_SEPARATORS = /[;&|()\n`]+/;
const TOKEN_QUOTES = /^["'`,[\]{}]+|["'`,[\]{}]+$/g;

const jsonObject = z.record(z.string(), z.unknown());
export type JsonObject = z.infer<typeof jsonObject>;

export function parseObject(text: string | null | undefined): JsonObject | undefined {
  if (text === null || text === undefined) return undefined;
  try {
    const parsed = jsonObject.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const objectAt = (value: unknown): JsonObject => {
  const parsed = jsonObject.safeParse(value);
  return parsed.success ? parsed.data : {};
};

function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  return value !== null && typeof value === "object" ? Object.values(objectAt(value)).flatMap(stringsIn) : [];
}

const programName = (token: string): string => (token.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.exe$/, "");

/** The words of each simple command: split on `;`, `&`, `|`, `(`, `)`, newlines and backticks, then spaces. */
function commandWords(command: string): string[][] {
  return command.split(COMMAND_SEPARATORS).map((part) =>
    part
      .split(/\s+/)
      .map((token) => token.replace(TOKEN_QUOTES, ""))
      .filter((token) => token !== ""),
  );
}

/** Paths a command runs: every non-option word after an interpreter, and any `./` path. Not resolved. */
function namedPaths(command: string): string[] {
  const found: string[] = [];
  for (const words of commandWords(command)) {
    let afterInterpreter = false;
    for (const word of words) {
      if (word.startsWith("./") || (afterInterpreter && !word.startsWith("-"))) found.push(word);
      if (INTERPRETER.test(programName(word))) afterInterpreter = true;
    }
  }
  return found;
}

/**
 * Script names a command runs through a package manager: any later word that names a script, with
 * the `pre<name>` and `post<name>` scripts npm runs around it.
 */
function namedScripts(command: string, scripts: JsonObject): string[] {
  return commandWords(command).flatMap((words) => {
    const at = words.findIndex((word) => PACKAGE_MANAGERS.has(programName(word)));
    const named = at < 0 ? [] : words.slice(at + 1);
    return named.flatMap((word) => [`pre${word}`, word, `post${word}`]).filter((name) => typeof scripts[name] === "string");
  });
}

interface HookCommand {
  readonly source: string;
  readonly command: string;
  /** The folder the command runs in, relative to the root ("" is the root). */
  readonly folder: string;
}

/** The hook commands, plus every script they reach through `npm run` and friends. */
function followScripts(start: readonly HookCommand[], scripts: JsonObject): HookCommand[] {
  const all = [...start];
  let frontier = start;
  const seen = new Set<string>();
  for (let hop = 0; hop < MAX_SCRIPT_HOPS && frontier.length > 0; hop += 1) {
    frontier = frontier.flatMap((hook) =>
      namedScripts(hook.command, scripts)
        .filter((name) => !seen.has(`${hook.folder}\0${name}`))
        .map((name) => {
          seen.add(`${hook.folder}\0${name}`);
          return { source: `${hook.source} → ${name}`, command: String(scripts[name]), folder: hook.folder };
        }),
    );
    all.push(...frontier);
  }
  return all;
}

function manifestCommands(text: string | null, folder: string): HookCommand[] {
  const manifest = parseObject(text) ?? {};
  const scripts = objectAt(manifest["scripts"]);
  const fromScripts = INSTALL_SCRIPTS.flatMap((name) => stringsIn(scripts[name]).map((command) => ({ source: name, command, folder })));
  const fromConfigs = HOOK_CONFIG_KEYS.flatMap((key) => stringsIn(manifest[key]).map((command) => ({ source: key, command, folder })));
  return followScripts([...fromScripts, ...fromConfigs], scripts);
}

function hookCommands(files: RealProjectFiles): HookCommand[] {
  const rootScripts = objectAt(parseObject(files.packageJson)?.["scripts"]);
  const fromFiles = files.hookFiles.flatMap((file) =>
    file.text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((command) => ({ source: file.path, command, folder: "" })),
  );
  const workspaces = files.workspaceManifests.flatMap((manifest) => manifestCommands(manifest.text, path.posix.dirname(manifest.path)));
  return [...manifestCommands(files.packageJson, ""), ...followScripts(fromFiles, rootScripts), ...workspaces];
}

/** A named path inside the project, relative to the root; undefined when it leaves the project. */
function projectPath(folder: string, named: string): string | undefined {
  if (named.startsWith("/") || /^[A-Za-z]:/.test(named)) return undefined;
  const joined = path.posix.normalize(path.posix.join(folder === "." ? "" : folder, named));
  return joined.startsWith("../") || joined === ".." || joined === "." ? undefined : joined;
}

/** Canonical path → the hook lines that run it (`source: command`). */
export function hookIndex(files: RealProjectFiles, platform: NodeJS.Platform): ReadonlyMap<string, readonly string[]> {
  const index = new Map<string, string[]>();
  for (const hook of hookCommands(files)) {
    const targets = new Set(namedPaths(hook.command).flatMap((named) => projectPath(hook.folder, named) ?? []));
    for (const target of targets) {
      const key = canonicalKey(target, platform);
      index.set(key, [...(index.get(key) ?? []), `${hook.source}: ${hook.command}`]);
    }
  }
  return index;
}

export const hasStartScript = (packageJson: string | null): boolean => typeof objectAt(parseObject(packageJson)?.["scripts"])["start"] === "string";
