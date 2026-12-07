/**
 * Line ends in a checkout (Windows CI 2026-12-07): with no eol rule, Git for Windows' core.autocrlf
 * checked every text file out with CRLF, and 31 tests that compare files with generated text or search
 * them for `\n  };\n` failed (dashboard.test.ts, docs.test.ts). .gitattributes now pins text files to LF
 * in every checkout, and a file whose CRLF is the fixture is not text. Read from git itself: every
 * tracked text file must get `eol=lf`, and every file stored with CRLF must be `-text`. Skipped outside
 * a git checkout (an npm tarball has no tests, but a copied folder might).
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");

function gitOutput(args: readonly string[]): string | undefined {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
}

interface TrackedEol {
  readonly index: string;
  readonly attr: string;
  readonly path: string;
}

/** `git ls-files --eol` rows: `i/lf    w/crlf  attr/text=auto eol=lf \tpath`. */
function trackedEols(): TrackedEol[] {
  const listing = gitOutput(["ls-files", "--eol", "-z"]) ?? "";
  return listing.split("\0").filter((row) => row !== "").map((row) => {
    const tab = row.indexOf("\t");
    const [, index = "", attr = ""] = /^(i\/\S*)\s+w\/\S*\s+(attr\/.*?)\s*$/u.exec(row.slice(0, tab)) ?? [];
    return { index, attr, path: row.slice(tab + 1) };
  });
}

const inCheckout = gitOutput(["rev-parse", "--is-inside-work-tree"])?.trim() === "true";

describe.skipIf(!inCheckout)("line ends in every checkout", () => {
  const rows = trackedEols();

  it("reads the listing (sanity: package.json is tracked as LF text)", () => {
    expect(rows.find((row) => row.path === "package.json")).toMatchObject({ index: "i/lf", attr: "attr/text=auto eol=lf" });
  });

  it("checks every LF text file out as LF, whatever core.autocrlf says", () => {
    const loose = rows.filter((row) => row.index === "i/lf" && !/\beol=lf\b|-text\b/u.test(row.attr)).map((row) => row.path);
    expect(loose).toEqual([]);
  });

  it("stores no CRLF text: a file kept with CRLF on purpose is marked -text", () => {
    const crlf = rows.filter((row) => (row.index === "i/crlf" || row.index === "i/mixed") && !/-text\b/u.test(row.attr)).map((row) => row.path);
    expect(crlf).toEqual([]);
    expect(rows.find((row) => row.path === "tests/fixtures/kilo-stream.headers")).toMatchObject({ index: "i/crlf", attr: "attr/-text" });
  });
});
