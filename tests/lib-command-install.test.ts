import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandHint, commandState, INSTALL_COMMAND, INSTALLER_COMMAND, installerLayout, pathFixLine, processProbe, processShell, writeCommandHint, type CommandProbe } from "../src/lib/command-install.js";

/**
 * J38: typing `freevibe` after the README's `npx github:htsecurity/freevibe` says "command not found",
 * because npx never installs the command. commandState tells that apart from a working install.
 */

const NPX_CACHE = "/Users/ana/.npm/_npx/27c9d1728d770cd1/node_modules";
const NPX_SCRIPT = `${NPX_CACHE}/.bin/freevibe`;
const NPX_REAL = `${NPX_CACHE}/freevibe/dist/cli.js`;
const GLOBAL_REAL = "/opt/homebrew/lib/node_modules/freevibe/dist/cli.js";

function probe(files: readonly string[], overrides: Partial<CommandProbe> = {}): CommandProbe {
  const links: Record<string, string> = { [NPX_SCRIPT]: NPX_REAL, "/opt/homebrew/bin/freevibe": GLOBAL_REAL };
  return {
    script: NPX_SCRIPT,
    pathEnv: `${NPX_CACHE}/.bin:/Users/ana/proyecto/node_modules/.bin:/Users/ana/node_modules/.bin:/opt/homebrew/bin:/usr/bin:/bin`,
    platform: "darwin",
    runnable: (file) => files.includes(file),
    realpath: (file) => links[file] ?? file,
    ...overrides,
  };
}

describe("commandState (J38)", () => {
  it("run by npx, the cache's own node_modules/.bin on PATH does not count as installed", () => {
    expect(commandState(probe([NPX_SCRIPT, "/Users/ana/proyecto/node_modules/.bin/freevibe"]))).toEqual({ kind: "one-shot" });
  });

  it("run by npx with a global install on PATH, typing freevibe already works", () => {
    expect(commandState(probe([NPX_SCRIPT, "/opt/homebrew/bin/freevibe"]))).toEqual({ kind: "on-path" });
  });

  it("a global install whose bin folder is on PATH works", () => {
    const global = probe(["/opt/homebrew/bin/freevibe"], { script: "/opt/homebrew/bin/freevibe", pathEnv: "/opt/homebrew/bin:/usr/bin" });
    expect(commandState(global)).toEqual({ kind: "on-path" });
  });

  it("a global install whose bin folder is not on PATH names that folder", () => {
    const real = "/Users/ana/.npm-global/lib/node_modules/freevibe/dist/cli.js";
    const offPath = probe(["/Users/ana/.npm-global/bin/freevibe"], { script: real, pathEnv: "/usr/bin:/bin" });
    expect(commandState(offPath)).toEqual({ kind: "off-path", binDir: "/Users/ana/.npm-global/bin" });
  });

  it("a checkout run with node dist/cli.js is unknown, not a missing install", () => {
    const checkout = probe([], { script: "/Users/ana/freevibe/dist/cli.js", pathEnv: "/usr/bin:/bin" });
    expect(commandState(checkout)).toEqual({ kind: "unknown" });
  });

  it("pnpm dlx and bunx count as one-shot runs too", () => {
    const dlx = "/Users/ana/Library/Caches/pnpm/dlx/abc123/node_modules/freevibe/dist/cli.js";
    const bunx = "/private/tmp/bunx-501-freevibe@latest/node_modules/freevibe/dist/cli.js";
    expect(commandState(probe([], { script: dlx, pathEnv: "/usr/bin" }))).toEqual({ kind: "one-shot" });
    expect(commandState(probe([], { script: bunx, pathEnv: "/usr/bin" }))).toEqual({ kind: "one-shot" });
  });

  it("no PATH at all is not a crash", () => {
    expect(commandState(probe([], { pathEnv: undefined }))).toEqual({ kind: "one-shot" });
  });

  it("a realpath that throws falls back to the path as given", () => {
    const throwing = probe([], { realpath: () => { throw new Error("ENOENT"); } });
    expect(commandState(throwing)).toEqual({ kind: "one-shot" });
  });

  describe("on Windows", () => {
    const appData = "C:\\Users\\Ana\\AppData\\Roaming\\npm";
    const npxWin = "C:\\Users\\Ana\\AppData\\Local\\npm-cache\\_npx\\27c9d\\node_modules\\freevibe\\dist\\cli.js";
    const win = (files: readonly string[], overrides: Partial<CommandProbe> = {}): CommandProbe =>
      probe(files, { platform: "win32", script: npxWin, pathEnv: `C:\\Users\\Ana\\AppData\\Local\\npm-cache\\_npx\\27c9d\\node_modules\\.bin;${appData};C:\\Windows`, pathExt: ".COM;.EXE;.BAT;.CMD", ...overrides });

    it("finds npm's freevibe.cmd shim in the global folder", () => {
      expect(commandState(win([`${appData}\\freevibe.cmd`]))).toEqual({ kind: "on-path" });
    });

    it("npx's own .bin shim does not count", () => {
      expect(commandState(win(["C:\\Users\\Ana\\AppData\\Local\\npm-cache\\_npx\\27c9d\\node_modules\\.bin\\freevibe.cmd"]))).toEqual({ kind: "one-shot" });
    });

    it("a global install off PATH names the npm folder", () => {
      const real = `${appData}\\node_modules\\freevibe\\dist\\cli.js`;
      expect(commandState(win([`${appData}\\freevibe.cmd`], { script: real, pathEnv: "C:\\Windows" }))).toEqual({ kind: "off-path", binDir: appData });
    });

    it("a project's own freevibe (a dependency) is not a global install off PATH", () => {
      const local = "C:\\proj\\node_modules\\freevibe\\dist\\cli.js";
      expect(commandState(win([], { script: local, pathEnv: "C:\\proj\\node_modules\\.bin;C:\\Windows" }))).toEqual({ kind: "unknown" });
    });
  });
});

