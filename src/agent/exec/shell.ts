/**
 * Shell resolution and invocation (spec §5.4, §5.5). Pure: the file system is reached only through
 * the injected `isFile`, and nothing here starts a process (only run.ts does, A13.3).
 *
 * POSIX: an `/ajustes` override, else `/bin/bash`, else `/bin/sh`. Windows order: the override, Git
 * Bash in its known folders, the bash.exe that belongs to git.exe on PATH (never System32 or
 * WindowsApps, the WSL launchers), pwsh.exe on PATH, then Windows PowerShell.
 */
import { statSync } from "node:fs";
import path from "node:path";

export type ShellKind = "bash" | "sh" | "git-bash" | "pwsh" | "powershell";

export interface ShellSpec {
  readonly kind: ShellKind;
  /** Absolute path of the shell binary. */
  readonly path: string;
  /** Shown in prompts and the tool description: "bash", "Git Bash", "PowerShell 7"… */
  readonly label: string;
}

export interface ShellProbe {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isFile: (p: string) => boolean;
  /** The `/ajustes` shell override: used only when it is an absolute path to an existing file. */
  readonly override?: string;
}

export interface ShellInvocation {
  readonly file: string;
  readonly args: readonly string[];
  /** Variables set for this child only, on top of the scrubbed environment. */
  readonly env: Readonly<Record<string, string>>;
}

const LABELS: Readonly<Record<ShellKind, string>> = {
  bash: "bash",
  sh: "sh",
  "git-bash": "Git Bash",
  pwsh: "PowerShell 7",
  powershell: "Windows PowerShell 5.1",
};

/**
 * Prepended to every PowerShell command: no progress records (with output redirected, PowerShell writes
 * them as `#< CLIXML` blobs, such as "Preparing modules for first use", into what the model reads; seen on
 * Windows CI), and UTF-8 output (§5.5).
 */
export const POWERSHELL_PREFIX = "$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ";
/**
 * How every "the command never started" output begins (run.ts, host-executor.ts). It lives here
 * because those files and run-command.ts may not import each other.
 */
export const NOT_STARTED_PREFIX = "Could not start the command: ";

/**
 * ExecResult has no started flag (an S0 contract issue). The executors mark the result objects they
 * build for a command that never started, and run-command.ts asks by identity, so a command that prints
 * NOT_STARTED_PREFIX and is then killed is still reported as killed.
 */
const notStartedResults = new WeakSet<object>();

export function markNotStarted<T extends object>(result: T): T {
  notStartedResults.add(result);
  return result;
}

export function isNotStarted(result: object): boolean {
  return notStartedResults.has(result);
}
/** Git Bash reads the command from this variable, which avoids the ~8 KB argument cut (§5.5). */
export const COMMAND_VARIABLE = "FREEVIBE_CMD";
const WSL_LAUNCHERS = /\\(system32|windowsapps)(\\|$)/i;

const spec = (kind: ShellKind, file: string): ShellSpec => ({ kind, path: file, label: LABELS[kind] });

function defaultIsFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Environment lookup, case-insensitive on Windows. */
function envValue(probe: ShellProbe, name: string): string | undefined {
  if (probe.platform !== "win32") return probe.env[name];
  const key = Object.keys(probe.env).find((candidate) => candidate.toLowerCase() === name.toLowerCase() && probe.env[candidate] !== undefined);
  return key === undefined ? undefined : probe.env[key];
}

function kindFromName(file: string, platform: NodeJS.Platform): ShellKind {
  const base = (platform === "win32" ? path.win32 : path.posix).basename(file).toLowerCase();
  if (base.startsWith("pwsh")) return "pwsh";
  if (base.startsWith("powershell")) return "powershell";
  if (base.startsWith("bash")) return platform === "win32" ? "git-bash" : "bash";
  return "sh";
}

function fromOverride(probe: ShellProbe): ShellSpec | undefined {
  const file = probe.override;
  const api = probe.platform === "win32" ? path.win32 : path.posix;
  if (file === undefined || !api.isAbsolute(file) || !probe.isFile(file)) return undefined;
  return spec(kindFromName(file, probe.platform), file);
}

