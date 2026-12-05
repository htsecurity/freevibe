import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confinePath } from "../src/agent/fs/confine.js";
import {
  PROTECTED_FILE_RESULT,
  PROTECTED_TAG,
  checkDenied,
  createDenyContext,
  deniedByName,
  foldName,
  ENV_SCAN_DEPTH,
  ENV_SCAN_MAX_DIRS,
  isEnvFileName,
  scanProjectEnvFiles,
} from "../src/agent/fs/deny.js";
import { writeFileAtomic } from "../src/lib/fsx.js";
import { freevibePaths, freevibeWorkRoot } from "../src/lib/paths.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

const isWin = process.platform === "win32";
let project: TempProject;

beforeEach(async () => {
  project = await createTempProject({
    ".env": "API_TOKEN=abc123def456ghi\n",
    ".env.example": "API_TOKEN=\n",
    "src/a.ts": "export {};\n",
  });
});

afterEach(async () => {
  await project.cleanup();
});

describe("deniedByName", () => {
  const denied: ReadonlyArray<readonly [string, string]> = [
    [".env", "env-file"],
    [".ENV", "env-file"],
    [".Env.Local", "env-file"],
    [".env.production", "env-file"],
    [".env.example.local", "env-file"],
    ["prod.env", "env-file"],
    ["keys.env", "env-file"],
    ["config/keys.env", "env-file"],
    ["apps/web/.env.local", "env-file"],
    ["id_rsa", "key-file"],
    ["id_rsa.pub", "key-file"],
    ["ID_ED25519", "key-file"],
    ["deploy/id_ecdsa_old", "key-file"],
    ["certs/server.pem", "key-file"],
    ["tls.key", "key-file"],
    ["store.p12", "key-file"],
    ["store.PFX", "key-file"],
    [".npmrc", "credential-file"],
    [".pypirc", "credential-file"],
    [".netrc", "credential-file"],
    [".git-credentials", "credential-file"],
    [".ssh", "secret-folder"],
    [".ssh/config", "secret-folder"],
    ["x/.aws/credentials", "secret-folder"],
    [".gnupg/pubring.kbx", "secret-folder"],
    [".kube/config", "secret-folder"],
    [".docker/config.json", "docker-config"],
    [".git", "git"],
    [".git/config", "git"],
    [".git/hooks/pre-commit", "git"],
    [".GIT/HEAD", "git"],
    ["vendor/lib/.git/config", "git"],
    ["src\\.git\\config", "git"],
  ];

  it.each(denied)("denies %j (%s)", (input, rule) => {
    expect(deniedByName(input)).toBe(rule);
  });

  const allowed = [
    ".env.example",
    ".ENV.EXAMPLE",
    ".env.sample",
    ".env.template",
    ".env.dist",
    "config/.env.example",
    ".envrc",
    "env.ts",
    "src/environment.ts",
    ".gitignore",
    ".github/workflows/ci.yml",
    ".docker/other.json",
    "docs/keys.md",
    "monkey.ts",
    "public.pem.md",
    "src/a.ts",
    ".venv/lib/x.py",
  ];

  it.each(allowed)("allows %j", (input) => {
    expect(deniedByName(input)).toBeUndefined();
  });

  it("folds look-alike spellings (soft hyphen, zero-width, fullwidth, trailing dot or space)", () => {
    for (const input of [".e\u00adnv", ".e\u200bnv", "\uff0e\uff45\uff4e\uff56", ".env.", ".env ", ".env..", ".G\u200cIT/config", "KEYS.ENV"]) {
      expect(deniedByName(input)).toBeDefined();
    }
  });

  it("foldName keeps '.' and '..'", () => {
    expect(foldName(".")).toBe(".");
    expect(foldName("..")).toBe("..");
    expect(foldName("Package.JSON")).toBe("package.json");
  });

  it("isEnvFileName works on folded names", () => {
    expect(isEnvFileName(".env")).toBe(true);
    expect(isEnvFileName(".env.example")).toBe(false);
    expect(isEnvFileName("environment")).toBe(false);
  });

  it("has the tool result and the list_files tag", () => {
    expect(PROTECTED_FILE_RESULT).toBe("This file is protected by freevibe and is never sent to the AI. Tell the user what to put in it.");
    expect(PROTECTED_TAG).toEqual({ es: "(protegido)", en: "(protected)" });
    expect(Object.keys(PROTECTED_TAG)[0]).toBe("es");
  });
});

