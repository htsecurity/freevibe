import type * as FsPromises from "node:fs/promises";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  confinePath,
  confirmParentInside,
  inputRejection,
  insideOnDisk,
  isInsideRoot,
  projectRoot,
  sameFile,
  shortNameChanged,
  stripLongPathPrefix,
  type ConfineResult,
} from "../src/agent/fs/confine.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

/** Runs just before confine.ts stats a path (fs/promises `stat`), to stage a swap between two checks. */
const fsHooks = vi.hoisted(() => ({ beforeStat: undefined as ((p: string) => void) | undefined }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>();
  const hookedStat = (async (...args: Parameters<typeof actual.stat>) => {
    fsHooks.beforeStat?.(String(args[0]));
    return actual.stat(...args);
  }) as typeof actual.stat;
  return { ...actual, stat: hookedStat };
});

const isWin = process.platform === "win32";
let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({ "src/a.ts": "export const a = 1;\n", "README.md": "# hi\n" });
  await project.writeOutside("secret.txt", "outside secret\n");
});

afterEach(async () => {
  fsHooks.beforeStat = undefined;
  await project.cleanup();
});

function expectOk(result: ConfineResult): Extract<ConfineResult, { ok: true }> {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  return result;
}

function expectRefused(result: ConfineResult, reason?: string): void {
  expect(result.ok).toBe(false);
  if (!result.ok && reason !== undefined) expect(result.reason).toBe(reason);
}

describe("projectRoot", () => {
  it("is the realpath of the folder", async () => {
    await project.symlink(project.root, "../alias", isWin ? "junction" : "dir");
    expect(await projectRoot(join(project.base, "alias"))).toBe(project.root);
  });
});

describe("confinePath: existing targets", () => {
  it("resolves a relative path to its realpath inside the root", async () => {
    const result = expectOk(await confinePath(project.root, "src/a.ts"));
    expect(result.real).toBe(project.path("src/a.ts"));
    expect(result.rel).toBe("src/a.ts");
    expect(result.exists).toBe(true);
  });

  it("accepts the root itself", async () => {
    for (const input of ["", ".", "./", project.root]) {
      const result = expectOk(await confinePath(project.root, input));
      expect(result.real).toBe(project.root);
      expect(result.rel).toBe("");
    }
  });

  it("accepts '..' that stays inside the root", async () => {
    const result = expectOk(await confinePath(project.root, "src/../README.md"));
    expect(result.rel).toBe("README.md");
  });

  it("refuses '..' that leaves the root", async () => {
    expectRefused(await confinePath(project.root, "../outside/secret.txt"), "outside");
    expectRefused(await confinePath(project.root, "src/../../outside/secret.txt"), "outside");
    expectRefused(await confinePath(project.root, ".."), "outside");
  });

  it("accepts an absolute path inside the root and refuses one outside", async () => {
    expectOk(await confinePath(project.root, project.path("src/a.ts")));
    expectRefused(await confinePath(project.root, join(project.outside, "secret.txt")), "outside");
    expectRefused(await confinePath(project.root, isWin ? "C:\\Windows\\win.ini" : "/etc/passwd"), "outside");
  });

  it("accepts an absolute path spelled through a symlinked parent of the root", async () => {
    const alias = join(project.base, "alias");
    await symlink(project.root, alias, isWin ? "junction" : "dir");
    const result = expectOk(await confinePath(project.root, join(alias, "src", "a.ts")));
    expect(result.real).toBe(project.path("src/a.ts"));
  });

  it("refuses '~' and NUL bytes", async () => {
    expectRefused(await confinePath(project.root, "~"), "tilde");
    expectRefused(await confinePath(project.root, "~/notes.txt"), "tilde");
    expectRefused(await confinePath(project.root, "~root/x"), "tilde");
    expectRefused(await confinePath(project.root, "src/a.ts\0.png"), "nul");
  });

  it("refuses a path that goes through a file", async () => {
    expectRefused(await confinePath(project.root, "README.md/x.txt"));
  });

  it("refuses a symlink loop", async () => {
    await project.symlink("loop-b", "loop-a");
    await project.symlink("loop-a", "loop-b");
    expectRefused(await confinePath(project.root, "loop-a"));
    expectRefused(await confinePath(project.root, "loop-a/new.txt"));
  });

  it("handles long paths", async () => {
    const segments = Array.from({ length: 30 }, (_, i) => `folder-number-${String(i).padStart(2, "0")}`);
    const rel = `${segments.join("/")}/deep.txt`;
    expect(project.path(rel).length).toBeGreaterThan(260);
    await project.write(rel, "deep\n");
    const result = expectOk(await confinePath(project.root, rel));
    expect(result.exists).toBe(true);
    expect(result.rel).toBe(rel);
  });
});

