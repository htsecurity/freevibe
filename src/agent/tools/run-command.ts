/**
 * The run_command tool (spec §4.1, §4.7, §5, §15.4). It reaches a shell only through
 * `context.executor.run()` (A13.3): the host executor in a normal session, the sandbox executor in a
 * sandbox session. This file starts nothing itself.
 *
 * prepare() classifies the command and asks policy.ts whether it runs, asks or is refused. execute()
 * runs it, then shapes the output for the model: `\r` progress collapsed to its last state, terminal
 * sequences stripped, the command redaction set applied, and the first 30% and last 70% kept within
 * the output budget under a header such as `exit 0 · 1.2 s`.
 *
 * Live lines are stripped of terminal codes first, then redacted, one complete line at a time, so a
 * secret split by a colour code is still caught. Executors emit only whole lines, split on `\n` and
 * `\r`, which no key or token contains, so no hold-back is needed and `longestSecret` is never read
 * per chunk (A15.5). A private-key block is hidden line by line from BEGIN to END (see KeyBlock), and a key
 * split by an invisible character is caught (tools/redact-split.ts).
 *
 * The prompt fails closed: a "why" or folder with invisible characters makes the box red and removes
 * option 2 (§7.4, A15.4), and a host executor whose shell is not the one this tool was built for gets
 * no auto-run and no grant (the rules would be the wrong shell's).
 *
 * Until S3's coerce.ts and truncate.ts are merged, the argument coercion and output shaping that
 * run_command needs live here (§4.2, §4.7).
 */
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import type { Localized } from "../../catalog/schema.js";
import { hasInvisible, stripTerminal } from "../../lib/sanitize.js";
import { classifierShellFor, grammarShell, isNotStarted, type ShellSpec } from "../exec/shell.js";
import { classifyCommand, readProjectPackages, type ClassifiedCommand, type ClassifierShell } from "../permissions/classify.js";
import { acceptsAllOnHost, withAcceptAllReason } from "../permissions/accept-all.js";
import type { ChangeTracker } from "../permissions/changes.js";
import type { GrantStore } from "../permissions/grants.js";
import { commandDecision, isPlainProjectTask, type CommandDecision } from "../permissions/policy.js";
import type { ExecResult, SandboxCommandAutoApproval, SandboxFailure } from "../sandbox/types.js";
import { bareOf, commandRedaction, hasSplitter, redactSplit, withoutSplitters } from "./redact-split.js";
import type { AnswerOrigin, ExecuteInfo, PreparedCall, Tool, ToolContext, ToolDef, ToolResult } from "../types.js";

export const DEFAULT_TIMEOUT_SECONDS = 120;
export const MAX_TIMEOUT_SECONDS = 600;
const REDACTED = "[redacted]";

export interface RunCommandArgs {
  readonly command: string;
  readonly timeout_seconds?: number;
  readonly why?: string;
}

export interface RunCommandOptions {
  /** The session's grants (§5.2); the loop records option 2 with policy.grantFromDecision. */
  readonly grants: Pick<GrantStore, "has">;
  /**
   * The host shell: its label goes into the description, its kind picks bash or PowerShell rules, and
   * kind and path say whether Full's closed grammar models it (exec/shell.ts grammarShell).
   */
  readonly shell: Pick<ShellSpec, "kind" | "label"> & Partial<Pick<ShellSpec, "path">>;
  /** Sandbox sessions only: built by createSandboxCommandAutoApproval from the minters' checks. */
  readonly autoApproval?: SandboxCommandAutoApproval;
  /** What the AI changed this run (changes.ts): read by Auto on the host, noted by every command that may write. */
  readonly changes?: ChangeTracker;
}

const DESCRIPTION =
  "Run one command in the project (shell: {SHELL_NAME}). May need approval. No interactive input. No servers or watchers: give the user the command instead.";

export function runCommandDef(shellName: string): ToolDef {
  return {
    type: "function",
    function: {
      name: "run_command",
      description: DESCRIPTION.replace("{SHELL_NAME}", shellName),
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          timeout_seconds: { type: "integer", description: "Default 120, max 600" },
          why: { type: "string", description: "One short sentence for the user" },
        },
        required: ["command"],
      },
    },
  };
}

