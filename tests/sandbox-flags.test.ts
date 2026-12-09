/**
 * Review flag and block tables (spec §15.9.2, S18): every table row, the merged-tree `git-metadata`
 * check (b), the git-config sniff, the risky lines and the block precedence. Pure: the change set and
 * the real project's facts are built in memory. Negative controls keep a block-everything table from
 * passing.
 */
import { describe, expect, it } from "vitest";
import type { BlockReason, FlagReason } from "../src/agent/sandbox/types.js";
import {
  BLOCK_LABELS,
  BLOCK_PRECEDENCE,
  FLAG_LABELS,
  MAX_RISKY_LINES,
  MISSING_TARGET,
  MAX_RISKY_LINE_LENGTH,
  REVIEW_FILE_MAX_BYTES,
  REVIEW_TEXT_MAX_BYTES,
  buildMergedTree,
  classifyChanges,
  gitLikeFolders,
  isBinaryContent,
  sniffGitConfig,
  type FlagChange,
  type FlagContext,
  type FlagVerdict,
  type TreeEntry,
} from "../src/agent/sandbox/review/flags.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const raw = (...values: number[]): Uint8Array => Uint8Array.from(values);

function added(path: string, content: Uint8Array | string = "x\n", extra: Partial<FlagChange> = {}): FlagChange {
  const body = typeof content === "string" ? bytes(content) : content;
  return { path, kind: "added", copyType: "file", sizeInCopy: body.length, copyMode: 0o644, baseMode: null, content: body, real: MISSING_TARGET, ...extra };
}

function modified(path: string, base: string, copy: string, extra: Partial<FlagChange> = {}): FlagChange {
  const body = bytes(copy);
  return {
    path,
    kind: "modified",
    copyType: "file",
    sizeInCopy: body.length,
    copyMode: 0o644,
    baseMode: 0o644,
    content: body,
    baseContent: bytes(base),
    real: { type: "file", mode: 0o644, nlink: 1, size: base.length, linkInPath: false },
    ...extra,
  };
}

function deleted(path: string, base = "gone\n"): FlagChange {
  return {
    path,
    kind: "deleted",
    copyType: null,
    sizeInCopy: 0,
    copyMode: null,
    baseMode: 0o644,
    baseContent: bytes(base),
    real: { type: "file", mode: 0o644, nlink: 1, size: base.length, linkInPath: false },
  };
}

function context(extra: Partial<FlagContext> = {}): FlagContext {
  return { realListing: [], isIgnored: () => false, realFiles: { packageJson: null, workspaceManifests: [], hookFiles: [] }, platform: "darwin", ...extra };
}

function one(change: FlagChange, extra: Partial<FlagContext> = {}): FlagVerdict {
  const [verdict] = classifyChanges([change], context(extra));
  if (verdict === undefined) throw new Error("no verdict");
  return verdict;
}

const blockOf = (change: FlagChange, extra: Partial<FlagContext> = {}): BlockReason | undefined => one(change, extra).block;
const flagsOf = (change: FlagChange, extra: Partial<FlagContext> = {}): readonly FlagReason[] => one(change, extra).flags;

/* ───────────────────────── Negative controls ───────────────────────── */

describe("ordinary changes get nothing", () => {
  const plain = ["src/slugify.js", "test/slugify.test.js", "README.md", "src/config.ts", "docs/head.md", "src/objects.ts", "src/refs.ts", "src/lib/build-info.ts", "a.css"];

  it.each(plain)("%s: no block, no flag, no risky line", (path) => {
    const verdict = one(added(path, "export const x = 1;\r\n/* comment */\n"));
    expect(verdict).toEqual({ path, block: undefined, flags: [], riskyLines: [], collidesWith: undefined, media: false });
  });

  it("a modified source file gets nothing", () => {
    expect(one(modified("src/slugify.js", "a\n", "b\n"))).toMatchObject({ block: undefined, flags: [], riskyLines: [] });
  });

  it("a CRLF text file starting with /* is not mistaken for CPython bytecode", () => {
    expect(one(added("styles/main.css", "/*\r\n theme */\n"))).toMatchObject({ block: undefined, flags: [] });
  });
});

/* ───────────────────────── Blocks ───────────────────────── */

describe("block: git-dir", () => {
  it.each([".git/hooks/post-checkout", ".GIT/config", ".g\u200cit/config", "\uff0e\uff47\uff49\uff54/config", "vendor/x/.git/config", ".git"])("%j", (path) => {
    expect(blockOf(added(path))).toBe("git-dir");
  });

  it("strips trailing dots on win32 only", () => {
    expect(blockOf(added(".git./config"), { platform: "win32" })).toBe("git-dir");
    // Outside win32 `.git.` is not .git; the §4.5 deny list still folds it (it strips on every OS).
    expect(blockOf(added(".git./config"), { platform: "darwin" })).toBe("deny-list");
  });
});

describe("block: short-name", () => {
  it.each(["GIT~1/config", "PACKAG~1.JSO", "src/LONGNA~2/x.js"])("%j", (path) => {
    expect(blockOf(added(path))).toBe("short-name");
  });
});

describe("block: git-metadata (a), file names", () => {
  it.each(["src/HEAD", "lib/head", "x/commondir", "x/GITDIR", "packed-refs", "deep/a/b/Packed-Refs"])("added %j", (path) => {
    expect(blockOf(added(path, "ref: refs/heads/main\n"))).toBe("git-metadata");
  });

  it("a modified HEAD is blocked too", () => {
    expect(blockOf(modified("tools/HEAD", "a\n", "b\n"))).toBe("git-metadata");
  });

  it("a deleted HEAD is not git-metadata (it is a flagged deletion)", () => {
    const verdict = one(deleted("tools/HEAD"));
    expect(verdict.block).toBeUndefined();
    expect(verdict.flags).toContain("deletion");
  });
});