describe("confinePath: symlinks", () => {
  it("follows a symlinked file whose target is inside the root", async () => {
    await project.symlink("README.md", "readme-link.md");
    const result = expectOk(await confinePath(project.root, "readme-link.md"));
    expect(result.real).toBe(project.path("README.md"));
    expect(result.requested).toBe(project.path("readme-link.md"));
  });

  it("refuses a symlinked file whose target is outside", async () => {
    await project.symlink(join(project.outside, "secret.txt"), "innocent.txt");
    expectRefused(await confinePath(project.root, "innocent.txt"), "outside");
  });

  it("refuses an existing file under a symlinked folder that points outside", async () => {
    await project.symlink(project.outside, "linked", isWin ? "junction" : "dir");
    expectRefused(await confinePath(project.root, "linked/secret.txt"), "outside");
    expectRefused(await confinePath(project.root, "linked"), "outside");
  });

  it("refuses a new file under a symlinked folder that points outside", async () => {
    await project.symlink(project.outside, "linked", isWin ? "junction" : "dir");
    expectRefused(await confinePath(project.root, "linked/new.txt"), "outside");
    expectRefused(await confinePath(project.root, "linked/deeper/new.txt"), "outside");
  });

  it("accepts a new file under a symlinked folder that points inside", async () => {
    await project.symlink(project.path("src"), "src-link", isWin ? "junction" : "dir");
    const result = expectOk(await confinePath(project.root, "src-link/new.ts"));
    expect(result.real).toBe(project.path("src/new.ts"));
    expect(result.exists).toBe(false);
  });

  it("refuses a dangling symlink (its target would be created outside)", async () => {
    await project.symlink(join(project.outside, "not-yet.txt"), "dangling.txt");
    expectRefused(await confinePath(project.root, "dangling.txt"), "dangling-symlink");
    expectRefused(await confinePath(project.root, "dangling.txt/x"));
    await project.symlink("missing-inside.txt", "dangling-inside.txt");
    expectRefused(await confinePath(project.root, "dangling-inside.txt"), "dangling-symlink");
  });

  it("resolves '..' after a symlinked folder physically, not lexically", async () => {
    // linked -> outside, so linked/.. is the temp base, not the project root.
    await project.symlink(project.outside, "linked", isWin ? "junction" : "dir");
    await project.writeOutside("../README.md", "base readme\n");
    const result = await confinePath(project.root, "linked/../README.md");
    if (isWin) {
      // Win32 normalizes '..' lexically before it opens anything: linked/../README.md is the project's README.
      expect(expectOk(result).real).toBe(project.path("README.md"));
    } else {
      expectRefused(result, "outside");
    }
  });
});

