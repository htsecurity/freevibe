/**
 * Folders the sandbox copy and its diff skip (dependencies, caches, git's own data). The presence
 * fingerprint skips the same ones (web spec §1.4).
 */
export const TREE_SKIP_DIRS: ReadonlySet<string> = new Set([".git", "node_modules", ".venv", "__pycache__", ".next"]);
