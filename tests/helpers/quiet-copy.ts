/**
 * Apply tests without a VM (S1 review R2-01): applySandboxWorkspace takes the copy with its quiescence hold
 * and the reviewed hashes. `quietCopy` is a hold over a plain folder (no VM can write it, so the work always
 * runs); `reviewedApply` reviews the copy first, as /sandbox aplicar does, and applies with those hashes.
 */
import { applySandboxWorkspace, diffSandboxWorkspace, type ApplyOptions, type ApplyResult, type QuietSandboxCopy } from "../../src/agent/sandbox/manager.js";

export function quietCopy(root: string): QuietSandboxCopy {
  return { root, whileQuiescent: async <T>(work: () => Promise<T>) => ({ ok: true, value: await work() }) as const };
}

/** The diff's sha256 per added or modified path: what the user reviewed. */
export async function reviewedHashes(projectRoot: string, copyRoot: string): Promise<ReadonlyMap<string, string>> {
  const diffs = await diffSandboxWorkspace(projectRoot, copyRoot);
  return new Map(diffs.flatMap((entry): [string, string][] => (entry.sha256 ? [[entry.path, entry.sha256]] : [])));
}

/** Applies `copyRoot` with the given hashes, or with the copy's own reviewed hashes when none are given. */
export async function reviewedApply(projectRoot: string, copyRoot: string, options: Partial<ApplyOptions> = {}): Promise<ApplyResult> {
  const expected = options.expected ?? await reviewedHashes(projectRoot, copyRoot);
  const result = await applySandboxWorkspace(projectRoot, quietCopy(copyRoot), { ...options, expected });
  if ("busy" in result) throw new Error("A quiet test copy is never busy.");
  return result;
}
