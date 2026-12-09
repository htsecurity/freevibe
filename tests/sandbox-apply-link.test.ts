/**
 * T-APPLY-LINK (web spec §7.5 step 5, security review F1): applying the sandbox copy never writes through
 * a symlink in the real project. The layout is the review's: `notes.txt -> ../outside/target.txt` and
 * `shared -> ../outside/dir` in the project, plain files at the same paths in the copy.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replaceFileNoFollow } from "../src/agent/sandbox/apply-write.js";
import { reviewedApply } from "./helpers/quiet-copy.js";

const posixOnly = process.platform === "win32" ? describe.skip : describe;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

let base: string;
let root: string;
let copy: string;
let outside: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-apply-link-")));
  root = join(base, "project");
  copy = join(base, "copy");
  outside = join(base, "outside");
  await mkdir(join(outside, "dir"), { recursive: true });
  await mkdir(root);
  await mkdir(join(copy, "shared"), { recursive: true });
  await writeFile(join(outside, "target.txt"), "outside original\n");
  await writeFile(join(outside, "dir", "kept.txt"), "outside dir original\n");
  await symlink("../outside/target.txt", join(root, "notes.txt"));
  await symlink("../outside/dir", join(root, "shared"));
  await writeFile(join(copy, "notes.txt"), "written by the sandboxed AI\n");
  await writeFile(join(copy, "shared", "kept.txt"), "written by the sandboxed AI\n");
  await writeFile(join(copy, "shared", "planted.txt"), "written by the sandboxed AI\n");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

posixOnly("T-APPLY-LINK: apply never writes through a link in the project", () => {
  it("leaves everything outside the root unchanged and skips the linked entries as real-path-symlink", async () => {
    const result = await reviewedApply(root, copy);

    expect(await readFile(join(outside, "target.txt"), "utf8")).toBe("outside original\n");
    expect(await readFile(join(outside, "dir", "kept.txt"), "utf8")).toBe("outside dir original\n");
    expect((await readdir(join(outside, "dir"))).sort()).toEqual(["kept.txt"]);
    expect(await readlink(join(root, "notes.txt"))).toBe("../outside/target.txt");
    expect(await readlink(join(root, "shared"))).toBe("../outside/dir");
    expect(result.applied).toEqual([]);
    expect(result.skips).toEqual([
      { path: "notes.txt", reason: "real-path-symlink" },
      { path: "shared/kept.txt", reason: "real-path-symlink" },
      { path: "shared/planted.txt", reason: "real-path-symlink" },
    ]);
    expect(result.skipped).toEqual(["notes.txt", "shared/kept.txt", "shared/planted.txt"]);
  });

  it("refuses a link deeper in the path and still applies the ordinary files", async () => {
    await mkdir(join(root, "src"));
    await symlink("../../outside/dir", join(root, "src", "lib"));
    await mkdir(join(copy, "src", "lib"), { recursive: true });
    await writeFile(join(copy, "src", "lib", "x.ts"), "evil\n");
    await writeFile(join(copy, "src", "ok.ts"), "fine\n");

    const result = await reviewedApply(root, copy);

    expect(result.applied).toEqual(["src/ok.ts"]);
    expect(result.skips).toContainEqual({ path: "src/lib/x.ts", reason: "real-path-symlink" });
    expect((await readdir(join(outside, "dir"))).sort()).toEqual(["kept.txt"]);
    expect(await readFile(join(root, "src", "ok.ts"), "utf8")).toBe("fine\n");
  });

  it("creates missing folders one level at a time inside the root", async () => {
    await rm(join(root, "notes.txt"));
    await rm(join(root, "shared"));
    await mkdir(join(copy, "a", "b", "c"), { recursive: true });
    await writeFile(join(copy, "a", "b", "c", "deep.txt"), "deep\n");

    const result = await reviewedApply(root, copy);

    expect(result.applied).toEqual(["a/b/c/deep.txt", "notes.txt", "shared/kept.txt", "shared/planted.txt"]);
    expect((await lstat(join(root, "a", "b"))).isDirectory()).toBe(true);
    expect(await readFile(join(root, "a", "b", "c", "deep.txt"), "utf8")).toBe("deep\n");
  });

  it("keeps the mode of a file it replaces (an executable stays executable)", async () => {
    await writeFile(join(root, "run.sh"), "#!/bin/sh\necho old\n", { mode: 0o755 });
    await writeFile(join(copy, "run.sh"), "#!/bin/sh\necho new\n");

    const result = await reviewedApply(root, copy, { onlyPaths: ["run.sh"] });

    expect(result.applied).toEqual(["run.sh"]);
    expect((await lstat(join(root, "run.sh"))).mode & 0o777).toBe(0o755);
    expect(await readFile(join(root, "run.sh"), "utf8")).toBe("#!/bin/sh\necho new\n");
  });

  it("skips an entry whose copy changed after review, and one that was never reviewed", async () => {
    await rm(join(root, "notes.txt"));
    await rm(join(root, "shared"));
    await writeFile(join(copy, "fresh.txt"), "reviewed\n");
    const expected = new Map([
      ["fresh.txt", sha256("reviewed\n")],
      ["notes.txt", sha256("what the card showed\n")],
    ]);

    const result = await reviewedApply(root, copy, { onlyPaths: ["fresh.txt", "notes.txt", "shared/kept.txt"], expected });

    expect(result.applied).toEqual(["fresh.txt"]);
    expect(result.skips).toEqual([
      { path: "notes.txt", reason: "changed-after-review" },
      { path: "shared/kept.txt", reason: "changed-after-review" },
    ]);
    await expect(lstat(join(root, "notes.txt"))).rejects.toThrow();
  });
});

posixOnly("replaceFileNoFollow: the low-level write", () => {
  it("refuses a destination that is already a symlink", async () => {
    await symlink("../outside/target.txt", join(root, "late.txt"));

    expect(await replaceFileNoFollow(root, "late.txt", Buffer.from("new content\n"))).toEqual({ ok: false, reason: "real-path-symlink" });
    expect(await readFile(join(outside, "target.txt"), "utf8")).toBe("outside original\n");
  });

  it("replaces a destination that became a symlink after the check, never writing through it", async () => {
    const dest = join(root, "late.txt");
    // The temp name is asked for after the destination check: plant the link right then (the race).
    const tempName = (): string => {
      symlinkSync("../outside/target.txt", dest);
      return ".fv-apply-race.tmp";
    };

    expect(await replaceFileNoFollow(root, "late.txt", Buffer.from("new content\n"), { tempName })).toEqual({ ok: true });

    expect((await lstat(dest)).isSymbolicLink()).toBe(false);
    expect(await readFile(dest, "utf8")).toBe("new content\n");
    expect(await readFile(join(outside, "target.txt"), "utf8")).toBe("outside original\n");
  });

  it("never creates its temp file through a link (O_EXCL | O_NOFOLLOW)", async () => {
    const names: string[] = [];
    const tempName = (): string => {
      names.push(".fv-apply-planted.tmp");
      return ".fv-apply-planted.tmp";
    };
    await symlink("../outside/planted-by-temp.txt", join(root, ".fv-apply-planted.tmp"));

    await expect(replaceFileNoFollow(root, "x.txt", Buffer.from("data\n"), { tempName })).rejects.toThrow();

    expect(names).toHaveLength(1);
    await expect(lstat(join(outside, "planted-by-temp.txt"))).rejects.toThrow();
    await expect(lstat(join(root, "x.txt"))).rejects.toThrow();
  });
});
