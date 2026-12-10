/**
 * Your own slash commands: every Markdown file in `<freevibe home>/commands/` and in
 * `<project>/.freevibe/commands/` becomes `/name` (the file name without `.md`).
 *
 * A custom command is only ever a prompt: its text, with `$ARGUMENTS` replaced by what the user typed
 * after the name, is sent as one normal turn. It is never run as a `!` shell command or as another
 * `/command`, and nothing runs it but the user typing its name.
 *
 * Project files are untrusted text (a cloned repository may ship them): they load only for a trusted
 * project folder (never in chat-only), must be regular files inside the project (no links), are cleaned
 * like AGENTS.md (terminal codes and invisible characters removed), say where they come from, and the
 * user confirms the prompt the first time each one is used in a session. A built-in name always wins,
 * and a command of the user's wins over a project file with the same name.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { cleanInstructionText } from "../agent/instructions.js";
import { isShellInput } from "../agent/service/type-ahead.js";
import type { Localized } from "../catalog/schema.js";
import { freevibeHome } from "../lib/paths.js";
import { ui, uiFormat, type SafeText } from "../lib/safe-text.js";
import { safeLabel, stripTerminal } from "../lib/sanitize.js";
import type { Screen } from "../tui/screen.js";
import { confirm } from "./commands/dialogs.js";

/** A command file over this size is skipped. */
export const CUSTOM_COMMAND_MAX_BYTES = 8 * 1024;
/** At most this many commands load from one folder (alphabetical order). */
export const CUSTOM_COMMANDS_MAX_PER_FOLDER = 50;
/** What `$ARGUMENTS` in the file is replaced with: the text typed after the command name. */
export const ARGUMENTS_PLACEHOLDER = "$ARGUMENTS";

const FILE_NAME = /^([a-z0-9][a-z0-9-]{0,31})\.md$/;
const DESCRIPTION_MAX = 72;
const PREVIEW_LINES = 12;
const PREVIEW_WIDTH = 160;
/** How long a folder listing is reused: the palette asks on every key press. */
const CACHE_MS = 1_500;

export type CustomCommandSource = "user" | "project";

export interface CustomCommand {
  /** With the slash, lowercase: `/explain`. */
  readonly name: string;
  readonly source: CustomCommandSource;
  /** Where the file is, for display (untrusted: render with safeLabel). */
  readonly file: string;
  /** One line for the palette; "" when the file gives none. */
  readonly description: string;
  /** The prompt text, cleaned, with `$ARGUMENTS` still in place. */
  readonly body: string;
}

export type CustomSkipReason = "bad-name" | "built-in" | "duplicate" | "empty" | "too-large" | "unreadable" | "too-many";

export interface CustomCommandSet {
  readonly commands: readonly CustomCommand[];
  /** Files found but not loaded, and why (for the reference and tests). */
  readonly skipped: readonly { readonly file: string; readonly reason: CustomSkipReason }[];
}

export interface LoadCustomCommandsOptions {
  /** The trusted project root; leave out in chat-only or for an untrusted folder, and no project file loads. */
  readonly projectRoot?: string;
  /** Names (with the slash, lowercase) a file may not take: the built-in commands. */
  readonly reserved: ReadonlySet<string> | ReadonlyMap<string, unknown>;
  /** The freevibe home; freevibeHome() by default. */
  readonly home?: string;
}

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (process.platform === "win32" ? 0 : (constants.O_NOFOLLOW ?? 0));
const decoder = new TextDecoder("utf-8");

type ReadOutcome = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: CustomSkipReason };