describe("confinePath: new targets", () => {
  it("accepts a new file in new folders", async () => {
    const result = expectOk(await confinePath(project.root, "lib/util/new.ts"));
    expect(result.exists).toBe(false);
    expect(result.real).toBe(project.path("lib/util/new.ts"));
    expect(result.rel).toBe("lib/util/new.ts");
  });

  it("refuses '..' among the segments that do not exist yet", async () => {
    const dotdot = await confinePath(project.root, "newdir/../x.txt");
    // Win32 folds '..' lexically before the file system sees it, so there it is just x.txt.
    if (isWin) expect(expectOk(dotdot).rel).toBe("x.txt");
    else expectRefused(dotdot, "dotdot");
    expectRefused(await confinePath(project.root, "newdir/../../outside/x.txt"));
  });

  it("re-checks the parent after mkdir: a folder swapped for a symlink is caught", async () => {
    const result = expectOk(await confinePath(project.root, "made/new.txt"));
    await mkdir(join(project.root, "made"));
    expect(await confirmParentInside(project.root, result.real)).toBe(true);
    // The check passed; now the folder is swapped for a symlink to outside before the write.
    await rm(join(project.root, "made"), { recursive: true });
    await symlink(project.outside, join(project.root, "made"), isWin ? "junction" : "dir");
    expect(await confirmParentInside(project.root, result.real)).toBe(false);
  });

  it("re-check refuses a parent swapped for a symlink to a folder that is inside but elsewhere (.git/hooks)", async () => {
    await project.mkdir(".git/hooks");
    const result = expectOk(await confinePath(project.root, "made/post-checkout"));
    await symlink(project.path(".git/hooks"), join(project.root, "made"), isWin ? "junction" : "dir");
    expect(realpathSync(join(project.root, "made"))).toBe(project.path(".git/hooks"));
    expect(await confirmParentInside(project.root, result.real)).toBe(false);
  });

  it.each([
    ["NFC", "Caf\u00e9 Docs/Sub"],
    ["NFD", "Cafe\u0301 Docs/Sub"],
  ])("re-check accepts a new non-ASCII, mixed-case folder once it is made (%s)", async (_form, folder) => {
    const result = expectOk(await confinePath(project.root, `${folder}/x.txt`));
    await mkdir(join(project.root, ...folder.split("/")), { recursive: true });
    expect(await confirmParentInside(project.root, result.real)).toBe(true);
  });

  it("refuses when the existing folder is replaced by a file before its directory check", async () => {
    const folder = await project.mkdir("pkg");
    fsHooks.beforeStat = (p) => {
      if (p !== folder) return;
      fsHooks.beforeStat = undefined;
      rmSync(folder, { recursive: true });
      writeFileSync(folder, "now a file\n");
    };
    expectRefused(await confinePath(project.root, "pkg/new.ts"), "unresolvable");
  });

  it("re-check refuses a parent that is missing", async () => {
    expect(await confirmParentInside(project.root, project.path("never/made/x.txt"))).toBe(false);
  });
});

describe("insideOnDisk", () => {
  it("passes an exact match without asking the file system", async () => {
    const never = async (): Promise<boolean> => {
      throw new Error("must not be called");
    };
    expect(await insideOnDisk(project.root, project.path("src/a.ts"), never)).toBe(true);
  });

  it.skipIf(process.platform !== "darwin" && !isWin)("confirms a case-folded match with dev/ino (a case-sensitive volume)", async () => {
    const root = join(project.base, "Proj");
    const sibling = join(project.base, "proj", "secret.txt");
    const calls: string[][] = [];
    const differs = async (a: string, b: string): Promise<boolean> => {
      calls.push([a, b]);
      return false;
    };
    expect(await insideOnDisk(root, sibling, differs)).toBe(false);
    expect(calls).toEqual([[join(project.base, "proj"), root]]);
    expect(await insideOnDisk(root, sibling, async () => true)).toBe(true);
  });

  it("confirms a case-folded match with dev/ino on Windows too (simulated: a case-sensitive NTFS folder)", async () => {
    const root = "C:\\work\\Proj";
    const sibling = "C:\\work\\proj\\secret.txt";
    const calls: string[][] = [];
    const differs = async (a: string, b: string): Promise<boolean> => {
      calls.push([a, b]);
      return false;
    };
    expect(await insideOnDisk(root, sibling, differs, "win32")).toBe(false);
    expect(calls).toEqual([["C:\\work\\proj", root]]);
    expect(await insideOnDisk(root, sibling, async () => true, "win32")).toBe(true);
  });

  it("passes an exact match on Windows without asking the file system (simulated)", async () => {
    const never = async (): Promise<boolean> => {
      throw new Error("must not be called");
    };
    expect(await insideOnDisk("C:\\work\\Proj", "C:\\work\\Proj\\src\\a.ts", never, "win32")).toBe(true);
    expect(await insideOnDisk("C:\\work\\Proj", "C:\\work\\Proj", never, "win32")).toBe(true);
    expect(await insideOnDisk("C:\\", "C:\\work\\a.ts", never, "win32")).toBe(true);
    expect(await insideOnDisk("C:\\work\\Proj", "C:\\work\\Project\\a.ts", never, "win32")).toBe(false);
  });

  it("never asks the file system for a path that is outside even when folded", async () => {
    const never = async (): Promise<boolean> => {
      throw new Error("must not be called");
    };
    expect(await insideOnDisk(project.root, project.outside, never)).toBe(false);
  });
});

