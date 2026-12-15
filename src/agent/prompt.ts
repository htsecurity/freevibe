/**
 * The system prompt (spec §6.1, A13.4, §15.13). English body, one language line, and a size limit:
 * the prompt plus the tool schemas stay within PROMPT_MAX_CHARS even when a sandbox executor's note
 * (at most SANDBOX_PROMPT_RESERVE characters) replaces the host commands rule. tests/agent-prompt.test.ts
 * measures the worst case.
 *
 * Every environment value is capped and put on one line: folder names and shell labels come from the
 * user's disk and are untrusted. Nothing here starts a process: the git line comes from an lstat walk
 * (instructions.ts, A13.5), the package manager from lockfile names.
 */
import { lstat } from "node:fs/promises";
import { homedir, release } from "node:os";
import path from "node:path";
import type { Lang } from "../lib/lang.js";
import { oneLine } from "../lib/sanitize.js";
import type { Executor, PermissionMode, ToolDef } from "./types.js";
import { projectRoot as realProjectRoot } from "./fs/confine.js";
import { findGitRoot } from "./instructions.js";

/** §6.1: system prompt plus tool schemas, in characters (AGENTS.md is capped separately, §6.2). */
export const PROMPT_MAX_CHARS = 4_500;
/** A13.4: the longest executor.promptNote the size test allows for. */
export const SANDBOX_PROMPT_RESERVE = 350;
/**
 * How the 4,500 split: the longest system prompt this file can build (worst-case environment, every
 * mode and language, a 350-character note: 1,741 measured) and what is left for the tool schemas.
 * The §4.1 schemas measure 2,731 characters plus the {SHELL_NAME} S4 puts in run_command, so that
 * name may be at most 27 characters. S11 asserts the real registry against TOOL_SCHEMAS_MAX_CHARS.
 */
export const SYSTEM_PROMPT_MAX_CHARS = 1_742;
export const TOOL_SCHEMAS_MAX_CHARS = PROMPT_MAX_CHARS - SYSTEM_PROMPT_MAX_CHARS;
/** What the standard profile's extra rules may add on top of the full profile, in characters. */
export const STANDARD_RULES_RESERVE = 900;
/** The standard profile (W ≥ 32k, context.ts isStandardProfile): system prompt plus tool schemas. */
export const STANDARD_PROMPT_MAX_CHARS = PROMPT_MAX_CHARS + STANDARD_RULES_RESERVE;

/** Caps for the untrusted environment values, in characters. */
export const ENV_CAPS = Object.freeze({ folder: 32, os: 24, shell: 24, node: 10, packageManager: 8, date: 10 });

/** The facts in the <environment> block. Build them with `detectEnvironment`. */
export interface PromptEnvironment {
  /** The real project folder for display (home shortened to `~`). */
  readonly folder: string;
  readonly gitRepo: boolean;
  readonly os: string;
  /** The executor's shellLabel. */
  readonly shell: string;
  readonly nodeVersion: string;
  readonly packageManager?: string;
  /** YYYY-MM-DD, local time. */
  readonly date: string;
}

export interface SystemPromptInput {
  readonly lang: Lang;
  /** The session executor: a sandbox executor's promptNote replaces the host commands rule. */
  readonly executor: Pick<Executor, "kind" | "promptNote">;
  readonly mode: PermissionMode;
  readonly environment: PromptEnvironment;
  /** Compact profile (W ≤ 8,192, see context.ts isCompactProfile): six one-line rules. */
  readonly compact: boolean;
  /** Standard profile (W ≥ 32k, see context.ts isStandardProfile): the full rules plus STANDARD_RULES. Ignored when compact. */
  readonly standard?: boolean;
  /** The session model is free (true), paid (false) or unknown (undefined): only free or unknown hear about free limits. */
  readonly freeModel?: boolean;
  /** The <project_instructions> block from instructions.ts (projectInstructionsBlock), or "". */
  readonly instructions?: string;
  /** Optional guidance for extra orchestration/web tools when enabled. */
  readonly orchestrationNote?: string;
}

