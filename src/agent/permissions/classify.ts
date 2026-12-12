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
 * authorises a command by itself (policy.ts decides). `knownLocal` says whether every command in it is
 * on Full mode's allowlist (full-allowlist.ts) with safe environment variables (env-prefix.ts); code fed
 * on stdin or written in an argument (interpreters.ts, code-args.ts) is hidden. `fullGrammar` says
 * whether Full mode's closed grammar (full-grammar.ts) accepts the raw bash command (checked only when
 * the caller asks: Full mode on a shell the grammar models; otherwise false): Full needs both, so these
 * tables can only add prompts there (slice C rebuild, 2026-12-07).
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Localized } from "../../catalog/schema.js";
import { hasInvisible } from "../../lib/sanitize.js";
import { isInsideRoot } from "../fs/confine.js";
import { deniedByName, foldName, isEnvFileName } from "../fs/deny.js";
import type { CommandClassification, CommandLevel } from "../types.js";
import { movedHomeNames, namesMovedHome } from "./moved-home.js";
import { braceExpandedWords, namesByPattern } from "./name-glob.js";
import { commandsWithoutRedirects } from "./redirects.js";
import { hasUnquotedPattern, mentionsGlobOption } from "./shell-patterns.js";
import { namesAutorunPath, touchesAutorunPath } from "./autorun-paths.js";
import { gitDiscardsWork } from "./git-discards.js";
import { gitSubcommandIndex, inspectsArguments, runsCodeFromArgument } from "./code-args.js";
import { envVerdictOf } from "./env-prefix.js";
import { insideProjectPath, knownLocal, leavesProject } from "./full-allowlist.js";
import { acceptsFullGrammar, type GrammarProject } from "./full-grammar.js";
import { diskGrammarProject } from "./full-grammar-project.js";
import { FULL_REASONS, fullModeReasons } from "./full-reasons.js";
import { innerTool } from "./inner-tool.js";
import { exposesServer } from "./serve-hosts.js";
import { hasEvalArgument, interpreterFamily, isStdinPath, readsCodeFromStdin, type InterpreterFamily } from "./interpreters.js";
import { hasQuotedSubstitution, simpleCommands, type SimpleCommand, type StdinSource } from "./simple-commands.js";
import { isProjectTask } from "./task-args.js";
import { WRAPPERS, wrapperOptions } from "./wrappers.js";
import { tokenize, tokenizePowerShell, type CommandPart, type WordToken } from "./tokenize.js";

export type ClassifierShell = "bash" | "powershell";

export interface ClassifyOptions {
  readonly shell: ClassifierShell;
  /** realpath of the folder commands run in. */
  readonly root: string;
  /** Package names from the project's package.json (dependencies and devDependencies), for `npx`. */
  readonly projectPackages?: ReadonlySet<string>;
  /** What Full's closed grammar reads from the project (scripts, Make targets, realpaths); read from `root` on disk when absent. */
  readonly grammarProject?: GrammarProject;
  /**
   * Check Full's closed grammar: only for Full mode, on a shell the grammar models (exec/shell.ts
   * grammarShell). When absent or false, `fullGrammar` is false and nothing is read from disk for it.
   */
  readonly fullGrammar?: boolean;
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
  secrets: { es: "lee contraseñas o claves guardadas en este ordenador", en: "reads passwords or keys saved on this computer" },
  protectedFile: {
    es: "toca un archivo protegido; su contenido iría al modelo",
    en: "touches a protected file; its contents would go to the model",
  },
  wildcard: {
    es: "usa comodines que podrían abrir un archivo protegido; su contenido iría al modelo",
    en: "uses wildcards that could open a protected file; its contents would go to the model",
  },
} as const satisfies Record<string, Localized>;

/* ───────────────────────── Facts per simple command ───────────────────────── */

interface Facts {
  readonly level: CommandLevel;
  readonly reasons: readonly Localized[];
  readonly runsProjectCode: boolean;
  /** Runs a command written in an argument (`sh -c`, `find -exec`, `git -c`): never granted. */
  readonly runsHiddenCommand: boolean;
  /** Reaches the network: anything it sends can leave this computer. */
  readonly network: boolean;
  /** Every command in it is on Full mode's allowlist (full-allowlist.ts) with safe environment variables. */
  readonly known: boolean;
  /** How code is hidden in it, one FULL_REASONS line per class found (shown only in Full, full-reasons.ts). */
  readonly hiddenReasons: readonly Localized[];
  /**
   * Runs text this classifier never read as commands: fed to a shell, computed when it runs, set in git's
   * config or the environment, or handed to a tool that runs it (`awk 'system(…)'`). A command line inside
   * an argument it did read (`sh -c 'ls'`) and a script interpreter's own code (`python3 -c`) are not.
   */
  readonly unreadCode: boolean;
  /** A word of a command not known to be local leaves the project (absolute, `~`, `..`). */
  readonly leavesProject: boolean;
}

interface FactsScope {
  readonly packages: ReadonlySet<string>;
  /** How many `sh -c` / `find -exec` / git alias levels deep this command is. */
  readonly depth: number;
  /** Bash rules: a `$`, `{`, `}` or backquote in a command name means the shell computes it. */
  readonly bash: boolean;
  /** realpath of the project, for `cd` (Full's allowlist). */
  readonly root: string;
}