/* ───────────────────────── Arguments (§4.2, the part run_command needs) ───────────────────────── */

const EXPECTED = `{"command": string, "timeout_seconds"?: integer, "why"?: string}`;
const EXAMPLE = `{"command":"npm test","why":"run the tests"}`;
const ALIASES: Readonly<Record<string, string>> = { cmd: "command", commandLine: "command" };

const argsSchema = z.object({
  command: z.string().refine((value) => value.trim().length > 0, "command must not be empty"),
  timeout_seconds: z.preprocess((value) => (typeof value === "string" && /^-?\d+$/.test(value.trim()) ? Number(value) : value), z.number().int()).optional(),
  why: z.string().optional(),
});

const invalid = (issue: string): { readonly ok: false; readonly error: string } => ({
  ok: false,
  error: `Invalid arguments for run_command: ${issue}. Expected: ${EXPECTED}. Example: ${EXAMPLE}`,
});

/** JSON text (double-encoded once at most) or an object; broken JSON is rejected for a command tool. */
function decodeArgs(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  if (raw.trim() === "") return {};
  const once: unknown = JSON.parse(raw);
  return typeof once === "string" ? JSON.parse(once) : once;
}

function normalizeKeys(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const entries = Object.entries(value).filter(([, v]) => v !== null && v !== undefined);
  const renamed = entries.map(([key, v]): [string, unknown] => [ALIASES[key] !== undefined && !("command" in value) ? (ALIASES[key] ?? key) : key, v]);
  return Object.fromEntries(renamed);
}

function parseArgs(raw: unknown): { readonly ok: true; readonly args: RunCommandArgs } | { readonly ok: false; readonly error: string } {
  let decoded: unknown;
  try {
    decoded = decodeArgs(raw);
  } catch {
    return invalid("the arguments are not valid JSON");
  }
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) return invalid("the arguments must be a JSON object");
  const parsed = argsSchema.safeParse(normalizeKeys(decoded as Record<string, unknown>));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return invalid(issue ? `${issue.path.join(".") || "arguments"}: ${issue.message}` : "invalid");
  }
  return { ok: true, args: parsed.data };
}

const timeoutSeconds = (args: RunCommandArgs): number =>
  Math.min(Math.max(args.timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS, 1), MAX_TIMEOUT_SECONDS);

/* ───────────────────────── Output shaping (§4.7, run_command row) ───────────────────────── */

export const RUN_COMMAND_OMITTED = (lines: number): string => `[… ${lines} lines omitted …]`;
const MARKER_RESERVE = 40;

/** `\r` progress lines collapse to their last state; CRLF becomes LF. */
function collapseProgress(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const body = line.endsWith("\r") ? line.slice(0, -1) : line;
      return body.slice(body.lastIndexOf("\r") + 1);
    })
    .join("\n");
}

/** Keeps the first 30% and the last 70% of `budget` characters, cut at line ends where possible. */
export function formatCommandOutput(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const lines = text.split("\n");
  const headBudget = Math.floor(budget * 0.3);
  const tailBudget = Math.max(budget - headBudget - MARKER_RESERVE, 0);
  const take = (from: readonly string[], limit: number): string[] => {
    const kept: string[] = [];
    let used = 0;
    for (const line of from) {
      if (used + line.length + 1 > limit) break;
      kept.push(line);
      used += line.length + 1;
    }
    return kept;
  };
  const head = take(lines, headBudget);
  const tail = take([...lines].reverse(), tailBudget).reverse();
  if (head.length === 0 && tail.length === 0) {
    // slice(-0) would be the whole text.
    const tailText = tailBudget > 0 ? text.slice(-tailBudget) : "";
    return `${text.slice(0, headBudget)}\n[… ${text.length - headBudget - tailText.length} characters omitted …]\n${tailText}`;
  }
  const omitted = lines.length - head.length - tail.length;
  return [...head, RUN_COMMAND_OMITTED(omitted), ...tail].join("\n");
}

