/**
 * Inline risky lines for flagged entries (spec §15.9.2 "Inline risky lines", S18). They are untrusted
 * model output shown inline, so they are few and short; the most dangerous lines come first
 * (install-time scripts, env-like ignore lines) and a cut is marked, so the cue can't be pushed out of
 * view by harmless lines ahead of it. Pure.
 */
import { parse as parseYaml } from "yaml";
import { YAML_AS_TOOLS } from "./yaml-as-tools.js";
import type { FlagReason } from "../types.js";
import { HOOK_CONFIG_KEYS, INSTALL_SCRIPTS as INSTALL_SCRIPT_NAMES, objectAt, parseObject, type JsonObject } from "./flags-hooks.js";
import { sniffGitConfig } from "./flags-sniff.js";

export const MAX_RISKY_LINES = 20;
export const MAX_RISKY_LINE_LENGTH = 200;

const INSTALL_SCRIPTS: ReadonlySet<string> = new Set(INSTALL_SCRIPT_NAMES);
/** Run-time keys, then the hook-manager keys the hook table reads (top-level part of `config.ghooks` is `config`; `pnpm.*` has its own lines). */
const PACKAGE_RISKY_KEYS = [...new Set(["bin", "main", "packageManager", "workspaces", "overrides", "resolutions", ...HOOK_CONFIG_KEYS.filter((key) => !key.startsWith("pnpm.")).map((key) => key.split(".")[0] ?? key)])];
const DEPENDENCY_MAPS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/**
 * Dependency specs that don't come from the registry by version: §15.9.2's `git:`, `file:`, `link:`,
 * `npm:` aliases and URLs, plus (over-blocking) `ssh:`, `git@`, `exec:` (runs a script in yarn),
 * relative, home and absolute paths, and GitHub shorthand (`user/repo#ref`).
 */