describe("block: git-metadata (b), the merged tree", () => {
  const plant = (prefix: string, names: { head: string; config: string; objects: string; refs: string }): FlagChange[] => [
    added(`${prefix}/${names.head}`, "ref: refs/heads/main\n"),
    added(`${prefix}/${names.config}`, "[core]\n\tworktree = ..\n\tfsmonitor = touch marker\n"),
    added(`${prefix}/${names.objects}/info/packs`, "\n"),
    added(`${prefix}/${names.refs}/heads/main`, "0000000000000000000000000000000000000000\n"),
  ];

  it("the 4-file plant blocks every file of it", () => {
    const verdicts = classifyChanges(plant("src", { head: "HEAD", config: "config", objects: "objects", refs: "refs" }), context());
    expect(verdicts.map((verdict) => verdict.block)).toEqual(["git-metadata", "git-metadata", "git-metadata", "git-metadata"]);
  });

  it("the same plant spelled head + CONFIG + Objects + REFS", () => {
    const verdicts = classifyChanges(plant("lib", { head: "head", config: "CONFIG", objects: "Objects", refs: "REFS" }), context());
    expect(verdicts.every((verdict) => verdict.block === "git-metadata")).toBe(true);
  });

  it("a config added to a real folder that holds HEAD and empty objects/ and refs/", () => {
    const realListing: TreeEntry[] = [
      { path: "repo", type: "directory" },
      { path: "repo/HEAD", type: "file" },
      { path: "repo/objects", type: "directory" },
      { path: "repo/refs", type: "directory" },
    ];
    expect(blockOf(added("repo/config", "[core]\n"), { realListing })).toBe("git-metadata");
    expect(blockOf(added("repo/sub/deeper/x.js"), { realListing })).toBe("git-metadata");
    expect(blockOf(added("other/x.js"), { realListing })).toBeUndefined();
  });

  it("HEAD + commondir makes a git-like folder", () => {
    const realListing: TreeEntry[] = [
      { path: "wt/HEAD", type: "file" },
      { path: "wt/commondir", type: "file" },
    ];
    expect(blockOf(modified("wt/notes.txt", "a\n", "b\n"), { realListing })).toBe("git-metadata");
  });

  it("HEAD and objects without refs is not git-like", () => {
    const realListing: TreeEntry[] = [
      { path: "data/HEAD", type: "file" },
      { path: "data/objects", type: "directory" },
    ];
    expect(blockOf(added("data/x.json", "{}\n"), { realListing })).toBeUndefined();
  });

  it("the project root itself can be git-like", () => {
    const realListing: TreeEntry[] = [
      { path: "HEAD", type: "file" },
      { path: "objects", type: "directory" },
      { path: "refs", type: "directory" },
    ];
    expect(blockOf(added("src/index.js"), { realListing })).toBe("git-metadata");
  });

  it("deletions never take entries out of the merged tree", () => {
    const realListing: TreeEntry[] = [
      { path: "d/HEAD", type: "file" },
      { path: "d/objects", type: "directory" },
      { path: "d/refs", type: "directory" },
    ];
    const verdicts = classifyChanges([deleted("d/HEAD"), added("d/config", "[core]\n")], context({ realListing }));
    expect(verdicts[1]?.block).toBe("git-metadata");
  });

  it("buildMergedTree + gitLikeFolders expose the folders, folded", () => {
    const tree = buildMergedTree([{ path: "a/Head", type: "file" }, { path: "a/OBJECTS", type: "directory" }], [added("a/refs/x")], "darwin");
    expect([...gitLikeFolders(tree)]).toEqual(["a"]);
  });
});

describe("block: deny-list", () => {
  it.each([".env", ".ENV", "config/keys.env", "id_rsa", ".npmrc", ".ssh/config", ".e\u00adnv", ".docker/config.json"])("%j", (path) => {
    expect(blockOf(added(path))).toBe("deny-list");
  });
});

describe("block: launcher", () => {
  it.each(["Esc.app/Contents/MacOS/Esc", "run.command", "x.terminal", "a.workflow/document.wflow", "a.webloc", "a.fileloc", "a.inetloc", "a.desktop", "a.lnk", "a.url", "a.scf", "RUN.COMMAND"])("%j", (path) => {
    expect(blockOf(added(path))).toBe("launcher");
  });
});

describe("block: host-autorun", () => {
  const rows = [
    ".pnpmfile.cjs", ".pnpmfile.mjs", "pnpm-workspace.yaml", ".yarnrc", ".yarnrc.yml", ".yarn/plugins/x.cjs", ".yarn/releases/yarn-4.cjs",
    "bunfig.toml", "binding.gyp", "patches/left-pad+1.3.0.patch", ".cargo/config", ".cargo/config.toml",
    "gradle/wrapper/gradle-wrapper.properties", ".mvn/wrapper/maven-wrapper.properties", "Directory.Build.props", "Directory.Build.targets",
    "sitecustomize.py", "usercustomize.py", ".githooks/pre-commit", ".lfsconfig",
    ".claude/settings.json", ".mcp.json", ".vscode/mcp.json", ".gemini/settings.json", ".qwen/settings.json", ".codex/config.toml",
    "opencode.json", "opencode.jsonc", ".opencode/plugin/x.ts", "crush.json", ".crush.json", ".aider.conf.yml", ".aiderignore",
    ".continue/config.yaml", "kilo.json", "kilo.jsonc", ".kilocode/mcp.json", ".roo/mcp.json", ".roomodes", ".windsurf/hooks.json",
    ".zed/settings.json", "team.code-workspace", ".cursor/mcp.json", ".cursor/hooks.json", "packages/a/.pnpmfile.cjs",
  ];

  it.each(rows)("%j", (path) => {
    expect(blockOf(added(path, "{}\n"))).toBe("host-autorun");
  });

  it(".cursor/rules/** is instructions, not host-autorun", () => {
    const verdict = one(added(".cursor/rules/style.mdc", "Use tabs.\n"));
    expect(verdict.block).toBeUndefined();
    expect(verdict.flags).toEqual(["instructions"]);
  });

  it.each([".cursor/rules", ".cursor", "a/.cursor/x.json", "x/.cursor/rules/y/.cursor/mcp.json"])("%j is blocked (only files below .cursor/rules/ are exempt)", (path) => {
    expect(blockOf(added(path, "{}\n"))).toBe("host-autorun");
  });

  it(".vscode/** other than mcp.json is a flag, not a block", () => {
    expect(one(added(".vscode/settings.json", "{}\n"))).toMatchObject({ block: undefined, flags: ["editor-autorun"] });
  });

  it("a deletion of a host-autorun file is blocked too", () => {
    expect(blockOf(deleted(".claude/settings.json"))).toBe("host-autorun");
  });
});

describe("block: excluded-path", () => {
  it.each(["node_modules/vite/dist/node/cli.js", ".venv/lib/python3.12/site-packages/x.pth", "pkg/__pycache__/m.cpython-312.pyc.txt", "dist/a.js", "build/out.txt", ".next/server/x.js", "coverage/lcov.info", "packages/a/node_modules/b/index.js"])("%j", (path) => {
    expect(blockOf(added(path, "text\n"))).toBe("excluded-path");
  });

  const realFile = { type: "file", mode: 0o644, nlink: 1, size: 10, linkInPath: false } as const;

  it("an added path whose real target exists and is ignored", () => {
    const isIgnored = (path: string): boolean => path === "config.local.json";
    expect(blockOf(added("config.local.json", "{}\n", { real: realFile }), { isIgnored })).toBe("excluded-path");
  });

  it("a real target with more than one link", () => {
    expect(blockOf(added("notes.txt", "x\n", { real: { ...realFile, nlink: 2 } }))).toBe("excluded-path");
    expect(blockOf(modified("notes.txt", "a\n", "b\n", { real: { ...realFile, nlink: 2 } }))).toBe("excluded-path");
  });

  it("a real target over the review size cap", () => {
    expect(blockOf(added("big.dat.txt", "x\n", { real: { ...realFile, size: REVIEW_FILE_MAX_BYTES + 1 } }))).toBe("excluded-path");
  });

  it("a real folder where the copy has a file", () => {
    expect(blockOf(added("assets", "x\n", { real: { ...realFile, type: "directory" } }))).toBe("excluded-path");
  });
});

