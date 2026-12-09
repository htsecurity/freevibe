/**
 * S1-R1-01 (PENDIENTE "must check before accepting S1"): reading the sandbox copy during apply never
 * follows a link. A process still running in the VM can swap a copy folder for a symlink to a host folder
 * between the path check and the open; apply must then refuse the entry instead of copying a host file
 * (e.g. ~/.ssh/id_rsa) into the project. Also S1-R1-10: skip folders match in any case.
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { diffSandboxWorkspace } from "../src/agent/sandbox/manager.js";
import { reviewedApply } from "./helpers/quiet-copy.js";

const posixOnly = process.platform === "win32" ? describe.skip : describe;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
const SECRET = "HOST SECRET (e.g. ~/.ssh/id_rsa)\n";

let base: string;
let root: string;
let copy: string;
let host: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "fv-apply-read-")));
  root = join(base, "project");
  copy = join(base, "copy");
  host = join(base, "host-secrets");
  await mkdir(join(root, "d"), { recursive: true });
  await mkdir(join(copy, "d"), { recursive: true });
  await mkdir(host);
  await writeFile(join(root, "d", "notes.txt"), "project original\n");
  await writeFile(join(copy, "d", "notes.txt"), "edited in the sandbox\n");
  await writeFile(join(host, "notes.txt"), SECRET);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** The race: the copy's folder `d` becomes a link to the host folder right before the open. */
async function swapCopyFolder(): Promise<void> {
  await rename(join(copy, "d"), join(copy, "d.real"));
  await symlink(host, join(copy, "d"));
}

posixOnly("apply reads the copy without following a swapped folder (S1-R1-01)", () => {
  it("refuses the entry when a copy folder becomes a link between the check and the open", async () => {
    const result = await reviewedApply(root, copy, { beforeCopyOpen: swapCopyFolder });

    expect(await readFile(join(root, "d", "notes.txt"), "utf8")).toBe("project original\n");
    expect(result.applied).toEqual([]);
    expect(result.skips).toEqual([{ path: "d/notes.txt", reason: "unreadable" }]);
  });

  it("with the reviewed hashes, a swapped read is never written either", async () => {
    const expected = new Map([["d/notes.txt", sha256("edited in the sandbox\n")]]);
    const result = await reviewedApply(root, copy, { expected, beforeCopyOpen: swapCopyFolder });

    expect(await readFile(join(root, "d", "notes.txt"), "utf8")).toBe("project original\n");
    expect(result.applied).toEqual([]);
  });

  it("still applies an ordinary copy file", async () => {
    const result = await reviewedApply(root, copy);

    expect(result.applied).toEqual(["d/notes.txt"]);
    expect(await readFile(join(root, "d", "notes.txt"), "utf8")).toBe("edited in the sandbox\n");
  });

  it("the diff never lists a file through a copy folder that is a link", async () => {
    await swapCopyFolder();
    const diffs = await diffSandboxWorkspace(root, copy);

    expect(diffs).toContainEqual(expect.objectContaining({ path: "d.real/notes.txt", kind: "added" }));
    expect(diffs).toContainEqual(expect.objectContaining({ path: "d/notes.txt", kind: "deleted" }));
  });

  it("gives each added or modified entry the hash of the bytes it read", async () => {
    const diffs = await diffSandboxWorkspace(root, copy);

    expect(diffs).toEqual([{ path: "d/notes.txt", kind: "modified", bytes: 22, sha256: sha256("edited in the sandbox\n") }]);
  });
});

posixOnly("skip folders match in any case (S1-R1-10)", () => {
  it("never lists or applies NODE_MODULES, .VENV, .NEXT or __PYCACHE__ from the copy", async () => {
    await mkdir(join(root, "node_modules", "dep"), { recursive: true });
    await writeFile(join(root, "node_modules", "dep", "index.js"), "module.exports = 'real';\n");
    for (const folder of ["NODE_MODULES/dep", ".VENV/lib", ".Next/cache", "__PYCACHE__"]) {
      await mkdir(join(copy, folder), { recursive: true });
      await writeFile(join(copy, folder, "index.js"), "module.exports = 'PLANTED';\n");
    }

    const diffs = await diffSandboxWorkspace(root, copy);
    const result = await reviewedApply(root, copy, { onlyPaths: ["NODE_MODULES/dep/index.js", "d/notes.txt"] });

    expect(diffs.map((entry) => entry.path)).toEqual(["d/notes.txt"]);
    expect(result.applied).toEqual(["d/notes.txt"]);
    const nodeModules = await lstat(join(root, "node_modules", "dep", "index.js"));
    expect(nodeModules.isFile()).toBe(true);
    expect(await readFile(join(root, "node_modules", "dep", "index.js"), "utf8")).toBe("module.exports = 'real';\n");
  });
});