const INTRO = "You are freevibe's coding agent, working in the user's project folder through tools.";
/** Only for free (or unknown) models on a small or unknown window: paid and large-window models never hear it. */
const FREE_LIMITS_LINE = "Free AI models answer you and every request uses free limits: work in few steps.";
const LANGUAGE_LINE: Readonly<Record<Lang, string>> = {
  es: "Reply in the language of the user's latest message; when unclear, in Spanish (Spain).",
  en: "Reply in the language of the user's latest message; when unclear, in English.",
};
const BEGINNER = "The user may be a beginner: explain what you did in 1–3 plain sentences, without jargon.";

const HOST_COMMANDS_RULE =
  "Commands run on the user's real computer and may need approval. Use non-interactive flags. Stay in the project. Ask about missing sandbox files instead of searching the disk. Never start servers or watchers: tell the user the exact command to run instead.";
const HOST_COMMANDS_RULE_COMPACT = "Commands run on the user's real computer and may need approval. Stay in the project. Ask about missing sandbox files. Use non-interactive flags; never start servers.";

const FINAL_ANSWER_RULE =
  "When done, reply without tools: what changed (file paths) and how to try it, at most 6 lines. If you need information only the user has, ask one short question and stop.";

/** §6.1 rules; `null` marks where the commands rule goes. */
const FULL_RULES: readonly (string | null)[] = [
  "Look first (list_files, grep, read_file). Read a file before changing it.",
  "edit_file for small changes; write_file for new or small files, in parts with append=true for long content. Never copy 'N: ' prefixes.",
  "Never use run_command to read or edit files.",
  null,
  "If a tool fails, read the error and change approach; do not repeat the same call.",
  "Protected files (.env, keys) cannot be read: tell the user what to put in them. Never ask for or print secrets.",
  "If the user denies an action, do not retry it; propose an alternative.",
  FINAL_ANSWER_RULE,
  "Do not invent file contents, test results or command output.",
];

/**
 * The standard profile (W ≥ 32k): the full rules with FINAL_ANSWER_RULE replaced by these. Tool names
 * that may be missing (web tools are not always offered) are named as options only.
 */
const STANDARD_RULES: readonly string[] = [
  "For multi-step work, start with a short plan in your reply and follow it; never write plan or TODO files into the project.",
  "On longer tasks, briefly share a concrete finding or change of direction when useful. Skip routine narration. Keep reasoning private.",
  "Never guess package, library or CLI names: check them first (web_search/web_fetch when offered, `npm view <name>`, or --help) before installing or running them.",
  "After changing code, run the project's build or tests and fix what fails until they pass.",
  "Never present a command or result as working unless you saw it succeed; say what you could not verify.",
  "Keep going until the task is done. Ask only when blocked on something only the user has (a key, a decision): one short question, then stop.",
  "When done, reply without tools: lead with the result, then a short summary of what changed (file paths), how you checked it, and how to try it. Respect the requested format.",
];

/** The compact profile (§6.1): six one-line rules; grep is not offered (§4.1). */
const COMPACT_RULES: readonly (string | null)[] = [
  "Look first (list_files, read_file). Read a file before changing it.",
  "edit_file for small changes, write_file for new files; never edit through run_command or copy 'N: ' prefixes.",
  null,
  "If a tool fails or the user denies it, change approach; never repeat it.",
  "Protected files (.env, keys) cannot be read; never ask for or print secrets.",
  "When done, reply without tools: what changed and how to try it. Never invent results.",
];

const MODE_LINE: Readonly<Record<PermissionMode, string>> = {
  ask: "Ask: the user approves each change and command",
  "auto-edit": "Edit without asking: commands may need approval",
  auto: "Auto: edit files and run the project's tests and builds; after you write a file, the user approves the next test or build; every other command needs approval",
  full: "Full: edit files; git commands need approval; reading files, any package.json script or Makefile target (npm test -- <paths>, bun test, pytest, go test, cargo test) and file changes inside the project run without asking only when written plainly (no redirects, variables, cd, npx, globs, ~ or .., no other script arguments; quote paths with non-ASCII letters); in PowerShell every command needs approval; with a shell other than bash or /bin/sh set in /settings (zsh, fish…) only look-ups such as ls or pwd run without approval; every other command needs approval",
  "accept-all": "Accept all: edit files, run commands and fetch any public web page without approval; commands freevibe marks as dangerous still need approval (rm -rf or -f, git push or commands that discard work, publish, sudo, piping a download into a shell, protected files such as .env or keys, unquoted wildcards such as *.ts), and so do commands whose text freevibe cannot read (text piped or fed into a shell, a computed command name, a computed argument such as $VAR, $HOME or $(…)), so write arguments out: full paths, and git commit -m 'title' -m 'body', not -m $(cat <<EOF …). The user trusts you to act alone: never run a destructive command they did not ask for",
  plan: "Plan: you cannot change files or run commands",
};