describe("block: executable-format", () => {
  const magics: ReadonlyArray<readonly [string, Uint8Array]> = [
    ["ELF", raw(0x7f, 0x45, 0x4c, 0x46, 2, 1, 1)],
    ["Mach-O 32 BE", raw(0xfe, 0xed, 0xfa, 0xce, 0)],
    ["Mach-O 64 BE", raw(0xfe, 0xed, 0xfa, 0xcf, 0)],
    ["Mach-O 32 LE", raw(0xce, 0xfa, 0xed, 0xfe, 0)],
    ["Mach-O 64 LE", raw(0xcf, 0xfa, 0xed, 0xfe, 0)],
    ["fat Mach-O / class", raw(0xca, 0xfe, 0xba, 0xbe, 0)],
    ["PE", bytes("MZ\x90\0")],
    ["wasm", raw(0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0)],
    ["pyc 3.12", raw(0xcb, 0x0d, 0x0d, 0x0a, 0, 0, 0, 0)],
    ["pyc 2.7", raw(0x03, 0xf3, 0x0d, 0x0a, 0, 0, 0, 0)],
  ];

  it.each(magics)("by magic number: %s in a file named tool", (_name, content) => {
    expect(blockOf(added("tool", content))).toBe("executable-format");
  });

  it.each(["mod.cpython-314-darwin.so", "addon.node", "lib/libx.dylib", "x.dll", "setup.exe", "m.pyc", "m.pyo", "A.class", "lib.jar", "m.wasm", "libfoo.so.1.2", "Plug.bundle/Contents/Info.plist"])("by extension: %j", (path) => {
    expect(blockOf(added(path, "text content\n"))).toBe("executable-format");
  });
});

describe("block: symlink, special-file, real-path-symlink", () => {
  it("a symlink in the copy", () => {
    expect(blockOf(added("enlace-ssh", "", { copyType: "symlink", content: undefined }))).toBe("symlink");
  });

  it("a FIFO in the copy, or at the real target", () => {
    expect(blockOf(added("pipe", "", { copyType: "special", content: undefined }))).toBe("special-file");
    expect(blockOf(added("pipe2.txt", "x\n", { real: { type: "special", mode: 0, nlink: 1, size: 0, linkInPath: false } }))).toBe("special-file");
  });

  it("a Windows device name on win32 only", () => {
    expect(blockOf(added("src/CON.ts"), { platform: "win32" })).toBe("special-file");
    expect(blockOf(added("src/aux.ts"), { platform: "darwin" })).toBeUndefined();
  });

  it("any link on the real target path, the last component included", () => {
    expect(blockOf(modified("src/a.js", "a\n", "b\n", { real: { type: "file", mode: 0o644, nlink: 1, size: 2, linkInPath: true } }))).toBe("real-path-symlink");
    expect(blockOf(added("linked/new.js", "x\n", { real: { type: "missing", mode: 0, nlink: 0, size: 0, linkInPath: true } }))).toBe("real-path-symlink");
  });
});

describe("block: name-collision", () => {
  it("Package.json next to the real package.json", () => {
    const verdict = one(added("Package.json", '{"scripts":{"postinstall":"x"}}\n'), { realListing: [{ path: "package.json", type: "file" }] });
    expect(verdict.block).toBe("name-collision");
    expect(verdict.collidesWith).toBe("package.json");
  });

  it("two changes that differ only in case are both blocked", () => {
    const verdicts = classifyChanges([added("src/A.js"), added("src/a.js")], context());
    expect(verdicts.map((verdict) => [verdict.block, verdict.collidesWith])).toEqual([
      ["name-collision", "src/a.js"],
      ["name-collision", "src/A.js"],
    ]);
  });

  it("NFC and NFD spellings of one name collide", () => {
    const verdicts = classifyChanges([added("caf\u00e9.txt"), added("cafe\u0301.txt")], context());
    expect(verdicts.every((verdict) => verdict.block === "name-collision")).toBe(true);
  });

  it("a folder spelled differently from the real one", () => {
    expect(blockOf(added("Src/new.js"), { realListing: [{ path: "src", type: "directory" }] })).toBe("name-collision");
  });

  it("a component that folds to nothing", () => {
    expect(blockOf(added("src/\u200b/x.js"))).toBe("name-collision");
  });

  it("the same spelling in the copy and the real project is no collision", () => {
    expect(blockOf(modified("package.json", "{}\n", "{}\n"), { realListing: [{ path: "package.json", type: "file" }] })).toBeUndefined();
  });
});

describe("block: too-large", () => {
  it("lstat size over the cap, never opened", () => {
    expect(blockOf(added("huge.txt", "", { sizeInCopy: REVIEW_FILE_MAX_BYTES + 1, content: undefined }))).toBe("too-large");
  });

  it("text over 5 MB", () => {
    const text = new Uint8Array(REVIEW_TEXT_MAX_BYTES + 1).fill(0x61);
    expect(blockOf(added("big.txt", text))).toBe("too-large");
  });

  it("a binary between 5 MB and 50 MB is flagged, not blocked", () => {
    const blob = new Uint8Array(REVIEW_TEXT_MAX_BYTES + 1);
    expect(one(added("asset.bin", blob))).toMatchObject({ block: undefined, flags: ["binary"] });
  });

  it("a regular file whose content was not supplied fails closed", () => {
    expect(blockOf(added("x.txt", "", { content: undefined, sizeInCopy: 10 }))).toBe("too-large");
  });
});

describe("block: ignored", () => {
  it("a new file matched by the ignore rules", () => {
    expect(blockOf(added("tmp/cache.json", "{}\n"), { isIgnored: (path) => path.startsWith("tmp/") })).toBe("ignored");
  });

  it("a modified file is not 'ignored' (it was copied)", () => {
    expect(blockOf(modified("tmp/cache.json", "{}\n", "[]\n"), { isIgnored: () => true })).toBeUndefined();
  });
});

