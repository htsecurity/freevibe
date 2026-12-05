/**
 * canonical() (spec §15.9.3, S18). Invisible and look-alike characters are written as \u escapes so
 * the rows say exactly what they test. The win32 rows pass the platform in, so they run on every OS.
 * The APFS rows run on macOS only and assert the behaviour measured there [ran here].
 */
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { foldName } from "../src/agent/fs/deny.js";
import { canonical, canonicalKey, canonicalSegments, foldComponent, isShortName, isWindowsReservedName } from "../src/agent/sandbox/canonical.js";

const ZWNJ = "\u200c";
const SOFT_HYPHEN = "\u00ad";
const KELVIN = "\u212a";
const FULLWIDTH_GIT = "\uff0e\uff47\uff49\uff54";
const DOTTED_CAPITAL_I = "\u0130";
const CAPITAL_SHARP_S = "\u1e9e";

describe("canonical: the §15.9.3 fixture rows", () => {
  const rows: ReadonlyArray<readonly [string, string, NodeJS.Platform]> = [
    [".GIT", ".git", "darwin"],
    [`.g${ZWNJ}it`, ".git", "darwin"],
    [FULLWIDTH_GIT, ".git", "darwin"],
    [".git.", ".git", "win32"],
    [".git ", ".git", "win32"],
    [".git. . ", ".git", "win32"],
    ["Package.json", "package.json", "darwin"],
    ["PACKAGE.JSON", "package.json", "darwin"],
    [".ENV", ".env", "darwin"],
    [`.e${SOFT_HYPHEN}nv`, ".env", "darwin"],
    ["Stra\u00dfe", "strasse", "darwin"],
    [`${KELVIN}ey`, "key", "darwin"],
  ];

  it.each(rows)("%j folds to %j (%s)", (input, expected, platform) => {
    expect(canonical(input, platform)).toEqual({ kind: "name", name: expected });
    expect(foldComponent(input, platform)).toBe(expected);
  });

  it("GIT~1 is a short name: blocked, never resolved", () => {
    expect(canonical("GIT~1", "darwin")).toEqual({ kind: "short-name", name: "git~1" });
    expect(canonical("PACKAG~1.JSO", "linux")).toEqual({ kind: "short-name", name: "packag~1.jso" });
    expect(canonical("GIT~1", "win32").kind).toBe("short-name");
  });

  it("finds a short name written with fullwidth tilde and digits (the fold runs first)", () => {
    expect(canonical("GIT\uff5e\uff11", "darwin").kind).toBe("short-name");
  });

  it("keeps trailing dots and spaces outside win32 (step 5 is win32 only)", () => {
    expect(foldComponent(".git.", "darwin")).toBe(".git.");
    expect(foldComponent(".git ", "linux")).toBe(".git ");
  });

  it("does not fold .g\u0130t (U+0130) to .git: APFS keeps it a separate folder", () => {
    const folded = foldComponent(`.g${DOTTED_CAPITAL_I}t`, "darwin");
    expect(folded).not.toBe(".git");
  });

  it("folds NFC and NFD spellings to one name", () => {
    expect(foldComponent("cafe\u0301.txt", "darwin")).toBe(foldComponent("caf\u00e9.txt", "darwin"));
  });

  it("agrees with the deny list's foldName on every win32 row", () => {
    for (const [input] of rows) expect(foldComponent(input, "win32")).toBe(foldName(input));
  });

  it("leaves ordinary names alone", () => {
    expect(canonical("slugify.js", "darwin")).toEqual({ kind: "name", name: "slugify.js" });
    expect(canonical("backup.txt~", "darwin")).toEqual({ kind: "name", name: "backup.txt~" });
    expect(isShortName("v~beta")).toBe(false);
  });
});

describe("canonical: the fold runs to a fixed point", () => {
  it("folds capital sharp s, sharp s and ss to one name, as APFS does", () => {
    expect(foldComponent(CAPITAL_SHARP_S, "darwin")).toBe("ss");
    expect(foldComponent("\u00df", "darwin")).toBe("ss");
    expect(foldComponent(`se${CAPITAL_SHARP_S}ion.ts`, "darwin")).toBe("session.ts");
    expect(foldComponent(`styles.c${CAPITAL_SHARP_S}`, "darwin")).toBe("styles.css");
    expect(foldComponent(`.${CAPITAL_SHARP_S}h`, "darwin")).toBe(".ssh");
    expect(canonicalKey(`.${CAPITAL_SHARP_S}h/config`, "darwin")).toBe(".ssh/config");
  });

  it("runs NFKC after the case fold (step 4): j with caron stays one composed letter", () => {
    expect(foldComponent("\u01f0", "darwin")).toBe("\u01f0");
    expect(foldComponent("j\u030c", "darwin")).toBe("\u01f0");
  });

  it("is idempotent on every code point up to U+1FFFF (the round cap is enough)", () => {
    const unstable: string[] = [];
    for (let code = 0; code <= 0x1ffff; code += 1) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const once = foldComponent(String.fromCodePoint(code), "darwin");
      if (foldComponent(once, "darwin") !== once) unstable.push(code.toString(16));
    }
    expect(unstable).toEqual([]);
  });
});

