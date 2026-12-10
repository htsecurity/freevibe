import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

/**
 * install.sh is what a beginner pipes into sh: `curl -fsSL …/install.sh | sh`. It must stay safe to
 * read (HTTPS only, checksum, no sudo, nothing downloaded is evaluated), refuse bad input before it
 * touches anything, and installing twice must leave one launcher and one PATH line.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SCRIPT = join(ROOT, "install.sh");
const POSIX = process.platform !== "win32";
const INSTALL_TIMEOUT_MS = 240_000;
const ONLINE_PROBE_MS = 4_000;

const source = readFileSync(SCRIPT, "utf8");
/** The script without comments: what the shell runs. */
const code = source
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");

function findOnPath(name: string): string | undefined {
  return (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, name))
    .find((file) => existsSync(file));
}

async function registryAnswers(): Promise<boolean> {
  try {
    const response = await fetch("https://registry.npmjs.org/-/ping", { signal: AbortSignal.timeout(ONLINE_PROBE_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The shell that runs install.sh: /bin/sh, or another one to try (FREEVIBE_TEST_SH=/bin/dash, as Debian's sh). */
const SHELL_UNDER_TEST = process.env.FREEVIBE_TEST_SH ?? "/bin/sh";

function runInstaller(home: string, env: Record<string, string>, path = "/usr/bin:/bin"): Run {
  const result = spawnSync(SHELL_UNDER_TEST, [SCRIPT], { encoding: "utf8", timeout: INSTALL_TIMEOUT_MS, env: { HOME: home, PATH: path, LANG: "en_US.UTF-8", ...env } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * A fake curl for nodejs.org, written into `bin`: SHASUMS256.txt comes from `sums`, any other nodejs.org
 * file from `archive` (or a failed download, exit 22, when `archive` is undefined). With `log`, every URL
 * asked for is appended to that file.
 */
function writeFakeCurl(bin: string, sums: string, archive: string | undefined, log?: string): void {
  const download = archive === undefined ? "exit 22" : `cp '${archive}' "$out"`;
  writeFileSync(
    join(bin, "curl"),
    [
      "#!/bin/sh",
      'out=""; url=""',
      'while [ $# -gt 0 ]; do case $1 in --output) out=$2; shift ;; https://nodejs.org/*) url=$1 ;; esac; shift; done',
      '[ -n "$out" ] && [ -n "$url" ] || exit 2',
      ...(log === undefined ? [] : [`printf '%s\\n' "$url" >>'${log}'`]),
      `case $url in *SHASUMS256.txt) cp '${sums}' "$out" ;; *) ${download} ;; esac`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}

describe("install.sh: safe to pipe into sh", () => {
  it("is a POSIX sh script that does all its work in main(), called on the last line", () => {
    expect(source.startsWith("#!/bin/sh\n")).toBe(true);
    expect(source.trimEnd().split("\n").at(-1)).toBe('main "$@"');
    expect(code).toContain("set -eu");
  });

  it.skipIf(!POSIX)("parses in sh", () => {
    expect(() => execFileSync("/bin/sh", ["-n", SCRIPT])).not.toThrow();
  });

  it("downloads over HTTPS only, redirects included", () => {
    const urls = code.match(/[a-z]+:\/\/[^\s"')]+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((url) => !url.startsWith("https://"))).toEqual([]);
    expect(code).toContain("--proto '=https' --proto-redir '=https'");
    expect(code).toContain("wget --https-only");
  });

  it("never calls sudo or eval, and pipes nothing downloaded into a shell", () => {
    expect(code).not.toMatch(/(^|[;&|(]\s*|\s)eval\s/m);
    expect(code).not.toMatch(/(^|[;&|(]\s*)\s*sudo\s/m);
    expect(code).not.toMatch(/\|\s*(sh|bash|zsh|dash)\b/);
    expect(code).not.toMatch(/(^|\s)(\.|source)\s+["$]/m);
  });

  it("checks the Node.js download against its SHA-256 before unpacking it", () => {
    const check = code.indexOf('[ "$fv_got" != "$fv_want" ]');
    const unpack = code.indexOf("tar -xzf");
    expect(check).toBeGreaterThan(0);
    expect(unpack).toBeGreaterThan(check);
  });

  it("installs with an explicit --prefix inside ~/.freevibe, never into npm's global folder", () => {
    expect(code).toContain('run_npm install --global --prefix "$PKG"');
    const installs = code.split("\n").filter((line) => /^\s*(run_npm|npm)\s+(install|i|add)\b/.test(line));
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain('--global --prefix "$PKG"');
  });

  it("deletes recursively only its own download folder, behind a guard", () => {
    const recursive = code.split("\n").filter((line) => /\brm\s+-[a-z]*r/i.test(line));
    expect(recursive).toEqual(['  rm -rf -- "$fv_work" 2>/dev/null || true', '    rm -rf -- "$fv_broken" 2>/dev/null || continue', '    if rm -rf -- "$fv_old_dir" 2>/dev/null; then']);
    // The third: private Node.js copies older than the one in use, only once freevibe runs on it with its
    // own Node.js; real node-vX.Y.Z… folders directly inside a runtime folder that is no link, never a
    // link, never the one in use, never one a running program was started from.
    const removeOld = code.slice(code.indexOf("remove_old_nodes() {"), code.indexOf('if rm -rf -- "$fv_old_dir"'));
    expect(removeOld).toContain('[ "$NODE_SOURCE" = private ] || return 0');
    expect(removeOld).toContain('[ -n "${RUNTIME:-}" ] && [ -d "$RUNTIME" ] && [ ! -L "$RUNTIME" ] || return 0');
    expect(removeOld).toContain('for fv_old_dir in "$RUNTIME"/node-v*; do');
    expect(removeOld).toContain('[ "$fv_old_dir" != "$fv_current_dir" ] && [ -d "$fv_old_dir" ] && [ ! -L "$fv_old_dir" ] || continue');
    expect(removeOld).toContain('fv_old=$(node_dir_version "${fv_old_dir##*/}") || continue');
    expect(removeOld).toContain('is_newer_version "$fv_current" "$fv_old" || continue');
    expect(removeOld).toContain('if [ -n "$PS_OK" ] && runs_from "$fv_old_dir"; then');
    expect(code.indexOf("  remove_old_nodes\n")).toBeGreaterThan(code.indexOf('if ! fv_installed=$("$BIN/freevibe" --version 2>&1); then'));
    expect(code).toContain('"$RUNTIME"/.download-??????) ;;');
    expect(code).toContain('[ ! -L "$fv_work" ]');
    // The other one: a broken Node.js copy, a real folder directly inside a runtime folder that is no link.
    expect(code).toContain('[ -n "${RUNTIME:-}" ] && [ -d "$RUNTIME" ] && [ ! -L "$RUNTIME" ] || return 0');
    expect(code).toContain('for fv_broken in "$RUNTIME"/.broken-node-v*; do\n    [ -d "$fv_broken" ] && [ ! -L "$fv_broken" ] || continue\n    rm -rf');
  });

  it("says every message in English and Spanish", () => {
    // A call may sit in a case arm ("net) fail …"), and node_trouble takes an advice word first.
    const calls = code.split("\n").filter((line) => /^\s*(?:[a-z*]+\)\s+)?(say|step|note|fail|node_trouble\s+[a-z]+)\s+"/.test(line) && !line.includes('"$1" "$2"'));
    expect(calls.length).toBeGreaterThan(20);
    for (const call of calls) {
      // Two quoted arguments: the English text, then the Spanish one.
      const [english, spanish, ...rest] = call.split('" "');
      expect(rest, call).toEqual([]);
      expect(spanish?.length ?? 0, call).toBeGreaterThan(3);
      expect(spanish, call).not.toBe(english?.replace(/^\s*\w+\s+"/, ""));
    }
  });
});

describe.skipIf(!POSIX)("install.sh: refuses bad input before touching anything", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "freevibe-install-bad-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const emptyHome = (name: string): string => {
    const home = join(dir, name);
    mkdirSync(home);
    return home;
  };

  // npm reads ".", ".." and anything ending in .tgz or .tar as a local path: only "latest" or a release number passes.
  const NOT_VERSIONS = ["1.0; touch pwned", "$(touch pwned)", "0.3.4 --registry=http://evil.example", "../x", "a/b", ".", "..", "x.tgz", "1.2.3-rc.tgz", "1.2.3-rc.tar.gz", "1.2.3-x.TAR", "1.2", "1.2.3.4", "v1.2.3", "1.2.3-", "1.2.3-a..b", "next", "LATEST"];
  it.each(NOT_VERSIONS)("FREEVIBE_VERSION=%s is not a version", (version) => {
    const home = emptyHome(`v${readdirSync(dir).length}`);
    const result = runInstaller(home, { FREEVIBE_VERSION: version });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("FREEVIBE_VERSION is not a version");
    expect(readdirSync(home)).toEqual([]);
    expect(existsSync(join(ROOT, "pwned"))).toBe(false);
  });

  it("says it in Spanish for a Spanish locale", () => {
    const result = runInstaller(emptyHome("es"), { FREEVIBE_VERSION: "no vale", LANG: "es_ES.UTF-8" });
    expect(result.stderr).toContain("FREEVIBE_VERSION no es una versión: no vale");
  });

  it.each(["relative.tgz", "/tmp/not-a-tarball.txt", "/nonexistent/freevibe-9.9.9.tgz"])("FREEVIBE_PACKAGE=%s is refused", (tarball) => {
    const home = emptyHome(`p${readdirSync(dir).length}`);
    const result = runInstaller(home, { FREEVIBE_PACKAGE: tarball });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("FREEVIBE_PACKAGE");
    expect(readdirSync(home)).toEqual([]);
  });

  it("stops when HOME is not a folder", () => {
    const result = runInstaller(join(dir, "missing-home"), {});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("HOME is not set");
  });
});

/**
 * The download path without the network: a fake curl first on PATH answers for nodejs.org, and a fake
 * node that says v10 makes the installer want its own copy.
 */
describe.skipIf(!POSIX)("install.sh: a bad Node.js download installs nothing", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "freevibe-install-fake-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];
  const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
  /** A scratch HOME and a PATH whose curl serves `listedHash` in SHASUMS256.txt and `archive` as the download. */
  const scene = (name: string, archive: string, listedHash: string): { home: string; path: string } => {
    const home = join(dir, name, "home");
    const bin = join(dir, name, "bin");
    mkdirSync(home, { recursive: true });
    mkdirSync(bin);
    const sums = join(dir, name, "SHASUMS256.txt");
    writeFileSync(sums, PLATFORMS.map((platform) => `${listedHash}  node-v24.0.0-${platform}.tar.gz\n`).join(""));
    writeFileSync(join(bin, "node"), "#!/bin/sh\necho v10.24.1\n", { mode: 0o755 });
    writeFakeCurl(bin, sums, archive);
    return { home, path: `${bin}:/usr/bin:/bin` };
  };
  const notAnArchive = (): string => {
    const file = join(dir, "bogus.tar.gz");
    writeFileSync(file, "this is not a Node.js archive\n");
    return file;
  };
  /** A real .tar.gz whose "node" runs but is not the Node.js the checksum file named. */
  const wrongNode = (): string => {
    const tree = join(dir, "tree");
    for (const platform of PLATFORMS) {
      mkdirSync(join(tree, `node-v24.0.0-${platform}`, "bin"), { recursive: true });
      writeFileSync(join(tree, `node-v24.0.0-${platform}`, "bin", "node"), "#!/bin/sh\necho v1.2.3\n", { mode: 0o755 });
    }
    const file = join(dir, "wrong-node.tar.gz");
    execFileSync("tar", ["-czf", file, "-C", tree, ...PLATFORMS.map((platform) => `node-v24.0.0-${platform}`)]);
    return file;
  };
  const leftovers = (home: string): string[] => {
    const root = join(home, ".freevibe");
    return ["runtime", "bin", "pkg"].flatMap((folder) => (existsSync(join(root, folder)) ? readdirSync(join(root, folder)).map((name) => `${folder}/${name}`) : []));
  };

  it("a download that does not match the checksum is refused before it is unpacked", () => {
    const { home, path } = scene("mismatch", wrongNode(), "0".repeat(64));
    const result = runInstaller(home, {}, path);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Your Node.js is v10.24.1 and freevibe needs 22 or newer.");
    expect(result.stderr).toContain("does not match nodejs.org's checksum");
    expect(result.stderr).toContain("Nothing was installed. Run this again.");
    expect(leftovers(home)).toEqual([]);
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });

  it("an archive that does not unpack leaves no download folder behind", () => {
    const archive = notAnArchive();
    const { home, path } = scene("unpack", archive, sha256(archive));
    const result = runInstaller(home, { LANG: "es_ES.UTF-8" }, path);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Suma de comprobación correcta");
    expect(result.stderr).toContain("no he podido descomprimir Node.js");
    expect(leftovers(home)).toEqual([]);
  });

  it("an unpacked Node.js that is not the one downloaded is removed, folder and all", () => {
    const archive = wrongNode();
    const { home, path } = scene("wrong-node", archive, sha256(archive));
    const result = runInstaller(home, {}, path);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("the downloaded Node.js does not run on this computer");
    // Advice that fits: no internet problem here, the system needs a Node.js of its own.
    expect(result.stderr).toContain("Nothing was installed. Install Node.js 22 or newer yourself and run this again.");
    expect(result.stderr).not.toContain("internet");
    expect(leftovers(home)).toEqual([]);
  });

  it("a failed download says to check the internet connection", () => {
    const { home, path } = scene("download", notAnArchive(), "0".repeat(64));
    writeFakeCurl(join(dir, "download", "bin"), join(dir, "download", "SHASUMS256.txt"), undefined);
    const result = runInstaller(home, {}, path);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("the Node.js download failed. Nothing was installed. Check your internet connection and run this again.");
    expect(leftovers(home)).toEqual([]);
  });
});

/**
 * A whole install without the network: a fake node and npm stand in for Node.js (its version, npm's
 * install into --prefix, and the freevibe CLI's --version, which says 9.9.9).
 */
describe.skipIf(!POSIX)("install.sh: startup file, version and private Node.js (offline, fake node and npm)", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "freevibe-install-offline-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const PATH_LINE = 'export PATH="$HOME/.freevibe/bin:$PATH"';
  const isRoot = process.getuid?.() === 0;
  const fakeNpm = (): string => {
    const file = join(dir, "fake-npm");
    if (existsSync(file)) return file;
    const lines = [
      "#!/bin/sh",
      'prefix=""',
      'while [ $# -gt 0 ]; do case $1 in --prefix) prefix=$2; shift ;; esac; shift; done',
      '[ -n "$prefix" ] || exit 2',
      '[ -z "${FAKE_NPM_FAIL:-}" ] || { echo "fake npm: failing on purpose" >&2; exit 1; }',
      'mkdir -p "$prefix/lib/node_modules/freevibe/dist" "$prefix/bin"',
      ': >"$prefix/lib/node_modules/freevibe/dist/cli.js"',
      ': >"$prefix/bin/freevibe"',
      "",
    ];
    writeFileSync(file, lines.join("\n"), { mode: 0o755 });
    return file;
  };
  /** A fake node that says `version`, runs the fake npm, and answers freevibe's --version (or fails, with `cliFails`). */
  const fakeNode = (file: string, version: string, cliFails = false): void => {
    const cli = cliFails ? "  *) echo 'SyntaxError: something freevibe needs broke in this Node.js' >&2; exit 1 ;;" : "  *) echo 9.9.9 ;;";
    const lines = ["#!/bin/sh", "case ${1:-} in", `  --version) echo ${version} ;;`, `  */npm-cli.js) shift; exec '${fakeNpm()}' "$@" ;;`, cli, "esac", ""];
    writeFileSync(file, lines.join("\n"), { mode: 0o755 });
  };
  /** A scratch HOME and a PATH whose node says `nodeVersion` and whose npm is the fake one. */
  const scene = (name: string, nodeVersion = "v24.0.0"): { home: string; path: string; launcher: string } => {
    const home = join(dir, name, "home");
    const bin = join(dir, name, "bin");
    mkdirSync(home, { recursive: true });
    mkdirSync(bin);
    fakeNode(join(bin, "node"), nodeVersion);
    writeFileSync(join(bin, "npm"), `#!/bin/sh\nexec '${fakeNpm()}' "$@"\n`, { mode: 0o755 });
    return { home, path: `${bin}:/usr/bin:/bin`, launcher: join(home, ".freevibe", "bin", "freevibe") };
  };
  /** A Node.js folder as nodejs.org ships it (bin/node and npm), with a fake node that says `version`. */
  const nodeFolder = (root: string, version: string, cliFails = false): void => {
    mkdirSync(join(root, "bin"), { recursive: true });
    mkdirSync(join(root, "lib", "node_modules", "npm", "bin"), { recursive: true });
    writeFileSync(join(root, "lib", "node_modules", "npm", "bin", "npm-cli.js"), "");
    fakeNode(join(root, "bin", "node"), version, cliFails);
  };
  const privateNode = (home: string, folder: string, version: string): void => {
    nodeFolder(join(home, ".freevibe", "runtime", folder), version);
  };
  const PLATFORMS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];
  /** A real .tar.gz holding node-<version>-<platform>/ for every platform, as nodejs.org's archive does. */
  const nodeArchive = (version: string): string => {
    const file = join(dir, `node-${version}.tar.gz`);
    if (existsSync(file)) return file;
    const tree = join(dir, `tree-${version}`);
    for (const platform of PLATFORMS) nodeFolder(join(tree, `node-${version}-${platform}`), version);
    execFileSync("tar", ["-czf", file, "-C", tree, ...PLATFORMS.map((platform) => `node-${version}-${platform}`)]);
    return file;
  };
  /** A real archive of node-v24.12.0-<platform>/ whose node runs but says another version: not the one listed. */
  const lyingArchive = (): string => {
    const file = join(dir, "lying-node.tar.gz");
    if (existsSync(file)) return file;
    const tree = join(dir, "tree-lying");
    for (const platform of PLATFORMS) nodeFolder(join(tree, `node-v24.12.0-${platform}`), "v1.2.3");
    execFileSync("tar", ["-czf", file, "-C", tree, ...PLATFORMS.map((platform) => `node-v24.12.0-${platform}`)]);
    return file;
  };
  /** A real archive of node-v24.12.0-<platform>/ whose node says its version and runs npm, but cannot start freevibe. */
  const noStartArchive = (): string => {
    const file = join(dir, "no-start-node.tar.gz");
    if (existsSync(file)) return file;
    const tree = join(dir, "tree-no-start");
    for (const platform of PLATFORMS) nodeFolder(join(tree, `node-v24.12.0-${platform}`), "v24.12.0", true);
    execFileSync("tar", ["-czf", file, "-C", tree, ...PLATFORMS.map((platform) => `node-v24.12.0-${platform}`)]);
    return file;
  };
  /** A folder of links to every program in /usr/bin and /bin except `left out` (macOS keeps curl in /usr/bin). */
  const systemWithout = (name: string, leftOut: readonly string[]): string => {
    const links = join(dir, name, "system");
    mkdirSync(links, { recursive: true });
    // A Set, not existsSync: on Ubuntu /bin is /usr/bin, and a dangling link (grub-ntldr-img) "does not exist" twice.
    const linked = new Set<string>();
    for (const folder of ["/usr/bin", "/bin"]) {
      for (const program of readdirSync(folder)) {
        if (leftOut.includes(program) || linked.has(program)) continue;
        linked.add(program);
        symlinkSync(join(folder, program), join(links, program));
      }
    }
    return links;
  };
  const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");
  /**
   * nodejs.org for a scene: a fake curl first on its PATH whose SHASUMS256.txt lists `version` with
   * `listedHash` (the archive's own by default) and serves `archive` (undefined: the download fails).
   * Returns the file that logs every URL asked for.
   */
  const nodeOrg = (name: string, version: string, archive: string | undefined, listedHash = archive === undefined ? "0".repeat(64) : sha256(archive)): string => {
    const sums = join(dir, name, "SHASUMS256.txt");
    writeFileSync(sums, PLATFORMS.map((platform) => `${listedHash}  node-${version}-${platform}.tar.gz\n`).join(""));
    const log = join(dir, name, "curl.log");
    writeFakeCurl(join(dir, name, "bin"), sums, archive, log);
    return log;
  };
  const asked = (log: string): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  const launches = (launcher: string, home: string, path: string): string => spawnSync(launcher, ["--version"], { encoding: "utf8", env: { HOME: home, PATH: path } }).stdout;

  it.skipIf(isRoot)("a read-only startup file does not stop the install: it says so, with the line to add and the launcher that works", () => {
    const { home, path, launcher } = scene("readonly");
    const zshrc = join(home, ".zshrc");
    writeFileSync(zshrc, "# mine\n");
    chmodSync(zshrc, 0o444);
    const result = runInstaller(home, { SHELL: "/bin/zsh" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("freevibe 9.9.9 is installed.");
    expect(result.stdout.trimEnd().endsWith("github.com/htsecurity/freevibe · ⭐ star it if it helps")).toBe(true);
    expect(result.stdout).toContain(`Could not write ${zshrc}, so your PATH was not changed. Add this line to that file by hand:\n        ${PATH_LINE}\n`);
    expect(result.stdout).toContain(`freevibe already works from this terminal with:  ${launcher}`);
    expect(result.stdout).not.toContain("Added");
    expect(readFileSync(zshrc, "utf8")).toBe("# mine\n");
    expect(spawnSync(launcher, ["--version"], { encoding: "utf8", env: { HOME: home, PATH: path } }).stdout).toBe("9.9.9\n");
  });

  it.skipIf(isRoot)("says it in Spanish, and also when the startup file's folder cannot be made", () => {
    const { home, path, launcher } = scene("readonly-es");
    writeFileSync(join(home, ".config"), "a file where fish wants a folder\n");
    const result = runInstaller(home, { SHELL: "/usr/local/bin/fish", LANG: "es_ES.UTF-8" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("freevibe 9.9.9 está instalado.");
    expect(result.stdout.trimEnd().endsWith("github.com/htsecurity/freevibe · ⭐ ponle una estrella si te ayuda")).toBe(true);
    expect(result.stdout).toContain(`No he podido escribir en ${join(home, ".config", "fish", "conf.d", "freevibe.fish")}, así que no he cambiado tu PATH. Añade tú esta línea a ese archivo:\n        fish_add_path -g "$HOME/.freevibe/bin"\n`);
    expect(result.stdout).toContain(`freevibe ya funciona desde esta terminal con:  ${launcher}`);
  });

  it("zsh with ZDOTDIR gets the PATH line in $ZDOTDIR/.zshrc, where zsh reads it", () => {
    const { home, path } = scene("zdotdir");
    const zdotdir = join(dir, "zdotdir", "zd");
    mkdirSync(zdotdir);
    const result = runInstaller(home, { SHELL: "/bin/zsh", ZDOTDIR: zdotdir }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain(`to your PATH in ${join(zdotdir, ".zshrc")}`);
    expect(readFileSync(join(zdotdir, ".zshrc"), "utf8")).toBe(`\n# freevibe\n${PATH_LINE}\n`);
    expect(existsSync(join(home, ".zshrc"))).toBe(false);
  });

  it("a ZDOTDIR that is not an absolute folder is not believed", () => {
    const { home, path } = scene("zdotdir-relative");
    const result = runInstaller(home, { SHELL: "/bin/zsh", ZDOTDIR: "zd" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(readFileSync(join(home, ".zshrc"), "utf8")).toBe(`\n# freevibe\n${PATH_LINE}\n`);
    expect(existsSync(join(ROOT, "zd"))).toBe(false);
  });

  it("a commented-out PATH line does not count as present; the real one is added once", () => {
    const { home, path } = scene("commented");
    const zshrc = join(home, ".zshrc");
    const commented = `# old: ${PATH_LINE}\n  # ${PATH_LINE}\n`;
    writeFileSync(zshrc, commented);
    const first = runInstaller(home, { SHELL: "/bin/zsh" }, path);
    expect(first.status, first.stderr + first.stdout).toBe(0);
    expect(first.stdout).toContain(`to your PATH in ${zshrc}`);
    expect(first.stdout).not.toContain("already puts");
    const second = runInstaller(home, { SHELL: "/bin/zsh" }, path);
    expect(second.stdout).toContain("already puts");
    expect(readFileSync(zshrc, "utf8")).toBe(`${commented}\n# freevibe\n${PATH_LINE}\n`);
  });

  it.each(["latest", "0.3.4", "10.20.30", "1.2.3-beta.1", "0.4.0-rc-1.x"])("FREEVIBE_VERSION=%s is a version, passed to npm as it is", (version) => {
    const { home, path } = scene(`ok-${version}`);
    const result = runInstaller(home, { FREEVIBE_VERSION: version, FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain(`Installing freevibe (${version}) from npm`);
  });

  it("with several private Node.js copies it picks the newest by version, removes the older ones, and removes only real .broken-node-v folders", () => {
    const { home, path, launcher } = scene("runtimes", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    // v24.9.0 sorts after v24.10.0 as text, and came last in the glob.
    privateNode(home, "node-v24.10.0-darwin-arm64", "v24.10.0");
    privateNode(home, "node-v24.9.0-darwin-arm64", "v24.9.0");
    privateNode(home, "node-v22.20.0-darwin-arm64", "v22.20.0");
    mkdirSync(join(runtime, ".broken-node-v24.0.0-darwin-arm64-123", "bin"), { recursive: true });
    writeFileSync(join(runtime, ".broken-node-v24.0.0-darwin-arm64-123", "bin", "node"), "broken\n");
    const outside = join(dir, "runtimes", "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep\n");
    symlinkSync(outside, join(runtime, ".broken-node-v1.0.0-link"));
    writeFileSync(join(runtime, ".broken-node-v2.0.0-file"), "a file, not a folder\n");
    // nodejs.org lists v24.10.0, the copy it picks, so nothing is downloaded.
    nodeOrg("runtimes", "v24.10.0", nodeArchive("v24.10.0"));

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Already downloaded: Node.js v24.10.0");
    expect(readFileSync(launcher, "utf8")).toContain(`NODE='${join(runtime, "node-v24.10.0-darwin-arm64", "bin", "node")}'`);
    expect(result.stdout).toContain(`Removed a broken Node.js copy: ${join(runtime, ".broken-node-v24.0.0-darwin-arm64-123")}`);
    expect(result.stdout).toContain(`Removed the old Node.js v24.9.0: ${join(runtime, "node-v24.9.0-darwin-arm64")}`);
    expect(result.stdout).toContain(`Removed the old Node.js v22.20.0: ${join(runtime, "node-v22.20.0-darwin-arm64")}`);
    expect(readdirSync(runtime).sort()).toEqual([".broken-node-v1.0.0-link", ".broken-node-v2.0.0-file", "node-v24.10.0-darwin-arm64"]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
  });

  it("an older private Node.js is replaced by the one nodejs.org lists: checked, run, switched to, and only then the old folder removed", () => {
    const { home, path, launcher } = scene("update", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    const log = nodeOrg("update", "v24.12.0", nodeArchive("v24.12.0"));

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Updating freevibe's Node.js from v24.0.0 to v24.12.0");
    expect(result.stdout).toContain("Checksum OK");
    expect(result.stdout).toContain(`Removed the old Node.js v24.0.0: ${join(runtime, "node-v24.0.0-darwin-arm64")}`);
    const now = readdirSync(runtime);
    expect(now).toHaveLength(1);
    expect(now[0]).toMatch(/^node-v24\.12\.0-(darwin|linux)-(arm64|x64)$/u);
    expect(readFileSync(launcher, "utf8")).toContain(`NODE='${join(runtime, now[0] ?? "", "bin", "node")}'`);
    expect(launches(launcher, home, path)).toBe("9.9.9\n");
    expect(asked(log)).toHaveLength(2);
  });

  it("a private Node.js that is already the one nodejs.org lists is left untouched, and nothing but the checksum list is fetched", () => {
    const { home, path, launcher } = scene("same", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v24.12.0-darwin-arm64", "v24.12.0");
    const before = readFileSync(join(runtime, "node-v24.12.0-darwin-arm64", "bin", "node"), "utf8");
    const log = nodeOrg("same", "v24.12.0", nodeArchive("v24.12.0"));

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Already downloaded: Node.js v24.12.0");
    expect(result.stdout).not.toContain("Updating");
    expect(result.stdout).not.toContain("Removed");
    expect(asked(log)).toEqual(["https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt"]);
    expect(readdirSync(runtime)).toEqual(["node-v24.12.0-darwin-arm64"]);
    expect(readFileSync(join(runtime, "node-v24.12.0-darwin-arm64", "bin", "node"), "utf8")).toBe(before);
    expect(readFileSync(launcher, "utf8")).toContain(`NODE='${join(runtime, "node-v24.12.0-darwin-arm64", "bin", "node")}'`);
  });

  const FAILED_UPDATES = [
    { name: "checksum", archive: () => nodeArchive("v24.12.0"), hash: "f".repeat(64), lang: "en_US.UTF-8", reason: "Could not update Node.js: the Node.js download does not match nodejs.org's checksum", stays: "Your Node.js v24.0.0 stays as it was and keeps working: freevibe goes on with it." },
    { name: "checksum-es", archive: () => nodeArchive("v24.12.0"), hash: "f".repeat(64), lang: "es_ES.UTF-8", reason: "No he podido actualizar Node.js: la descarga de Node.js no coincide con la suma de comprobación de nodejs.org", stays: "Tu Node.js v24.0.0 se queda como estaba y sigue funcionando: freevibe sigue con él." },
    { name: "does-not-run", archive: () => lyingArchive(), hash: undefined, lang: "en_US.UTF-8", reason: "Could not update Node.js: the downloaded Node.js does not run on this computer", stays: "Your Node.js v24.0.0 stays as it was and keeps working" },
    { name: "download", archive: () => undefined, hash: undefined, lang: "en_US.UTF-8", reason: "Could not update Node.js: the Node.js download failed.", stays: "Your Node.js v24.0.0 stays as it was and keeps working" },
  ] as const;
  it.each(FAILED_UPDATES)("a failed update ($name) keeps the old private Node.js, which still launches, and says so", ({ name, archive, hash, lang, reason, stays }) => {
    const { home, path, launcher } = scene(`failed-${name}`, "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    nodeOrg(`failed-${name}`, "v24.12.0", archive(), hash);

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1", LANG: lang }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain(reason);
    expect(result.stdout).toContain(stays);
    expect(result.stdout + result.stderr).not.toMatch(/Nothing was installed|No se ha instalado nada/u);
    expect(readdirSync(runtime)).toEqual(["node-v24.0.0-darwin-arm64"]);
    expect(readFileSync(launcher, "utf8")).toContain(`NODE='${join(runtime, "node-v24.0.0-darwin-arm64", "bin", "node")}'`);
    expect(launches(launcher, home, path)).toBe("9.9.9\n");
  });

  it("with no curl or wget, a re-run keeps the old private Node.js and finishes; a first install stops with the fitting advice", () => {
    const { home, path, launcher } = scene("no-curl", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    const noCurlPath = `${join(dir, "no-curl", "bin")}:${systemWithout("no-curl", ["curl", "wget"])}`;

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, noCurlPath);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Could not update Node.js: curl or wget is needed to download Node.js.");
    expect(result.stdout).toContain("Your Node.js v24.0.0 stays as it was and keeps working");
    expect(result.stdout).toContain("freevibe 9.9.9 is installed.");
    expect(readdirSync(runtime)).toEqual(["node-v24.0.0-darwin-arm64"]);
    expect(launches(launcher, home, path)).toBe("9.9.9\n");

    const fresh = join(dir, "no-curl", "fresh-home");
    mkdirSync(fresh);
    const first = runInstaller(fresh, { FREEVIBE_NO_MODIFY_PATH: "1", LANG: "es_ES.UTF-8" }, noCurlPath);
    expect(first.status).toBe(1);
    expect(first.stderr).toContain("Hace falta curl o wget para descargar Node.js. No se ha instalado nada. Instala el programa que falta con el gestor de paquetes de tu sistema");
    expect(first.stderr).not.toContain("internet");
  });

  it("when freevibe does not start with the new Node.js, the launcher goes back to the old one, which still launches, on this run and the next", () => {
    const { home, path, launcher } = scene("no-start", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    nodeOrg("no-start", "v24.12.0", noStartArchive());

    for (const round of [1, 2]) {
      const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
      expect(result.status, `round ${round}: ${result.stderr}${result.stdout}`).toBe(0);
      expect(result.stdout).toContain("Updating freevibe's Node.js from v24.0.0 to v24.12.0");
      expect(result.stdout).toContain("freevibe does not start with the new Node.js v24.12.0, so it stays on Node.js v24.0.0, which works.");
      expect(result.stdout).toContain("freevibe 9.9.9 is installed.");
      expect(result.stdout).not.toContain("Removed the old Node.js");
      expect(readdirSync(runtime)).toEqual(["node-v24.0.0-darwin-arm64"]);
      expect(readFileSync(launcher, "utf8")).toContain(`NODE='${join(runtime, "node-v24.0.0-darwin-arm64", "bin", "node")}'`);
      expect(launches(launcher, home, path)).toBe("9.9.9\n");
    }
  });

  it("an old copy left behind when npm failed after an update is removed by the next run that finishes", () => {
    const { home, path, launcher } = scene("npm-failed", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    nodeOrg("npm-failed", "v24.0.0", nodeArchive("v24.0.0"));
    expect(runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path).status).toBe(0);

    nodeOrg("npm-failed", "v24.12.0", nodeArchive("v24.12.0"));
    const failed = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1", FAKE_NPM_FAIL: "1" }, path);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("npm could not install freevibe");
    expect(readFileSync(launcher, "utf8")).toContain(`NODE='${join(runtime, "node-v24.0.0-darwin-arm64", "bin", "node")}'`);
    expect(launches(launcher, home, path)).toBe("9.9.9\n");

    const next = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(next.status, next.stderr + next.stdout).toBe(0);
    expect(next.stdout).toContain("Already downloaded: Node.js v24.12.0");
    expect(next.stdout).toContain(`Removed the old Node.js v24.0.0: ${join(runtime, "node-v24.0.0-darwin-arm64")}`);
    expect(readdirSync(runtime)).toHaveLength(1);
    expect(readFileSync(launcher, "utf8")).toMatch(/NODE='[^']*node-v24\.12\.0-[^']*\/bin\/node'/u);
  });

  it("an old copy a running freevibe was started from is kept, with how to restart, and removed by the run after it stops", async () => {
    const { home, path } = scene("in-use", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    const old = join(runtime, "node-v24.0.0-darwin-arm64");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    // A stand-in for the background gateway: started from the old folder by its real path, as
    // process.execPath gives it (on macOS the temporary folder is a link to /private/var).
    writeFileSync(join(old, "bin", "gateway.sh"), "#!/bin/sh\nwhile :; do sleep 1; done\n", { mode: 0o755 });
    nodeOrg("in-use", "v24.12.0", nodeArchive("v24.12.0"));
    const gateway = spawn(join(realpathSync(old), "bin", "gateway.sh"), [], { stdio: "ignore" });
    try {
      const busy = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1", LANG: "es_ES.UTF-8" }, path);
      expect(busy.status, busy.stderr + busy.stdout).toBe(0);
      expect(busy.stdout).toContain(`De momento me quedo con el Node.js antiguo v24.0.0, porque freevibe sigue abierto con él: ${old}`);
      expect(busy.stdout).toContain("freevibe stop");
      expect(existsSync(join(old, "bin", "node"))).toBe(true);
      expect(readdirSync(runtime)).toHaveLength(2);
    } finally {
      gateway.kill("SIGKILL");
    }
    await new Promise<void>((resolve) => {
      if (gateway.exitCode !== null || gateway.signalCode !== null) resolve();
      else gateway.once("exit", () => resolve());
    });
    const next = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(next.status, next.stderr + next.stdout).toBe(0);
    expect(next.stdout).toContain(`Removed the old Node.js v24.0.0: ${old}`);
    expect(readdirSync(runtime)).toHaveLength(1);
  });

  it("a processor nodejs.org has no build for does not stop a re-run: the old private Node.js stays and launches", () => {
    const { home, path, launcher } = scene("riscv", "v10.24.1");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    const log = nodeOrg("riscv", "v24.12.0", nodeArchive("v24.12.0"));
    const uname = existsSync("/usr/bin/uname") ? "/usr/bin/uname" : "/bin/uname";
    writeFileSync(join(dir, "riscv", "bin", "uname"), `#!/bin/sh\ncase \${1:-} in -m) echo riscv64 ;; *) exec ${uname} "$@" ;; esac\n`, { mode: 0o755 });

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Could not update Node.js: nodejs.org has no Node.js 24 build for this processor (riscv64).");
    expect(result.stdout).toContain("Your Node.js v24.0.0 stays as it was and keeps working");
    expect(asked(log)).toEqual([]);
    expect(launches(launcher, home, path)).toBe("9.9.9\n");
  });

  it("without ps the old copy is removed after an update, with a note to reopen freevibe", () => {
    const { home } = scene("no-ps", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    nodeOrg("no-ps", "v24.12.0", nodeArchive("v24.12.0"));
    const noPsPath = `${join(dir, "no-ps", "bin")}:${systemWithout("no-ps", ["ps"])}`;

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, noPsPath);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain(`Removed the old Node.js v24.0.0: ${join(runtime, "node-v24.0.0-darwin-arm64")}`);
    expect(result.stdout).toContain("If freevibe is open, close it and open it again (if it runs in the background:  freevibe stop).");
    expect(readdirSync(runtime)).toHaveLength(1);
  });

  it("a nodejs.org that cannot be reached keeps the old private Node.js and finishes the install", () => {
    const { home, path, launcher } = scene("offline", "v10.24.1");
    privateNode(home, "node-v24.0.0-darwin-arm64", "v24.0.0");
    writeFileSync(join(dir, "offline", "bin", "curl"), "#!/bin/sh\nexit 6\n", { mode: 0o755 });

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Could not update Node.js: could not reach nodejs.org.");
    expect(result.stdout).toContain("Your Node.js v24.0.0 stays as it was and keeps working");
    expect(result.stdout).toContain("freevibe 9.9.9 is installed.");
    expect(launches(launcher, home, path)).toBe("9.9.9\n");
  });

  it("a private Node.js folder that is a link is updated past but never deleted", () => {
    const { home, path, launcher } = scene("update-link", "v10.24.1");
    const runtime = join(home, ".freevibe", "runtime");
    const outside = join(dir, "update-link", "elsewhere", "node-v24.0.0-darwin-arm64");
    nodeFolder(outside, "v24.0.0");
    mkdirSync(runtime, { recursive: true });
    symlinkSync(outside, join(runtime, "node-v24.0.0-darwin-arm64"));
    nodeOrg("update-link", "v24.12.0", nodeArchive("v24.12.0"));

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Updating freevibe's Node.js from v24.0.0 to v24.12.0");
    expect(result.stdout).not.toContain("Removed the old Node.js");
    expect(readdirSync(runtime)).toHaveLength(2);
    expect(existsSync(join(outside, "bin", "node"))).toBe(true);
    expect(readFileSync(launcher, "utf8")).toMatch(/NODE='[^']*node-v24\.12\.0-[^']*\/bin\/node'/u);
  });

  it("a system Node.js that is new enough is used, and the private one is neither checked nor touched", () => {
    const { home, path, launcher } = scene("system-first", "v24.0.0");
    const runtime = join(home, ".freevibe", "runtime");
    privateNode(home, "node-v22.0.0-darwin-arm64", "v22.0.0");
    const log = nodeOrg("system-first", "v24.12.0", nodeArchive("v24.12.0"));

    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain("Using your Node.js v24.0.0");
    expect(asked(log)).toEqual([]);
    expect(readdirSync(runtime)).toEqual(["node-v22.0.0-darwin-arm64"]);
    expect(readFileSync(launcher, "utf8")).toContain(`NODE='${join(dir, "system-first", "bin", "node")}'`);
  });

  it("leaves .broken folders alone when the runtime folder itself is a link", () => {
    const { home, path } = scene("runtime-link");
    const elsewhere = join(dir, "runtime-link", "elsewhere");
    mkdirSync(join(elsewhere, ".broken-node-v24.0.0-darwin-arm64-7"), { recursive: true });
    mkdirSync(join(home, ".freevibe"), { mode: 0o700 });
    symlinkSync(elsewhere, join(home, ".freevibe", "runtime"));
    const result = runInstaller(home, { FREEVIBE_NO_MODIFY_PATH: "1" }, path);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).not.toContain("Removed a broken");
    expect(readdirSync(elsewhere)).toEqual([".broken-node-v24.0.0-darwin-arm64-7"]);
  });
});

/**
 * The real thing, in a scratch HOME: this checkout packed with npm, installed by install.sh with the
 * Node.js running the tests (so nothing is downloaded from nodejs.org). npm still fetches freevibe's
 * two dependencies, so the test is skipped offline.
 */
const npm = POSIX ? findOnPath("npm") : undefined;
const online = npm !== undefined && existsSync(join(ROOT, "dist", "cli.js")) && (await registryAnswers());

describe.skipIf(!online)("install.sh: installs into a scratch HOME (online)", () => {
  let dir = "";
  let home = "";
  let tarball = "";
  let first: Run = { status: null, stdout: "", stderr: "" };
  let second: Run = { status: null, stdout: "", stderr: "" };
  const version = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))).version;
  const path = `${dirname(process.execPath)}:${dirname(npm ?? "")}:/usr/bin:/bin`;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "freevibe-install-"));
    home = join(dir, "home");
    mkdirSync(home);
    const packed = execFileSync(npm ?? "npm", ["pack", "--json", "--pack-destination", dir], { cwd: ROOT, encoding: "utf8" });
    tarball = join(dir, z.tuple([z.object({ filename: z.string() })]).parse(JSON.parse(packed))[0].filename);
    const env = { FREEVIBE_PACKAGE: tarball, SHELL: "/bin/zsh" };
    first = runInstaller(home, env, path);
    second = runInstaller(home, env, path);
  }, INSTALL_TIMEOUT_MS * 2);
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("installs, and the launcher runs by absolute path with no PATH set up", () => {
    expect(first.status, first.stderr + first.stdout).toBe(0);
    expect(first.stdout).toContain(`freevibe ${version} is installed.`);
    const launcher = join(home, ".freevibe", "bin", "freevibe");
    const shown = spawnSync(launcher, ["--version"], { encoding: "utf8", env: { HOME: home, PATH: "/usr/bin:/bin", FREEVIBE_HOME: join(dir, "fv") } });
    expect(shown.stdout).toBe(`${version}\n`);
    expect(shown.status).toBe(0);
  });

  it("keeps everything in ~/.freevibe, private, and leaves no download folder or npm link behind", () => {
    const root = join(home, ".freevibe");
    expect(readdirSync(home).sort()).toEqual([".freevibe", ".npm", ".zshrc"].filter((name) => name !== ".npm" || existsSync(join(home, ".npm"))));
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(root, "bin"))).toEqual(["freevibe"]);
    expect(statSync(join(root, "bin", "freevibe")).mode & 0o777).toBe(0o755);
    expect(existsSync(join(root, "pkg", "bin", "freevibe"))).toBe(false);
    expect(existsSync(join(root, "pkg", "lib", "node_modules", "freevibe", "dist", "cli.js"))).toBe(true);
  });

  it("the launcher tells freevibe where the command lives and starts it through the Node.js guard", () => {
    const launcher = readFileSync(join(home, ".freevibe", "bin", "freevibe"), "utf8");
    expect(launcher).toContain(`FREEVIBE_LAUNCHER_DIR='${join(home, ".freevibe", "bin")}'`);
    expect(launcher).toContain("export FREEVIBE_LAUNCHER_DIR");
    expect(launcher).toContain(`CLI='${join(home, ".freevibe", "pkg", "lib", "node_modules", "freevibe", "bin", "freevibe.cjs")}'`);
  });

  it("running it again changes nothing: one PATH line, same launcher", () => {
    expect(second.status, second.stderr + second.stdout).toBe(0);
    expect(second.stdout).toContain("already puts");
    const zshrc = readFileSync(join(home, ".zshrc"), "utf8");
    expect(zshrc).toBe('\n# freevibe\nexport PATH="$HOME/.freevibe/bin:$PATH"\n');
    expect(readdirSync(join(home, ".freevibe", "bin"))).toEqual(["freevibe"]);
  });
});