describe("pathFixLine (J38)", () => {
  const home = "/Users/ana";

  it("zsh appends an export line to ~/.zshrc, with the home folder as $HOME", () => {
    expect(pathFixLine("/Users/ana/.npm-global/bin", { shell: "/bin/zsh", platform: "darwin", home })).toBe(`printf '\\n%s\\n' 'export PATH="$HOME/.npm-global/bin:$PATH"' >> ~/.zshrc`);
  });

  it("zsh with an absolute ZDOTDIR appends to $ZDOTDIR/.zshrc, where zsh reads it, as install.sh does", () => {
    const line = (zdotdir: string | undefined) => pathFixLine("/Users/ana/.freevibe/bin", { shell: "/bin/zsh", platform: "darwin", home, zdotdir });
    expect(line("/Users/ana/.config/zsh")).toBe(`printf '\\n%s\\n' 'export PATH="$HOME/.freevibe/bin:$PATH"' >> "$HOME/.config/zsh/.zshrc"`);
    expect(line("/Users/ana/.config/zsh/")).toMatch(/>> "\$HOME\/\.config\/zsh\/\.zshrc"$/u);
    expect(line("/etc/zsh conf")).toMatch(/>> "\/etc\/zsh conf\/\.zshrc"$/u);
    // Not absolute, or not set: zsh's own default, as install.sh does.
    for (const ignored of [undefined, "", "zd", "~/zsh"]) expect(line(ignored)).toMatch(/>> ~\/\.zshrc$/u);
    // Bash and other shells do not read ZDOTDIR.
    expect(pathFixLine("/opt/node/bin", { shell: "/bin/bash", platform: "linux", home, zdotdir: "/Users/ana/.config/zsh" })).toMatch(/>> ~\/\.bashrc$/u);
  });

  it("a ZDOTDIR that cannot be quoted safely gets no command line (the by-hand advice instead)", () => {
    for (const zdotdir of ["/Users/ana/$(rm -rf ~)", "/Users/ana/`x`", '/Users/ana/"x"', "/Users/ana/it's", "/Users/ana/a\nb", "/Users/ana/a\\b"]) {
      expect(pathFixLine("/Users/ana/.freevibe/bin", { shell: "/bin/zsh", platform: "darwin", home, zdotdir })).toBeUndefined();
    }
  });

  it("the doctor and the hint read ZDOTDIR from the environment", () => {
    const saved = process.env.ZDOTDIR;
    try {
      process.env.ZDOTDIR = "/opt/zdot";
      expect(processShell().zdotdir).toBe("/opt/zdot");
      delete process.env.ZDOTDIR;
      expect(processShell().zdotdir).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.ZDOTDIR;
      else process.env.ZDOTDIR = saved;
    }
  });

  it("bash uses ~/.bash_profile on macOS and ~/.bashrc on Linux", () => {
    expect(pathFixLine("/opt/node/bin", { shell: "/bin/bash", platform: "darwin", home })).toBe(`printf '\\n%s\\n' 'export PATH="/opt/node/bin:$PATH"' >> ~/.bash_profile`);
    expect(pathFixLine("/opt/node/bin", { shell: "/usr/bin/bash", platform: "linux", home })).toBe(`printf '\\n%s\\n' 'export PATH="/opt/node/bin:$PATH"' >> ~/.bashrc`);
  });

  it("macOS bash keeps the startup file it already reads, so an existing ~/.profile is not hidden", () => {
    const only = (name: string) => (file: string) => file === `${home}/${name}`;
    expect(pathFixLine("/opt/node/bin", { shell: "/bin/bash", platform: "darwin", home, exists: only(".profile") })).toMatch(/>> ~\/\.profile$/u);
    expect(pathFixLine("/opt/node/bin", { shell: "/bin/bash", platform: "darwin", home, exists: only(".bash_login") })).toMatch(/>> ~\/\.bash_login$/u);
    const both = (file: string) => file === `${home}/.bash_profile` || file === `${home}/.profile`;
    expect(pathFixLine("/opt/node/bin", { shell: "/bin/bash", platform: "darwin", home, exists: both })).toMatch(/>> ~\/\.bash_profile$/u);
  });

  it("fish uses fish_add_path, other shells ~/.profile", () => {
    expect(pathFixLine("/opt/node/bin", { shell: "/opt/homebrew/bin/fish", platform: "darwin", home })).toBe(`fish_add_path "/opt/node/bin"`);
    expect(pathFixLine("/opt/node/bin", { shell: undefined, platform: "linux", home })).toBe(`printf '\\n%s\\n' 'export PATH="/opt/node/bin:$PATH"' >> ~/.profile`);
  });

  it("Windows sets the user's Path in PowerShell", () => {
    expect(pathFixLine("C:\\Users\\Ana\\AppData\\Roaming\\npm", { shell: undefined, platform: "win32", home: "C:\\Users\\Ana" }))
      .toBe(`[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";C:\\Users\\Ana\\AppData\\Roaming\\npm", "User")`);
  });

  it("a folder name that cannot be quoted safely gets no command line", () => {
    for (const dir of [`/Users/ana/it's/bin`, "/Users/ana/$(rm)/bin", '/Users/ana/"x"/bin', "/Users/ana/`x`/bin", "/Users/ana/a\nb/bin", "/Users/ana/a:b/bin", "/Users/ana/a\u202eb/bin", "/Users/ana/a\ufe0fb/bin", "/Users/ana/a\\b/bin"]) {
      expect(pathFixLine(dir, { shell: "/bin/zsh", platform: "darwin", home })).toBeUndefined();
    }
    expect(pathFixLine('C:\\Users\\"x"\\npm', { shell: undefined, platform: "win32", home: "C:\\Users\\x" })).toBeUndefined();
    for (const dir of ["C:\\Users\\$x\\npm", "C:\\Users\\a`b\\npm", "C:\\Users\\a\u201cb\\npm", "C:\\a;b\\npm"]) {
      expect(pathFixLine(dir, { shell: undefined, platform: "win32", home: "C:\\Users\\x" })).toBeUndefined();
    }
  });

  it("accented folder names (and an apostrophe on Windows) still get a line", () => {
    expect(pathFixLine("/Users/ana/Programación/.npm-global/bin", { shell: "/bin/zsh", platform: "darwin", home })).toBe(`printf '\\n%s\\n' 'export PATH="$HOME/Programación/.npm-global/bin:$PATH"' >> ~/.zshrc`);
    expect(pathFixLine("/Users/ana/Programacio\u0301n/bin", { shell: "/bin/zsh", platform: "darwin", home })).toContain("Programacio\u0301n");
    expect(pathFixLine("C:\\Users\\José O'Brien\\AppData\\Roaming\\npm", { shell: undefined, platform: "win32", home: "C:\\Users\\x" })).toContain(";C:\\Users\\José O'Brien\\AppData\\Roaming\\npm\"");
  });

  it("installs the npm package, never a github: spec", () => {
    expect(INSTALL_COMMAND).toBe("npm install -g freevibe");
  });
});