describe("sameFile (the default dev/ino check)", () => {
  it("is true for two spellings of one folder and false for two folders or a missing one", async () => {
    const linked = await project.symlink(project.path("src"), "src-link", isWin ? "junction" : "dir");
    expect(await sameFile(project.path("src"), linked)).toBe(true);
    expect(await sameFile(project.root, project.root)).toBe(true);
    expect(await sameFile(project.path("src"), project.root)).toBe(false);
    expect(await sameFile(project.root, project.outside)).toBe(false);
    expect(await sameFile(project.root, project.path("missing"))).toBe(false);
  });
});

describe("isInsideRoot", () => {
  it("compares with path.relative, not string prefixes", () => {
    expect(isInsideRoot("/a/proj", "/a/proj", "linux")).toBe(true);
    expect(isInsideRoot("/a/proj", "/a/proj/x/y", "linux")).toBe(true);
    expect(isInsideRoot("/a/proj", "/a/project-2/x", "linux")).toBe(false);
    expect(isInsideRoot("/a/proj", "/a/proj/../x", "linux")).toBe(false);
    expect(isInsideRoot("/a/proj", "/a/proj/..foo", "linux")).toBe(true);
    expect(isInsideRoot("/a/proj", "/b", "linux")).toBe(false);
  });

  it("is case-insensitive on darwin and win32 only", () => {
    expect(isInsideRoot("/A/Proj", "/a/proj/x", "darwin")).toBe(true);
    expect(isInsideRoot("/A/Proj", "/a/proj/x", "linux")).toBe(false);
    expect(isInsideRoot("C:\\Users\\Ana\\Proj", "c:\\users\\ana\\proj\\src\\a.ts", "win32")).toBe(true);
  });

  it("handles win32 drive letters, UNC roots and long-path prefixes", () => {
    expect(isInsideRoot("C:\\proj", "D:\\proj\\a.txt", "win32")).toBe(false);
    expect(isInsideRoot("C:\\proj", "C:\\proj2\\a.txt", "win32")).toBe(false);
    expect(isInsideRoot("\\\\server\\share\\proj", "\\\\server\\share\\proj\\a", "win32")).toBe(true);
    expect(isInsideRoot("\\\\server\\share\\proj", "\\\\server\\other\\proj\\a", "win32")).toBe(false);
    expect(isInsideRoot("C:\\proj", "\\\\?\\C:\\proj\\a.txt", "win32")).toBe(true);
    expect(isInsideRoot("\\\\server\\share\\proj", "\\\\?\\UNC\\server\\share\\proj\\a", "win32")).toBe(true);
    expect(isInsideRoot("C:\\proj", "\\\\?\\D:\\proj\\a.txt", "win32")).toBe(false);
  });

  it("strips long-path prefixes", () => {
    expect(stripLongPathPrefix("\\\\?\\C:\\a")).toBe("C:\\a");
    expect(stripLongPathPrefix("\\\\?\\UNC\\srv\\share\\a")).toBe("\\\\srv\\share\\a");
    expect(stripLongPathPrefix("/a/b")).toBe("/a/b");
  });
});

