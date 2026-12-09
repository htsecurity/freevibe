/**
 * The baseline ignore rules of the apply review (spec §15.9.2 `ignored`, FlagContext.isIgnored): every
 * `.gitignore` copy-in honoured (manifest.ignoreFiles), read from the private `base/` and checked against
 * the manifest's sha256 (the copy's own `.gitignore` is the AI's to change), composed per folder exactly
 * like copy-in: ancestors first, each file with what its own ancestor chain left of the wildcard budget,
 * and a file inside a folder its ancestors already ignore never read.
 *
 * The workspace is found from the copy's realpath: `<work root>/<id>/ws` or `<sandboxes>/<id>/parked/ws`.
 * A copy outside freevibe's storage has no baseline (`none`: ad-hoc copies and tests). A copy inside it
 * whose manifest is missing, foreign, for another project or tampered, or whose rules don't all apply, is
 * `untrusted`, and the review blocks every change. It never throws: the review's callers don't expect it to.
 */
import { realpath } from "node:fs/promises";
import path from "node:path";
import { projectRoot as nativeRealpath } from "../../fs/confine.js";
import { ignoreBudgetAfter, isIgnored, parseIgnore, type IgnoreMatcher } from "../../tools/ignore.js";
import { freevibePaths, freevibeWorkRoot } from "../../../lib/paths.js";
import { isWorkspaceId, workspacePaths, type WorkspacePaths } from "../workspace/layout.js";
import { readWorkspaceManifest, workspaceSha256 } from "../workspace/manifest.js";
import { safeReadFile } from "../workspace/safe-fs.js";

export type ReviewBaseline =
  | { readonly kind: "none" }
  | { readonly kind: "untrusted" }
  | { readonly kind: "rules"; readonly isIgnored: (relPath: string) => boolean };

const NONE: ReviewBaseline = { kind: "none" };
const UNTRUSTED: ReviewBaseline = { kind: "untrusted" };

interface IgnoreText {
  readonly rel: string;
  readonly text: string;
}

const realOrUndefined = (dir: string): Promise<string | undefined> => realpath(dir).catch(() => undefined);
const folderOf = (rel: string): string => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const depthOf = (folder: string): number => (folder === "" ? 0 : folder.split("/").length);
const within = (folder: string, rel: string): boolean => folder === "" || rel === folder || rel.startsWith(`${folder}/`);

/** The relative segments of `child` under `parent`, or undefined when it is not strictly inside. */
function segmentsUnder(parent: string | undefined, child: string): string[] | undefined {
  if (parent === undefined) return undefined;
  const rel = path.relative(parent, child);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep);
}

/** The sandbox this copy is (undefined outside freevibe's storage); throws for any other shape inside it. */
async function workspaceOfCopy(realCopy: string): Promise<WorkspacePaths | undefined> {
  const [work, sandboxes] = await Promise.all([realOrUndefined(freevibeWorkRoot()), realOrUndefined(freevibePaths().sandboxes)]);
  const active = segmentsUnder(work, realCopy);
  const parked = segmentsUnder(sandboxes, realCopy);
  if (active === undefined && parked === undefined) return undefined;
  const id = active !== undefined && active.length === 2 && active[1] === "ws" ? active[0]
    : parked !== undefined && parked.length === 3 && parked[1] === "parked" && parked[2] === "ws" ? parked[0] : undefined;
  if (id === undefined || !isWorkspaceId(id)) throw new Error("The copy is not a sandbox workspace.");
  const paths = workspacePaths(id);
  const known = await Promise.all([realOrUndefined(paths.workspace), realOrUndefined(paths.parkedWorkspace)]);
  if (!known.includes(realCopy)) throw new Error("The copy is not a sandbox workspace.");
  return paths;
}

/** Composes the rules like copy-in; throws when one can't be applied in full (copy-in refused those). */
function composeIgnore(files: readonly IgnoreText[]): (relPath: string) => boolean {
  const sorted = [...files].sort((a, b) => depthOf(folderOf(a.rel)) - depthOf(folderOf(b.rel)) || (a.rel < b.rel ? -1 : 1));
  const matchers = sorted.reduce<readonly IgnoreMatcher[]>((all, file) => {
    const folder = folderOf(file.rel);
    const chain = all.filter((matcher) => within(matcher.base, folder));
    if (folder !== "" && isIgnored(chain, folder, true)) return all; // git never reads it
    // A leading BOM is skipped as git does; copy-in kept it in the rule, which only matched less.
    const parsed = parseIgnore(file.text.replace(/^\uFEFF/u, ""), folder, ignoreBudgetAfter(chain));
    if (parsed.skipped > 0) throw new Error("Baseline ignore rules could not all be applied.");
    return [...all, parsed];
  }, []);
  return (rel) => isIgnored(matchers, rel, false);
}

async function baselineRules(realRoot: string, paths: WorkspacePaths): Promise<(relPath: string) => boolean> {
  const manifest = await readWorkspaceManifest(paths);
  if (manifest.projectRoot !== await nativeRealpath(realRoot)) throw new Error("The copy belongs to another project.");
  const entries = new Map(manifest.entries.map((entry) => [entry.path, entry] as const));
  const files = await Promise.all(manifest.ignoreFiles.map(async (rel): Promise<IgnoreText> => {
    const entry = entries.get(rel);
    if (entry === undefined) throw new Error("The copy's manifest is inconsistent.");
    const bytes = await safeReadFile(paths.base, rel, { quiescent: () => true, maxBytes: entry.size });
    if (workspaceSha256(bytes) !== entry.sha256) throw new Error("The reference copy doesn't match its manifest.");
    return { rel, text: bytes.toString("utf8") };
  }));
  return composeIgnore(files);
}

/** The copy's baseline ignore rules (module comment); never throws. */
export async function reviewBaseline(realRoot: string, realCopy: string): Promise<ReviewBaseline> {
  try {
    const paths = await workspaceOfCopy(realCopy);
    if (paths === undefined) return NONE;
    return { kind: "rules", isIgnored: await baselineRules(realRoot, paths) };
  } catch {
    return UNTRUSTED;
  }
}