/** The bash.exe next to a git.exe found in `dir` (`<Git>\cmd`, `<Git>\bin` or `<Git>\mingw64\bin`). */
function bashForGitDir(dir: string): string {
  const api = path.win32;
  const parent = api.dirname(dir);
  const root = api.basename(parent).toLowerCase() === "mingw64" ? api.dirname(parent) : parent;
  return api.join(root, "bin", "bash.exe");
}

function windowsShell(probe: ShellProbe): ShellSpec {
  const api = path.win32;
  const found = (file: string | undefined): file is string => file !== undefined && !WSL_LAUNCHERS.test(file) && probe.isFile(file);
  const programFiles = envValue(probe, "ProgramFiles");
  const localAppData = envValue(probe, "LocalAppData");
  const known = [
    programFiles ? api.join(programFiles, "Git", "bin", "bash.exe") : undefined,
    localAppData ? api.join(localAppData, "Programs", "Git", "bin", "bash.exe") : undefined,
  ];
  const gitBash = known.find(found);
  if (gitBash) return spec("git-bash", gitBash);
  const pathDirs = (envValue(probe, "Path") ?? "").split(";").filter((dir) => dir.length > 0 && api.isAbsolute(dir));
  const viaGit = pathDirs
    .filter((dir) => !WSL_LAUNCHERS.test(dir) && probe.isFile(api.join(dir, "git.exe")))
    .map(bashForGitDir)
    .find(found);
  if (viaGit) return spec("git-bash", viaGit);
  const pwsh = pathDirs.map((dir) => api.join(dir, "pwsh.exe")).find((file) => probe.isFile(file));
  if (pwsh) return spec("pwsh", pwsh);
  const systemRoot = envValue(probe, "SystemRoot");
  const root = systemRoot && api.isAbsolute(systemRoot) ? systemRoot : "C:\\Windows";
  return spec("powershell", api.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
}

/** Picks the shell for run_command and !cmd. Defaults to this process's platform, environment and disk. */
export function resolveShell(partial: Partial<ShellProbe> = {}): ShellSpec {
  const probe: ShellProbe = { platform: process.platform, env: process.env, isFile: defaultIsFile, ...partial };
  const chosen = fromOverride(probe);
  if (chosen) return chosen;
  if (probe.platform === "win32") return windowsShell(probe);
  return probe.isFile("/bin/bash") ? spec("bash", "/bin/bash") : spec("sh", "/bin/sh");
}

/** PowerShell's -EncodedCommand: base64 of UTF-16LE, with the UTF-8 output prefix (§5.5). */
export function encodePowerShellCommand(command: string): string {
  return Buffer.from(`${POWERSHELL_PREFIX}${command}`, "utf16le").toString("base64");
}

/** How to start `command` in `shell`. The execution policy is never bypassed. */
export function shellInvocation(shell: ShellSpec, command: string): ShellInvocation {
  switch (shell.kind) {
    case "git-bash":
      return { file: shell.path, args: ["-c", `eval "$${COMMAND_VARIABLE}"`], env: { [COMMAND_VARIABLE]: command } };
    case "pwsh":
    case "powershell":
      return { file: shell.path, args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowerShellCommand(command)], env: {} };
    default:
      return { file: shell.path, args: ["-c", command], env: {} };
  }
}

/** The one sh-kind shell Full's closed grammar reads like bash: bash in POSIX mode on macOS, dash on Linux. */
const PLAIN_SH = "/bin/sh";

/**
 * Whether Full mode's closed grammar (permissions/full-grammar.ts) models this shell: bash, Git Bash,
 * or /bin/sh. Every other override is labelled "sh" and gets bash's classification rules, but zsh
 * expands a leading `=` to a program's path, and fish, nu or a renamed PowerShell read words their own
 * way, so Full asks for everything there (review C-BYP-1). Without a path, an sh-kind shell is not.
 */
export function grammarShell(shell: Pick<ShellSpec, "kind"> & Partial<Pick<ShellSpec, "path">>): boolean {
  return shell.kind === "bash" || shell.kind === "git-bash" || (shell.kind === "sh" && shell.path === PLAIN_SH);
}

/** Which classification rules apply: bash rules for every bash-like shell, PowerShell rules otherwise. */
export function classifierShellFor(kind: ShellKind): "bash" | "powershell" {
  return kind === "pwsh" || kind === "powershell" ? "powershell" : "bash";
}