describe("inputRejection (pure rules, every OS)", () => {
  const win: ReadonlyArray<readonly [string, string]> = [
    ["a.txt:x", "stream"],
    ["src\\a.txt:secret:$DATA", "stream"],
    ["C:\\proj\\a.txt:x", "stream"],
    [".env.", "trailing-dot-space"],
    ["src/a.txt ", "trailing-dot-space"],
    ["dir./a.txt", "trailing-dot-space"],
    ["C:foo", "drive-relative"],
    ["c:..\\x", "drive-relative"],
    ["CON", "reserved-name"],
    ["src/con.txt", "reserved-name"],
    ["NUL", "reserved-name"],
    ["prn", "reserved-name"],
    ["AUX.log", "reserved-name"],
    ["COM1", "reserved-name"],
    ["LPT9.txt", "reserved-name"],
    ["COM\u00b9", "reserved-name"],
    ["CONIN$", "reserved-name"],
    ["\\\\server\\share\\a.txt", "unc"],
    ["//server/share/a.txt", "unc"],
    ["\\\\?\\C:\\proj\\a.txt", "device"],
    ["//?/C:/proj/a.txt", "device"],
    ["\\\\.\\pipe\\x", "device"],
    ["\\\\.\\C:\\x", "device"],
  ];

  it.each(win)("win32 refuses %j (%s)", (input, reason) => {
    expect(inputRejection(input, "win32")).toBe(reason);
  });

  it("win32 accepts ordinary paths, drive-absolute paths, '.' and '..'", () => {
    for (const input of ["src\\a.ts", "src/a.ts", "C:\\proj\\a.ts", "c:/proj/a.ts", ".", "..\\x", "a/./b", "console.ts", "COM10", "LPT0.txt", "file.with.dots.txt"]) {
      expect(inputRejection(input, "win32")).toBeUndefined();
    }
  });

  it("posix keeps names win32 forbids", () => {
    for (const input of ["a.txt:x", ".env.", "CON", "C:foo", "name "]) {
      expect(inputRejection(input, "linux")).toBeUndefined();
      expect(inputRejection(input, "darwin")).toBeUndefined();
    }
  });

  it("every OS refuses NUL and '~'", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      expect(inputRejection("a\0b", platform)).toBe("nul");
      expect(inputRejection("~", platform)).toBe("tilde");
      expect(inputRejection("~/x", platform)).toBe("tilde");
      expect(inputRejection("~\\x", platform)).toBe("tilde");
      expect(inputRejection("", platform)).toBeUndefined();
    }
  });
});

describe("shortNameChanged (8.3 names)", () => {
  it("flags a ~N segment whose real name differs", () => {
    expect(shortNameChanged("PROGRA~1", "Program Files")).toBe(true);
    expect(shortNameChanged("KEYS~1.ENV", "keys.env.bak")).toBe(true);
  });
  it("keeps a ~N segment that is the real name, and ordinary segments", () => {
    expect(shortNameChanged("file~1.txt", "FILE~1.TXT")).toBe(false);
    expect(shortNameChanged("src", "SRC")).toBe(false);
    expect(shortNameChanged("notes~old.txt", "something")).toBe(false);
  });
});

describe("case-insensitive volumes", () => {
  it.skipIf(process.platform !== "darwin" && !isWin)("accepts differently cased input and returns the on-disk spelling", async () => {
    const probe = project.path("CaseProbe.txt");
    await writeFile(probe, "x");
    const insensitive = await stat(project.path("caseprobe.txt")).then(
      () => true,
      () => false,
    );
    if (!insensitive) return; // a case-sensitive APFS volume: nothing to check
    const result = expectOk(await confinePath(project.root, "SRC/A.TS"));
    expect(result.real).toBe(project.path("src/a.ts"));
    const upperRoot = project.root.toUpperCase();
    expectOk(await confinePath(project.root, join(upperRoot, "src", "a.ts")));
  });
});

describe.skipIf(!isWin)("win32 file system", () => {
  it("refuses alternate data streams, trailing dots, drive-relative paths, reserved names and UNC", async () => {
    for (const input of ["a.txt:x", ".env.", "C:foo", "CON", "src\\nul.txt", "\\\\server\\share\\a.txt", "\\\\?\\C:\\x", "\\\\.\\pipe\\x"]) {
      expectRefused(await confinePath(project.root, input));
    }
  });

  it("refuses an 8.3 short name that expands to another name", async () => {
    await project.write("long folder name here/file.txt", "x");
    const real = realpathSync.native(project.path("long folder name here"));
    expect(real.endsWith(`${sep}long folder name here`)).toBe(true);
    const result = await confinePath(project.root, "LONGFO~1\\file.txt");
    // If 8.3 generation is off on this volume, the short name does not exist and is just a new path.
    if (result.ok) expect(result.exists).toBe(false);
    else expect(result.reason).toBe("short-name");
  });

  it("is case-insensitive on drive letters", async () => {
    const lower = project.root.charAt(0).toLowerCase() + project.root.slice(1);
    expectOk(await confinePath(project.root, join(lower, "src", "a.ts")));
  });
});