describe("npx with a global install off PATH (J38)", () => {
  it("finds the global command through the prefix npx passes, and names its folder", () => {
    const state = commandState(probe([NPX_SCRIPT, "/Users/ana/.npm-global/bin/freevibe"], { globalPrefix: "/Users/ana/.npm-global" }));
    expect(state).toEqual({ kind: "off-path", binDir: "/Users/ana/.npm-global/bin" });
  });

  it("without a command in the global prefix it stays a one-shot run", () => {
    expect(commandState(probe([NPX_SCRIPT], { globalPrefix: "/Users/ana/.npm-global" }))).toEqual({ kind: "one-shot" });
  });

  it("on Windows the prefix itself holds freevibe.cmd", () => {
    const appData = "C:\\Users\\Ana\\AppData\\Roaming\\npm";
    const script = "C:\\Users\\Ana\\AppData\\Local\\npm-cache\\_npx\\27c9d\\node_modules\\freevibe\\dist\\cli.js";
    const state = commandState(probe([`${appData}\\freevibe.cmd`], { platform: "win32", script, pathEnv: "C:\\Windows", globalPrefix: appData }));
    expect(state).toEqual({ kind: "off-path", binDir: appData });
  });
});

describe("commandHint (J38)", () => {
  it("after npx: the install command", () => {
    expect(commandHint({ kind: "one-shot" })).toEqual({ lead: { en: "To type just freevibe (and use its commands), install it once:", es: "Para escribir solo freevibe (y usar sus comandos), instálalo una vez:" }, command: INSTALL_COMMAND });
  });

  it("off PATH: the folder and the line, naming PowerShell on Windows", () => {
    const hint = commandHint({ kind: "off-path", binDir: "C:\\npm" }, () => "LINE", "win32");
    expect(hint?.lead.es).toBe("freevibe está instalado en C:\\npm, pero tu terminal no busca comandos ahí: pega esto en PowerShell y abre una terminal nueva:");
    expect(hint?.command).toBe("LINE");
    expect(commandHint({ kind: "off-path", binDir: "/x/bin" }, () => "LINE", "darwin")?.lead.en).toBe("freevibe is installed in /x/bin, but your terminal does not look for commands there: paste this, then open a new terminal:");
  });

  it("off PATH with a folder that cannot be pasted: no folder name and no command", () => {
    const hint = commandHint({ kind: "off-path", binDir: "/x/\u001b]0;pwned\u0007/bin" }, () => undefined, "linux");
    expect(hint?.command).toBeUndefined();
    expect(hint?.lead.en).not.toContain("pwned");
    expect(hint?.lead.en).toContain("bin folder inside the one `npm prefix -g` prints");
  });

  it("nothing to say when typing freevibe works, or for a checkout", () => {
    expect(commandHint({ kind: "on-path" }, undefined, undefined, () => undefined)).toBeUndefined();
    expect(commandHint({ kind: "unknown" })).toBeUndefined();
  });

  it("the CLI prints the sentence, then the command alone on its own row", () => {
    const hint = commandHint({ kind: "one-shot" });
    const rows: string[] = [];
    if (hint) writeCommandHint(hint, { hint: (text) => rows.push(`hint:${text}`), line: (text) => rows.push(`line:${text}`) }, (text) => text.es);
    expect(rows).toEqual(["hint:Para escribir solo freevibe (y usar sus comandos), instálalo una vez:", "line:    npm install -g freevibe"]);
  });
});

