/**
 * Command classification (spec §5.3, §5.5, T1, T3, T14).
 *
 * Levels, lowest to highest: `auto` (the auto-run list, bash shells only), `other` (asks; can be
 * granted), `amber` (asks every time, never granted) and `red` (asks with "No" first, never granted).
 * A command takes the highest level of any of its simple commands, wrappers such as `sudo`, `env` or
 * `xargs` included, and what `sh -c`, `env -S`, `cmd /c`, `powershell -Command`, `find -exec` and a
 * `git -c alias.*` run. Compound, unparseable and invisible-character commands, commands that run
 * another command or code from an argument (`node -e`, `python -c`), and computed command names
 * (`$CMD`, `{rm,-rf,x}`) are never auto and never granted. Classification only adds warnings or removes options: nothing here
 * authorises a command by itself (policy.ts decides).
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Localized } from "../../catalog/schema.js";
import { hasInvisible } from "../../lib/sanitize.js";
import { isInsideRoot } from "../fs/confine.js";
import { deniedByName, foldName, isEnvFileName } from "../fs/deny.js";
import type { CommandClassification, CommandLevel } from "../types.js";
import { tokenize, tokenizePowerShell, type CommandPart, type WordToken } from "./tokenize.js";

export type ClassifierShell = "bash" | "powershell";

export interface ClassifyOptions {
  readonly shell: ClassifierShell;
  /** realpath of the folder commands run in. */
  readonly root: string;
  /** Package names from the project's package.json (dependencies and devDependencies), for `npx`. */
  readonly projectPackages?: ReadonlySet<string>;
}

export interface CommandPartInfo {
  /** The part's exact source text: the grant key for that part of an `&&` chain. */
  readonly text: string;
  /** On the auto-run list. */
  readonly auto: boolean;
  /** Changes the working folder of the parts after it (`cd`, `pushd`, `popd`, `source`, `.`), auto or not. */
  readonly changesDir: boolean;
}

export interface ClassifiedCommand extends CommandClassification {
  /** The `&&` parts (one for a plain command), for the §5.3 chain rule. Empty for PowerShell. */
  readonly parts: readonly CommandPartInfo[];
}

/** Plain reasons shown in the prompt (§5.3), es-ES first. */
export const REASONS = {
  network: { es: "usa internet: podría enviar datos de tu proyecto", en: "uses the internet: could send data from your project" },
  install: { es: "descarga e instala código de internet", en: "downloads and installs code from the internet" },
  deletes: { es: "borra archivos sin papelera", en: "deletes files without a recycle bin" },
  admin: { es: "freevibe no puede pedir contraseña de administrador", en: "freevibe can't ask for an administrator password" },
  discards: { es: "descarta o publica tu trabajo", en: "discards or publishes your work" },
  downloadRun: { es: "descarga y ejecuta código", en: "downloads and runs code" },
  protectedFile: {
    es: "toca un archivo protegido; su contenido iría al modelo",
    en: "touches a protected file; its contents would go to the model",
  },
} as const satisfies Record<string, Localized>;

/* ───────────────────────── Facts per simple command ───────────────────────── */

interface Facts {
  readonly level: CommandLevel;
  readonly reasons: readonly Localized[];
  readonly runsProjectCode: boolean;
  /** Runs a command written in an argument (`sh -c`, `find -exec`, `git -c`): never granted. */
  readonly runsHiddenCommand: boolean;
}

interface FactsScope {
  readonly packages: ReadonlySet<string>;
  /** How many `sh -c` / `find -exec` / git alias levels deep this command is. */
  readonly depth: number;
  /** Bash rules: a `$`, `{`, `}` or backquote in a command name means the shell computes it. */
  readonly bash: boolean;
}

const OTHER: Facts = { level: "other", reasons: [], runsProjectCode: false, runsHiddenCommand: false };
const red = (reason?: Localized): Facts => ({ ...OTHER, level: "red", reasons: reason ? [reason] : [] });
const amber = (reason: Localized): Facts => ({ ...OTHER, level: "amber", reasons: [reason] });
const projectCode: Facts = { ...OTHER, runsProjectCode: true };
/** Deeper nesting than this is not read: it is red, so it can never hide a red command. */
const MAX_NESTING = 4;

