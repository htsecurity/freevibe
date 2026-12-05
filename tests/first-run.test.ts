import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectFolder } from "../src/app/trust.js";
import { readAppState, trustProject } from "../src/app/app-state.js";
import { isFirstRun } from "../src/commands/home.js";
import { loadRuntime } from "../src/lib/runtime.js";

let base: string;
let home: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "freevibe-first-run-")));
  home = path.join(base, "profile");
  vi.stubEnv("FREEVIBE_HOME", home);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

describe("first run", () => {
  it("counts keyless Kilo as ready", async () => {
    const runtime = await loadRuntime();
    expect(isFirstRun({ ...runtime, keys: {} })).toBe(false);
  });

  it("canonicalizes trust and keeps privacy acknowledgment explicit", async () => {
    const root = path.join(base, "project");
    await mkdir(root);
    expect(await inspectFolder(root)).toMatchObject({ root, kind: "normal" });
    expect(await readAppState()).toMatchObject({ privacyAck: false, trustedFolders: {} });
    await trustProject(root);
    expect(await readAppState()).toMatchObject({ privacyAck: true, trustedFolders: { [root]: true } });
  });

  it("refuses work copies, local configuration, and protected paths", async () => {
    const candidates = [
      [path.join(home, "inside"), "inside-freevibe-home"],
      [path.join(`${home}-work`, "copy"), "inside-work-root"],
      [path.join(base, ".ssh", "nested"), "protected-root"],
    ];
    for (const [folder, reason] of candidates) {
      if (!folder) throw new Error("missing test folder");
      await mkdir(folder, { recursive: true });
      expect(await inspectFolder(folder)).toMatchObject({ kind: "refused", reason });
    }
  });

  it.skipIf(process.platform === "win32")("refuses a symlink into the work root", async () => {
    const copy = path.join(`${home}-work`, "copy");
    const alias = path.join(base, "alias");
    await mkdir(copy, { recursive: true });
    await symlink(copy, alias, "dir");
    expect(await inspectFolder(alias)).toMatchObject({ kind: "refused", reason: "inside-work-root" });
  });

  it("refuses an enclosing folder for unattended use", async () => {
    expect(await inspectFolder(base, true)).toMatchObject({ kind: "refused", reason: "inside-freevibe-home" });
    expect(await inspectFolder(base)).toMatchObject({ kind: "normal" });
  });
});