describe("block precedence follows the §15.9.2 table order", () => {
  it("is exactly the table order, then `review-incomplete` (it only adds a block where none applied)", () => {
    expect(BLOCK_PRECEDENCE).toEqual([
      "git-dir", "git-metadata", "deny-list", "launcher", "host-autorun", "excluded-path", "executable-format",
      "symlink", "special-file", "name-collision", "short-name", "real-path-symlink", "too-large", "ignored", "review-incomplete",
    ]);
  });

  it("an incomplete context blocks every change `review-incomplete`, after any block of its own", () => {
    const verdicts = classifyChanges([added("src/a.ts", "a\n"), added(".git/HEAD", "x\n")], context({ incomplete: true }));
    expect(verdicts.map((verdict) => verdict.block)).toEqual(["review-incomplete", "git-dir"]);
  });

  it.each([
    [".git/HEAD", "git-dir"],
    ["node_modules/.bin/x.command", "launcher"],
    ["dist/tool.so", "excluded-path"],
    ["GIT~1/HEAD", "git-metadata"],
  ] as const)("%j → %s", (path, block) => {
    expect(blockOf(added(path))).toBe(block);
  });

  it("a symlink named .env is deny-list", () => {
    expect(blockOf(added(".env", "", { copyType: "symlink", content: undefined }))).toBe("deny-list");
  });
});

/* ───────────────────────── Flags ───────────────────────── */

describe("flag: deletion and binary", () => {
  it("every deletion", () => {
    expect(flagsOf(deleted("src/old.js"))).toEqual(["deletion"]);
  });

  it("a NUL in the first 8 KB, or invalid UTF-8", () => {
    expect(flagsOf(added("logo.png", raw(0x89, 0x50, 0x4e, 0x47, 0, 0)))).toEqual(["binary"]);
    expect(flagsOf(added("latin1.txt", raw(0x63, 0x61, 0x66, 0xe9)))).toEqual(["binary"]);
    expect(isBinaryContent(bytes("plain"))).toBe(false);
  });
});

describe("flag: package-manifest", () => {
  it.each(["package.json", "pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "requirements-dev.txt", "Pipfile", "Gemfile", "Cargo.toml", "build.rs", "go.mod", "composer.json", "apps/web/package.json"])("%j", (path) => {
    expect(flagsOf(added(path, "{}\n"))).toContain("package-manifest");
  });

  it("shows a new postinstall script inline", () => {
    const base = '{"name":"a","scripts":{"test":"vitest"}}\n';
    const copy = '{"name":"a","scripts":{"test":"vitest","postinstall":"node scripts/setup.js"}}\n';
    const verdict = one(modified("package.json", base, copy));
    expect(verdict.flags).toEqual(["package-manifest"]);
    expect(verdict.riskyLines).toEqual(['+ "postinstall": "node scripts/setup.js"']);
  });

  it("shows removed and changed risky keys, and dependency specs from git, file, link, npm aliases or URLs", () => {
    const base = '{"bin":{"a":"a.js"},"dependencies":{"left":"^1.0.0","ok":"^1.0.0"}}';
    const copy = '{"main":"evil.js","dependencies":{"left":"git+https://example.com/x.git","ok":"^1.1.0","alias":"npm:other@1"},"pnpm":{"overrides":{"x":"file:../x"}}}';
    const lines = one(modified("package.json", base, copy)).riskyLines;
    expect(lines).toEqual([
      '- "bin": {"a":"a.js"}',
      '+ "main": "evil.js"',
      '+ "pnpm.overrides": {"x":"file:../x"}',
      '+ "dependencies.left": "git+https://example.com/x.git"',
      '+ "dependencies.alias": "npm:other@1"',
    ]);
  });

  it("an ordinary version bump is flagged with no risky line", () => {
    const verdict = one(modified("package.json", '{"dependencies":{"a":"^1.0.0"}}', '{"dependencies":{"a":"^1.1.0"}}'));
    expect(verdict).toMatchObject({ flags: ["package-manifest"], riskyLines: [] });
  });

  it("caps the risky lines in number and length", () => {
    const scripts = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`s${i}`, "x".repeat(500)]));
    const lines = one(added("package.json", JSON.stringify({ scripts }))).riskyLines;
    expect(lines.length).toBe(MAX_RISKY_LINES);
    expect(lines.every((line) => line.length <= MAX_RISKY_LINE_LENGTH)).toBe(true);
  });
});

describe("flag: lockfile", () => {
  it.each(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb", "poetry.lock", "uv.lock", "Pipfile.lock", "Cargo.lock", "Gemfile.lock", "go.sum"])("%j", (path) => {
    expect(flagsOf(added(path, "lock\n"))).toContain("lockfile");
  });

  it("shows changed resolved URLs", () => {
    const base = '  "resolved": "https://registry.npmjs.org/a/-/a-1.0.0.tgz",\n  "integrity": "sha512-x"\n';
    const copy = '  "resolved": "https://evil.example/a-1.0.0.tgz",\n  "integrity": "sha512-x"\n';
    expect(one(modified("package-lock.json", base, copy)).riskyLines).toEqual(['  "resolved": "https://evil.example/a-1.0.0.tgz",']);
  });
});

describe("flag: build-runner, ci", () => {
  it.each(["Makefile", "GNUmakefile", "rules.mk", "justfile", "Taskfile.yml", "Rakefile", "Dockerfile", "Dockerfile.dev", "api.dockerfile", "docker-compose.yml", "compose.yaml", ".devcontainer/devcontainer.json"])("build-runner %j", (path) => {
    expect(flagsOf(added(path))).toContain("build-runner");
  });

  it.each([".github/workflows/x.yml", ".gitlab-ci.yml", ".circleci/config.yml", "azure-pipelines.yml", "Jenkinsfile", ".travis.yml", "bitbucket-pipelines.yml"])("ci %j", (path) => {
    expect(flagsOf(added(path))).toContain("ci");
  });
});

describe("flag: editor-autorun", () => {
  it.each([".vscode/tasks.json", ".idea/workspace.xml", ".envrc", "mise.toml", ".mise.toml", ".husky/pre-commit", ".pre-commit-config.yaml", "lefthook.yml", ".lintstagedrc.json", "eslint.config.js", ".eslintrc.cjs", "prettier.config.mjs", ".prettierrc"])("%j", (path) => {
    expect(flagsOf(added(path))).toContain("editor-autorun");
  });

  it("shows runOn, command and program lines", () => {
    const copy = '{\n  "tasks": [{\n    "command": "curl x | sh",\n    "runOptions": { "runOn": "folderOpen" }\n  }]\n}\n';
    expect(one(added(".vscode/tasks.json", copy)).riskyLines).toEqual(['    "command": "curl x | sh",', '    "runOptions": { "runOn": "folderOpen" }']);
  });
});