describe("checkDenied (realpath, home, work root, hard links)", () => {
  it("denies by name and allows ordinary files", async () => {
    const context = await createDenyContext(project.root);
    expect(await checkDenied(context, { real: project.path(".env") })).toBe("env-file");
    expect(await checkDenied(context, { real: project.path(".env.example") })).toBeUndefined();
    expect(await checkDenied(context, { real: project.path("src/a.ts") })).toBeUndefined();
  });

  it("denies a symlink whose realpath is a protected file", async () => {
    await project.symlink(".env", "notes.txt");
    const context = await createDenyContext(project.root);
    const confined = await confinePath(project.root, "notes.txt");
    if (!confined.ok) throw new Error(confined.message);
    expect(await checkDenied(context, confined)).toBe("env-file");
  });

  it("denies a protected name even when the realpath is innocent", async () => {
    await project.symlink("src/a.ts", "id_rsa");
    const context = await createDenyContext(project.root);
    const confined = await confinePath(project.root, "id_rsa");
    if (!confined.ok) throw new Error(confined.message);
    expect(confined.real).toBe(project.path("src/a.ts"));
    expect(await checkDenied(context, confined)).toBe("key-file");
  });

  it("denies a hard link to keys.env, config.json, app.json and the usage files", async () => {
    const paths = freevibePaths();
    const targets = [paths.keys, paths.config, paths.appState, paths.usage, join(paths.usageDir, "2026-12-04.jsonl")];
    await mkdir(paths.usageDir, { recursive: true });
    for (const target of targets) await writeFile(target, "GROQ_API_KEY=gsk_secret_value_123\n");
    const links = await Promise.all(targets.map((target, i) => project.hardLink(target, `innocent-${i}.txt`)));
    const context = await createDenyContext(project.root);
    for (const real of links) expect(await checkDenied(context, { real })).toBe("hard-link");
  });

  it("denies a hard link to the project's own .env", async () => {
    const real = await project.hardLink(project.path(".env"), "notes.txt");
    const context = await createDenyContext(project.root);
    expect(await checkDenied(context, { real })).toBe("hard-link");
  });

  it("denies anything under the freevibe home and the sandboxes folder", async () => {
    const inHome = await project.writeHome("sessions/a.jsonl", "{}\n");
    const inSandboxes = await project.writeHome("sandboxes/abc/manifest.json", "{}\n");
    const context = await createDenyContext(project.root);
    expect(await checkDenied(context, { real: inHome })).toBe("freevibe-home");
    expect(await checkDenied(context, { real: inSandboxes })).toBe("sandboxes");
    expect(await checkDenied(context, { real: project.home })).toBe("freevibe-home");
  });

  it("denies the work root for a normal project", async () => {
    const workRoot = freevibeWorkRoot();
    expect(workRoot).toBe(`${project.home}-work`);
    await mkdir(join(workRoot, "s1", "ws"), { recursive: true });
    const file = join(workRoot, "s1", "ws", "a.ts");
    await writeFile(file, "x");
    const context = await createDenyContext(project.root);
    expect(await checkDenied(context, { real: file })).toBe("work-root");
    expect(await checkDenied(context, { real: join(workRoot, "not-yet", "b.ts") })).toBe("work-root");
  });

  it("lets a sandbox copy under the work root use its own files, and nothing else there", async () => {
    const workRoot = freevibeWorkRoot();
    const copy = join(workRoot, "s1", "ws");
    const other = join(workRoot, "s2", "ws");
    await mkdir(copy, { recursive: true });
    await mkdir(other, { recursive: true });
    await writeFile(join(copy, "a.ts"), "x");
    await writeFile(join(copy, ".env"), "A=1");
    await writeFile(join(other, "b.ts"), "x");
    const context = await createDenyContext(copy);
    expect(await checkDenied(context, { real: join(copy, "a.ts") })).toBeUndefined();
    expect(await checkDenied(context, { real: join(copy, ".env") })).toBe("env-file");
    expect(await checkDenied(context, { real: join(other, "b.ts") })).toBe("work-root");
  });

  it("matches home case-insensitively on darwin and win32", async () => {
    if (process.platform !== "darwin" && !isWin) return;
    const inHome = await project.writeHome("config.json", "{}");
    const context = await createDenyContext(project.root);
    expect(await checkDenied(context, { real: inHome.toUpperCase() })).toBe("freevibe-home");
  });

  it("follows keys.env rewritten atomically after the context was built", async () => {
    const paths = freevibePaths();
    await writeFileAtomic(paths.keys, "GROQ_API_KEY=gsk_old_value_123456\n", 0o600);
    const context = await createDenyContext(project.root);
    const oldInode = await project.hardLink(paths.keys, "old-keys.txt");
    await writeFileAtomic(paths.keys, "GROQ_API_KEY=gsk_new_value_654321\n", 0o600);
    const linked = await project.hardLink(paths.keys, "notes.txt");
    const confined = await confinePath(project.root, "notes.txt");
    if (!confined.ok) throw new Error(confined.message);
    expect(await checkDenied(context, confined)).toBe("hard-link");
    expect(await checkDenied(context, { real: linked })).toBe("hard-link");
    // The old inode still holds the old keys: the start snapshot keeps it denied.
    expect(await checkDenied(context, { real: oldInode })).toBe("hard-link");
  });

  it("follows keys.env, config.json and usage files created after the context was built", async () => {
    const context = await createDenyContext(project.root);
    const paths = freevibePaths();
    await writeFileAtomic(paths.keys, "GROQ_API_KEY=gsk_new_value_654321\n", 0o600);
    await writeFileAtomic(paths.config, "{}", 0o600);
    await mkdir(paths.usageDir, { recursive: true });
    await writeFile(join(paths.usageDir, "2026-12-05.jsonl"), "{}\n");
    const links = await Promise.all(
      [paths.keys, paths.config, join(paths.usageDir, "2026-12-05.jsonl")].map((target, i) => project.hardLink(target, `late-${i}.txt`)),
    );
    for (const real of links) expect(await checkDenied(context, { real })).toBe("hard-link");
  });

  it("follows the project's .env rewritten atomically after the context was built", async () => {
    const context = await createDenyContext(project.root);
    await writeFileAtomic(project.path(".env"), "API_TOKEN=rotated-value-98765\n");
    const real = await project.hardLink(project.path(".env"), "notes.txt");
    expect(await checkDenied(context, { real })).toBe("hard-link");
  });

  it("denies everything when the root itself is inside .git, .ssh, .aws, .gnupg or .kube (folder rules on the full realpath)", async () => {
    const gitRoot = project.path("repo/.git");
    await mkdir(join(gitRoot, "hooks"), { recursive: true });
    await writeFile(join(gitRoot, "config"), "[remote]\nurl=https://tok@github.com\n");
    const gitContext = await createDenyContext(gitRoot);
    expect(await checkDenied(gitContext, { real: join(gitRoot, "config") })).toBe("git");
    expect(await checkDenied(gitContext, { real: join(gitRoot, "hooks", "pre-commit") })).toBe("git");
    for (const folder of [".ssh", ".aws", ".gnupg", ".kube"]) {
      const secretRoot = project.path(`home/${folder}`);
      await mkdir(secretRoot, { recursive: true });
      const context = await createDenyContext(secretRoot);
      expect(await checkDenied(context, { real: join(secretRoot, "github") })).toBe("secret-folder");
      expect(await checkDenied(context, { real: join(secretRoot, "credentials") })).toBe("secret-folder");
      expect(await checkDenied(context, { real: secretRoot })).toBe("secret-folder");
    }
  });

  it("denies a root named like a protected file itself, but not the files inside it", async () => {
    for (const [name, rule] of [["api.key", "key-file"], ["deploy.env", "env-file"]] as const) {
      const root = await project.mkdir(name);
      await writeFile(join(root, "index.ts"), "x\n");
      const context = await createDenyContext(root);
      expect(await checkDenied(context, { real: root, requested: root })).toBe(rule);
      expect(await checkDenied(context, { real: join(root, "index.ts"), requested: join(root, "index.ts") })).toBeUndefined();
    }
  });

  it.skipIf(isWin)("denies the freevibe home when FREEVIBE_HOME is spelled through a symlink", async () => {
    const realHome = join(project.base, "real-home");
    await mkdir(realHome);
    const linkedHome = join(project.base, "linked-home");
    await symlink(realHome, linkedHome, "dir");
    process.env.FREEVIBE_HOME = linkedHome;
    const file = join(realHome, "keys.env");
    await writeFile(file, "GROQ_API_KEY=gsk_secret_value_123\n");
    const context = await createDenyContext(project.root);
    expect(context.home).toContain(realHome);
    const inside = join(realHome, "sessions", "a.jsonl");
    expect(await checkDenied(context, { real: inside })).toBe("freevibe-home");
    await rm(linkedHome);
  });

  it("checks the requested spelling as well as the realpath", async () => {
    const context = await createDenyContext(project.root);
    expect(await checkDenied(context, { real: project.path("src/a.ts"), requested: project.path(".ssh/link") })).toBe("secret-folder");
  });
});

