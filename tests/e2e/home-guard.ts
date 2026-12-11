/**
 * Playwright globalTeardown (0.5.2 item 5): the run's own fallback home must stay empty. Every rig sets a
 * temp HOME/FREEVIBE_HOME and restores the run's values on close; anything found here was written after a
 * rig closed (it would have landed in the developer's ~/.freevibe before the run had its own home).
 */
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? [full, ...filesUnder(full)] : [full];
  });
}

export default function homeGuard(): void {
  const home = process.env.FV_E2E_HOME;
  if (home === undefined) return;
  const fallback = join(home, ".freevibe");
  const left = existsSync(fallback) ? filesUnder(fallback).map((file) => relative(home, file)) : [];
  if (left.length > 0) throw new Error(`The e2e run wrote into its own fallback home after a rig had closed: ${left.join(", ")}`);
}