const ADMIN = new Set(["sudo", "su", "doas", "runas"]);
const ALWAYS_RED = new Set([
  "eval", "invoke-expression", "iex", "set-executionpolicy", "crontab", "launchctl", "schtasks",
  "shutdown", "reboot", "kill", "taskkill", "pkill", "killall", "dd", "format", "diskpart",
]);
const NETWORK = new Set(["curl", "wget", "ssh", "scp", "sftp", "nc", "ncat", "netcat", "invoke-webrequest", "iwr", "irm", "invoke-restmethod"]);
/** Commands that download (for the `curl … | sh` rule). */
const FETCHERS = new Set(["curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod"]);
/** Stages that run what they read. */
const PIPE_TARGETS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "iex", "invoke-expression", "node", "python", "python3", "perl", "ruby", "pwsh", "powershell"]);
const NODE_PMS = new Set(["npm", "pnpm", "yarn"]);
const INSTALL_SUBCOMMANDS = new Set(["add", "install", "i", "in", "isntall"]);
const SCRIPT_SUBCOMMANDS = new Set(["run", "run-script", "test", "t", "start", "exec"]);
/** Wrappers that run the next word as a command; their own flags are skipped. */
const WRAPPERS = new Set(["sudo", "doas", "env", "command", "builtin", "exec", "nohup", "time", "nice", "xargs", "timeout", "stdbuf", "busybox"]);
/** Wrapper flags whose value is the next word (`env -u HOME`, `xargs -I {}`, `timeout -s KILL`). */
const WRAPPER_VALUE_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
  sudo: new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "--user", "--group", "--chdir", "--host", "--prompt", "--role", "--type", "--other-user"]),
  doas: new Set(["-u", "-C"]),
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
  xargs: new Set(["-I", "-L", "-n", "-P", "-d", "-E", "-s", "-a", "--max-lines", "--max-args", "--max-procs", "--delimiter", "--arg-file"]),
  nice: new Set(["-n", "--adjustment"]),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
};
/** git's global flags whose value is the next word. */
const GIT_VALUE_FLAGS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--attr-source"]);
/** Interpreters that run code written in an argument after one of these flags (never granted). */
const EVAL_FLAGS: Readonly<Record<string, ReadonlySet<string>>> = {
  node: new Set(["-e", "--eval", "-p", "--print"]),
  perl: new Set(["-e", "-E"]),
  ruby: new Set(["-e"]),
  python: new Set(["-c"]),
  python3: new Set(["-c"]),
};
/** PowerShell's -Command and every prefix of it down to -c. */
const POWERSHELL_COMMAND = /^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i;
/** A command name the shell computes (`$CMD`, `${X:-rm}`, `$'rm'`, `{rm,-rf,x}`): what runs can't be read. */
const DYNAMIC_NAME = /[${}`]/;
/** Shells whose `-c` argument is a command line, classified like the outer one. */
const SCRIPT_SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
/** `find` actions that run the words after them, up to `;` or `+`. */
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
/** Remove-Item and its PowerShell aliases: `-r…` (Recurse) or `-f…` (Force) make them red. */
const REMOVE_ITEM = new Set(["remove-item", "ri", "rm", "rmdir", "rd", "del", "erase"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
/** Numbers and durations a wrapper takes (`nice 10`, `timeout 1.5`, `timeout 10s`). */
const NUMERIC = /^\d+(\.\d+)?[a-z]?$/;

const isFlag = (word: string): boolean => word.startsWith("-");
const lower = (words: readonly string[]): readonly string[] => words.map((word) => word.toLowerCase());

/** Lowercased basename without `.exe`: `/bin/rm` and `RM.EXE` are both `rm`. */
export function commandName(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word;
  return base.toLowerCase().replace(/\.exe$/, "");
}

/** Past a wrapper's own flags (and their values), assignments and numbers, from index `i`. */
function skipWrapperOptions(name: string, words: readonly string[], from: number): number {
  const valued = WRAPPER_VALUE_FLAGS[name];
  let i = from;
  while (i < words.length) {
    const word = words[i] ?? "";
    if (valued?.has(word) === true) i += 2;
    else if (isFlag(word) || ASSIGNMENT.test(word) || NUMERIC.test(word)) i += 1;
    else break;
  }
  return i;
}

/** Every command a simple command runs: the command itself and what its wrappers run. */
function commandsIn(words: readonly string[]): readonly (readonly string[])[] {
  const found: (readonly string[])[] = [];
  let i = 0;
  while (i < words.length) {
    while (i < words.length && ASSIGNMENT.test(words[i] ?? "")) i += 1;
    if (i >= words.length) break;
    const name = commandName(words[i] ?? "");
    found.push(words.slice(i));
    if (!WRAPPERS.has(name)) break;
    i = skipWrapperOptions(name, words, i + 1);
  }
  return found;
}

/** Where git's subcommand is: after its global flags (`-C dir`, `-c key=value`, `--git-dir dir` … take a value). */
function gitSubcommandIndex(args: readonly string[]): number {
  let i = 0;
  while (i < args.length && isFlag(args[i] ?? "")) i += GIT_VALUE_FLAGS.has(args[i] ?? "") ? 2 : 1;
  return i;
}

function gitSubcommand(args: readonly string[]): { readonly sub: string; readonly rest: readonly string[] } {
  const i = gitSubcommandIndex(args);
  return { sub: (args[i] ?? "").toLowerCase(), rest: args.slice(i + 1) };
}

function gitSubFacts(sub: string, rest: readonly string[]): Facts {
  const lowered = lower(rest);
  if (sub === "push") return red(REASONS.discards);
  if (sub === "reset" && lowered.includes("--hard")) return red(REASONS.discards);
  if (sub === "clean" && lowered.some((arg) => /^-[a-z]*f/.test(arg) || arg === "--force")) return red(REASONS.discards);
  if ((sub === "checkout" || sub === "restore") && rest.includes(".")) return red(REASONS.discards);
  return OTHER;
}

/** The `-c key=value` settings and `--config-env` flags before the subcommand. */
function gitConfigs(args: readonly string[]): { readonly values: readonly string[]; readonly any: boolean } {
  const subAt = gitSubcommandIndex(args);
  const values = args.flatMap((arg, i) => (arg === "-c" && args[i + 1] !== undefined && i < subAt ? [args[i + 1] ?? ""] : []));
  const configEnv = args.slice(0, subAt).some((arg) => arg.startsWith("--config-env"));
  return { values, any: values.length > 0 || configEnv };
}

/**
 * git, including `git -c alias.x=…` (§5.3 red list through an alias). Any `-c` can make git run a
 * program (core.pager, core.fsmonitor, alias.*), so it is never granted; an alias for the subcommand
 * is classified as what it expands to.
 */
function gitFacts(args: readonly string[], scope: FactsScope): Facts {
  const { sub, rest } = gitSubcommand(args);
  const configs = gitConfigs(args);
  if (!configs.any) return gitSubFacts(sub, rest);
  const alias = configs.values.find((value) => value.toLowerCase().startsWith(`alias.${sub}=`));
  const expansion = alias?.slice(alias.indexOf("=") + 1).trim();
  const expanded = expansion === undefined ? gitSubFacts(sub, rest) : aliasFacts(expansion, rest, scope);
  return { ...expanded, runsHiddenCommand: true };
}

function aliasFacts(expansion: string, rest: readonly string[], scope: FactsScope): Facts {
  if (expansion.startsWith("!")) return scriptFacts(expansion.slice(1), scope);
  const words = tokenize(expansion).segments.flat().map((word) => word.value);
  const { sub, rest: aliasRest } = gitSubcommand(words);
  return gitSubFacts(sub, [...aliasRest, ...rest]);
}

function deleteFacts(name: string, args: readonly string[]): Facts | undefined {
  const lowered = lower(args);
  if (name === "rm" && lowered.some((arg) => /^-[a-z]*[rf]/.test(arg) || arg === "--recursive" || arg === "--force")) return red(REASONS.deletes);
  if ((name === "rmdir" || name === "rd") && lowered.includes("/s")) return red(REASONS.deletes);
  if ((name === "del" || name === "erase") && (lowered.includes("/s") || lowered.includes("/q"))) return red(REASONS.deletes);
  if (REMOVE_ITEM.has(name) && lowered.some((arg) => arg.startsWith("-r") || arg.startsWith("-f"))) return red(REASONS.deletes);
  if (name === "find" && lowered.includes("-delete")) return red(REASONS.deletes);
  return undefined;
}

/* ───────────────────────── Commands inside arguments ───────────────────────── */

/** A command line found in an argument, classified like a whole command, one level deeper. */
function scriptFacts(script: string, scope: FactsScope): Facts {
  if (scope.depth >= MAX_NESTING) return { ...red(), runsHiddenCommand: true };
  const segments = tokenize(script).segments.map((segment) => segment.map((word) => word.value));
  return { ...gatherSegments(segments, { ...scope, depth: scope.depth + 1 }), runsHiddenCommand: true };
}

/** `sh -c '…'`, `bash -lc '…'`: the script is the word after the first flag holding `c`. */
function shellScriptFacts(args: readonly string[], scope: FactsScope): Facts | undefined {
  const at = args.findIndex((arg) => /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
  if (at < 0) return undefined;
  return scriptFacts(args[at + 1] ?? "", scope);
}

/** `env -S '…'` / `--split-string=…`: env splits the string into a command line. */
function envSplitFacts(args: readonly string[], scope: FactsScope): Facts | undefined {
  const at = args.findIndex((arg) => arg === "-S" || arg === "--split-string" || arg.startsWith("--split-string=") || /^-S./.test(arg));
  if (at < 0) return undefined;
  const arg = args[at] ?? "";
  const script = arg === "-S" || arg === "--split-string" ? args[at + 1] ?? "" : arg.startsWith("-S") ? arg.slice(2) : arg.slice(arg.indexOf("=") + 1);
  return scriptFacts(script, scope);
}

/** `cmd /c …` and `powershell -Command …`: the rest of the line, read like a command line; -EncodedCommand can't be read. */
function otherShellFacts(name: string, args: readonly string[], scope: FactsScope): Facts | undefined {
  const lowered = lower(args);
  if (name === "cmd") {
    const at = lowered.findIndex((arg) => arg === "/c" || arg === "/k");
    return at < 0 ? undefined : scriptFacts(args.slice(at + 1).join(" "), scope);
  }
  const at = args.findIndex((arg) => POWERSHELL_COMMAND.test(arg));
  if (at >= 0) return scriptFacts(args.slice(at + 1).join(" "), scope);
  return lowered.some((arg) => arg.startsWith("-e")) ? { ...red(), runsHiddenCommand: true } : undefined;
}

/** Every command an argument runs, or undefined when none does. */
function nestedFacts(name: string, args: readonly string[], scope: FactsScope): Facts | undefined {
  if (SCRIPT_SHELLS.has(name)) return shellScriptFacts(args, scope);
  if (name === "find") return findExecFacts(args, scope);
  if (name === "env") return envSplitFacts(args, scope);
  if (name === "cmd" || name === "powershell" || name === "pwsh") return otherShellFacts(name, args, scope);
  const evalFlags = EVAL_FLAGS[name];
  return evalFlags !== undefined && args.some((arg) => evalFlags.has(arg)) ? { ...OTHER, runsHiddenCommand: true } : undefined;
}

/** `find … -exec cmd … ;` (and -execdir, -ok, -okdir): each command it runs, one level deeper. */
function findExecFacts(args: readonly string[], scope: FactsScope): Facts | undefined {
  const starts = args.flatMap((arg, i) => (FIND_EXEC.has(arg.toLowerCase()) ? [i + 1] : []));
  if (starts.length === 0) return undefined;
  if (scope.depth >= MAX_NESTING) return { ...red(), runsHiddenCommand: true };
  const inner = { ...scope, depth: scope.depth + 1 };
  const all = starts.map((start) => {
    const end = args.findIndex((arg, i) => i >= start && (arg === ";" || arg === "+"));
    return gatherSegments([args.slice(start, end < 0 ? undefined : end)], inner);
  });
  return { ...merge(all), runsHiddenCommand: true };
}

/** `npx pkg` (or `-p pkg`): the package name without version, or undefined. */
function npxPackage(args: readonly string[]): string | undefined {
  const flagged = args.findIndex((arg) => arg === "-p" || arg === "--package");
  const word = flagged >= 0 ? args[flagged + 1] : args.find((arg) => !isFlag(arg));
  if (word === undefined) return undefined;
  const at = word.indexOf("@", 1);
  return at > 0 ? word.slice(0, at) : word;
}

function nodePmFacts(name: string, args: readonly string[]): Facts {
  const at = args.findIndex((arg) => !isFlag(arg));
  const sub = at < 0 ? "" : (args[at] ?? "").toLowerCase();
  const afterSub = at < 0 ? [] : args.slice(at + 1);
  if (sub === "publish") return red();
  if (INSTALL_SUBCOMMANDS.has(sub) && afterSub.some((arg) => !isFlag(arg))) return amber(REASONS.install);
  if (sub === "dlx") return amber(REASONS.install);
  if (SCRIPT_SUBCOMMANDS.has(sub)) return projectCode;
  return name === "yarn" && sub !== "" && !INSTALL_SUBCOMMANDS.has(sub) ? projectCode : OTHER;
}

function toolchainFacts(name: string, args: readonly string[], packages: ReadonlySet<string>): Facts | undefined {
  if (NODE_PMS.has(name)) return nodePmFacts(name, args);
  if (name === "npx" || name === "bunx") {
    const pkg = npxPackage(args);
    return pkg !== undefined && name === "npx" && packages.has(pkg) ? projectCode : amber(REASONS.install);
  }
  if ((name === "pip" || name === "pip3") && args[0] === "install" && args.slice(1).length > 0) return amber(REASONS.install);
  if ((name === "python" || name === "python3") && args[0] === "-m" && (args[1] === "pip" || args[1] === "pip3") && args[2] === "install") {
    return amber(REASONS.install);
  }
  if ((name === "node" || name === "python" || name === "python3") && args[0] !== undefined && !isFlag(args[0])) return projectCode;
  if (name === "pytest" || name === "make") return projectCode;
  if ((name === "go" || name === "cargo") && args[0] === "test") return projectCode;
  return undefined;
}

function factsFor(words: readonly string[], scope: FactsScope): Facts {
  if (scope.bash && DYNAMIC_NAME.test(words[0] ?? "")) return { ...red(), runsHiddenCommand: true };
  const name = commandName(words[0] ?? "");
  const args = words.slice(1);
  const lowered = lower(args);
  if (ADMIN.has(name) || lowered.some((arg, i) => arg === "-verb" && lowered[i + 1] === "runas")) return red(REASONS.admin);
  if (ALWAYS_RED.has(name) || name.startsWith("mkfs")) return red();
  if (name === "reg" && ["add", "delete"].includes((args[0] ?? "").toLowerCase())) return red();
  if ((name === "chmod" || name === "chown") && args.some((arg) => /^-[a-zA-Z]*R/.test(arg) || arg === "--recursive")) return red();
  if (name === "git") return gitFacts(args, scope);
  if (NETWORK.has(name)) return amber(REASONS.network);
  const nested = nestedFacts(name, args, scope);
  const own = deleteFacts(name, args) ?? toolchainFacts(name, args, scope.packages) ?? OTHER;
  return nested === undefined ? own : merge([own, nested]);
}

const LEVEL_ORDER: readonly CommandLevel[] = ["auto", "other", "amber", "red"];
const higher = (a: CommandLevel, b: CommandLevel): CommandLevel => (LEVEL_ORDER.indexOf(b) > LEVEL_ORDER.indexOf(a) ? b : a);

function merge(all: readonly Facts[]): Facts {
  const reasons = all.flatMap((facts) => facts.reasons);
  return {
    level: all.reduce<CommandLevel>((top, facts) => higher(top, facts.level), "other"),
    reasons: reasons.filter((reason, index) => reasons.findIndex((other) => other.es === reason.es) === index),
    runsProjectCode: all.some((facts) => facts.runsProjectCode),
    runsHiddenCommand: all.some((facts) => facts.runsHiddenCommand),
  };
}

/* ───────────────────────── Protected paths (T3) ───────────────────────── */

const PROTECTED_NAMES = new Set([".freevibe", ".ssh", ".aws", ".gnupg", ".kube", ".npmrc", ".pypirc", ".netrc", ".git-credentials"]);
const KEY_PREFIXES = ["id_rsa", "id_ed25519", "id_ecdsa"];
/**
 * The deny list's key-file suffixes (deny.ts), with a name before the suffix. `.key` and `*.env` are
 * left out: `event.key`, `process.env` and `import.meta.env` in code would turn red.
 */
const KEY_SUFFIXES = [".pem", ".p12", ".pfx"];
const PIECE_SPLIT = /[^\p{L}\p{N}._-]+/u;
/** Like PIECE_SPLIT but keeps path separators, for rules that span two segments. */
const PATH_SPLIT = /[^\p{L}\p{N}._\-/\\]+/u;

function isProtectedPiece(piece: string): boolean {
  const folded = foldName(piece);
  if (isEnvFileName(folded) && (folded === ".env" || folded.startsWith(".env.") || folded === "keys.env")) return true;
  if (KEY_SUFFIXES.some((suffix) => folded.length > suffix.length && folded.endsWith(suffix))) return true;
  return PROTECTED_NAMES.has(folded) || KEY_PREFIXES.some((prefix) => folded.startsWith(prefix));
}

/** `.docker/config.json` (either separator, any case), as in the deny list's folder rules. */
function namesDockerConfig(text: string): boolean {
  return text.split(PATH_SPLIT).some((word) => {
    const segments = word.split(/[\\/]+/).map(foldName);
    return segments.some((segment, i) => segment === ".docker" && segments[i + 1] === "config.json");
  });
}

/** Does any text name a protected path? Each text is cut at every character that cannot be in a file name. */
function namesProtectedPath(texts: readonly string[]): boolean {
  return texts.some(
    (text) => text.split(PIECE_SPLIT).some((piece) => piece.length > 0 && isProtectedPiece(piece)) || namesDockerConfig(text),
  );
}

/** A download stage followed by a stage that runs code (`curl … | sh`). */
function pipeRunsDownload(segments: readonly (readonly string[])[]): boolean {
  const names = segments.map((words) => commandName(words[0] ?? ""));
  const fetchAt = names.findIndex((name) => FETCHERS.has(name));
  return fetchAt >= 0 && names.slice(fetchAt + 1).some((name) => PIPE_TARGETS.has(name));
}

/** Every simple command of a command line (wrappers unwrapped) and the `curl … | sh` rule. */
function gatherSegments(segments: readonly (readonly string[])[], scope: FactsScope): Facts {
  const perCommand = segments.flatMap((words) => commandsIn(words).map((found) => factsFor(found, scope)));
  return merge([...perCommand, ...(pipeRunsDownload(segments) ? [red(REASONS.downloadRun)] : [])]);
}

function gatherFacts(command: string, segments: readonly (readonly string[])[], packages: ReadonlySet<string>, bash: boolean): Facts {
  const protectedPath = namesProtectedPath([command, ...segments.flat()]) ? [red(REASONS.protectedFile)] : [];
  return merge([gatherSegments(segments, { packages, depth: 0, bash }), ...protectedPath]);
}

/* ───────────────────────── Auto-run list (bash only) ───────────────────────── */

/** Any of these in an argument means "ask": globs, braces, `~`, `$`, quotes and escapes (§5.3). */
const AUTO_UNSAFE = /[*?[\]{}~$'"\\]/;
/**
 * `--version` checks that read nothing from the project. pnpm and yarn are left out on purpose: pnpm
 * installs the project's `packageManager` version and yarn runs a `yarn-path` file (review blocker).
 */
const VERSION_COMMANDS = new Set(["node", "npm", "python", "python3", "git"]);
const PLAIN_NAME = /^[A-Za-z0-9._+-]+$/;

interface AutoRunScope {
  readonly root: string;
  /** Where this part runs (after earlier `cd` parts). */
  readonly cwd: string;
  readonly inChain: boolean;
}

/**
 * Inside the root, not denied, and (when it exists) its realpath is inside the root too, so a symlink
 * out of the project never counts as inside. Synchronous: classification runs per call.
 */
function insideRootOnDisk(root: string, target: string): boolean {
  if (!isInsideRoot(root, target) || deniedByName(path.relative(root, target)) !== undefined) return false;
  try {
    return isInsideRoot(root, realpathSync.native(target));
  } catch {
    return true;
  }
}

/** Is this `&&` part on the auto-run list? For `cd`, also where later parts run. */
function autoRun(words: readonly WordToken[], scope: AutoRunScope): { readonly auto: boolean; readonly cwd?: string } {
  if (words.length === 0 || words.some((word) => AUTO_UNSAFE.test(word.raw))) return { auto: false };
  const [name = "", ...args] = words.map((word) => word.value);
  const inside = (arg: string): boolean => insideRootOnDisk(scope.root, path.resolve(scope.cwd, arg));
  switch (name) {
    case "pwd":
      return { auto: args.length === 0 };
    case "ls":
    case "dir":
      return { auto: args.every((arg) => isFlag(arg) || inside(arg)) };
    case "cd": {
      const [target] = args;
      const ok = scope.inChain && args.length === 1 && target !== undefined && !isFlag(target) && inside(target);
      return ok ? { auto: true, cwd: path.resolve(scope.cwd, target) } : { auto: false };
    }
    // §5.3 also lists git status, git branch and git log --oneline. They open the repository, and a
    // planted bare-repo layout (HEAD, config with core.fsmonitor, objects/, refs/) runs its config's
    // programs, so they ask (review blocker; a lead decision). `git --version` (the default branch)
    // opens nothing.
    case "which":
      return { auto: args.length === 1 && PLAIN_NAME.test(args[0] ?? "") };
    default:
      return { auto: VERSION_COMMANDS.has(name) && args.length === 1 && args[0] === "--version" };
  }
}

/**
 * Commands that can move the shell to another folder for the parts after them. `source` and `.` run a
 * file in this shell, which may `cd`. Matched after assignments and wrappers (`builtin cd`, `command cd`).
 */
const CHANGES_DIR = new Set(["cd", "pushd", "popd", "chdir", "source", "."]);

function changesDirectory(words: readonly WordToken[]): boolean {
  return commandsIn(words.map((word) => word.value)).some((found) => CHANGES_DIR.has(commandName(found[0] ?? "")));
}

function partsWithAutoRun(parts: readonly CommandPart[], root: string, eligible: boolean): readonly CommandPartInfo[] {
  let cwd = root;
  return parts.map((part) => {
    const verdict = eligible ? autoRun(part.words, { root, cwd, inChain: parts.length > 1 }) : { auto: false };
    if (verdict.auto && verdict.cwd !== undefined) cwd = verdict.cwd;
    return { text: part.text, auto: verdict.auto, changesDir: changesDirectory(part.words) };
  });
}

/* ───────────────────────── Entry point ───────────────────────── */

function classifyBash(command: string, options: ClassifyOptions, invisible: boolean): ClassifiedCommand {
  const tokenized = tokenize(command);
  const segments = tokenized.segments.map((segment) => segment.map((word) => word.value));
  const facts = gatherFacts(command, segments, options.projectPackages ?? new Set(), true);
  const parts = partsWithAutoRun(tokenized.parts, options.root, !tokenized.compound && !invisible);
  const plain = facts.level === "other" && !facts.runsProjectCode && !facts.runsHiddenCommand;
  const level = plain && parts.length > 0 && parts.every((part) => part.auto) ? "auto" : facts.level;
  return classified({ ...facts, level }, tokenized.compound, invisible, parts);
}

function classifyPowerShell(command: string, options: ClassifyOptions, invisible: boolean): ClassifiedCommand {
  const parsed = tokenizePowerShell(command);
  const facts = gatherFacts(command, parsed.segments, options.projectPackages ?? new Set(), false);
  return classified(facts, parsed.compound, invisible, []);
}

/** Option 2 only for a plain, visible command whose level allows it and that runs no hidden command. */
function classified(facts: Facts, compound: boolean, invisible: boolean, parts: readonly CommandPartInfo[]): ClassifiedCommand {
  const grantable = !compound && !invisible && !facts.runsHiddenCommand && (facts.level === "other" || facts.level === "auto");
  return { level: facts.level, compound, reasons: facts.reasons, runsProjectCode: facts.runsProjectCode, invisible, grantable, parts };
}

/** Classifies one command for the prompt and the policy (§5.3; PowerShell §5.5: nothing auto-runs). */
export function classifyCommand(command: string, options: ClassifyOptions): ClassifiedCommand {
  const invisible = hasInvisible(command);
  return options.shell === "powershell" ? classifyPowerShell(command, options, invisible) : classifyBash(command, options, invisible);
}

/* ───────────────────────── package.json ───────────────────────── */

const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;
const packageJsonSchema = z.object({
  dependencies: z.record(z.string(), z.unknown()).optional(),
  devDependencies: z.record(z.string(), z.unknown()).optional(),
});

/** Dependency names from `<root>/package.json`; empty when it is missing, not a regular file, too large or invalid. */
export function readProjectPackages(root: string): ReadonlySet<string> {
  const file = path.join(root, "package.json");
  try {
    const stats = lstatSync(file);
    if (!stats.isFile() || stats.size > MAX_PACKAGE_JSON_BYTES) return new Set();
    const parsed = packageJsonSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) return new Set();
    return new Set([...Object.keys(parsed.data.dependencies ?? {}), ...Object.keys(parsed.data.devDependencies ?? {})]);
  } catch {
    return new Set();
  }
}
