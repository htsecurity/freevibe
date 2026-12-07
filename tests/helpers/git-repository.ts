/**
 * A repository's own `.git` folder written by hand, the smallest layout git accepts as a repository
 * (git's is_git_directory: a valid HEAD, objects/ and refs/), with the plain config `git init` writes.
 * Full mode runs git unasked only in a project that holds one (polish 2026-12-07, after recheck C-R1-3).
 * Synchronous and git-free, so test files can build it at load time.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** What `git init` writes into .git/config on macOS: no key Full's config check asks for. */
export const PLAIN_GIT_CONFIG =
  "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n\tignorecase = true\n\tprecomposeunicode = true\n";

export function writeGitRepository(root: string): void {
  const git = path.join(root, ".git");
  mkdirSync(path.join(git, "objects"), { recursive: true });
  mkdirSync(path.join(git, "refs", "heads"), { recursive: true });
  writeFileSync(path.join(git, "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(git, "config"), PLAIN_GIT_CONFIG);
}