/** A sandbox executor with a blank note (a bug): no claim about where commands run, never the host line. */
const NEUTRAL_COMMANDS_RULE = "Commands may need approval. Use non-interactive flags. Never start servers or watchers.";

/**
 * The host keeps the real-computer rule. A sandbox executor's note replaces it (A13.4): without a
 * leading bullet, on one line, at most SANDBOX_PROMPT_RESERVE characters.
 */
export function commandsRule(executor: Pick<Executor, "kind" | "promptNote">, compact: boolean): string {
  if (executor.kind === "host") return compact ? HOST_COMMANDS_RULE_COMPACT : HOST_COMMANDS_RULE;
  const note = cutUnits(oneLine((executor.promptNote ?? "").replace(/^\s*-\s+/u, ""), Number.MAX_SAFE_INTEGER), SANDBOX_PROMPT_RESERVE);
  return note === "" ? NEUTRAL_COMMANDS_RULE : note;
}

/** One line with no angle brackets, so a value can never open or close a prompt tag. */
const plain = (text: string): string => oneLine(text, Number.MAX_SAFE_INTEGER).replace(/[<>]/gu, "_");

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/** The first `max` UTF-16 units (what PROMPT_MAX_CHARS counts), never ending on half a surrogate pair. */
function cutUnits(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = max > 0 && isHigh(text.charCodeAt(max - 1)) ? max - 1 : max;
  return text.slice(0, end);
}

/** The last `max` UTF-16 units, never starting on half a surrogate pair. */
function lastUnits(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  const start = text.length - max;
  return text.slice(isLow(text.charCodeAt(start)) ? start + 1 : start);
}

/** A long value keeps its start and end around one "…", so a project folder stays recognisable. Counted in UTF-16 units. */
function capMiddle(text: string, max: number): string {
  const line = plain(text);
  if (line.length <= max) return line;
  const head = Math.ceil((max - 1) / 2);
  return `${cutUnits(line, head)}…${lastUnits(line, max - 1 - head)}`;
}

const cap = (text: string, max: number): string => cutUnits(plain(text), max);

/** The label without its folder: `C:\\Program Files\\PowerShell\\7\\pwsh.exe` → `pwsh.exe`, `/bin/bash (copia aislada)` → `bash (copia aislada)`. */
export function shellName(shellLabel: string): string {
  const parts = shellLabel.trim().split(/[\\/]/u);
  return parts[parts.length - 1] ?? shellLabel;
}

/** POSIX, PowerShell or cmd, from the shell label. */
export function shellSyntax(shellLabel: string): string {
  if (/powershell|pwsh/iu.test(shellLabel)) return "PowerShell syntax";
  if (/\bcmd(\.exe)?\b/iu.test(shellLabel)) return "cmd syntax";
  return "POSIX syntax";
}

export function environmentBlock(environment: PromptEnvironment, mode: PermissionMode): string {
  const shell = cap(shellName(environment.shell), ENV_CAPS.shell);
  const system = [
    `OS: ${cap(environment.os, ENV_CAPS.os)}`,
    `shell: ${shell} (${shellSyntax(shell)})`,
    `Node ${cap(environment.nodeVersion, ENV_CAPS.node)}`,
    ...(environment.packageManager === undefined ? [] : [cap(environment.packageManager, ENV_CAPS.packageManager)]),
  ].join(" · ");
  return [
    "<environment>",
    `Folder: ${capMiddle(environment.folder, ENV_CAPS.folder)} · git repo: ${environment.gitRepo ? "yes" : "no"}`,
    system,
    `Date: ${cap(environment.date, ENV_CAPS.date)} · ${MODE_LINE[mode]}`,
    "</environment>",
  ].join("\n");
}

/** Builds the whole system message. */
function profileRules(input: SystemPromptInput): readonly (string | null)[] {
  if (input.compact) return COMPACT_RULES;
  if (input.standard !== true) return FULL_RULES;
  return [...FULL_RULES.filter((line) => line !== FINAL_ANSWER_RULE), ...STANDARD_RULES];
}