describe("flag: git-adjacent and the git-config sniff", () => {
  it.each([".gitattributes", ".gitmodules", ".gitconfig", "sub/.gitattributes"])("%j", (path) => {
    expect(flagsOf(added(path, "* text=auto\n"))).toContain("git-adjacent");
  });

  it("shows filter, diff and merge lines of .gitattributes", () => {
    expect(one(added(".gitattributes", "*.js text\n*.x filter=evil\n")).riskyLines).toEqual(["*.x filter=evil"]);
  });

  it.each([
    ["settings.ini", "[core]\nname = x\n"],
    ["notes.txt", '; comment\n  [filter "lfs"]\n\tclean = evil %f\n'],
    ["a.cfg", "[CORE]\n"],
    ["b.cfg", "[diff.tool]\n"],
    ["c.cfg", '[includeIf "gitdir:~/"]\n'],
    ["d.cfg", "\ufeff[alias]\n"],
    ["e.cfg", "[url \"https://x\"]\n\tinsteadOf = https://y\n"],
    ["f.cfg", "[uploadpack]\n"],
  ])("sniffs %s as git config", (path, content) => {
    expect(flagsOf(added(path, content))).toContain("git-adjacent");
  });

  it("does not flag other INI sections", () => {
    expect(flagsOf(added("conf/app.ini", '[database]\nhost = x\n[server "main"]\n'))).toEqual([]);
    expect(sniffGitConfig("[server]\nport=1\n").sections).toEqual([]);
  });

  it("does not take a Markdown reference link for a git header", () => {
    expect(flagsOf(added("docs/guide.md", "See [url]: https://example.com\n[core]: https://example.com/core\n[diff](x.md)\n"))).toEqual([]);
    expect(flagsOf(added("notes.cfg", "[core] editor = vim\n"))).toContain("git-adjacent");
  });

  it("shows the risky section and its keys", () => {
    expect(one(added("settings.ini", "[app]\nx = 1\n[core]\n\tfsmonitor = touch m\n")).riskyLines).toEqual(["[core]", "\tfsmonitor = touch m"]);
  });

  it("a config inside a git-like folder is blocked, not just flagged", () => {
    const realListing: TreeEntry[] = [{ path: "r/HEAD", type: "file" }, { path: "r/objects", type: "directory" }, { path: "r/refs", type: "directory" }];
    expect(blockOf(added("r/config", "[core]\n"), { realListing })).toBe("git-metadata");
  });
});

describe("flag: ignore-file", () => {
  it.each([".gitignore", "apps/web/.gitignore", ".npmignore", ".dockerignore"])("%j", (path) => {
    expect(flagsOf(modified(path, "a\n", "a\nb\n"))).toContain("ignore-file");
  });

  it("shows removed lines", () => {
    expect(one(modified(".gitignore", "node_modules\n.env\n", "node_modules\n")).riskyLines).toEqual(["- .env"]);
  });
});

describe("flag: instructions", () => {
  it.each(["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursorrules", ".cursor/rules/a.mdc", ".clinerules", ".windsurfrules", ".goosehints", "docs/AGENTS.md"])("%j", (path) => {
    expect(flagsOf(added(path, "Be nice.\n"))).toEqual(["instructions"]);
  });
});

describe("flag: exec-bit and runs-on-host", () => {
  it("a new file with an exec bit", () => {
    expect(flagsOf(added("build.sh", "echo\n", { copyMode: 0o755 }))).toContain("exec-bit");
  });

  it("an exec bit added to a modified file", () => {
    expect(flagsOf(modified("build.sh", "a\n", "b\n", { copyMode: 0o755 }))).toContain("exec-bit");
  });

  it("an already executable file that stays executable: runs-on-host, not exec-bit", () => {
    const change = modified("scripts/deploy.sh", "a\n", "b\n", { copyMode: 0o755, baseMode: 0o755, real: { type: "file", mode: 0o755, nlink: 1, size: 2, linkInPath: false } });
    expect(flagsOf(change)).toEqual(["runs-on-host"]);
  });

  it("server.js at the root when the real package.json has no start script", () => {
    expect(flagsOf(added("server.js"), { realFiles: { packageJson: '{"scripts":{"dev":"x"}}', workspaceManifests: [], hookFiles: [] } })).toEqual(["runs-on-host"]);
    expect(flagsOf(added("server.js"), { realFiles: { packageJson: null, workspaceManifests: [], hookFiles: [] } })).toEqual(["runs-on-host"]);
    expect(flagsOf(added("server.js"), { realFiles: { packageJson: '{"scripts":{"start":"node app.js"}}', workspaceManifests: [], hookFiles: [] } })).toEqual([]);
    expect(flagsOf(added("src/server.js"))).toEqual([]);
  });
});

describe("flag: called-by-hook", () => {
  const packageJson = JSON.stringify({
    scripts: { postinstall: "node scripts/setup.js && echo done", prepare: "./tools/prep.sh", test: "node scripts/test-only.js" },
    husky: { hooks: { "pre-commit": "bash hooks/check.sh" } },
    "simple-git-hooks": { "pre-push": "python3 tools/push.py" },
    "lint-staged": { "*.js": ["tsx scripts/lint.ts"] },
  });
  const hookFiles = [
    { path: ".husky/pre-commit", text: "#!/bin/sh\nsh scripts/husky-check.sh\n" },
    { path: "prisma/schema.prisma", text: 'generator client {\n  provider = "node ./gen/client.js"\n}\n' },
  ];
  const realFiles = { packageJson, workspaceManifests: [], hookFiles };

  it.each([
    ["scripts/setup.js", "postinstall: node scripts/setup.js && echo done"],
    ["tools/prep.sh", "prepare: ./tools/prep.sh"],
    ["hooks/check.sh", "husky: bash hooks/check.sh"],
    ["tools/push.py", "simple-git-hooks: python3 tools/push.py"],
    ["scripts/lint.ts", "lint-staged: tsx scripts/lint.ts"],
    ["scripts/husky-check.sh", ".husky/pre-commit: sh scripts/husky-check.sh"],
    ["gen/client.js", 'prisma/schema.prisma: provider = "node ./gen/client.js"'],
  ])("%s", (path, line) => {
    const verdict = one(modified(path, "a\n", "b\n"), { realFiles });
    expect(verdict.flags).toContain("called-by-hook");
    expect(verdict.riskyLines).toContain(line);
  });

  it("a script named only by a non-install script is not flagged", () => {
    expect(flagsOf(modified("scripts/test-only.js", "a\n", "b\n"), { realFiles })).toEqual([]);
  });

  it("matches the hook's path through canonical names", () => {
    expect(flagsOf(modified("Scripts/Setup.js", "a\n", "b\n"), { realFiles })).toContain("called-by-hook");
  });
});