/** Reads one regular file of at most 8 KiB without following a link (checked again on the open handle). */
function readCommandFile(file: string): ReadOutcome {
  let fd: number | undefined;
  try {
    const before = lstatSync(file);
    if (!before.isFile()) return { ok: false, reason: "unreadable" };
    if (before.size > CUSTOM_COMMAND_MAX_BYTES) return { ok: false, reason: "too-large" };
    fd = openSync(file, OPEN_FLAGS);
    const info = fstatSync(fd);
    if (!info.isFile()) return { ok: false, reason: "unreadable" };
    if (info.size > CUSTOM_COMMAND_MAX_BYTES) return { ok: false, reason: "too-large" };
    const buffer = Buffer.alloc(info.size);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    return { ok: true, text: decoder.decode(buffer.subarray(0, bytesRead)) };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const FRONTMATTER = /^---\n([\s\S]*?)\n---(?:\n|$)/u;
const DESCRIPTION_KEY = /^description:[ \t]*(.*)$/imu;
const HEADING = /^#{1,6}[ \t]+(.+)(?:\n|$)/u;

function unquote(value: string): string {
  const trimmed = value.trim();
  const quoted = /^(["'])(.*)\1$/u.exec(trimmed);
  return quoted?.[2] ?? trimmed;
}

/**
 * Splits a command file into its description and its prompt. The description is the `description:` line
 * of a `---` block at the top, or else a Markdown heading on the first line; neither is sent to the AI.
 */
export function parseCustomCommand(text: string): { readonly description: string; readonly body: string } {
  const clean = cleanInstructionText(stripTerminal(text)).replace(/\r\n?/gu, "\n").trimStart();
  const front = FRONTMATTER.exec(clean);
  if (front) return { description: unquote(DESCRIPTION_KEY.exec(front[1] ?? "")?.[1] ?? ""), body: clean.slice(front[0].length).trim() };
  const heading = HEADING.exec(clean);
  if (heading) return { description: (heading[1] ?? "").trim(), body: clean.slice(heading[0].length).trim() };
  return { description: "", body: clean.trim() };
}

interface Folder {
  readonly source: CustomCommandSource;
  /** The folder to list (already resolved). */
  readonly dir: string;
  /** How the folder is shown to the user. */
  readonly shown: string;
}

function userFolder(home: string): Folder {
  return { source: "user", dir: path.join(home, "commands"), shown: path.join(home, "commands") };
}

/** The project's folder, only when it really is a folder inside the project (a link out of it is ignored). */
function projectFolder(projectRoot: string): Folder | undefined {
  try {
    const root = realpathSync.native(projectRoot);
    const dir = realpathSync.native(path.join(root, ".freevibe", "commands"));
    return isInsideRoot(root, dir) ? { source: "project", dir, shown: path.join(".freevibe", "commands") } : undefined;
  } catch {
    return undefined;
  }
}

function listFolder(folder: Folder, taken: ReadonlySet<string>, reserved: LoadCustomCommandsOptions["reserved"]): CustomCommandSet {
  let names: string[];
  try {
    names = readdirSync(folder.dir).filter((name) => name.toLowerCase().endsWith(".md")).sort((a, b) => a.localeCompare(b));
  } catch {
    return { commands: [], skipped: [] };
  }
  const commands: CustomCommand[] = [];
  const skipped: { file: string; reason: CustomSkipReason }[] = [];
  const seen = new Set(taken);
  for (const fileName of names) {
    const file = path.join(folder.shown, fileName);
    const skip = (reason: CustomSkipReason): void => { skipped.push({ file, reason }); };
    const match = FILE_NAME.exec(fileName);
    if (!match) { skip("bad-name"); continue; }
    const name = `/${match[1]}`;
    if (reserved.has(name)) { skip("built-in"); continue; }
    if (seen.has(name)) { skip("duplicate"); continue; }
    if (commands.length >= CUSTOM_COMMANDS_MAX_PER_FOLDER) { skip("too-many"); continue; }
    const read = readCommandFile(path.join(folder.dir, fileName));
    if (!read.ok) { skip(read.reason); continue; }
    const parsed = parseCustomCommand(read.text);
    if (parsed.body === "") { skip("empty"); continue; }
    seen.add(name);
    commands.push({ name, source: folder.source, file, description: parsed.description.slice(0, DESCRIPTION_MAX), body: parsed.body });
  }
  return { commands, skipped };
}

/** Finds the user's commands, then the project's (a name the user already has is skipped there). */
export function loadCustomCommands(options: LoadCustomCommandsOptions): CustomCommandSet {
  const user = listFolder(userFolder(options.home ?? freevibeHome()), new Set(), options.reserved);
  const folder = options.projectRoot === undefined ? undefined : projectFolder(options.projectRoot);
  if (folder === undefined) return user;
  const project = listFolder(folder, new Set(user.commands.map((command) => command.name)), options.reserved);
  return { commands: [...user.commands, ...project.commands], skipped: [...user.skipped, ...project.skipped] };
}

interface Cached {
  readonly key: string;
  readonly at: number;
  readonly set: CustomCommandSet;
}
let cached: Cached | undefined;

/** loadCustomCommands, reused for a moment: the palette asks again on every key press. */
export function customCommandsFor(options: LoadCustomCommandsOptions, now: number = Date.now()): CustomCommandSet {
  const key = `${options.home ?? freevibeHome()}\n${options.projectRoot ?? ""}`;
  if (cached !== undefined && cached.key === key && now - cached.at < CACHE_MS) return cached.set;
  const set = loadCustomCommands(options);
  cached = { key, at: now, set };
  return set;
}

/**
 * The prompt a command sends: every `$ARGUMENTS` becomes the typed text (in one pass, so typed text is
 * never expanded again); a file without the placeholder gets the typed text after a blank line.
 */
export function expandCustomCommand(command: Pick<CustomCommand, "body">, arg: string): string {
  const typed = arg.trim();
  if (command.body.includes(ARGUMENTS_PLACEHOLDER)) return command.body.replaceAll(ARGUMENTS_PLACEHOLDER, () => typed).trim();
  return typed === "" ? command.body : `${command.body}\n\n${typed}`;
}

/** True when the text would be read as a `!` shell command or a `/command` instead of a prompt. */
export function wouldRunAsCommand(prompt: string): boolean {
  const text = prompt.trim();
  return isShellInput(text) || /^\/\S*(?:\s|$)/u.test(text);
}

const COPY = {
  user: { en: "{cmd} · your command ({file})", es: "{cmd} · comando tuyo ({file})" },
  project: { en: "{cmd} · command from a file in this project ({file})", es: "{cmd} · comando de un archivo de este proyecto ({file})" },
  notPrompt: {
    en: "{cmd} was not sent: a command of yours can only send a prompt, and this text starts with ! or /. Change the first line of {file}.",
    es: "{cmd} no se ha enviado: un comando tuyo solo puede enviar un mensaje, y este texto empieza por ! o /. Cambia la primera línea de {file}.",
  },
  confirmTitle: { en: "Send this prompt?", es: "¿Enviar este mensaje?" },
  confirmOrigin: {
    en: "It comes from a file in this project ({file}), not from freevibe.",
    es: "Viene de un archivo de este proyecto ({file}), no de freevibe.",
  },
  fullAbove: { en: "… The whole text ({n} lines) is shown above. Read it before you answer.", es: "… El texto completo ({n} líneas) está arriba. Léelo antes de responder." },
  fullTitle: { en: "Text of {cmd}, from {file}:", es: "Texto de {cmd}, de {file}:" },
  notSent: { en: "Not sent.", es: "No se ha enviado." },
} as const satisfies Record<string, Localized>;

/** The part of the app a custom command needs, so it can be tested with fakes. */
export interface CustomCommandApp {
  readonly root: string;
  readonly chatOnly: boolean;
  readonly screen: Pick<Screen, "choose">;
  commit(...lines: readonly SafeText[]): void;
  turn(text: string): Promise<void>;
}

/** Project prompts the user already confirmed in this session (per app, by file and text). */
const confirmed = new WeakMap<object, Set<string>>();

/** True when the question box can show the whole prompt: few lines, none long enough to be cut. */
function fitsPreview(lines: readonly string[]): boolean {
  return lines.length <= PREVIEW_LINES && lines.every((line) => line.length <= PREVIEW_WIDTH);
}

/**
 * What the user reads before saying yes to a project file's prompt: all of it, never a cut version. A
 * short prompt goes in the question box; a long one is first printed whole in the transcript, and the box
 * shows its start and says the rest is above.
 */
function showForConfirm(app: CustomCommandApp, prompt: string, cmd: SafeText, file: SafeText): SafeText[] {
  const lines = prompt.split("\n");
  if (fitsPreview(lines)) return lines.map((line) => stripTerminal(line));
  app.commit(uiFormat(COPY.fullTitle, { cmd, file }), ...lines.map((line) => stripTerminal(line)));
  return [...lines.slice(0, PREVIEW_LINES).map((line) => safeLabel(line, PREVIEW_WIDTH)), uiFormat(COPY.fullAbove, { n: lines.length })];
}

/**
 * Runs `/name` when it is one of the user's or the project's commands; false when there is no such
 * command (the caller then says "unknown command"). The prompt goes through `turn`, like typed text.
 */
export async function runCustomCommand(app: CustomCommandApp, name: string, arg: string, reserved: LoadCustomCommandsOptions["reserved"]): Promise<boolean> {
  const set = loadCustomCommands({ reserved, ...(app.chatOnly ? {} : { projectRoot: app.root }) });
  const command = set.commands.find((candidate) => candidate.name === name.toLowerCase());
  if (command === undefined) return false;
  const cmd = safeLabel(command.name, 40);
  const file = safeLabel(command.file, 120);
  const prompt = expandCustomCommand(command, arg);
  if (wouldRunAsCommand(prompt)) {
    app.commit(uiFormat(COPY.notPrompt, { cmd, file }));
    return true;
  }
  if (command.source === "user") {
    app.commit(uiFormat(COPY.user, { cmd, file }));
    await app.turn(prompt);
    return true;
  }
  const seen = confirmed.get(app) ?? new Set<string>();
  const key = `${command.file}\n${prompt}`;
  if (!seen.has(key)) {
    // The title is one line and the terminal cuts it, so where the prompt comes from goes in the wrapped body, above the text.
    const body = [uiFormat(COPY.confirmOrigin, { file }), ui({ en: "", es: "" }), ...showForConfirm(app, prompt, cmd, file)];
    if (!(await confirm(app, ui(COPY.confirmTitle), body, { prose: true }))) {
      app.commit(ui(COPY.notSent));
      return true;
    }
    confirmed.set(app, new Set([...seen, key]));
  }
  app.commit(uiFormat(COPY.project, { cmd, file }));
  await app.turn(prompt);
  return true;
}
