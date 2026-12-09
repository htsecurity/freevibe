/**
 * Ancestor workspace roots (S9 sec round 4, R1-06): npm and yarn walk up from the project to the nearest
 * `package.json` whose `workspaces` reach it, and pnpm to a `pnpm-workspace.yaml`; an install run inside
 * the project then runs that root's install scripts. Every folder above the root is looked at (over-match:
 * not only the nearest). A root whose `workspaces` or `packages` reach the project gives its
 * `package.json` to the hook table, labelled from the project (`../package.json`), so its commands are
 * read from its own folder. Unreadable (fail closed): a manifest or workspace file that exists but can't be
 * read or parsed, or whose patterns have a shape npm or pnpm don't read; and every workspace root the
 * project belongs to, since what an install there runs is not modelled in full (the sibling workspaces'
 * install scripts, the root's `.npmrc` and `.pnpmfile.cjs`): its manifest is still read for the lines.
 */
import { lstat } from "node:fs/promises";
import path from "node:path";
import { foldName } from "../../fs/deny.js";
import type { HookFile } from "./flags-hooks.js";
import { parseObject } from "./flags-hooks.js";
import { readRealText } from "./review-git.js";
import { manifestWorkspaces, patternReaches, patternSegments, pnpmWorkspaces } from "./review-unentered.js";

export interface AncestorManifests {
  readonly manifests: readonly HookFile[];
  readonly unreadable: readonly string[];
}

const ABSENT = new Set(["ENOENT", "ENOTDIR"]);
const codeOf = (error: unknown): string => (error instanceof Error && "code" in error ? String(error.code) : "");

/** The text of `folder/name`; null when absent, undefined when it exists but can't be read. */
async function textAt(folder: string, name: string): Promise<string | null | undefined> {
  try {
    await lstat(path.join(folder, name));
  } catch (error: unknown) {
    return ABSENT.has(codeOf(error)) ? null : undefined;
  }
  return readRealText(folder, name);
}

/** Whether any pattern reaches the project's folder (folded segments below the ancestor). */
const reaches = (patterns: readonly string[], project: readonly string[]): boolean =>
  patterns.some((pattern) => {
    const segments = patternSegments(pattern);
    return segments !== undefined && patternReaches(segments, project);
  });

interface Look {
  readonly member: boolean;
  readonly unreadable: readonly string[];
}

async function lookAt(folder: string, project: readonly string[], label: (name: string) => string, manifest: string | null | undefined): Promise<Look> {
  const unreadable: string[] = [];
  let member = false;
  if (manifest === undefined) unreadable.push(label("package.json"));
  else if (manifest !== null) {
    const patterns = parseObject(manifest) === undefined ? undefined : manifestWorkspaces(manifest);
    if (patterns === undefined) unreadable.push(label("package.json"));
    else member ||= reaches(patterns, project);
  }
  const pnpm = await textAt(folder, "pnpm-workspace.yaml");
  if (pnpm === undefined) unreadable.push(label("pnpm-workspace.yaml"));
  else if (pnpm !== null) {
    const patterns = pnpmWorkspaces(pnpm);
    if (patterns === undefined) unreadable.push(label("pnpm-workspace.yaml"));
    else member ||= reaches(patterns, project);
  }
  return { member, unreadable };
}

/** The ancestor workspace roots of `realRoot` (module comment). */
export async function ancestorManifests(realRoot: string): Promise<AncestorManifests> {
  const manifests: HookFile[] = [];
  const unreadable: string[] = [];
  for (let folder = path.dirname(realRoot); ; folder = path.dirname(folder)) {
    const project = path.relative(folder, realRoot).split(path.sep).map(foldName);
    const label = (name: string): string => path.relative(realRoot, path.join(folder, name)).split(path.sep).join("/");
    const manifest = await textAt(folder, "package.json");
    const look = await lookAt(folder, project, label, manifest);
    unreadable.push(...look.unreadable);
    if (look.member) unreadable.push(label(typeof manifest === "string" ? "package.json" : "pnpm-workspace.yaml"));
    if (look.member && typeof manifest === "string") manifests.push({ path: label("package.json"), text: manifest });
    if (path.dirname(folder) === folder) return { manifests, unreadable };
  }
}