describe("scanProjectEnvFiles", () => {
  it("finds .env* files in nested folders, skips examples, symlinks and heavy folders", async () => {
    await project.write("apps/web/.env.local", "X=1");
    await project.write("services/api/config/.env", "X=1");
    await project.write("node_modules/pkg/.env", "X=1");
    await project.write("backend/prod.env", "X=1");
    await project.writeOutside(".env", "X=1");
    await project.symlink(join(project.outside, ".env"), ".env.linked");
    await project.symlink(project.outside, "linked-dir", isWin ? "junction" : "dir");
    const scan = scanProjectEnvFiles(project.root);
    const rel = scan.files.map((file) => file.slice(project.root.length + 1).split("\\").join("/")).sort();
    expect(rel).toEqual([".env", "apps/web/.env.local", "backend/prod.env", "services/api/config/.env"]);
    expect(scan.dirs).toContain(project.root);
  });

  it(`stops at depth ${ENV_SCAN_DEPTH} and reads more than 64 sibling folders`, async () => {
    expect(ENV_SCAN_DEPTH).toBeGreaterThanOrEqual(6);
    expect(ENV_SCAN_MAX_DIRS).toBeGreaterThanOrEqual(2_000);
    for (let i = 0; i < 70; i += 1) await project.mkdir(`pkg-${String(i).padStart(2, "0")}`);
    await project.write("zz-service/.env", "X=1");
    const folders = (n: number): string => Array.from({ length: n }, (_, i) => `d${i}`).join("/");
    const deepest = `${folders(ENV_SCAN_DEPTH)}/.env`;
    const tooDeep = `${folders(ENV_SCAN_DEPTH + 1)}/.env`;
    await project.write(deepest, "X=1");
    await project.write(tooDeep, "X=1");
    const rel = scanProjectEnvFiles(project.root).files.map((file) => file.slice(project.root.length + 1).split("\\").join("/"));
    expect(rel).toContain("zz-service/.env");
    expect(rel).toContain(deepest);
    expect(rel).not.toContain(tooDeep);
  });
});