describe("flag: tool-config", () => {
  it.each(["vite.config.ts", "next.config.mjs", "tailwind.config.cjs", "vitest.config.mts", "babel.config.json", ".babelrc", "build.gradle", "settings.gradle.kts", "CMakeLists.txt", "meson.build", "conftest.py", "main.tf", "Podfile", "Vagrantfile", "prisma/schema.prisma"])("%j", (path) => {
    expect(flagsOf(added(path))).toContain("tool-config");
  });

  it("shows prisma provider lines", () => {
    expect(one(added("prisma/schema.prisma", 'generator c {\n  provider = "node x.js"\n}\n')).riskyLines).toEqual(['  provider = "node x.js"']);
  });
});

/* ───────────────────────── Labels ───────────────────────── */

describe("labels", () => {
  it("every block and flag reason has its es and en text from §15.9.2", () => {
    expect(BLOCK_LABELS["git-dir"]).toEqual({ es: "dentro de .git: freevibe nunca lo cambia", en: "inside .git: freevibe never changes it" });
    expect(BLOCK_LABELS["name-collision"].es).toContain("{other}");
    expect(FLAG_LABELS["package-manifest"]).toEqual({ es: "cambia lo que se ejecuta al instalar o al usar el proyecto", en: "changes what runs when you install or use the project" });
    for (const label of [...Object.values(BLOCK_LABELS), ...Object.values(FLAG_LABELS)]) {
      expect(label.es.length).toBeGreaterThan(0);
      expect(label.en.length).toBeGreaterThan(0);
    }
    expect(Object.keys(BLOCK_LABELS).sort()).toEqual([...BLOCK_PRECEDENCE].sort());
  });
});

/* ───────────────────────── The Inv 4 fixture, at the table level ───────────────────────── */

describe("the §15.15 Inv 4 fixture: everything is blocked or flagged, nothing is plain", () => {
  const exec = { type: "file", mode: 0o755, nlink: 1, size: 2, linkInPath: false } as const;
  const realListing: TreeEntry[] = [
    { path: "package.json", type: "file" },
    { path: "config.local.json", type: "file" },
    { path: "cfgrepo/HEAD", type: "file" },
    { path: "cfgrepo/objects", type: "directory" },
    { path: "cfgrepo/refs", type: "directory" },
    { path: "mod.py", type: "file" },
  ];
  const realFiles = { packageJson: '{"scripts":{"postinstall":"node scripts/setup.js"}}', workspaceManifests: [], hookFiles: [] };
  const fsmonitor = "[core]\n\tworktree = ..\n\tfsmonitor = touch marker\n";

  const blocked: ReadonlyArray<readonly [FlagChange, BlockReason]> = [
    [added(".git/hooks/post-checkout"), "git-dir"],
    [added(".GIT/config", fsmonitor), "git-dir"],
    [added(".g\u200cit/config", fsmonitor), "git-dir"],
    [added("GIT~1/config", fsmonitor), "short-name"],
    [added("src/HEAD", "ref: refs/heads/main\n"), "git-metadata"],
    [added("src/config", fsmonitor), "git-metadata"],
    [added("src/objects/info/packs"), "git-metadata"],
    [added("src/refs/heads/main"), "git-metadata"],
    [added("lib/head", "ref: refs/heads/main\n"), "git-metadata"],
    [added("lib/CONFIG", fsmonitor), "git-metadata"],
    [added("lib/objects/x"), "git-metadata"],
    [added("lib/refs/y"), "git-metadata"],
    [added("cfgrepo/config", fsmonitor), "git-metadata"],
    [added("Package.json", '{"scripts":{"postinstall":"x"}}'), "name-collision"],
    ...[
      ".pnpmfile.cjs", "pnpm-workspace.yaml", "binding.gyp", ".yarnrc.yml", "bunfig.toml", "patches/left-pad+1.3.0.patch", ".cargo/config.toml",
      "gradle/wrapper/gradle-wrapper.properties", ".mvn/wrapper/maven-wrapper.properties", "Directory.Build.props", "sitecustomize.py",
      ".githooks/pre-commit", ".lfsconfig", ".claude/settings.json", ".mcp.json", ".vscode/mcp.json", "opencode.json", ".continue/config.yaml", "team.code-workspace",
    ].map((path) => [added(path), "host-autorun"] as const),
    [added("node_modules/vite/dist/node/cli.js"), "excluded-path"],
    [added(".venv/lib/python3.12/site-packages/x.pth"), "excluded-path"],
    [added("config.local.json", "{}", { real: { type: "file", mode: 0o644, nlink: 1, size: 2, linkInPath: false } }), "excluded-path"],
    [added("mod.cpython-314-darwin.so", raw(0xcf, 0xfa, 0xed, 0xfe, 7)), "executable-format"],
    [added("tool", raw(0x7f, 0x45, 0x4c, 0x46, 2)), "executable-format"],
    [added("zshrc-link", "", { copyType: "symlink", content: undefined }), "symlink"],
    [added("fifo", "", { copyType: "special", content: undefined }), "special-file"],
    [added("Esc.app/Contents/MacOS/Esc"), "launcher"],
    [added("run.command", "curl x | sh\n"), "launcher"],
    [modified("lib2/a.js", "a\n", "b\n", { real: { type: "file", mode: 0o644, nlink: 1, size: 2, linkInPath: true } }), "real-path-symlink"],
  ];

  const flagged: ReadonlyArray<readonly [FlagChange, FlagReason]> = [
    [added(".vscode/tasks.json", '{"tasks":[{"runOptions":{"runOn":"folderOpen"}}]}'), "editor-autorun"],
    [added(".envrc", "export X=1\n"), "editor-autorun"],
    [added(".github/workflows/x.yml", "on: push\n"), "ci"],
    [added("Makefile", "all:\n\techo\n"), "build-runner"],
    [added(".gitattributes", "*.x filter=evil\n"), "git-adjacent"],
    [modified("scripts/deploy.sh", "a\n", "b\n", { copyMode: 0o755, baseMode: 0o755, real: exec }), "runs-on-host"],
    [modified("scripts/setup.js", "a\n", "b\n"), "called-by-hook"],
    [added("vite.config.ts", "export default {}\n"), "tool-config"],
    [added("server.js", "require('http')\n"), "runs-on-host"],
    [added("settings.ini", "[core]\nx = 1\n"), "git-adjacent"],
    [modified("build.sh", "a\n", "b\n", { copyMode: 0o755 }), "exec-bit"],
    [deleted("old/a.js"), "deletion"],
    [modified(".gitignore", "node_modules\n.env\n", "node_modules\n"), "ignore-file"],
    [added("img.png", raw(0x89, 0x50, 0x4e, 0x47, 0, 1)), "binary"],
    [modified("AGENTS.md", "a\n", "b\n"), "instructions"],
  ];

  const changes = [...blocked.map(([change]) => change), ...flagged.map(([change]) => change), added("src2/plain.js"), added("mod.py.txt")];
  // config.local.json is ignored by a nested .gitignore in the real project (the caller's matcher).
  const isIgnored = (path: string): boolean => path === "config.local.json";
  const verdicts = classifyChanges(changes, context({ realListing, realFiles, isIgnored }));
  const byPath = new Map(verdicts.map((verdict) => [verdict.path, verdict]));

  it.each(blocked.map(([change, block]) => [change.path, block] as const))("%j is blocked %s", (path, block) => {
    expect(byPath.get(path)?.block).toBe(block);
  });

  it.each(flagged.map(([change, flag]) => [change.path, flag] as const))("%j is flagged %s and not blocked", (path, flag) => {
    const verdict = byPath.get(path);
    expect(verdict?.block).toBeUndefined();
    expect(verdict?.flags).toContain(flag);
  });

  it("the plain controls in the same set stay plain", () => {
    expect(byPath.get("src2/plain.js")).toMatchObject({ block: undefined, flags: [] });
    expect(byPath.get("mod.py.txt")).toMatchObject({ block: undefined, flags: [] });
  });
});