const OTHER: Facts = { level: "other", reasons: [], runsProjectCode: false, runsHiddenCommand: false, network: false, known: false, hiddenReasons: [], leavesProject: false, unreadCode: false };
/** Facts that run hidden code of one class (its Full reason line); unread unless `read` (see Facts.unreadCode). */
const hidden = (facts: Facts, reason: Localized, read = false): Facts =>
  ({ ...facts, runsHiddenCommand: true, unreadCode: facts.unreadCode || !read, hiddenReasons: [...facts.hiddenReasons, reason] });
const HIDDEN_ON_INPUT = hidden(OTHER, FULL_REASONS.codeOnInput);
const HIDDEN_IN_ARGUMENT = hidden(OTHER, FULL_REASONS.codeInArgument);
/** A script interpreter's own code on the command line or its input (`python3 -c`, `cat x.py | python3`): like a script file. */
const SCRIPT_IN_ARGUMENT = hidden(OTHER, FULL_REASONS.codeInArgument, true);
const SCRIPT_ON_INPUT = hidden(OTHER, FULL_REASONS.codeOnInput, true);
/**
 * Arguments bash rewrites (`$FLAGS`, `$(…)`, `{a,b}`) for a tool whose arguments are not only files: a
 * computed `-rf` or `push` is never read (automated review 2026-12-11). Only Accept all reads this.
 */
const UNREAD_ARGUMENTS: Facts = { ...OTHER, unreadCode: true };
/** Interpreters whose code is a program, not command lines: shells, PowerShell and osascript (`do shell script`) are not. */
const isScriptFamily = (family: InterpreterFamily): boolean => family !== "shell" && family !== "powershell" && family !== "osascript";
const HIDDEN_ENVIRONMENT = hidden(OTHER, FULL_REASONS.environment);
const HIDDEN_COMPUTED = hidden(OTHER, FULL_REASONS.computed);
const red = (reason?: Localized): Facts => ({ ...OTHER, level: "red", reasons: reason ? [reason] : [] });
/** A rule that both reaches the network and installs/downloads. */
const netAmber = (reason: Localized): Facts => ({ ...amber(reason), network: true });
const amber = (reason: Localized): Facts => ({ ...OTHER, level: "amber", reasons: [reason] });
const projectCode: Facts = { ...OTHER, runsProjectCode: true };
/** Deeper nesting than this is not read: it is red, so it can never hide a red command. */
const MAX_NESTING = 4;

const ADMIN = new Set(["sudo", "su", "doas", "runas", "pkexec"]);
/**
 * Subcommands that publish to a registry or remote (§5.3 «publicar»; review 2026-12-11), per tool. Any
 * word that is not a flag counts, wherever it sits: a global option's value (`docker --context x push`,
 * `gh -R o/r release create`) or a `+toolchain` word must not hide the subcommand, so this fails closed.
 */