const seconds = (ms: number, decimal: "." | ","): string => (ms / 1000).toFixed(1).replace(".", decimal);

function headerAndSummary(result: ExecResult, limitSeconds: number): { readonly header: string; readonly summary: Localized } {
  const en = seconds(result.ms, ".");
  const es = seconds(result.ms, ",");
  if (result.timedOut) {
    return { header: `timed out after ${limitSeconds} s · ${en} s`, summary: { es: `tiempo agotado (${limitSeconds} s)`, en: `timed out (${limitSeconds} s)` } };
  }
  if (result.interrupted) return { header: `stopped by the user · ${en} s`, summary: { es: `detenido · ${es} s`, en: `stopped · ${en} s` } };
  if (result.exitCode === null && isNotStarted(result)) {
    return { header: "did not start", summary: { es: "no se inició", en: "did not start" } };
  }
  if (result.exitCode === null) return { header: `killed · ${en} s`, summary: { es: `terminado · ${es} s`, en: `killed · ${en} s` } };
  return { header: `exit ${result.exitCode} · ${en} s`, summary: { es: `salida ${result.exitCode} · ${es} s`, en: `exit ${result.exitCode} · ${en} s` } };
}

function ranResult(result: ExecResult, context: ToolContext, limitSeconds: number): ToolResult {
  // The command may have just written a .env (vercel env pull, a new app folder): re-check before redacting.
  context.redactor.refresh?.();
  // A key split by an invisible character is caught too (J34 review): the wire's pass sees only this text.
  const cleaned = redactSplit(stripTerminal(collapseProgress(result.output)), commandRedaction(context.redactor));
  const { header, summary } = headerAndSummary(result, limitSeconds);
  const dropped = result.droppedBytes > 0 ? `[${result.droppedBytes} bytes of output were not kept]\n` : "";
  const body = formatCommandOutput(cleaned, Math.max(context.outBudgetChars - header.length - dropped.length - 1, 0));
  const ok = result.exitCode === 0 && !result.timedOut && !result.interrupted;
  return { content: `${header}\n${body}${dropped}`, ok, summary, fullOutput: cleaned };
}

function refusedResult(failure: SandboxFailure): ToolResult {
  const why = failure.kind === "lost" ? `the sandbox was lost (${failure.reason})` : `refused (${failure.kind})`;
  return {
    content: `The command did not run: ${why}. Nothing ran, here or anywhere else.`,
    ok: false,
    summary: { es: "no se ejecutó", en: "did not run" },
  };
}

/* ───────────────────────── Live lines ───────────────────────── */

const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g;
const KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const KEY_MARK = "PRIVATE KEY-----";

/**
 * Where a live line is in a private-key block: outside, inside one a plain BEGIN opened (only a plain END
 * closes it, as in 0.3.0), or inside one a BEGIN with an invisible character opened (any END closes it).
 * So an END with an invisible character never ends a block 0.3.0 kept hidden.
 */
type KeyBlock = "none" | "plain" | "split";

interface KeyMarker {
  readonly at: number;
  readonly begin: boolean;
  /** No invisible character sat inside the marker. */
  readonly plain: boolean;
}

/** Markers of one kind found on the raw line (plain) and, where none of those overlaps, on the bare line. */
function markersOf(pattern: RegExp, line: string, bare: { readonly text: string; readonly origin: readonly number[] } | undefined, begin: boolean): readonly KeyMarker[] {
  const plain = [...line.matchAll(pattern)].map((match) => ({ at: match.index, end: match.index + match[0].length, begin, plain: true }));
  if (bare === undefined) return plain;
  const split = [...bare.text.matchAll(pattern)]
    .map((match) => ({ at: bare.origin[match.index] ?? 0, end: (bare.origin[match.index + match[0].length - 1] ?? 0) + 1, begin, plain: false }))
    .filter((marker) => !plain.some((found) => marker.at < found.end && found.at < marker.end) && marker.end - marker.at !== 0);
  return [...plain, ...split];
}

/**
 * The BEGIN and END markers of a line, in order. Plain ones are read on the raw line, so a marker with an
 * invisible character glued before a plain one cannot hide it (J34 review 4); markers with an invisible
 * character inside are read on the bare line.
 */