describe("what a new terminal would really run (J38 review)", () => {
  it("a freevibe on PATH that cannot run does not count, and the real install is named", () => {
    // ~/.local/bin/freevibe is a leftover without the execute bit: every shell skips it and goes on down PATH.
    const real = "/Users/ana/.npm-global/lib/node_modules/freevibe/dist/cli.js";
    const state = commandState(probe(["/Users/ana/.npm-global/bin/freevibe"], { script: real, pathEnv: "/Users/ana/.local/bin:/usr/bin" }));
    expect(state).toEqual({ kind: "off-path", binDir: "/Users/ana/.npm-global/bin" });
  });

  it.skipIf(process.platform === "win32")("on disk, only an executable regular file is runnable", () => {
    const dir = mkdtempSync(join(tmpdir(), "fv-cmd-"));
    try {
      const file = join(dir, "freevibe");
      writeFileSync(file, "#!/bin/sh\n", { mode: 0o644 });
      const { runnable } = processProbe();
      expect(runnable(file)).toBe(false);
      chmodSync(file, 0o755);
      expect(runnable(file)).toBe(true);
      expect(runnable(dir)).toBe(false);
      expect(runnable(join(dir, "missing"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bare `npx freevibe` runs the global copy and puts its folder first: only the user's PATH after npm's own counts", () => {
    const binDir = "/Users/ana/.npm-global/bin";
    const real = "/Users/ana/.npm-global/lib/node_modules/freevibe/dist/cli.js";
    const npxPath = [binDir, "/Users/ana/proj/node_modules/.bin", "/Users/ana/node_modules/.bin", "/node_modules/.bin", "/opt/homebrew/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin", "/opt/homebrew/bin", "/usr/bin"].join(":");
    const links = (file: string) => (file === `${binDir}/freevibe` ? real : file);
    const state = commandState(probe([`${binDir}/freevibe`], { script: `${binDir}/freevibe`, pathEnv: npxPath, realpath: links }));
    expect(state).toEqual({ kind: "off-path", binDir });
    const onUserPath = commandState(probe([`${binDir}/freevibe`], { script: `${binDir}/freevibe`, pathEnv: `${npxPath}:${binDir}`, realpath: links }));
    expect(onUserPath).toEqual({ kind: "on-path" });
  });

  it("a dependency in a folder named lib is not a global install whose bin is missing", () => {
    const state = commandState(probe([], { script: "/Users/ana/work/lib/node_modules/freevibe/dist/cli.js", pathEnv: "/usr/bin" }));
    expect(state).toEqual({ kind: "unknown" });
  });

  it("bash (and macOS sh, which is bash) follow a literal ~ in PATH; zsh and dash do not", () => {
    const files = ["/Users/ana/.npm-global/bin/freevibe"];
    const base = { script: "/Users/ana/.npm-global/lib/node_modules/freevibe/dist/cli.js", pathEnv: "~/.npm-global/bin:/usr/bin", home: "/Users/ana" };
    const offPath = { kind: "off-path", binDir: "/Users/ana/.npm-global/bin" };
    expect(commandState(probe(files, { ...base, shell: "/bin/bash" }))).toEqual({ kind: "on-path" });
    expect(commandState(probe(files, { ...base, shell: "/bin/sh" }))).toEqual({ kind: "on-path" });
    expect(commandState(probe(files, { ...base, shell: "/bin/sh", platform: "linux" }))).toEqual(offPath);
    expect(commandState(probe(files, { ...base, shell: "/bin/zsh" }))).toEqual(offPath);
  });
});

/**
 * The installer layout (install.sh): the command is the launcher in ~/.freevibe/bin, which exports
 * FREEVIBE_LAUNCHER_DIR. npm's own link under ~/.freevibe/pkg/bin starts with "#!/usr/bin/env node" and
 * fails on a computer without Node.js, so it must never be the folder the user is told to add.
 */
describe("installer layout (v0.4)", () => {
  const HOME = "/Users/ana";
  const LAUNCHER_DIR = `${HOME}/.freevibe/bin`;
  const PKG_REAL = `${HOME}/.freevibe/pkg/lib/node_modules/freevibe/dist/cli.js`;
  const installer = (files: readonly string[], overrides: Partial<CommandProbe> = {}): CommandProbe =>
    probe(files, { script: PKG_REAL, pathEnv: "/usr/bin:/bin", launcherDir: LAUNCHER_DIR, home: HOME, shell: "/bin/zsh", ...overrides });

  it("right after installing (launcher folder not on PATH yet) it names the launcher folder, not npm's", () => {
    const state = commandState(installer([`${LAUNCHER_DIR}/freevibe`, `${HOME}/.freevibe/pkg/bin/freevibe`]));
    expect(state).toEqual({ kind: "off-path", binDir: LAUNCHER_DIR, layout: "installer" });
  });

  it("with the launcher folder on PATH, typing freevibe works", () => {
    expect(commandState(installer([`${LAUNCHER_DIR}/freevibe`], { pathEnv: `${LAUNCHER_DIR}:/usr/bin:/bin` }))).toEqual({ kind: "on-path" });
  });

  it("a launcher folder that does not hold the command, or is not absolute, is ignored", () => {
    expect(commandState(installer([]))).toEqual({ kind: "unknown" });
    expect(commandState(installer(["bin/freevibe"], { launcherDir: "bin" }))).toEqual({ kind: "unknown" });
    expect(commandState(installer([`${LAUNCHER_DIR}/freevibe`], { launcherDir: "" }))).toEqual({ kind: "unknown" });
  });

  it("the line to paste puts ~/.freevibe/bin on PATH, never ~/.freevibe/pkg/bin", () => {
    const state = commandState(installer([`${LAUNCHER_DIR}/freevibe`]));
    if (state.kind !== "off-path") throw new Error("expected off-path");
    expect(pathFixLine(state.binDir, { shell: "/bin/zsh", platform: "darwin", home: HOME })).toBe(`printf '\\n%s\\n' 'export PATH="$HOME/.freevibe/bin:$PATH"' >> ~/.zshrc`);
  });

  it("the hint says to open a new terminal first, and gives the line in case that is not enough", () => {
    const hint = commandHint({ kind: "off-path", binDir: LAUNCHER_DIR, layout: "installer" }, () => "LINE", "darwin");
    expect(hint).toEqual({
      lead: {
        en: "freevibe is installed. Open a new terminal and type freevibe. If it says command not found, paste this and open another one:",
        es: "freevibe está instalado. Abre una terminal nueva y escribe freevibe. Si dice «command not found», pega esto y abre otra:",
      },
      command: "LINE",
    });
  });

  it("a launcher folder that cannot be pasted: no folder name, no command and no npm advice", () => {
    const hint = commandHint({ kind: "off-path", binDir: "/x/\u001b]0;pwned\u0007/bin", layout: "installer" }, () => undefined, "linux");
    expect(hint).toEqual({ lead: { en: "freevibe is installed. Open a new terminal and type freevibe.", es: "freevibe está instalado. Abre una terminal nueva y escribe freevibe." } });
  });

  it("the installer line is the one the Node.js guard prints", () => {
    expect(INSTALLER_COMMAND).toBe("curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh");
    const launcher: unknown = createRequire(import.meta.url)("../bin/freevibe.cjs");
    expect(launcher).toEqual(expect.objectContaining({ INSTALL_LINE: INSTALLER_COMMAND }));
  });

  it("knows an installer install, and whether it runs on freevibe's own Node.js", () => {
    const own = `${HOME}/.freevibe/runtime/node-v24.24.0-darwin-arm64/bin/node`;
    expect(installerLayout(installer([`${LAUNCHER_DIR}/freevibe`]), own)).toEqual({ ownNode: true });
    expect(installerLayout(installer([`${LAUNCHER_DIR}/freevibe`]), "/opt/homebrew/bin/node")).toEqual({ ownNode: false });
    expect(installerLayout(installer([]), own)).toBeUndefined();
    expect(installerLayout(probe([`${LAUNCHER_DIR}/freevibe`]), own)).toBeUndefined();
  });
});
