import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * npm chmods a bin only when it creates the bin link. Installing over an existing link (for example the
 * dangling one `npm install -g github:htsecurity/freevibe` leaves) keeps the tarball's mode, and 0.3.3
 * shipped dist/cli.js at 0644: `freevibe` said "Permission denied". The bin must ship executable.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PACK_TIMEOUT_MS = 120_000;

const packageSchema = z.object({ bin: z.record(z.string(), z.string()) });
const packResultSchema = z.tuple([z.object({ filename: z.string() })]);

/** The declared bin (the launcher) and the app it loads, which the installer's launcher and CI also run directly. */
const BINS = [
  ...new Set([
    ...Object.values(packageSchema.parse(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))).bin).map((bin) => bin.replace(/^\.\//, "")),
    "dist/cli.js",
  ]),
];

function tarRow(listing: string, path: string): string | undefined {
  return listing.split(/\r?\n/).find((row) => row.endsWith(` ${path}`));
}

describe("package bin mode", () => {
  it("package.json declares a bin", () => {
    expect(BINS.length).toBeGreaterThan(0);
  });

  it.each(BINS)("%s is committed as an executable (100755)", (bin) => {
    const entry = execFileSync("git", ["ls-files", "-s", "--", bin], { cwd: ROOT, encoding: "utf8" });
    expect(entry.split(" ")[0], entry).toBe("100755");
  });

  // Windows has no executable bit to pack; releases are packed on macOS or Linux.
  it.skipIf(process.platform === "win32")(
    "npm pack ships every bin executable",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "freevibe-pack-"));
      try {
        const out = execFileSync("npm", ["pack", "--json", "--pack-destination", dir], { cwd: ROOT, encoding: "utf8" });
        const [{ filename }] = packResultSchema.parse(JSON.parse(out));
        const listing = execFileSync("tar", ["-tvzf", join(dir, filename)], { encoding: "utf8" });
        for (const bin of BINS) {
          const row = tarRow(listing, `package/${bin}`);
          expect(row, `package/${bin} in the tarball`).toBeDefined();
          expect(row).toMatch(/^-rwxr-xr-x/);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    PACK_TIMEOUT_MS,
  );
});