describe("canonical: Windows stream syntax and device names", () => {
  it("strips an NTFS stream suffix on win32 and reports the component as reserved", () => {
    expect(canonical(".git::$INDEX_ALLOCATION", "win32")).toEqual({ kind: "reserved-name", name: ".git" });
    expect(canonical(".git:x", "win32")).toEqual({ kind: "reserved-name", name: ".git" });
    expect(canonical("package.json::$DATA", "win32")).toEqual({ kind: "reserved-name", name: "package.json" });
    expect(canonical(".git. ::$DATA", "win32")).toEqual({ kind: "reserved-name", name: ".git" });
    expect(canonicalKey(".git::$INDEX_ALLOCATION/config", "win32")).toBe(".git/config");
  });

  it("keeps a colon as part of the name elsewhere", () => {
    expect(canonical("a:b", "darwin")).toEqual({ kind: "name", name: "a:b" });
  });

  it("COM0 and LPT0 are reserved too", () => {
    expect(canonical("COM0", "win32").kind).toBe("reserved-name");
    expect(canonical("lpt0.txt", "win32").kind).toBe("reserved-name");
  });
});

describe("canonical: names that are not usable names", () => {
  it("reports a name that folds to nothing", () => {
    expect(canonical("\u200b", "darwin")).toEqual({ kind: "not-a-name", name: "" });
    expect(canonical("...", "win32")).toEqual({ kind: "not-a-name", name: "" });
    expect(canonical(".", "darwin").kind).toBe("not-a-name");
    expect(canonical("..", "darwin").kind).toBe("not-a-name");
  });

  it("reports Windows reserved device names on win32 only", () => {
    for (const name of ["CON", "nul.txt", "Aux", "COM1.log", "lpt9", "COM\u00b9", "CONIN$", "con .txt"]) {
      expect(canonical(name, "win32").kind, name).toBe("reserved-name");
      expect(isWindowsReservedName(foldComponent(name, "win32")), name).toBe(true);
    }
    expect(canonical("CON", "darwin")).toEqual({ kind: "name", name: "con" });
    expect(canonical("console.log", "win32").kind).toBe("name");
    expect(canonical("com10", "win32").kind).toBe("name");
  });
});

describe("canonicalSegments and canonicalKey", () => {
  it("splits on both separators, drops empty segments and folds each one", () => {
    expect(canonicalSegments("Src\\Lib//.GIT/Config", "darwin")).toEqual(["src", "lib", ".git", "config"]);
    expect(canonicalKey("./A/B", "darwin")).toBe("a/b");
  });

  it("keeps the root as the empty key", () => {
    expect(canonicalKey("", "darwin")).toBe("");
  });
});

/* ───────────── Measured APFS behaviour (macOS only) ───────────── */

async function caseInsensitive(dir: string): Promise<boolean> {
  await writeFile(join(dir, "case-probe"), "");
  try {
    await lstat(join(dir, "CASE-PROBE"));
    return true;
  } catch {
    return false;
  } finally {
    await rm(join(dir, "case-probe"), { force: true });
  }
}

describe.skipIf(process.platform !== "darwin")("canonical against APFS (macOS)", () => {
  let dir = "";

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "fv-canonical-")));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writing .GIT/x lands in .git, and canonical folds .GIT to .git", async (context) => {
    if (!(await caseInsensitive(dir))) context.skip();
    await mkdir(join(dir, ".git"));
    await writeFile(join(dir, ".GIT", "x"), "planted");
    expect(await readdir(dir)).toEqual([".git"]);
    expect(await readdir(join(dir, ".git"))).toEqual(["x"]);
    expect(canonical(".GIT", "darwin")).toEqual({ kind: "name", name: ".git" });
  });

  it(".g\u0130t is a separate folder on APFS, and canonical keeps it apart from .git", async (context) => {
    if (!(await caseInsensitive(dir))) context.skip();
    await mkdir(join(dir, ".git"));
    await mkdir(join(dir, `.g${DOTTED_CAPITAL_I}t`));
    expect((await readdir(dir)).length).toBe(2);
    expect(foldComponent(`.g${DOTTED_CAPITAL_I}t`, "darwin")).not.toBe(".git");
  });

  it("capital sharp s and ss are one name on APFS, and canonical folds them together", async (context) => {
    if (!(await caseInsensitive(dir))) context.skip();
    await writeFile(join(dir, "session.ts"), "real");
    await writeFile(join(dir, `se${CAPITAL_SHARP_S}ion.ts`), "planted");
    expect(await readdir(dir)).toEqual(["session.ts"]);
    expect(foldComponent(`se${CAPITAL_SHARP_S}ion.ts`, "darwin")).toBe(foldComponent("session.ts", "darwin"));
  });

  it("ZWNJ and fullwidth spellings are separate folders on APFS, and canonical still folds them to .git (over-match)", async (context) => {
    if (!(await caseInsensitive(dir))) context.skip();
    await mkdir(join(dir, ".git"));
    await mkdir(join(dir, `.g${ZWNJ}it`));
    await mkdir(join(dir, FULLWIDTH_GIT));
    expect((await readdir(dir)).length).toBe(3);
    expect(foldComponent(`.g${ZWNJ}it`, "darwin")).toBe(".git");
    expect(foldComponent(FULLWIDTH_GIT, "darwin")).toBe(".git");
  });
});