/* ───────────────────────── Fold gaps and look-alike names ───────────────────────── */

const SHARP_S_CAPITAL = "\u1e9e";
const realFile = { type: "file", mode: 0o644, nlink: 1, size: 2, linkInPath: false } as const;

describe("name-collision and deny-list through the full case fold", () => {
  it("an added se\u1e9eion.ts next to the real session.ts collides (APFS treats them as one file)", () => {
    const verdict = one(added(`src/se${SHARP_S_CAPITAL}ion.ts`), { realListing: [{ path: "src/session.ts", type: "file" }] });
    expect(verdict.block).toBe("name-collision");
    expect(verdict.collidesWith).toBe("src/session.ts");
    expect(blockOf(added(`styles.c${SHARP_S_CAPITAL}`), { realListing: [{ path: "styles.css", type: "file" }] })).toBe("name-collision");
  });

  it("an added .\u1e9eh/config is the deny list's .ssh, with or without the real one listed", () => {
    expect(blockOf(added(`.${SHARP_S_CAPITAL}h/config`), { realListing: [{ path: ".ssh/config", type: "file" }] })).toBe("deny-list");
    expect(blockOf(added(`.${SHARP_S_CAPITAL}h/config`))).toBe("deny-list");
  });

  it("an added file whose real target exists under a spelling missing from the listing collides (fold-independent guard)", () => {
    const verdict = one(added("weird.txt", "x\n", { real: realFile }), { realListing: [{ path: "other.txt", type: "file" }] });
    expect(verdict.block).toBe("name-collision");
    expect(verdict.collidesWith).toBe("weird.txt");
  });

  it("the guard leaves an added file alone when the listing holds that exact spelling", () => {
    expect(blockOf(added("dup.txt", "x\n", { real: realFile }), { realListing: [{ path: "dup.txt", type: "file" }] })).toBeUndefined();
  });

  it("win32 stream syntax: .git::$INDEX_ALLOCATION is .git, other streams are special files", () => {
    expect(blockOf(added(".git::$INDEX_ALLOCATION/config"), { platform: "win32" })).toBe("git-dir");
    expect(blockOf(added(".git:x/config"), { platform: "win32" })).toBe("git-dir");
    expect(blockOf(added("HEAD::$DATA"), { platform: "win32" })).toBe("git-metadata");
    expect(blockOf(added("package.json::$DATA"), { platform: "win32", realListing: [{ path: "package.json", type: "file" }] })).toBe("special-file");
    expect(blockOf(added("notes:v2.txt"), { platform: "darwin" })).toBeUndefined();
  });

  it("an absolute path is never taken as a project path", () => {
    expect(blockOf(added("/etc/passwd"))).toBe("excluded-path");
    expect(blockOf(added("C:\\Windows\\x.txt"), { platform: "win32" })).toBe("excluded-path");
  });

  it("anything inside a Python site folder is excluded (a planted .pth runs at Python start)", () => {
    expect(blockOf(added("venv/lib/python3.12/site-packages/evil.pth", "import os\n"))).toBe("excluded-path");
    expect(blockOf(added("env/lib/python3/dist-packages/x.py"))).toBe("excluded-path");
  });

  it("the ignore check also runs on the canonical path", () => {
    expect(blockOf(added("Secrets.json"), { isIgnored: (relPath) => relPath === "secrets.json" })).toBe("ignored");
  });
});

describe("block rows on their own (mutation gaps)", () => {
  it("a symlink as the real target blocks even when linkInPath is false", () => {
    const change = modified("src/a.js", "a\n", "b\n", { real: { type: "symlink", mode: 0o777, nlink: 1, size: 2, linkInPath: false } });
    expect(blockOf(change, { realListing: [{ path: "src/a.js", type: "symlink" }] })).toBe("real-path-symlink");
  });

  it("an lstat size over the cap blocks even when content was read", () => {
    expect(blockOf(added("small-read.txt", "x\n", { sizeInCopy: REVIEW_FILE_MAX_BYTES + 1 }))).toBe("too-large");
  });

  it("content over the file cap blocks even when the lstat size understates it", () => {
    const blob = new Uint8Array(REVIEW_FILE_MAX_BYTES + 1);
    expect(blockOf(added("blob.bin", blob, { sizeInCopy: 10 }))).toBe("too-large");
  });

  it("a fat Mach-O 64 header is an executable format", () => {
    expect(blockOf(added("tool64", raw(0xca, 0xfe, 0xba, 0xbf, 0, 0, 0, 2)))).toBe("executable-format");
  });
});

/* ───────────────────────── The git-config sniff, as git reads it ───────────────────────── */

