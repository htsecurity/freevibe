/**
 * Does typing `freevibe` in a terminal open this app (J38)? `npx github:htsecurity/freevibe`, the
 * README's first step, runs freevibe from npm's cache and never installs the command; a global install
 * whose bin folder is not on PATH answers "command not found". This tells the two apart, so the app can
 * say what to type instead of leaving the user at "command not found".
 */
import { accessSync, constants, existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import type { Localized } from "../catalog/schema.js";
import { hasInvisible } from "./sanitize.js";
import { cachedLatest, latestVersion, updateNotice, type VersionCheckOptions } from "./version-check.js";
import { VERSION } from "../version.js";

/**
 * What makes `freevibe` a command: the npm package (`latest` there since 0.3.2, 2026-12-10; a 15 MB
 * install). Each release has to be published to npm too, or this installs the previous one. GitHub's
 * tarball of main also works, but installs the whole repo (29 MB on disk).
 * Never `npm install -g github:…`: npm 10 and 11 install a git package globally as a link to a temporary
 * clone they then delete, and with `--install-links` npm 10 "prepares" it (this package has a build
 * script) with a second global install that collides with the first (ENOTEMPTY).
 */
export const INSTALL_COMMAND = "npm install -g freevibe";

/**
 * The one-line installer for macOS and Linux (install.sh at the repo root): it needs no Node.js, npm or
 * sudo, and gives freevibe its own Node.js when the computer has none or an old one. The Node.js guard
 * (bin/freevibe.cjs) prints the same line; tests/lib-command-install.test.ts keeps them equal.
 */
export const INSTALLER_COMMAND = "curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh";

/** Everything the check reads from the process, injectable for tests. */
export interface CommandProbe {
  /** How this process was started: `process.argv[1]`. */
  readonly script: string | undefined;
  readonly pathEnv: string | undefined;
  /** Windows' PATHEXT (`.COM;.EXE;.BAT;.CMD`…). */
  readonly pathExt?: string | undefined;
  readonly platform: NodeJS.Platform;
  /** npm's global prefix, which npm passes to what npx runs (`npm_config_global_prefix`). */
  readonly globalPrefix?: string | undefined;
  /** The login shell and home folder: bash and sh expand a leading `~` in PATH entries, zsh does not. */
  readonly shell?: string | undefined;
  readonly home?: string | undefined;
  /**
   * The folder of the installer's launcher (`~/.freevibe/bin`), which exports it as
   * FREEVIBE_LAUNCHER_DIR. It comes from the environment, so it is only believed when it is an absolute
   * folder that really holds a runnable `freevibe`.
   */
  readonly launcherDir?: string | undefined;
  /** Whether a shell would run this file: a regular file, executable outside Windows. */
  readonly runnable: (file: string) => boolean;
  readonly realpath: (file: string) => string;
}

export type CommandState =
  /** `freevibe` in a terminal finds an installed freevibe. */
  | { readonly kind: "on-path" }
  /** Run once by npx (or pnpm dlx, bunx): the command is not installed. */
  | { readonly kind: "one-shot" }
  /**
   * Installed, but the folder that holds the command is not on PATH: npm's global bin folder, or with
   * `layout: "installer"` the launcher folder install.sh wrote (new terminals find it; this one may not yet).
   */
  | { readonly kind: "off-path"; readonly binDir: string; readonly layout?: "installer" }
  /** A checkout (`node dist/cli.js`) or an install layout this check does not know. */
  | { readonly kind: "unknown" };

/** Windows' default PATHEXT, when the variable is missing. */
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/**
 * Every shell skips a `freevibe` it cannot run (a file without the execute bit, a folder, a broken
 * link) and goes on down PATH, so only a runnable one counts.
 */
function isRunnable(file: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function processProbe(): CommandProbe {
  return {
    script: process.argv[1],
    pathEnv: process.env.PATH ?? process.env.Path,
    pathExt: process.env.PATHEXT,
    platform: process.platform,
    globalPrefix: process.env.npm_config_global_prefix,
    shell: process.env.SHELL,
    home: homedir(),
    launcherDir: process.env.FREEVIBE_LAUNCHER_DIR,
    runnable: (file) => isRunnable(file, process.platform),
    realpath: realpathSync,
  };
}

function pathsFor(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

function safeRealpath(probe: CommandProbe, file: string): string {
  try {
    return probe.realpath(file);
  } catch {
    return file;
  }
}

const segmentsOf = (file: string): readonly string[] => file.split(/[\\/]+/).filter((part) => part.length > 0);

/** npx keeps packages under `_npx`, pnpm dlx under `dlx`, bunx under `bunx-…`. */
function isOneShot(segments: readonly string[]): boolean {
  return segments.some((part) => part === "_npx" || part === "dlx" || part.startsWith("bunx-"));
}

/**
 * A project's `node_modules/.bin` (npx puts its own cache's first on the PATH it runs freevibe with, and
 * every folder's above it): a command found there only works inside that folder, not in a new terminal.
 */
function isPackageBin(dir: string): boolean {
  const segments = segmentsOf(dir);
  return segments.at(-1) === ".bin" && segments.at(-2) === "node_modules";
}

/**
 * npm (npx, `npm run`) puts its own folders first on the PATH it gives a command, the global bin folder
 * among them for a bare `npx freevibe`, and ends them with run-script's `node-gyp-bin`. The user's own
 * PATH is what follows the last of those.
 */
function isNpmPathEnd(dir: string): boolean {
  return segmentsOf(dir).at(-1) === "node-gyp-bin";
}

/**
 * bash expands a leading `~` in a PATH entry (`export PATH="~/bin:$PATH"`); zsh, fish and dash do not.
 * macOS's /bin/sh is bash; elsewhere it is often dash.
 */
function expandsTilde(probe: CommandProbe): boolean {
  const shell = posix.basename(probe.shell ?? "");
  return shell === "bash" || (shell === "sh" && probe.platform === "darwin");
}

function shellPathEntry(dir: string, probe: CommandProbe): string {
  if (probe.platform === "win32" || !expandsTilde(probe) || probe.home === undefined) return dir;
  if (dir === "~") return probe.home;
  return dir.startsWith("~/") ? `${probe.home}${dir.slice(1)}` : dir;
}

/** The PATH a new terminal would search: without npm's own entries and project `node_modules/.bin`. */
function userPath(probe: CommandProbe): readonly string[] {
  const entries = (probe.pathEnv ?? "").split(pathsFor(probe.platform).delimiter);
  const npmEnd = entries.reduce((last, dir, index) => (isNpmPathEnd(dir) ? index : last), -1);
  return entries
    .slice(npmEnd + 1)
    .filter((dir) => dir.length > 0 && !isPackageBin(dir))
    .map((dir) => shellPathEntry(dir, probe));
}

/** The file names a shell would run for `freevibe` (npm writes freevibe.cmd and freevibe.ps1 on Windows). */
function commandNames(probe: CommandProbe): readonly string[] {
  if (probe.platform !== "win32") return ["freevibe"];
  const extensions = (probe.pathExt ?? DEFAULT_PATHEXT).split(";").filter((ext) => ext.startsWith("."));
  return [...new Set([...extensions, ".ps1"].map((ext) => `freevibe${ext.toLowerCase()}`))];
}

function holdsCommand(probe: CommandProbe, dir: string): boolean {
  const paths = pathsFor(probe.platform);
  return commandNames(probe).some((name) => probe.runnable(paths.join(dir, name)));
}

function onPath(probe: CommandProbe): boolean {
  return userPath(probe).some((dir) => holdsCommand(probe, dir));
}

/** npm's global bin folder, when npx said where the prefix is and a `freevibe` command is in it. */
function installedOffPath(probe: CommandProbe): string | undefined {
  if (probe.globalPrefix === undefined || probe.globalPrefix.length === 0) return undefined;
  const binDir = probe.platform === "win32" ? probe.globalPrefix : posix.join(probe.globalPrefix, "bin");
  return holdsCommand(probe, binDir) ? binDir : undefined;
}

/** Where npm's global prefix would keep the command for a package at `real` (checked by the caller). */
function globalBinDir(real: string, platform: NodeJS.Platform): string | undefined {
  if (platform === "win32") {
    const at = real.toLowerCase().lastIndexOf("\\node_modules\\freevibe\\");
    return at > 0 ? real.slice(0, at) : undefined;
  }
  const at = real.lastIndexOf("/lib/node_modules/freevibe/");
  return at > 0 ? `${real.slice(0, at)}/bin` : at === 0 ? "/bin" : undefined;
}

/** The installer's launcher folder, when the launcher said where it is and the command is really there. */
function launcherFolder(probe: CommandProbe): string | undefined {
  const dir = probe.launcherDir;
  if (dir === undefined || !pathsFor(probe.platform).isAbsolute(dir)) return undefined;
  return holdsCommand(probe, dir) ? dir : undefined;
}

/**
 * Whether this freevibe was installed by install.sh (started through its launcher), and whether it
 * runs on the Node.js the installer downloaded (`~/.freevibe/runtime`) or on the user's own.
 */
export function installerLayout(probe: CommandProbe = processProbe(), execPath: string = process.execPath): { readonly ownNode: boolean } | undefined {
  const dir = launcherFolder(probe);
  if (dir === undefined) return undefined;
  const paths = pathsFor(probe.platform);
  const runtime = paths.join(paths.dirname(dir), "runtime");
  return { ownNode: execPath.startsWith(`${runtime}${paths.sep}`) };
}

/**
 * The command that updates this install: the installer again for an installer install, npm for a
 * global npm install. Undefined for npx (it installs nothing) and for a checkout.
 */
export function updateCommandFor(probe: CommandProbe = processProbe()): string | undefined {
  if (launcherFolder(probe) !== undefined) return INSTALLER_COMMAND;
  if (probe.script === undefined) return undefined;
  const real = safeRealpath(probe, probe.script);
  if (isOneShot(segmentsOf(real))) return undefined;
  return globalBinDir(real, probe.platform) !== undefined ? INSTALL_COMMAND : undefined;
}

export function commandState(probe: CommandProbe = processProbe()): CommandState {
  if (onPath(probe)) return { kind: "on-path" };
  // Before npm's folders: under the installer npm's own link (~/.freevibe/pkg/bin/freevibe) starts with
  // "#!/usr/bin/env node" and fails on a computer without Node.js. The launcher is the command.
  const launcher = launcherFolder(probe);
  if (launcher !== undefined) return { kind: "off-path", binDir: launcher, layout: "installer" };
  if (probe.script === undefined) return { kind: "unknown" };
  const real = safeRealpath(probe, probe.script);
  const binDir = isOneShot(segmentsOf(real)) ? installedOffPath(probe) : globalBinDir(real, probe.platform);
  if (binDir !== undefined && holdsCommand(probe, binDir)) return { kind: "off-path", binDir };
  return isOneShot(segmentsOf(real)) ? { kind: "one-shot" } : { kind: "unknown" };
}

/**
 * Characters a bin folder may hold and still go between double quotes in a pasted line: letters and
 * digits of any script (accented folder names), plus plain punctuation. No `:` on macOS and Linux,
 * where it splits PATH; no quotes, `$`, backticks or backslashes, which a shell reads inside them.
 */
const PLAIN_DIR = /^[\p{L}\p{N}\p{M} /._~+@,%=-]+$/u;
/** PowerShell reads only `"`, `$` and the backtick inside double quotes (and curly quotes as quotes). */
const PLAIN_WINDOWS_DIR = /^[\p{L}\p{N}\p{M} \\/._~+@,:%=()'-]+$/u;

const isPlain = (dir: string, pattern: RegExp): boolean => pattern.test(dir) && !hasInvisible(dir);

export interface ShellSetup {
  readonly shell: string | undefined;
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** Which startup files exist (macOS bash reads the first of .bash_profile, .bash_login, .profile). */
  readonly exists?: (file: string) => boolean;
  /** zsh's ZDOTDIR: when set to an absolute folder, zsh reads .zshrc from there instead of home. */
  readonly zdotdir?: string;
}

export function processShell(): ShellSetup {
  return { shell: process.env.SHELL, platform: process.platform, home: homedir(), exists: existsSync, zdotdir: process.env.ZDOTDIR };
}

/** `$HOME/…` for a folder inside the home folder, so the line reads as the user knows it. */
function homeRelative(dir: string, home: string): string {
  return home.length > 1 && (dir === home || dir.startsWith(`${home}/`)) ? `$HOME${dir.slice(home.length)}` : dir;
}

/**
 * The file a new bash terminal reads. macOS opens login shells, which read only the first of
 * .bash_profile, .bash_login and .profile: writing a new .bash_profile would hide an existing .profile.
 */
function bashStartupFile(setup: ShellSetup): string {
  if (setup.platform !== "darwin") return "~/.bashrc";
  const found = [".bash_profile", ".bash_login", ".profile"].find((name) => setup.exists?.(posix.join(setup.home, name)) === true);
  return `~/${found ?? ".bash_profile"}`;
}

/**
 * The .zshrc a new zsh reads: in ZDOTDIR when that is an absolute folder (install.sh believes the same),
 * else ~/.zshrc. A ZDOTDIR that cannot go between double quotes gives undefined: no line to paste.
 */
function zshStartupFile(setup: ShellSetup): string | undefined {
  const zdotdir = setup.zdotdir;
  if (zdotdir === undefined || !zdotdir.startsWith("/")) return "~/.zshrc";
  if (!isPlain(zdotdir, PLAIN_DIR)) return undefined;
  return `"${homeRelative(posix.join(zdotdir, ".zshrc"), setup.home)}"`;
}

/**
 * One line to paste that puts `binDir` on PATH for new terminals, for the user's shell, or undefined
 * when the folder's name cannot be written safely into a command. The POSIX line starts with a newline
 * so a startup file that does not end in one keeps its last line.
 */
export function pathFixLine(binDir: string, setup: ShellSetup = processShell()): string | undefined {
  if (setup.platform === "win32") {
    if (!isPlain(binDir, PLAIN_WINDOWS_DIR)) return undefined;
    return `[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";${binDir}", "User")`;
  }
  if (!isPlain(binDir, PLAIN_DIR)) return undefined;
  const dir = homeRelative(binDir, setup.home);
  const shell = posix.basename(setup.shell ?? "");
  if (shell === "fish") return `fish_add_path "${dir}"`;
  const profile = shell === "zsh" ? zshStartupFile(setup) : shell === "bash" ? bashStartupFile(setup) : "~/.profile";
  if (profile === undefined) return undefined;
  return `printf '\\n%s\\n' 'export PATH="${dir}:$PATH"' >> ${profile}`;
}

/** What to do when the folder's name cannot go into a pasted line (doctor's fix and the hint). */
export function addFolderByHand(platform: NodeJS.Platform): Localized {
  return platform === "win32"
    ? { en: "Add the folder `npm prefix -g` prints to your Path, then open a new terminal.", es: "Añade a tu Path la carpeta que dice `npm prefix -g` y abre una terminal nueva." }
    : { en: "Add the bin folder inside the one `npm prefix -g` prints to your PATH, then open a new terminal.", es: "Añade a tu PATH la carpeta bin que hay dentro de la que dice `npm prefix -g` y abre una terminal nueva." };
}

/** "Paste this", naming PowerShell on Windows, where the line is PowerShell and not cmd or Git Bash. */
export function pasteHere(platform: NodeJS.Platform): Localized {
  return platform === "win32" ? { en: "paste this into PowerShell", es: "pega esto en PowerShell" } : { en: "paste this", es: "pega esto" };
}

/** What to say when typing `freevibe` would not open the app: the sentence, then the line to paste. */
export interface CommandHint {
  readonly lead: Localized;
  /** Shown alone on its own row, never wrapped, so copying the row copies exactly the command. */
  readonly command?: string;
}

export interface PendingUpdateOptions extends Pick<VersionCheckOptions, "home" | "now" | "env"> {
  /** Starts the daily check without waiting for it (default: latestVersion in the background). */
  readonly refresh?: () => void;
}

/**
 * "A newer freevibe is out", for startup: from what the last check saved, so nothing waits for the
 * network; when that answer is a day old a new check runs in the background for next time. Nothing
 * is read or asked for npx or a checkout, which have no update command, or with the check turned off.
 */
export function pendingUpdateHint(probe: CommandProbe = processProbe(), options: PendingUpdateOptions = {}): CommandHint | undefined {
  const command = updateCommandFor(probe);
  if (command === undefined) return undefined;
  const cached = cachedLatest(options);
  if (cached.stale) (options.refresh ?? (() => void latestVersion(options).catch(() => undefined)))();
  return updateNotice({ latest: cached.latest, current: VERSION, command });
}

/**
 * The hint for the CLI (home, web) and the welcome card. A bin folder is named only when its name is
 * plain enough to paste (pathFixLine), so no control character from a path reaches the terminal.
 * When typing `freevibe` already works, the one thing left to say is that a newer version is out.
 */
export function commandHint(
  state: CommandState,
  fixLine: (binDir: string) => string | undefined = (dir) => pathFixLine(dir),
  platform: NodeJS.Platform = process.platform,
  pendingUpdate: () => CommandHint | undefined = () => pendingUpdateHint(),
): CommandHint | undefined {
  if (state.kind === "one-shot") {
    return { lead: { en: "To type just freevibe (and use its commands), install it once:", es: "Para escribir solo freevibe (y usar sus comandos), instálalo una vez:" }, command: INSTALL_COMMAND };
  }
  if (state.kind === "on-path") return pendingUpdate();
  if (state.kind !== "off-path") return undefined;
  const line = fixLine(state.binDir);
  if (state.layout === "installer") {
    // The installer already wrote the PATH line for new terminals; the line is for when it could not.
    if (line === undefined) return { lead: { en: "freevibe is installed. Open a new terminal and type freevibe.", es: "freevibe está instalado. Abre una terminal nueva y escribe freevibe." } };
    return {
      lead: {
        en: "freevibe is installed. Open a new terminal and type freevibe. If it says command not found, paste this and open another one:",
        es: "freevibe está instalado. Abre una terminal nueva y escribe freevibe. Si dice «command not found», pega esto y abre otra:",
      },
      command: line,
    };
  }
  if (line === undefined) {
    const byHand = addFolderByHand(platform);
    return {
      lead: {
        en: `freevibe is installed, but your terminal does not find it. ${byHand.en}`,
        es: `freevibe está instalado, pero tu terminal no lo encuentra. ${byHand.es}`,
      },
    };
  }
  const paste = pasteHere(platform);
  return {
    lead: {
      en: `freevibe is installed in ${state.binDir}, but your terminal does not look for commands there: ${paste.en}, then open a new terminal:`,
      es: `freevibe está instalado en ${state.binDir}, pero tu terminal no busca comandos ahí: ${paste.es} y abre una terminal nueva:`,
    },
    command: line,
  };
}

export interface HintWriter {
  hint(text: string): void;
  line(text: string): void;
}

/** The hint for the CLI: the sentence, then the command alone on the next row. */
export function writeCommandHint(hint: CommandHint, out: HintWriter, translate: (text: Localized) => string): void {
  out.hint(translate(hint.lead));
  if (hint.command !== undefined) out.line(`    ${hint.command}`);
}