const RISKY_SPEC = /^(git\+|git:|git@|ssh:|github:|gitlab:|bitbucket:|gist:|file:|link:|npm:|https?:|portal:|patch:|exec:|\.{0,2}\/|~\/|[A-Za-z]:[\\/])|^[\w.-]+\/[\w.-]+(#.*)?$/i;
const LOCKFILE_RISKY = /resolved|resolution|tarball|source\s*=|:\/\/|git\+/i;
const EDITOR_RISKY = /runon|command|program/i;
const GIT_ATTRIBUTE_RISKY = /filter|diff|merge|url|update/i;
const PRISMA_PROVIDER = /^\s*provider\s*=/;
/** Ignore lines that most likely hide a secret: shown first. */
const SECRET_LIKE = /env|secret|key|token|cred|passw|\.pem|\.p12|id_rsa|ssh|aws/i;

const utf8 = new TextDecoder("utf-8");
export const textOf = (content: Uint8Array | undefined): string => (content === undefined ? "" : utf8.decode(content));
const linesOf = (text: string): string[] => text.split(/\r?\n/).filter((line) => line.trim() !== "");

function addedLines(base: string, copy: string): string[] {
  const before = new Set(linesOf(base));
  return linesOf(copy).filter((line) => !before.has(line));
}

const removedLines = (base: string, copy: string): string[] => addedLines(copy, base);

/** Stable: the lines that match come first, in their own order. */
const matchingFirst = (lines: readonly string[], first: (line: string) => boolean): string[] => [
  ...lines.filter(first),
  ...lines.filter((line) => !first(line)),
];

function keyLine(label: string, before: unknown, after: unknown): string[] {
  const was = JSON.stringify(before);
  const now = JSON.stringify(after);
  if (was === now) return [];
  return now === undefined ? [`- "${label}": ${was}`] : [`+ "${label}": ${now}`];
}

function nestedKeyLines(base: JsonObject, copy: JsonObject, key: string, label: (sub: string) => string, only: (sub: string) => boolean): string[] {
  const before = objectAt(base[key]);
  const after = objectAt(copy[key]);
  const keys = [...new Set([...Object.keys(after), ...Object.keys(before)])].filter(only);
  return keys.flatMap((sub) => keyLine(label(sub), before[sub], after[sub]));
}

/** pnpm's other manifests (package.yaml / .yml / .json5) as JSON text: YAML reads both (flow style is JSON5's object syntax). */
function otherManifestJson(text: string): string | undefined {
  try {
    const parsed: unknown = parseYaml(text, YAML_AS_TOOLS);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? JSON.stringify(parsed) : undefined;
  } catch {
    return undefined;
  }
}

const OTHER_MANIFESTS: ReadonlySet<string> = new Set(["package.yaml", "package.yml", "package.json5"]);

/** package.json / composer.json (and pnpm's other formats): install-time scripts first, then run-time keys, other scripts, pnpm settings, risky specs. */
function manifestRiskyLines(baseText: string, copyText: string, other = false): string[] {
  const copy = parseObject(other ? otherManifestJson(copyText) : copyText);
  if (copy === undefined) return addedLines(baseText, copyText);
  const base = parseObject(other ? otherManifestJson(baseText) : baseText) ?? {};
  const installScripts = nestedKeyLines(base, copy, "scripts", (sub) => sub, (sub) => INSTALL_SCRIPTS.has(sub));
  const topLevel = PACKAGE_RISKY_KEYS.flatMap((key) => keyLine(key, base[key], copy[key]));
  const otherScripts = nestedKeyLines(base, copy, "scripts", (sub) => sub, (sub) => !INSTALL_SCRIPTS.has(sub));
  const pnpm = nestedKeyLines(base, copy, "pnpm", (sub) => `pnpm.${sub}`, () => true);
  const specs = DEPENDENCY_MAPS.flatMap((map) => {
    const before = objectAt(base[map]);
    return Object.entries(objectAt(copy[map])).flatMap(([name, spec]) =>
      typeof spec === "string" && RISKY_SPEC.test(spec) && before[name] !== spec ? [`+ "${map}.${name}": ${JSON.stringify(spec)}`] : [],
    );
  });
  return [...installScripts, ...topLevel, ...otherScripts, ...pnpm, ...specs];
}

/** Removed lines, and added negations (`!.env`), which un-ignore just as well; secret-like ones first. */
function ignoreFileLines(base: string, copy: string): string[] {
  const removed = removedLines(base, copy).map((line) => `- ${line}`);
  const negations = addedLines(base, copy).filter((line) => line.trimStart().startsWith("!")).map((line) => `+ ${line}`);
  return matchingFirst([...removed, ...negations], (line) => SECRET_LIKE.test(line));
}

export interface RiskInput {
  /** The canonical path. */
  readonly key: string;
  readonly base: string;
  readonly copy: string;
  /** The hook lines that name this path (flags-hooks.ts hookLinesFor). */
  readonly hookLines: readonly string[];
  /** The hook folders this path lies below (flags-hooks.ts hookFolderLines). */
  readonly hookFolderLines?: readonly string[];
}

export function riskyLinesFor(flag: FlagReason, input: RiskInput): readonly string[] {
  const { base, copy, key } = input;
  const baseName = key.split("/").pop() ?? "";
  switch (flag) {
    case "package-manifest":
      if (OTHER_MANIFESTS.has(baseName)) return manifestRiskyLines(base, copy, true);
      return baseName === "package.json" || baseName === "composer.json" ? manifestRiskyLines(base, copy) : [];
    case "lockfile":
      return addedLines(base, copy).filter((line) => LOCKFILE_RISKY.test(line));
    case "editor-autorun":
      return addedLines(base, copy).filter((line) => EDITOR_RISKY.test(line));
    case "git-adjacent":
      return [...sniffGitConfig(copy).lines, ...addedLines(base, copy).filter((line) => baseName.startsWith(".git") && GIT_ATTRIBUTE_RISKY.test(line))];
    case "ignore-file":
      return ignoreFileLines(base, copy);
    case "called-by-hook":
      return [...input.hookLines, ...(input.hookFolderLines ?? [])];
    case "tool-config":
      return key.endsWith(".prisma") ? addedLines(base, copy).filter((line) => PRISMA_PROVIDER.test(line)) : [];
    default:
      return [];
  }
}

/** At most MAX_RISKY_LINES lines, each at most MAX_RISKY_LINE_LENGTH; a cut ends with `… +N`. */
export function capLines(lines: readonly string[]): readonly string[] {
  const unique = [...new Set(lines)];
  const kept = unique.length > MAX_RISKY_LINES ? [...unique.slice(0, MAX_RISKY_LINES - 1), `… +${unique.length - (MAX_RISKY_LINES - 1)}`] : unique;
  return kept.map((line) => (line.length > MAX_RISKY_LINE_LENGTH ? `${line.substring(0, MAX_RISKY_LINE_LENGTH - 1)}…` : line));
}