const PUBLISH: Readonly<Record<string, ReadonlySet<string>>> = {
  npm: new Set(["publish", "unpublish", "deprecate"]), pnpm: new Set(["publish"]), yarn: new Set(["publish"]), bun: new Set(["publish"]),
  cargo: new Set(["publish", "yank"]), gem: new Set(["push", "yank"]), poetry: new Set(["publish"]), twine: new Set(["upload", "register"]),
  flit: new Set(["publish"]), hatch: new Set(["publish"]), uv: new Set(["publish"]), docker: new Set(["push"]), podman: new Set(["push"]),
  buildah: new Set(["push"]), helm: new Set(["push"]), vsce: new Set(["publish", "unpublish"]), ovsx: new Set(["publish"]), nuget: new Set(["push", "delete"]),
};
/** Maven goals that publish, written short or with the plugin's coordinates (`…:maven-deploy-plugin:3.1:deploy`, `jib:build`). */
const MAVEN_PUBLISH = /deploy|release|publish|:perform|:push|jib:build/u;
/** Two-word forms: `yarn npm publish`, `dotnet nuget push`, `gh release create`, `gh repo delete`, `gh pr merge`. */
const PUBLISH_PAIRS: Readonly<Record<string, Readonly<Record<string, ReadonlySet<string>>>>> = {
  yarn: { npm: new Set(["publish"]) },
  dotnet: { nuget: new Set(["push", "delete"]) },
  gh: { release: new Set(["create", "upload", "delete", "edit"]), repo: new Set(["delete", "archive", "rename"]), pr: new Set(["merge"]) },
};
const ALWAYS_RED = new Set([
  "eval", "invoke-expression", "iex", "set-executionpolicy", "crontab", "launchctl", "schtasks",
  "shutdown", "reboot", "kill", "taskkill", "pkill", "killall", "dd", "format", "diskpart",
]);
const NETWORK = new Set(["curl", "wget", "ssh", "scp", "sftp", "nc", "ncat", "netcat", "invoke-webrequest", "iwr", "irm", "invoke-restmethod"]);
/** Commands that download (for the `curl … | sh` rule). */
const FETCHERS = new Set(["curl", "wget", "iwr", "irm", "invoke-webrequest", "invoke-restmethod"]);
/** PowerShell stages that run what they read; every interpreter family (interpreters.ts) does too. */
const POWERSHELL_PIPE_TARGETS = new Set(["iex", "invoke-expression"]);
const runsWhatItReads = (name: string): boolean => POWERSHELL_PIPE_TARGETS.has(name) || interpreterFamily(name) !== undefined;
const NODE_PMS = new Set(["npm", "pnpm", "yarn"]);
const INSTALL_SUBCOMMANDS = new Set(["add", "install", "i", "in", "isntall"]);
const SCRIPT_SUBCOMMANDS = new Set(["run", "run-script", "test", "t", "start", "exec"]);
/** PowerShell's -Command and every prefix of it down to -c, with one or two dashes or a slash. */
const POWERSHELL_COMMAND = /^(--?|\/)c(o(m(m(a(n(d)?)?)?)?)?)?$/i;
/** PowerShell's -EncodedCommand (any prefix from -e, one or two dashes or a slash): it can't be read. */
const POWERSHELL_ENCODED = /^(--?|\/)e/i;
/** A command name the shell computes (`$CMD`, `${X:-rm}`, `$'rm'`, `{rm,-rf,x}`): what runs can't be read. */
const DYNAMIC_NAME = /[${}`]/;
/** `find` actions that run the words after them, up to `;` or `+`. */
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
/** Remove-Item and its PowerShell aliases: `-r…` (Recurse) or `-f…` (Force) make them red. */
const REMOVE_ITEM = new Set(["remove-item", "ri", "rm", "rmdir", "rd", "del", "erase"]);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const isFlag = (word: string): boolean => word.startsWith("-");
const lower = (words: readonly string[]): readonly string[] => words.map((word) => word.toLowerCase());

/** Lowercased basename without `.exe`: `/bin/rm` and `RM.EXE` are both `rm`. */
export function commandName(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word;
  return base.toLowerCase().replace(/\.exe$/, "");
}

/** One command a simple command runs, with the environment assignments in front of it. */
interface FoundCommand {
  readonly words: readonly string[];
  /** `VAR=value` words before it, its wrappers' included (`env VAR=x cmd`). */
  readonly assignments: readonly string[];
  /** Run by `xargs`, which appends words read from stdin. */
  readonly underXargs: boolean;
  /** A wrapper before it (or it, as a wrapper) has an option that is not known: what runs can't be told. */
  readonly uncertain: boolean;
}

/**
 * Shell keywords that can stand before a command (`! rm -rf ~`, `then rm -rf ~`, `coproc rm -rf ~`): the
 * command after them runs (recheck R13). Skipped like a wrapper, only at the start of a command.
 */
const SHELL_KEYWORDS = new Set(["!", "if", "then", "else", "elif", "while", "until", "do", "coproc"]);

/** Every command a simple command runs: the command itself and what its wrappers run. */
function foundCommands(words: readonly string[]): readonly FoundCommand[] {
  const found: FoundCommand[] = [];
  const assignments: string[] = [];
  let underXargs = false;
  let uncertain = false;
  let i = 0;
  while (i < words.length && SHELL_KEYWORDS.has(words[i] ?? "")) i += 1;
  while (i < words.length) {
    while (i < words.length && ASSIGNMENT.test(words[i] ?? "")) assignments.push(words[(i += 1) - 1] ?? "");
    if (i >= words.length) break;
    const name = commandName(words[i] ?? "");
    const options = WRAPPERS.has(name) ? wrapperOptions(name, words, i + 1) : undefined;
    uncertain ||= options?.unknown === true;
    found.push({ words: words.slice(i), assignments, underXargs, uncertain });
    if (options === undefined || options.runsNothing) break;
    for (let at = i + 1; at < options.next; at += 1) if (ASSIGNMENT.test(words[at] ?? "")) assignments.push(words[at] ?? "");
    underXargs ||= name === "xargs";
    i = options.next;
  }
  return found;
}

const commandsIn = (words: readonly string[]): readonly (readonly string[])[] => foundCommands(words).map((found) => found.words);

function gitSubcommand(args: readonly string[]): { readonly sub: string; readonly rest: readonly string[] } {
  const i = gitSubcommandIndex(args);
  return { sub: (args[i] ?? "").toLowerCase(), rest: args.slice(i + 1) };
}

const GIT_NETWORK = new Set(["clone", "fetch", "pull", "push", "submodule", "remote", "ls-remote"]);

function gitSubFacts(sub: string, rest: readonly string[]): Facts {
  const remote = GIT_NETWORK.has(sub);
  // send-pack and `subtree push` push too (review 2026-12-11).
  if (sub === "push" || sub === "send-pack" || (sub === "subtree" && rest.some((arg) => arg.toLowerCase() === "push"))) return { ...red(REASONS.discards), network: true };
  if (gitDiscardsWork(sub, rest)) return red(REASONS.discards);
  return remote ? { ...OTHER, network: true } : OTHER;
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
  return hidden(expanded, FULL_REASONS.gitConfig);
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
  if (scope.depth >= MAX_NESTING) return hidden(red(), FULL_REASONS.nestedCommand);
  const tokenized = tokenize(script);
  const parsed = bashCommands(script, tokenized);
  // The inner shell expands the script's own unquoted patterns (S2-R2-01).
  const wildcard = hasUnquotedPattern(tokenized.tokens) ? [red(REASONS.wildcard)] : [];
  return hidden(merge([gatherSegments(parsed.commands, { ...scope, depth: scope.depth + 1 }), ...parsed.extra, ...wildcard]), FULL_REASONS.nestedCommand, true);
}

/**
 * `sh -c '…'`, `bash -lc '…'`: the script is the word after the first flag holding `c`. A single-dash
 * argument holding `c` with other characters, or fish's `--command`/`--init-command`/`-C`, can't be read.
 */
function shellScriptFacts(args: readonly string[], scope: FactsScope): Facts | undefined {
  const at = args.findIndex((arg) => /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
  if (at >= 0) return scriptFacts(args[at + 1] ?? "", scope);
  const unreadable = args.some((arg) => /^-[^-]*[cC]/.test(arg) || /^--(init-)?command/i.test(arg));
  return unreadable ? HIDDEN_IN_ARGUMENT : undefined;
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
  return args.some((arg) => POWERSHELL_ENCODED.test(arg)) ? hidden(red(), FULL_REASONS.codeInArgument) : undefined;
}

/** Every command an argument runs, or undefined when none does. */
function nestedFacts(name: string, args: readonly string[], scope: FactsScope): Facts | undefined {
  const family = interpreterFamily(name);
  if (family === "shell") return shellScriptFacts(args, scope);
  if (name === "find") return findExecFacts(args, scope);
  if (name === "env") return envSplitFacts(args, scope);
  if (name === "cmd" || family === "powershell") return otherShellFacts(name, args, scope);
  if (family === "deno" && (args[0] ?? "").toLowerCase() === "eval") return SCRIPT_IN_ARGUMENT;
  if (family !== undefined && hasEvalArgument(family, args)) return isScriptFamily(family) ? SCRIPT_IN_ARGUMENT : HIDDEN_IN_ARGUMENT;
  const inner = innerTool(name, family, args);
  if (inner !== undefined && runsCodeFromArgument(inner.name, inner.args)) return HIDDEN_IN_ARGUMENT;
  return runsCodeFromArgument(name, args) ? HIDDEN_IN_ARGUMENT : undefined;
}

/** `find … -exec cmd … ;` (and -execdir, -ok, -okdir): each command it runs, one level deeper. */
function findExecFacts(args: readonly string[], scope: FactsScope): Facts | undefined {
  const starts = args.flatMap((arg, i) => (FIND_EXEC.has(arg.toLowerCase()) ? [i + 1] : []));
  if (starts.length === 0) return undefined;
  if (scope.depth >= MAX_NESTING) return hidden(red(), FULL_REASONS.nestedCommand);
  const inner = { ...scope, depth: scope.depth + 1 };
  const all = starts.map((start) => {
    const end = args.findIndex((arg, i) => i >= start && (arg === ";" || arg === "+"));
    return gatherSegments([{ words: args.slice(start, end < 0 ? undefined : end), stdin: "none" }], inner);
  });
  return hidden(merge(all), FULL_REASONS.nestedCommand, true);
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
  if (INSTALL_SUBCOMMANDS.has(sub) && afterSub.some((arg) => !isFlag(arg))) return netAmber(REASONS.install);
  if (sub === "dlx") return netAmber(REASONS.install);
  if (SCRIPT_SUBCOMMANDS.has(sub)) return projectCode;
  return name === "yarn" && sub !== "" && !INSTALL_SUBCOMMANDS.has(sub) ? projectCode : OTHER;
}

function toolchainFacts(name: string, args: readonly string[], packages: ReadonlySet<string>): Facts | undefined {
  if (NODE_PMS.has(name)) return nodePmFacts(name, args);
  if (name === "npx" || name === "bunx") {
    const pkg = npxPackage(args);
    return pkg !== undefined && name === "npx" && packages.has(pkg) ? projectCode : netAmber(REASONS.install);
  }
  if ((name === "pip" || name === "pip3") && args[0] === "install" && args.slice(1).length > 0) return netAmber(REASONS.install);
  if ((name === "python" || name === "python3") && args[0] === "-m" && (args[1] === "pip" || args[1] === "pip3") && args[2] === "install") {
    return netAmber(REASONS.install);
  }
  if ((name === "node" || name === "python" || name === "python3") && args[0] !== undefined && !isFlag(args[0])) return projectCode;
  if (name === "pytest" || name === "make") return projectCode;
  if ((name === "go" || name === "cargo") && args[0] === "test") return projectCode;
  return undefined;
}

/** Commands that always talk to a remote service. */
const ALWAYS_NETWORK = new Set(["rsync", "ftp", "telnet", "aws", "gcloud", "gsutil", "az", "gh", "mail", "sendmail", "mutt"]);
/** Subcommands that download, upload or serve, per tool (`docker push`, `brew install`, `cargo install`…). */
const NETWORK_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  docker: new Set(["push", "pull", "login", "run", "build", "compose", "buildx", "search"]),
  podman: new Set(["push", "pull", "login", "run", "build", "search"]),
  brew: new Set(["install", "reinstall", "upgrade", "update", "tap", "fetch"]),
  cargo: new Set(["install", "publish", "fetch", "update", "search", "login"]),
  go: new Set(["install", "get", "mod"]),
  gem: new Set(["install", "push", "update", "fetch"]),
  deno: new Set(["run", "install", "cache", "upgrade", "compile"]),
  bun: new Set(["install", "i", "add", "update", "upgrade", "publish", "x", "create"]),
  npm: new Set(["install", "i", "in", "isntall", "ci", "add", "update", "upgrade", "publish", "login", "create", "init"]),
  pnpm: new Set(["install", "i", "add", "update", "upgrade", "publish", "login", "create", "dlx"]),
  yarn: new Set(["install", "add", "upgrade", "publish", "login", "create", "dlx"]),
  pip: new Set(["install", "download"]),
  pip3: new Set(["install", "download"]),
  pipx: new Set(["install", "run", "upgrade"]),
  uv: new Set(["pip", "add", "sync", "tool", "run", "lock"]),
  composer: new Set(["install", "require", "update", "create-project"]),
};
/** `python -m <module>` modules that download or serve. */
const NETWORK_MODULES = new Set(["http.server", "pip", "SimpleHTTPServer", "ensurepip"]);

/**
 * Whether a command reaches the network, beyond the NETWORK list. It only marks: the level stays what
 * the other rules say, so `docker ps`, `cargo test` and bare `npm install` keep their session grant.
 */
const TAR_NAMES = new Set(["tar", "gtar", "bsdtar"]);

/** GNU tar reads an archive named `host:file` over rsh unless --force-local is given. */
function tarRemoteArchive(args: readonly string[]): boolean {
  if (args.includes("--force-local")) return false;
  return args.some((arg) => /^([^-/][^/]*|--file=[^/]*):/u.test(arg));
}

/** Interpreters with node's inspector (`--inspect=host:port`), versioned names included (recheck R13). */
const INSPECTOR_FAMILIES = new Set(["node", "bun", "deno"]);

/** A server or debugger on another interface, with versioned interpreter names read as their family. */
function servesNetwork(name: string, args: readonly string[]): boolean {
  const family = interpreterFamily(name);
  if (exposesServer(name, args)) return true;
  if (family !== undefined && INSPECTOR_FAMILIES.has(family) && exposesServer("node", args)) return true;
  return family === "php" && exposesServer("php", args);
}

function reachesNetwork(name: string, args: readonly string[]): boolean {
  if (ALWAYS_NETWORK.has(name) || servesNetwork(name, args)) return true;
  const inner = innerTool(name, interpreterFamily(name), args);
  if (inner !== undefined && exposesServer(inner.name, inner.args)) return true;
  if (name === "yarn" && args.every(isFlag)) return true;
  if (interpreterFamily(name) === "python" && args[0] === "-m") return NETWORK_MODULES.has(args[1] ?? "");
  if (name === "open" || name === "xdg-open") return args.some((arg) => /^[a-z][a-z0-9+.-]*:\/\//iu.test(arg));
  if (TAR_NAMES.has(name)) return tarRemoteArchive(args);
  const sub = args.find((arg) => !isFlag(arg))?.toLowerCase();
  return sub !== undefined && NETWORK_SUBCOMMANDS[name]?.has(sub) === true;
}

function ruleFacts(words: readonly string[], scope: FactsScope): Facts {
  if (scope.bash && DYNAMIC_NAME.test(words[0] ?? "")) return hidden(red(), FULL_REASONS.computed);
  const name = commandName(words[0] ?? "");
  const args = words.slice(1);
  const lowered = lower(args);
  if (ADMIN.has(name) || lowered.some((arg, i) => arg === "-verb" && lowered[i + 1] === "runas")) return red(REASONS.admin);
  if (ALWAYS_RED.has(name) || name.startsWith("mkfs")) return red();
  if (name === "reg" && ["add", "delete"].includes((args[0] ?? "").toLowerCase())) return red();
  if ((name === "chmod" || name === "chown") && args.some((arg) => /^-[a-zA-Z]*R/.test(arg) || arg === "--recursive")) return red();
  if (name === "git") return runsCodeFromArgument("git", args) ? merge([gitFacts(args, scope), HIDDEN_IN_ARGUMENT]) : gitFacts(args, scope);
  const system = publishFacts(name, lowered) ?? systemFacts(name, lowered);
  if (system !== undefined) return system;
  if (NETWORK.has(name)) return netAmber(REASONS.network);
  const nested = nestedFacts(name, args, scope);
  const rules = deleteFacts(name, args) ?? toolchainFacts(name, args, scope.packages) ?? OTHER;
  const own = reachesNetwork(name, args) ? { ...rules, network: true } : rules;
  return nested === undefined ? own : merge([own, nested]);
}

/** Publishing to a registry or a remote (PUBLISH, PUBLISH_PAIRS): red, and it reaches the network. */
function publishFacts(name: string, lowered: readonly string[]): Facts | undefined {
  const words = lowered.filter((arg) => !isFlag(arg));
  const verbs = PUBLISH[name];
  const pairs = PUBLISH_PAIRS[name];
  const single = name === "mvn"
    ? words.some((word) => MAVEN_PUBLISH.test(word))
    : verbs !== undefined && words.some((word) => verbs.has(word));
  // The second word may come after an option's value (`gh release -R o/r create`): any later word counts.
  const paired = pairs !== undefined && words.some((word, i) => {
    const seconds = pairs[word];
    return seconds !== undefined && words.slice(i + 1).some((later) => seconds.has(later));
  });
  return single || paired ? { ...red(REASONS.discards), network: true } : undefined;
}

/** Erasing a disk, admin rights through AppleScript, saved passwords (review 2026-12-11). */
function systemFacts(name: string, lowered: readonly string[]): Facts | undefined {
  const [first = "", second = ""] = lowered.filter((arg) => !isFlag(arg));
  if (name === "diskutil" && (/^(erase|zero|secureerase|randomdisk|partitiondisk|reformat)/u.test(first) || (first === "apfs" && /^(delete|erase)/u.test(second)))) return red(REASONS.deletes);
  if (name === "osascript" && lowered.join(" ").includes("administrator privileges")) return red(REASONS.admin);
  const showsSecret = lowered.some((arg) => /^-[a-z]*[wg]/u.test(arg));
  if (name === "security" && (["dump-keychain", "export"].includes(first) || (/^find-(generic|internet)-password$/u.test(first) && showsSecret))) return red(REASONS.secrets);
  return undefined;
}

/** `export`/`declare` set variables for the rest of the command line, like an assignment in front. */
const EXPORTERS = new Set(["export", "declare", "typeset", "readonly", "local"]);
const SOURCES = new Set(["source", "."]);

/**
 * Code the command line does not show (audit 2026-12-07 §3.1): an interpreter fed on a pipe or by
 * xargs, or reading its code from stdin, a here-string, a heredoc or a file descriptor.
 */
function stdinCodeFacts(name: string, args: readonly string[], stdin: StdinSource, underXargs: boolean): readonly Facts[] {
  // `source <(curl …)`: the process substitution is split off, so no file is left to read.
  if (SOURCES.has(name)) return args.length === 0 || args.some(isStdinPath) ? [HIDDEN_ON_INPUT] : [];
  const family = interpreterFamily(name);
  if (family === undefined) return stdin === "pipe" && runsWhatItReads(name) ? [HIDDEN_ON_INPUT] : [];
  const fed = stdin !== "none" || underXargs;
  if (!fed && !readsCodeFromStdin(family, args)) return [];
  return [isScriptFamily(family) ? SCRIPT_ON_INPUT : HIDDEN_ON_INPUT];
}

/** Tools whose arguments are read for code here: a word bash rewrites (`$X`, `{a,b}`, `*`) could hide it. */
function inspected(name: string): boolean {
  return inspectsArguments(name) || interpreterFamily(name) !== undefined || name === "find" || name === "env" || name === "xargs";
}

/** `cd`/`pushd` to one folder inside the project (on disk too, so a symlink out does not count). */
function cdStaysInside(args: readonly string[], root: string): boolean {
  const [target] = args;
  return args.length === 1 && target !== undefined && insideProjectPath(target) && !namesAutorunPath(target, root)
    && insideRootOnDisk(root, path.resolve(root, target));
}

/** Bare names after `export`/`declare` export a variable set earlier: judged like an assignment with an empty value. */
const exportedNames = (args: readonly string[]): readonly string[] =>
  args.flatMap((arg) => (ASSIGNMENT.test(arg) ? [arg] : /^[A-Za-z_][A-Za-z0-9_]*$/u.test(arg) ? [`${arg}=`] : []));

/** One command found in a simple command: its rules, hidden code, its environment, and whether Full knows it. */
function factsFor(found: FoundCommand, command: SimpleCommand, scope: FactsScope): Facts {
  const { words } = found;
  const name = commandName(words[0] ?? "");
  const args = words.slice(1);
  const assignments = EXPORTERS.has(name) ? [...found.assignments, ...exportedNames(args)] : found.assignments;
  const env = envVerdictOf(assignments);
  const rewritten = command.rewritten === true || found.underXargs;
  const fromEnvironment = env === "code" ? [HIDDEN_ENVIRONMENT] : [];
  const computed = found.uncertain || (rewritten && inspected(name)) ? [HIDDEN_COMPUTED] : rewritten && !FILE_ARGUMENTS_ONLY.has(name) ? [UNREAD_ARGUMENTS] : [];
  const facts = merge([ruleFacts(words, scope), ...stdinCodeFacts(name, args, command.stdin, found.underXargs), ...fromEnvironment, ...computed]);
  const listed = CD_COMMANDS.has(name) ? cdStaysInside(args, scope.root) : knownLocal(words[0] ?? "", name, args, scope.packages);
  const known = scope.bash && env === "safe" && listed && !(rewritten && !FILE_ARGUMENTS_ONLY.has(name));
  return { ...facts, known, leavesProject: facts.leavesProject || (!listed && leavesProject(args)) };
}

const CD_COMMANDS = new Set(["cd", "pushd"]);
/**
 * Tools whose arguments are only files or text, with no flag that asks or runs code: a `$X` there
 * changes nothing Full cares about (`cat $f`). rm, chmod and printf are left out (`rm $X` could be `-rf`).
 */
const FILE_ARGUMENTS_ONLY = new Set(["cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "ls", "echo", "touch", "mkdir", "cp", "mv", "diff", "stat", "file", "test", "[", "jq", "uniq", "cut", "tr", "basename", "dirname"]);

/** A command made only of assignments (`PATH=.;`) sets shell variables the next commands inherit. */
function assignmentOnlyFacts(command: SimpleCommand): Facts {
  const env = envVerdictOf(command.words);
  return env === "code" ? HIDDEN_ENVIRONMENT : { ...OTHER, known: env === "safe" };
}

const LEVEL_ORDER: readonly CommandLevel[] = ["auto", "other", "amber", "red"];
const higher = (a: CommandLevel, b: CommandLevel): CommandLevel => (LEVEL_ORDER.indexOf(b) > LEVEL_ORDER.indexOf(a) ? b : a);

function merge(all: readonly Facts[]): Facts {
  const reasons = all.flatMap((facts) => facts.reasons);
  const hiddenReasons = all.flatMap((facts) => facts.hiddenReasons);
  return {
    level: all.reduce<CommandLevel>((top, facts) => higher(top, facts.level), "other"),
    reasons: reasons.filter((reason, index) => reasons.findIndex((other) => other.es === reason.es) === index),
    runsProjectCode: all.some((facts) => facts.runsProjectCode),
    runsHiddenCommand: all.some((facts) => facts.runsHiddenCommand),
    network: all.some((facts) => facts.network),
    known: all.every((facts) => facts.known),
    hiddenReasons: hiddenReasons.filter((reason, index) => hiddenReasons.findIndex((other) => other.es === reason.es) === index),
    leavesProject: all.some((facts) => facts.leavesProject),
    unreadCode: all.some((facts) => facts.unreadCode),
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
/** Names a glob, brace or variable spelling must not reach either (name-glob.ts, S2-R1-02), next to PROTECTED_NAMES and a moved home's name. */
const PATTERN_ONLY_NAMES = [".docker", ".env"];
/** Like PIECE_SPLIT but keeps path separators, for rules that span two segments. */
const PATH_SPLIT = /[^\p{L}\p{N}._\-/\\]+/u;

/** `homeNames` is movedHomeNames(), read once per command: it reads the environment on every call. */
function isProtectedPiece(piece: string, homeNames: readonly string[]): boolean {
  const folded = foldName(piece);
  if (isEnvFileName(folded) && (folded === ".env" || folded.startsWith(".env.") || folded === "keys.env")) return true;
  if (KEY_SUFFIXES.some((suffix) => folded.length > suffix.length && folded.endsWith(suffix))) return true;
  return PROTECTED_NAMES.has(folded) || homeNames.includes(folded) || KEY_PREFIXES.some((prefix) => folded.startsWith(prefix));
}

/** No character above U+007F (code units; control characters count as ASCII too). */
function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) > 0x7f) return false;
  return true;
}

/** `.docker/config.json` (either separator, any case), as in the deny list's folder rules. */
function namesDockerConfig(text: string): boolean {
  // foldName leaves ASCII as its lower case, so ASCII text without `.docker` cannot name it: skip the folding.
  if (isAscii(text) && !text.toLowerCase().includes(".docker")) return false;
  return text.split(PATH_SPLIT).some((word) => {
    const segments = word.split(/[\\/]+/).map(foldName);
    return segments.some((segment, i) => segment === ".docker" && segments[i + 1] === "config.json");
  });
}

/**
 * Does the command name a protected path? Each text is cut at every character that cannot be in a file
 * name (a moved FREEVIBE_HOME's own name is one of the protected names, S1-R3-02); a glob, brace or
 * variable word that could expand to one of those names counts too (name-glob.ts); moved-home.ts also
 * resolves the words against `root` and the folders the simple commands move to (SC-21).
 */
function namesProtectedPath(command: string, segments: readonly (readonly string[])[], root: string, commands?: readonly (readonly string[])[]): boolean {
  const texts = [command, ...segments.flat()];
  // Brace lists are expanded first (S2-R2-01), so `.{freevibe,x}` is checked as `.freevibe`; too many words fail closed.
  const words = braceExpandedWords(texts);
  if (words === undefined) return true;
  const homeNames = movedHomeNames();
  const patternNames = [...PROTECTED_NAMES, ...PATTERN_ONLY_NAMES, ...homeNames];
  // A long command repeats its pieces (`print`, `$1`…): each distinct piece is folded and checked once.
  const verdicts = new Map<string, boolean>();
  const protectedPiece = (piece: string): boolean => {
    const known = verdicts.get(piece);
    if (known !== undefined) return known;
    const verdict = isProtectedPiece(piece, homeNames);
    verdicts.set(piece, verdict);
    return verdict;
  };
  return words.some(
    (word) => word.split(PIECE_SPLIT).some((piece) => piece.length > 0 && protectedPiece(piece)) || namesDockerConfig(word) || namesByPattern(word, patternNames),
  ) || namesMovedHome(texts, segments, root, commands);
}

/** A download stage followed by a stage that runs code (`curl … | sh`). */
/** A program run by its path (`./install.sh`, `bin/x`, `/tmp/x`, `~/x`), not looked up by name. */
const RUN_BY_PATH = /[\\/]|^~/u;

/**
 * A download and something that runs code in the same command line, in any order: `curl … | sh`,
 * `bash <(curl …)`, `source <(curl …)`, `curl -o i.sh … && ./i.sh`. Across separate commands nothing can tell.
 */
function pipeRunsDownload(commands: readonly SimpleCommand[]): boolean {
  const all = commands.flatMap((command) => commandsIn(command.words));
  if (!all.some((words) => FETCHERS.has(commandName(words[0] ?? "")))) return false;
  return all.some((words) => {
    const first = words[0] ?? "";
    const name = commandName(first);
    return !FETCHERS.has(name) && (runsWhatItReads(name) || SOURCES.has(name) || RUN_BY_PATH.test(first));
  });
}

/** Every simple command of a command line (wrappers unwrapped), the `curl … | sh` rule and code fed to an interpreter. */
function commandFacts(command: SimpleCommand, scope: FactsScope): readonly Facts[] {
  const found = foundCommands(command.words);
  const own = found.length === 0 && command.words.length > 0 ? [assignmentOnlyFacts(command)] : found.map((each) => factsFor(each, command, scope));
  const name = commandName(found[0]?.words[0] ?? "");
  const autorun = touchesAutorunPath(name, command.words, command.outputs ?? [], scope.root) ? [OTHER] : [];
  const computed = [
    ...(command.computedRedirect === true ? [hidden(red(), FULL_REASONS.computed)] : []),
    ...(command.computedName === true ? [hidden(red(), FULL_REASONS.computed)] : []),
  ];
  return command.networkRedirect === true ? [...own, ...autorun, ...computed, netAmber(REASONS.network)] : [...own, ...autorun, ...computed];
}

function gatherSegments(commands: readonly SimpleCommand[], scope: FactsScope): Facts {
  const perCommand = commands.flatMap((command) => commandFacts(command, scope));
  return merge([...perCommand, ...(pipeRunsDownload(commands) ? [red(REASONS.downloadRun)] : [])]);
}

/** The simple commands of a bash command line, and a hidden fact for a `$(…)` the tokenizer kept inside quotes. */
function bashCommands(command: string, tokenized = tokenize(command)): { readonly commands: readonly SimpleCommand[]; readonly extra: readonly Facts[] } {
  return { commands: simpleCommands(command, tokenized), extra: hasQuotedSubstitution(tokenized) ? [HIDDEN_COMPUTED] : [] };
}

interface CommandShape {
  readonly command: string;
  readonly segments: readonly (readonly string[])[];
  /** Simple commands without their redirections (bash); the segments otherwise. */
  readonly commands?: readonly (readonly string[])[];
  /** An unquoted glob, brace list or extglob word (bash, shell-patterns.ts). */
  readonly unquotedPattern?: boolean;
}

/** Wildcards the classifier does not expand (S2-R2-01/02): an unquoted pattern word or a glob option. */
const wildcardFacts = (command: string, unquotedPattern: boolean): readonly Facts[] =>
  unquotedPattern || mentionsGlobOption(command) ? [red(REASONS.wildcard)] : [];

function gatherFacts(shape: CommandShape, parsed: ReturnType<typeof bashCommands>, scope: FactsScope): Facts {
  const { command, segments } = shape;
  const protectedPath = namesProtectedPath(command, segments, scope.root, shape.commands) ? [red(REASONS.protectedFile)] : [];
  return merge([gatherSegments(parsed.commands, scope), ...parsed.extra, ...protectedPath, ...wildcardFacts(command, shape.unquotedPattern ?? false)]);
}

/* ───────────────────────── Auto-run list (bash only) ───────────────────────── */

/** Any of these in an argument means "ask": globs, braces, `~`, `$`, quotes and escapes (§5.3). */
const AUTO_UNSAFE = /[*?[\]{}~$'"\\]/;
/**
 * `--version` checks that read nothing from the project. pnpm and yarn are left out on purpose: pnpm
 * installs the project's `packageManager` version and yarn runs a `yarn-path` file (review blocker).
 */
const VERSION_COMMANDS = new Set(["node", "npm", "python", "python3", "git"]);
/**
 * Windows under Git Bash (review W2): a `:` (drive path, `C:rel`, a stream) or a leading `/` (MSYS2's
 * root and mounts) lands where Git Bash says, not where path.win32 resolves it, so such an argument is
 * never "inside" for the list. Fail closed; a relative path still counts.
 */
const AUTO_UNSAFE_WIN32 = /:|^\//u;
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
  const inside = (arg: string): boolean =>
    !(process.platform === "win32" && AUTO_UNSAFE_WIN32.test(arg)) && insideRootOnDisk(scope.root, path.resolve(scope.cwd, arg));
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
  const commands = commandsWithoutRedirects(tokenized.tokens);
  const unquotedPattern = hasUnquotedPattern(tokenized.tokens);
  const scope = { packages: options.projectPackages ?? new Set<string>(), depth: 0, bash: true, root: options.root };
  const facts = gatherFacts({ command, segments, commands, unquotedPattern }, bashCommands(command, tokenized), scope);
  const parts = partsWithAutoRun(tokenized.parts, options.root, !tokenized.compound && !invisible);
  const plain = facts.level === "other" && !facts.runsProjectCode && !facts.runsHiddenCommand;
  const level = plain && parts.length > 0 && parts.every((part) => part.auto) ? "auto" : facts.level;
  const [only] = segments;
  const task = !tokenized.compound && !invisible && segments.length === 1 && only !== undefined && isProjectTask(only);
  const grammar = options.fullGrammar === true && !invisible && acceptsFullGrammar(command, options.grammarProject ?? diskGrammarProject(options.root));
  // S9a-R1-06 (T-PEND-6): a Full classification names why Full asks; other modes keep their reason lines.
  const full = options.fullGrammar === true ? fullModeReasons({ ...facts, level, invisible, grammar }) : [];
  const reasons = [...facts.reasons, ...full.filter((reason) => !facts.reasons.some((other) => other.es === reason.es))];
  return { ...classified({ ...facts, level, reasons }, tokenized.compound, invisible, parts, task), fullGrammar: grammar };
}

function classifyPowerShell(command: string, options: ClassifyOptions, invisible: boolean): ClassifiedCommand {
  const parsed = tokenizePowerShell(command);
  const commands = parsed.segments.map((words, i): SimpleCommand => ({ words, stdin: i > 0 ? "pipe" : "none" }));
  const scope = { packages: options.projectPackages ?? new Set<string>(), depth: 0, bash: false, root: options.root };
  const facts = gatherFacts({ command, segments: parsed.segments }, { commands, extra: [] }, scope);
  return classified({ ...facts, known: false }, parsed.compound, invisible, [], false);
}

/** Option 2 only for a plain, visible command whose level allows it and that runs no hidden command. */
function classified(facts: Facts, compound: boolean, invisible: boolean, parts: readonly CommandPartInfo[], task: boolean): ClassifiedCommand {
  const grantable = !compound && !invisible && !facts.runsHiddenCommand && (facts.level === "other" || facts.level === "auto");
  return {
    level: facts.level, compound, reasons: facts.reasons, runsProjectCode: facts.runsProjectCode, invisible, grantable, parts,
    network: facts.network, runsHiddenCommand: facts.runsHiddenCommand, unreadCode: facts.unreadCode,
    projectTask: task && grantable && facts.level === "other" && !facts.network,
    knownLocal: facts.known && !facts.runsHiddenCommand && !facts.network,
  };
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
