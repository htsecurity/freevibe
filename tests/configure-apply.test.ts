import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyFile, applyFiles, ConfigChangedError } from "../src/configure/apply.js";
import { findTarget } from "../src/configure/registry.js";
import type { Target } from "../src/configure/types.js";
import { planWith, testCtx } from "./configure-helpers.js";

const isWindows = process.platform === "win32";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "freevibe-apply-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const backups = async (folder: string): Promise<string[]> => (await readdir(folder)).filter((name) => name.includes(".freevibe-backup-"));

function target(id: string): Target {
  const found = findTarget(id);
  if (!found) throw new Error(`no target ${id}`);
  return found;
}

describe.skipIf(isWindows)("a symlinked config (dotfiles)", () => {
  it("writes through the link, keeps the link, its mode and a backup of the old content", async () => {
    const dotfiles = join(dir, "dotfiles");
    const config = join(dir, "config");
    await mkdir(dotfiles);
    await mkdir(config);
    const real = join(dotfiles, "opencode.json");
    const link = join(config, "opencode.json");
    const before = '{"theme": "dark"}\n';
    await writeFile(real, before);
    await chmod(real, 0o640);
    await symlink(real, link);

    const outcome = await applyFile({ path: link, before, after: '{\n  "theme": "dark",\n  "model": "freevibe/coder"\n}\n', sensitive: false });

    expect(outcome).toMatchObject({ result: "updated", mode: 0o640, writtenTo: await realpath(real) });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toContain("freevibe/coder");
    expect((await stat(real)).mode & 0o777).toBe(0o640);
    const saved = await backups(config);
    expect(saved).toHaveLength(1);
    expect(await readFile(join(config, saved[0] ?? ""), "utf8")).toBe(before);
    expect(await backups(dotfiles)).toEqual([]);
  });

  it.each([
    ["absolute", (real: string): string => real],
    ["relative", (): string => join("..", "dotfiles", "nested", "opencode.json")],
  ])("follows a dangling %s link: the file is created where it points and the link is kept", async (_label, linkText) => {
    const config = join(dir, "config");
    await mkdir(config);
    const real = join(dir, "dotfiles", "nested", "opencode.json");
    const link = join(config, "opencode.json");
    await symlink(linkText(real), link);

    const outcome = await applyFile({ path: link, before: undefined, after: '{"model": "freevibe/coder"}\n', sensitive: true });

    expect(outcome).toMatchObject({ result: "created", mode: 0o600 });
    expect(outcome.result === "created" ? await realpath(outcome.writtenTo ?? "") : "").toBe(await realpath(real));
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toContain("freevibe/coder");
    expect((await stat(real)).mode & 0o777).toBe(0o600);
  });
});

describe.skipIf(isWindows)("a file that holds the token", () => {
  it("loses group and other access when it was readable by them, and so does its backup", async () => {
    const path = join(dir, "crushrc");
    await writeFile(path, "alias x=y\n");
    await chmod(path, 0o644);

    const outcome = await applyFile({ path, before: "alias x=y\n", after: "alias x=y\nprovider add freevibe --api-key 'fv-local-x'\n", sensitive: true });

    expect(outcome).toMatchObject({ result: "updated", mode: 0o600, tightenedFrom: 0o644 });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const [backup] = await backups(dir);
    expect((await stat(join(dir, backup ?? ""))).mode & 0o777).toBe(0o600);
  });

  it("keeps a mode that is already private, and files without the token keep theirs", async () => {
    const secret = join(dir, "secret.json");
    const plain = join(dir, "plain.json");
    await writeFile(secret, "{}\n");
    await writeFile(plain, "{}\n");
    await chmod(secret, 0o600);
    await chmod(plain, 0o644);

    const kept = await applyFile({ path: secret, before: "{}\n", after: '{"a": 1}\n', sensitive: true });
    expect(kept).toMatchObject({ result: "updated", mode: 0o600 });
    expect(kept).not.toHaveProperty("tightenedFrom");
    expect(await applyFile({ path: plain, before: "{}\n", after: '{"a": 1}\n', sensitive: false })).toMatchObject({ mode: 0o644 });
    expect((await stat(plain)).mode & 0o777).toBe(0o644);
  });
});

describe("a file edited while the confirm prompt was open", () => {
  /**
   * The opencode.json path exactly as the plan spells it. testCtx's platform is "linux", so the target
   * joins with `/` after a native home: on Windows `C:\…\home\.config/opencode/opencode.json`, which a
   * native join() does not match (Windows CI: the snapshot lookup missed and the write was refused).
   */
  const opencodeSetup = () => {
    const home = join(dir, "home");
    const ctx = testCtx({ home, env: { XDG_CONFIG_HOME: join(home, ".config") } });
    const file = target("opencode").inputs(ctx).find((input) => input.endsWith("opencode.json")) ?? "";
    return { home, ctx, file };
  };
  const plannedPaths = (plan: { readonly files: readonly { readonly path: string }[] }): string[] => plan.files.map((planned) => planned.path);

  it("is not overwritten: applyFiles stops with ConfigChangedError and writes no backup", async () => {
    const { home, ctx, file } = opencodeSetup();
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(file, '{"theme": "dark"}\n');
    const plan = planWith(target("opencode"), ctx, { [file]: '{"theme": "dark"}\n' });
    expect(plannedPaths(plan)).toContain(file);

    const edited = '{"theme": "dark", "autoupdate": true}\n';
    await writeFile(file, edited);

    await expect(applyFiles(plan.files)).rejects.toBeInstanceOf(ConfigChangedError);
    expect(await readFile(file, "utf8")).toBe(edited);
    expect(await backups(join(home, ".config", "opencode"))).toEqual([]);
  });

  it("a file created meanwhile also stops the write", async () => {
    const { home, ctx, file } = opencodeSetup();
    const plan = planWith(target("opencode"), ctx);
    expect(plannedPaths(plan)).toContain(file);
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(file, '{"theme": "light"}\n');

    await expect(applyFiles(plan.files)).rejects.toBeInstanceOf(ConfigChangedError);
    expect(await readFile(file, "utf8")).toBe('{"theme": "light"}\n');
  });

  it("an untouched file is written normally", async () => {
    const { home, ctx, file } = opencodeSetup();
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(file, '{"theme": "dark"}\n');
    const plan = planWith(target("opencode"), ctx, { [file]: '{"theme": "dark"}\n' });
    expect(plannedPaths(plan)).toContain(file);

    const [outcome] = await applyFiles(plan.files);
    expect(outcome?.result).toBe("updated");
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ theme: "dark", model: "freevibe/coder" });
  });
});