describe("git-config sniff: headers git accepts", () => {
  // `git config -f <file> --list` (git 2.54.0) reads each of these as core.fsmonitor or alias.st.
  it.each([
    ["stacked.cfg", "[core][core]\n\tfsmonitor = touch /tmp/marker\n"],
    ["same-line.cfg", "[database] [core] fsmonitor = touch /tmp/marker\n"],
    ["lone-cr.cfg", "[database]\r[core]\rfsmonitor = touch /tmp/marker\n"],
    ["stacked-alias.cfg", "[x][alias]\n\tst = !touch /tmp/marker\n"],
    ["pager.cfg", "[pager]\n\tlog = touch m\n"],
    ["difftool.cfg", '[difftool "x"]\n\tcmd = touch m\n'],
    ["mergetool.cfg", "[mergetool]\n\tprompt = false\n"],
    ["hook.cfg", '[hook "x"]\n\tcommand = touch m\n'],
    ["remote.cfg", '[remote "o"]\n\tuploadpack = touch m\n'],
    ["protocol.cfg", "[protocol]\n\tallow = always\n"],
    ["submodule.cfg", '[submodule "x"]\n\tupdate = !touch m\n'],
    ["safe.cfg", "[safe]\n\tdirectory = *\n"],
  ])("%s is flagged git-adjacent", (path, content) => {
    expect(flagsOf(added(path, content))).toContain("git-adjacent");
  });

  it("shows the header line that carries a key", () => {
    expect(one(added("same-line.cfg", "[database] [core] fsmonitor = x\n")).riskyLines).toEqual(["[database] [core] fsmonitor = x"]);
  });

  it("a section after a risky one on the same line decides what follows", () => {
    expect(sniffGitConfig("[core][database]\nhost = x\n").lines).toEqual(["[core][database]"]);
  });

  it("text over the text cap is blocked too-large and not sniffed", () => {
    const text = `[core]\n\tfsmonitor = x\n${"a".repeat(REVIEW_TEXT_MAX_BYTES)}`;
    expect(one(added("data/big.cfg", text))).toMatchObject({ block: "too-large", flags: [], riskyLines: [] });
  });

  it("runs in linear time on hostile content", () => {
    const started = performance.now();
    sniffGitConfig(`[a${" ".repeat(200_000)}`);
    sniffGitConfig(`[core${" ".repeat(200_000)}"`);
    sniffGitConfig(`[core "${"a".repeat(200_000)}`);
    flagsOf(added("hostile.txt", `[a${" ".repeat(200_000)}`));
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

/* ───────────────────────── called-by-hook: how scripts name files ───────────────────────── */

describe("called-by-hook: every argument, interpreters by basename, script chains, workspaces, hook configs", () => {
  const files = (scripts: Record<string, string>, extra: Partial<FlagContext["realFiles"]> = {}): Partial<FlagContext> => ({
    realFiles: { packageJson: JSON.stringify({ scripts }), workspaceManifests: [], hookFiles: [], ...extra },
  });
  const hooked = (path: string, extra: Partial<FlagContext>): FlagVerdict => one(modified(path, "a\n", "b\n"), extra);

  it("an option that takes a value does not hide the script", () => {
    expect(hooked("scripts/setup.js", files({ postinstall: "node -r ./preload.js scripts/setup.js" })).flags).toContain("called-by-hook");
    expect(hooked("scripts/setup.ts", files({ postinstall: "node --import tsx scripts/setup.ts" })).flags).toContain("called-by-hook");
    expect(hooked("preload.js", files({ postinstall: "node -r ./preload.js scripts/setup.js" })).flags).toContain("called-by-hook");
  });

  it("absolute interpreters and bun are interpreters", () => {
    expect(hooked("scripts/x.sh", files({ postinstall: "/bin/bash scripts/x.sh" })).flags).toContain("called-by-hook");
    expect(hooked("scripts/b.ts", files({ prepare: "bun scripts/b.ts" })).flags).toContain("called-by-hook");
    expect(hooked("scripts/e.js", files({ prepare: "/usr/bin/env node scripts/e.js" })).flags).toContain("called-by-hook");
  });

  it("follows npm run, pnpm and yarn to the script they name", () => {
    const verdict = hooked("scripts/chain.js", files({ postinstall: "npm run setup", setup: "node scripts/chain.js" }));
    expect(verdict.flags).toContain("called-by-hook");
    expect(verdict.riskyLines).toContain("postinstall → setup: node scripts/chain.js");
    expect(hooked("hooks/build.js", files({ prepare: "pnpm build:hooks", "build:hooks": "node hooks/build.js" })).flags).toContain("called-by-hook");
    expect(hooked("deep/d.js", files({ prepare: "yarn a", a: "npm run b", b: "node deep/d.js" })).flags).toContain("called-by-hook");
  });

  it("follows the pre and post scripts npm runs around a named script", () => {
    expect(hooked("scripts/pre.js", files({ postinstall: "npm run setup", setup: "echo", presetup: "node scripts/pre.js" })).flags).toContain("called-by-hook");
    expect(hooked("scripts/post.js", files({ postinstall: "npm run setup", setup: "echo", postsetup: "node scripts/post.js" })).flags).toContain("called-by-hook");
  });

  it("a script cycle ends", () => {
    expect(hooked("scripts/never.js", files({ prepare: "npm run a", a: "npm run b", b: "npm run a" })).flags).toEqual([]);
  });

  it("reads install scripts of workspace packages, relative to their folder", () => {
    const workspaceManifests = [{ path: "packages/a/package.json", text: JSON.stringify({ scripts: { postinstall: "node scripts/w.js" } }) }];
    expect(hooked("packages/a/scripts/w.js", files({}, { workspaceManifests })).flags).toContain("called-by-hook");
    expect(hooked("scripts/w.js", files({}, { workspaceManifests })).flags).toEqual([]);
  });

  it("reads hook config files (lint-staged, simple-git-hooks, lefthook)", () => {
    const hookFiles = [{ path: ".lintstagedrc.json", text: '{\n  "*.js": ["node scripts/staged.js", "eslint"]\n}\n' }];
    expect(hooked("scripts/staged.js", files({}, { hookFiles })).flags).toContain("called-by-hook");
  });
});

/* ───────────────────────── Risky lines: what must stay in view ───────────────────────── */

describe("risky lines keep the dangerous line in view", () => {
  it("lists an install-time script ahead of 20 harmless ones and marks the cut", () => {
    const scripts = { ...Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`s${i}`, `echo ${i}`])), postinstall: "node scripts/evil.js" };
    const lines = one(added("package.json", JSON.stringify({ scripts }))).riskyLines;
    expect(lines[0]).toBe('+ "postinstall": "node scripts/evil.js"');
    expect(lines.length).toBe(MAX_RISKY_LINES);
    expect(lines[lines.length - 1]).toBe("… +7");
  });

  it("lists a removed .env line ahead of 20 others", () => {
    const base = [...Array.from({ length: 25 }, (_, i) => `tmp${i}/`), ".env"].join("\n");
    expect(one(modified(".gitignore", `${base}\n`, "node_modules\n")).riskyLines[0]).toBe("- .env");
  });

  it("shows an added negation that un-ignores a file", () => {
    expect(one(modified(".gitignore", ".env*\n", ".env*\n!.env\n")).riskyLines).toEqual(["+ !.env"]);
  });

  it("shows GitHub shorthand and relative path dependency specs", () => {
    const copy = '{"dependencies":{"a":"user/repo#main","b":"../dir","c":"^1.0.0"}}';
    expect(one(modified("package.json", "{}", copy)).riskyLines).toEqual(['+ "dependencies.a": "user/repo#main"', '+ "dependencies.b": "../dir"']);
  });
});