function keyMarkers(line: string): readonly KeyMarker[] {
  const split = hasSplitter(line);
  if (!(split ? withoutSplitters(line) : line).includes(KEY_MARK)) return [];
  const bare = split ? bareOf(line) : undefined;
  return [...markersOf(KEY_BEGIN, line, bare, true), ...markersOf(KEY_END, line, bare, false)].sort((a, b) => a.at - b.at);
}

/** The block state after a line's markers, read left to right. */
function nextBlock(block: KeyBlock, markers: readonly KeyMarker[]): KeyBlock {
  return markers.reduce<KeyBlock>((state, marker) => {
    if (marker.begin) return marker.plain ? "plain" : state === "none" ? "split" : state;
    return marker.plain || state === "split" ? "none" : state;
  }, block);
}

function liveLines(context: ToolContext): ((line: string) => void) | undefined {
  const emit = context.onOutputLine;
  if (emit === undefined) return undefined;
  const redactor = context.redactor;
  let block: KeyBlock = "none";
  return (raw) => {
    const line = stripTerminal(raw);
    const markers = keyMarkers(line);
    if (block === "none" && !markers.some((marker) => marker.begin)) {
      emit(redactSplit(line, commandRedaction(redactor)));
      return;
    }
    emit(REDACTED);
    block = nextBlock(block, markers);
  };
}

/* ───────────────────────── The tool ───────────────────────── */

/** The folder shown in the prompt: the real project in a sandbox session, `~`-shortened on the host. */
function displayFolder(context: ToolContext): string {
  if (context.executor.kind === "sandbox") return context.executor.projectRoot;
  const home = homedir();
  const relative = path.relative(home, context.root);
  return relative === "" ? "~" : !relative.startsWith("..") && !path.isAbsolute(relative) ? `~${path.sep}${relative}` : context.root;
}

/** No auto-run, no grant, no chain parts: for a command whose rules cannot be trusted. */
const withoutTrust = (classification: ClassifiedCommand): ClassifiedCommand => ({
  ...classification,
  level: classification.level === "auto" ? "other" : classification.level,
  grantable: false,
  parts: [],
  knownLocal: false,
  fullGrammar: false,
  trustedShell: false,
});

/** The prompt shows `why` and the folder too: invisible characters there make it red and remove option 2. */
const forPrompt = (classification: ClassifiedCommand, shown: readonly string[]): ClassifiedCommand =>
  shown.some(hasInvisible) ? { ...classification, invisible: true, grantable: false } : classification;

/**
 * Every command may change the project except the read-only auto-run list and the plain project tasks
 * (which run the project's own code as it is). Noted before it runs, sandbox included: a sandbox's
 * changes can be applied to the real project later.
 */
const mayChangeProject = (classification: ClassifiedCommand): boolean =>
  !(classification.level === "auto" && !classification.compound && !classification.invisible) && !plainTask(classification);

/** The same project tasks Auto would run (policy.ts), and never a chain. */
const plainTask = (classification: ClassifiedCommand): boolean => isPlainProjectTask(classification) && !classification.compound;

/**
 * Before a command runs: one that may write marks the project changed. A plain project task on the host
 * makes it clean again only when the user approved this very run: they answered its prompt (an ordinary
 * card, the dirty card, `-p --allow-tests`) or Full or Accept all runs it. A stored session grant runs the task
 * but approves nothing: it was given before the write, for the code as it was then (review R1). A clean
 * Auto run changes nothing either way. A sandbox task never clears it: nobody approved that code for
 * this computer.
 */
function noteCommand(changes: ChangeTracker | undefined, classification: ClassifiedCommand, context: ToolContext, info: ExecuteInfo | undefined): void {
  if (changes === undefined) return;
  if (mayChangeProject(classification)) changes.note();
  else if (plainTask(classification) && context.executor.kind === "host" && (info?.answered === true || context.mode === "full" || context.mode === "accept-all")) changes.approved();
}