export function buildSystemPrompt(input: SystemPromptInput): string {
  const rule = commandsRule(input.executor, input.compact);
  const rules = profileRules(input).map((line) => `- ${line ?? rule}`);
  const freeLimits = input.freeModel !== false && (input.compact || input.standard !== true);
  const parts = [
    INTRO,
    ...(freeLimits ? [FREE_LIMITS_LINE] : []),
    LANGUAGE_LINE[input.lang],
    BEGINNER,
    "<rules>",
    ...rules,
    "</rules>",
    ...(input.orchestrationNote ? [input.orchestrationNote] : []),
    environmentBlock(input.environment, input.mode),
  ];
  const instructions = input.instructions ?? "";
  return instructions === "" ? parts.join("\n") : `${parts.join("\n")}\n${instructions}`;
}

/** What §6.1 counts: the system prompt plus the tool schemas as sent (JSON). */
export function promptChars(systemPrompt: string, tools: readonly ToolDef[]): number {
  return systemPrompt.length + (tools.length > 0 ? JSON.stringify(tools).length : 0);
}

/* ───────────────────────── Environment facts ───────────────────────── */

/** Lockfile → package manager, in priority order. Only names are checked (lstat), nothing runs. */
const LOCKFILES: readonly (readonly [string, string])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["uv.lock", "uv"],
  ["poetry.lock", "poetry"],
  ["Pipfile.lock", "pipenv"],
  ["Cargo.lock", "cargo"],
  ["go.sum", "go"],
  ["composer.lock", "composer"],
  ["Gemfile.lock", "bundler"],
];

async function isFileEntry(file: string): Promise<boolean> {
  try {
    return (await lstat(file)).isFile();
  } catch {
    return false;
  }
}

export async function detectPackageManager(projectRoot: string): Promise<string | undefined> {
  for (const [file, manager] of LOCKFILES) {
    if (await isFileEntry(path.join(projectRoot, file))) return manager;
  }
  return undefined;
}

const PLATFORM_NAMES: Readonly<Partial<Record<NodeJS.Platform, string>>> = { darwin: "macOS (Darwin", win32: "Windows (NT", linux: "Linux (" };

export function osLabel(platform: NodeJS.Platform, osRelease: string): string {
  const name = PLATFORM_NAMES[platform];
  if (name === undefined) return `${platform} ${osRelease}`;
  return name.endsWith("(") ? `${name}${osRelease})` : `${name} ${osRelease})`;
}

/** `~/…` for folders under the home folder. */
export function displayFolder(folder: string, home: string = homedir()): string {
  const rel = path.relative(home, folder);
  if (rel === "") return "~";
  if (rel.startsWith("..") || path.isAbsolute(rel)) return folder;
  return `~${path.sep}${rel}`;
}

/** Local date as YYYY-MM-DD. */
export function isoDate(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export interface EnvironmentOptions {
  /** The REAL project (session.projectRoot), never the sandbox copy (A13.5). */
  readonly projectRoot: string;
  readonly shellLabel: string;
  readonly now?: Date;
  readonly platform?: NodeJS.Platform;
  readonly osRelease?: string;
  readonly nodeVersion?: string;
  readonly home?: string;
}

async function realpathOr(folder: string): Promise<string> {
  try {
    return await realProjectRoot(folder);
  } catch {
    return path.resolve(folder);
  }
}

/** Gathers the environment facts with lstat only (no process is started, A13.5). */
export async function detectEnvironment(options: EnvironmentOptions): Promise<PromptEnvironment> {
  // The same realpath loadInstructions walks from, so "git repo" and the loaded instructions agree.
  const root = await realpathOr(options.projectRoot);
  const [gitRoot, own] = await Promise.all([findGitRoot(root), detectPackageManager(root)]);
  // A subfolder of a monorepo: the lockfile usually sits at the repo root.
  const packageManager = own ?? (gitRoot === undefined ? undefined : await detectPackageManager(gitRoot));
  return {
    folder: displayFolder(options.projectRoot, options.home),
    gitRepo: gitRoot !== undefined,
    os: osLabel(options.platform ?? process.platform, options.osRelease ?? release()),
    shell: options.shellLabel,
    nodeVersion: options.nodeVersion ?? process.version,
    ...(packageManager === undefined ? {} : { packageManager }),
    date: isoDate(options.now ?? new Date()),
  };
}
