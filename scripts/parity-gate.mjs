/**
 * The parity gate with proof (web spec §11 S9, S9a-R1-02): runs the Playwright suite with its JSON reporter
 * into a temp folder, then the parity report with those results and `--strict`, so a row counts only when a
 * Playwright test tagged for it ran and passed (only Playwright specs prove a web row, S9a-R2-05; the vitest
 * suite is `pnpm check`'s). A failing test is not a gate error by
 * itself: it just proves nothing, and the report says which rows are left. Extra arguments go to the
 * report (`--slice S9`). Exit code: the report's.
 *
 *   node scripts/parity-gate.mjs [--slice S9]
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "fv-parity-gate-"));
const e2eJson = join(dir, "e2e.json");

function run(command, args, env = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, ...env } });
  if (result.error !== undefined) throw result.error;
  return result.status ?? 1;
}

try {
  run("pnpm", ["exec", "playwright", "test", "--workers=2", "--reporter=dot,json"], { PLAYWRIGHT_JSON_OUTPUT_NAME: e2eJson });
  process.exitCode = run("node", [join(root, "scripts", "parity-report.mjs"), "--results", e2eJson, "--strict", ...process.argv.slice(2)]);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