/**
 * The policy's decision, with other processes' writes seen first (F4): only when the tracker sees other
 * processes and its answer decides this command (a project task Auto would run unasked while clean) does
 * it look at the shared write epoch and the presence markers, so other commands cost no extra file reads.
 */
async function changeAwareDecision(changes: ChangeTracker | undefined, decide: (projectChanged: boolean | undefined) => CommandDecision): Promise<CommandDecision> {
  if (changes === undefined) return decide(undefined);
  if (changes.crossProcess && decide(false).kind === "run" && decide(true).kind !== "run") await changes.refresh();
  return decide(changes.changed());
}

export function createRunCommandTool(options: RunCommandOptions): Tool<RunCommandArgs> {
  const hostShell: ClassifierShell = classifierShellFor(options.shell.kind);
  const hostGrammar = grammarShell(options.shell);
  const classify = (command: string, context: ToolContext): ClassifiedCommand => {
    const sandbox = context.executor.kind === "sandbox";
    const shell: ClassifierShell = sandbox ? "bash" : hostShell;
    const fullGrammar = context.mode === "full" && (sandbox || hostGrammar);
    const classified = classifyCommand(command, { shell, root: context.root, projectPackages: readProjectPackages(context.root), fullGrammar });
    const shellMismatch = context.executor.kind === "host" && context.executor.shellLabel !== options.shell.label;
    // Accept all reads bash rules only where they fit, as Full's grammar does (review 2026-12-11, C-BYP-1).
    const trusted = shellMismatch ? withoutTrust(classified) : { ...classified, trustedShell: sandbox || hostGrammar };
    return acceptsAllOnHost(context) ? withAcceptAllReason(trusted) : trusted;
  };
  const prepare = async (args: RunCommandArgs, context: ToolContext, requestedBy: AnswerOrigin): Promise<PreparedCall<RunCommandArgs>> => {
    const classification = classify(args.command, context);
    const decide = (projectChanged: boolean | undefined): CommandDecision => commandDecision({
      context, command: args.command, classification, grants: options.grants, autoApproval: options.autoApproval,
      ...(projectChanged === undefined ? {} : { projectChanged }),
    });
    const decision = await changeAwareDecision(options.changes, decide);
    if (decision.kind === "refuse") return { name: "run_command", args, refusal: decision.reason };
    if (decision.kind === "run") return { name: "run_command", args };
    const cwd = displayFolder(context);
    const permission = {
      kind: "command" as const,
      command: args.command,
      cwd,
      shell: context.executor.shellLabel,
      timeoutSeconds: timeoutSeconds(args),
      ...(args.why !== undefined ? { why: args.why } : {}),
      classification: forPrompt(classification, [args.why ?? "", cwd]),
      requestedBy,
      ...(decision.afterChanges === true ? { afterChanges: true as const } : {}),
      ...(decision.afterChanges === true && options.changes?.otherAgent() !== undefined ? { otherAgent: true as const } : {}),
    };
    return { name: "run_command", args, permission };
  };
  const execute = async (args: RunCommandArgs, context: ToolContext, info?: ExecuteInfo): Promise<ToolResult> => {
    noteCommand(options.changes, classify(args.command, context), context, info);
    const limit = timeoutSeconds(args);
    const onOutputLine = liveLines(context);
    const outcome = await context.executor.run({
      command: args.command,
      cwd: context.root,
      timeoutMs: limit * 1000,
      signal: context.signal,
      ...(onOutputLine ? { onOutputLine } : {}),
    });
    if (outcome.kind === "refused") return refusedResult(outcome.failure);
    // The redacted command and how it ended, on the host too: /estadisticas counts it and the handoff
    // block keeps the last failing one (review R5).
    const result = ranResult(outcome.result, context, limit);
    const { exitCode, ms, diskGuard } = outcome.result;
    const text = stripTerminal(context.redactor.redactCommandOutput(args.command));
    return { ...result, command: { text, exitCode, ms, ...(diskGuard === true ? { diskGuard } : {}) } };
  };
  return { name: "run_command", kind: "command", def: runCommandDef(options.shell.label), parse: parseArgs, prepare, execute };
}
