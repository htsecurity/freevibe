/**
 * The commands a hook source holds, read by its format (S9 sec round 4, R1-02/05/10/12), for the hook
 * table (flags-hooks.ts). Pure. Fail closed by construction: a source is read in full or it is unmodelled.
 *  - shell (hook files, `.envrc`): the whole text is one shell script (review-shell-words.ts), so a `cd`
 *    holds for the lines after it. husky 4–8's one boilerplate line (`. "$(dirname -- "$0")/_/husky.sh"`)
 *    is dropped by exact text: it sources husky's own runner. `$PWD` is the root (git and direnv run them
 *    there; a later `cd` still adds its folder).
 *  - lines (git config values, yarn 1 `.yarnrc`): each line is a command; a `.yarnrc` line whose key
 *    holds a credential or names a registry (`"//host/:_authToken" …`) is not (never shown).
 *  - ini (`.npmrc`): each `key=value` value is a command; per-registry keys (`//host/:_authToken`,
 *    `@scope:registry`) only name registries and credentials.
 *  - json / yaml (lint-staged, husky 4 rc, simple-git-hooks, lefthook, pre-commit, `.yarnrc.yml`):
 *    parsed; every string value is a command except under a key proven inert for that tool (file filters,
 *    labels and credentials) whose value is not a map (a lefthook command may be named `tags`), and a
 *    `root` (lefthook) or `cwd` (VS Code) value is a folder the commands also run from. A `command` or
 *    `entry` with its `args`, and every array of strings, is also one command of its own (each item a
 *    quoted word), so a folder option split across items still reaches the file. A text the parser
 *    rejects is unmodelled.
 *  - jsonc (`.vscode/tasks.json`): JSON with comments and trailing commas, read like json; VS Code's
 *    `${workspaceFolder}` / `${workspaceRoot}` is the root (any other `${…}` stays an expansion).
 *  - strings (`*.prisma`, `bunfig.toml`): every string literal outside comments is a command (keys
 *    over-match); a TOML or prisma `"…"` string with an escape, or an unclosed string of either kind, is
 *    unmodelled (review-hook-readers.ts stringCommands).
 *  - code (JS / TS configs, `.pnpmfile.cjs`, a hook file whose `#!` names another interpreter, lefthook
 *    TOML): what it runs or loads isn't modelled: unmodelled.
 *  - runner (husky's own `_` folder, husky 4's `husky.sh` in the git folder): runs what the manager's
 *    config says, which is read on its own; not read here (the file itself still counts as a hook file).
 *  - generated (a git hook lefthook, pre-commit or husky 4 generated): shell, without the manager's own
 *    template lines (review-generated-hooks.ts), so a line a user added is read.
 *  - gyp, make, just, mise (review-hook-readers.ts); taskfile: YAML, unmodelled with a `{{…}}` template or
 *    `includes`; pnpm-workspace.yaml: YAML, every setting a command but the `packages` patterns (S9R2-01).
 *  - `.envrc`: shell, plus the nix files `use flake` / `use nix` evaluate (S9R2-12).
 */
import { parse as parseYaml } from "yaml";
import { YAML_AS_TOOLS } from "./yaml-as-tools.js";
import { foldName } from "../../fs/deny.js";
import { isGenerated, withoutTemplateLines } from "./review-generated-hooks.js";
import { flakeLine, gypCommands, justCommands, makeCommands, miseTemplates, stringCommands } from "./review-hook-readers.js";

export type HookTextKind =
  | "shell" | "lines" | "ini" | "json" | "jsonc" | "yaml" | "strings" | "code" | "runner" | "generated" | "gyp" | "make" | "just" | "mise" | "taskfile";

/** A hook source's text and how to read it (review-hook-sources.ts sets `kind` for files found by their place). */
export interface HookText {
  readonly path: string;
  readonly text: string;
  readonly kind?: HookTextKind;
}

export interface HookTextCommands {
  readonly commands: readonly string[];
  /** What a risky line shows for each command (the source line of a string literal); the command itself when absent. */
  readonly displays?: readonly string[];
  /** A shell script: its commands are its logical lines, read in order (a `cd` holds for the lines after it). */
  readonly script?: boolean;
  /** Extra folders (relative to the root) the commands run from (lefthook `root`, VS Code `cwd`). */
  readonly roots: readonly string[];
}

const HUSKY_BOILERPLATE: ReadonlySet<string> = new Set(['. "$(dirname -- "$0")/_/husky.sh"', '. "$(dirname "$0")/_/husky.sh"']);
const SHELLS = /^(?:sh|bash|dash|ash|zsh|ksh|mksh|posh)$/u;
const SHEBANG = /^#!\s*(\S+)(?:\s+(\S+))?/u;

const NAMED_KINDS: readonly (readonly [RegExp, HookTextKind])[] = [
  [/^\.(?:lintstagedrc|huskyrc)$/u, "yaml"],
  [/^\.(?:lintstagedrc|huskyrc)\.json$/u, "json"],
  [/^\.(?:lintstagedrc|huskyrc)\.ya?ml$/u, "yaml"],
  [/^\.(?:lintstagedrc|huskyrc)\..*$|^(?:lint-staged|husky)\.config\..*$/u, "code"],
  [/^\.?simple-git-hooks\.json$/u, "json"],
  [/^\.?simple-git-hooks\..*$/u, "code"],
  [/^\.pre-commit-config\.ya?ml$/u, "yaml"],
  [/^\.?lefthook(?:-local)?\.ya?ml$/u, "yaml"],
  [/^\.?lefthook(?:-local)?\.jsonc?$/u, "json"],
  [/^\.?lefthook(?:-local)?\.toml$/u, "code"],
  [/^\.pnpmfile\.[cm]?js$/u, "code"],
  [/^\.npmrc$/u, "ini"],
  [/^\.yarnrc\.yml$/u, "yaml"],
  [/^\.yarnrc$/u, "lines"],
  [/^bunfig\.toml$|\.prisma$/u, "strings"],
  [/^\.envrc$/u, "shell"],
  [/\.gypi?$/u, "gyp"],
  [/^pnpm-workspace\.yaml$/u, "yaml"],
  [/^(?:gnumakefile|makefile)$|\.mk$/u, "make"],
  [/^\.?justfile$|\.just$/u, "just"],
  [/^\.?mise(?:\..+)?\.toml$/u, "mise"],
  [/^taskfile(?:\.dist)?\.ya?ml$/u, "taskfile"],
  [/^deno\.jsonc?$/u, "jsonc"],
  [/^(?:project|nx)\.json$/u, "json"],
];

/** Keys whose values only filter files or hold credentials, per tool (folded config name → keys). */
const INERT_KEYS: readonly (readonly [RegExp, ReadonlySet<string>])[] = [
  [/^\.pre-commit-config\.ya?ml$/u, new Set(["files", "exclude", "types", "types_or", "exclude_types", "id", "name", "rev", "repo", "stages", "language"])],
  [/^\.?lefthook/u, new Set(["glob", "exclude", "file_types", "tags"])],
  [/^\.yarnrc\.yml$/u, new Set(["npmAuthToken", "npmAuthIdent", "npmRegistryServer", "npmPublishRegistry", "npmScopes", "npmRegistries"])],
  [/^tasks\.json$/u, new Set(["problemMatcher", "label", "group", "presentation", "detail", "dependsOn", "type", "version"])],
  [/^pnpm-workspace\.yaml$/u, new Set(["packages"])],
  [/^taskfile/u, new Set(["desc", "summary", "version", "prompt"])],
];
const ROOT_KEYS: ReadonlySet<string> = new Set(["root", "cwd"]);
/** VS Code's names for the folder it opened (the root). */
const WORKSPACE_FOLDER = /\$\{(?:workspaceFolder|workspaceRoot)\}/gu;
/** The shell's current folder, which hooks start in (the root). */
const CURRENT_FOLDER = /\$\{PWD\}|\$PWD(?![A-Za-z0-9_])/gu;
const NO_KEYS: ReadonlySet<string> = new Set();

const baseOf = (rel: string): string => foldName(rel.slice(rel.lastIndexOf("/") + 1));

/** How a hook source is read when its finder didn't say: by its folded name, `.vscode/tasks.json` by place. */
export function kindOf(rel: string): HookTextKind {
  const folded = rel.split("/").map(foldName).join("/");
  if (folded === ".git/config") return "lines";
  if (folded === ".vscode/tasks.json" || folded.endsWith("/.vscode/tasks.json")) return "jsonc";
  if (/(?:^|\/)(?:\.config\/mise|\.mise|mise)\/(?:config|conf\.d\/[^/]+)\.toml$/u.test(folded)) return "mise";
  const name = baseOf(rel);
  return NAMED_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? "shell";
}

/** A hook file found by its place: a shell script, unless its `#!` names another interpreter (code). */
export function placedKind(text: string): HookTextKind {
  const shebang = SHEBANG.exec(text.split("\n", 1)[0] ?? "");
  if (shebang === null) return "shell";
  const program = (shebang[1] ?? "").split("/").pop() ?? "";
  const interpreter = program === "env" ? (shebang[2] ?? "") : program;
  return SHELLS.test(interpreter) ? "shell" : "code";
}

interface Walked {
  readonly commands: string[];
  readonly roots: string[];
}

const isMap = (value: unknown): boolean => value !== null && typeof value === "object" && !Array.isArray(value);

const quoted = (word: string): string => `'${word.split("'").join("'\\''")}'`;
const strings = (value: unknown): string[] | undefined => (Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined);

/** A `command` / `entry` with its `args`, or an array of strings, as one command (module comment). */
function joined(value: unknown): string | undefined {
  const list = strings(value);
  if (list !== undefined) return list.length > 1 ? list.map(quoted).join(" ") : undefined;
  if (!isMap(value)) return undefined;
  const map = value as Record<string, unknown>;
  const head = typeof map["command"] === "string" ? map["command"] : map["entry"];
  const args = strings(map["args"]);
  return typeof head === "string" && args !== undefined && args.length > 0 ? [head, ...args].map(quoted).join(" ") : undefined;
}

function walk(value: unknown, inert: ReadonlySet<string>, into: Walked, key: string | undefined): void {
  if (key !== undefined && inert.has(key) && !isMap(value)) return;
  const whole = joined(value);
  if (whole !== undefined) into.commands.push(whole);
  if (typeof value === "string") {
    into.commands.push(value);
    if (key !== undefined && ROOT_KEYS.has(key)) into.roots.push(value);
  } else if (Array.isArray(value)) for (const item of value) walk(item, inert, into, key);
  else if (value !== null && typeof value === "object") for (const [child, item] of Object.entries(value)) walk(item, inert, into, child);
}

function parsed(text: string, kind: "json" | "yaml"): { readonly value: unknown } | undefined {
  try {
    return { value: kind === "json" ? JSON.parse(text) : parseYaml(text, YAML_AS_TOOLS) };
  } catch {
    return undefined;
  }
}

const JSON_STRING = /^"(?:[^"\\\n]|\\.)*"/u;

/** JSON with comments removed (strings kept); undefined when a comment or string is left open. */
function withoutComments(text: string): string | undefined {
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? "";
    const next = text[at + 1] ?? "";
    if (char === '"') {
      const string = JSON_STRING.exec(text.slice(at))?.[0];
      if (string === undefined) return undefined;
      out += string;
      at += string.length - 1;
    } else if (char === "/" && next === "/") {
      const end = text.indexOf("\n", at);
      at = end < 0 ? text.length : end - 1;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", at + 2);
      if (end < 0) return undefined;
      out += " ";
      at = end + 1;
    } else out += char;
  }
  return out;
}

/** JSON with comments and trailing commas as plain JSON: a comma is dropped only outside strings. */
function plainJson(text: string): string | undefined {
  const bare = withoutComments(text);
  if (bare === undefined) return undefined;
  let out = "";
  for (let at = 0; at < bare.length; at += 1) {
    const char = bare[at] ?? "";
    if (char === '"') {
      const string = JSON_STRING.exec(bare.slice(at))?.[0] ?? char;
      out += string;
      at += string.length - 1;
    } else if (char !== "," || !/^\s*[}\]]/u.test(bare.slice(at + 1))) out += char;
  }
  return out;
}

/** Every string value of a parsed JSON or YAML text but those under inert keys. */
function structured(file: HookText, kind: "json" | "yaml"): HookTextCommands | undefined {
  const read = parsed(file.text, kind);
  if (read === undefined) return undefined;
  const name = baseOf(file.path);
  const inert = INERT_KEYS.find(([pattern]) => pattern.test(name))?.[1] ?? NO_KEYS;
  const into: Walked = { commands: [], roots: [] };
  walk(read.value, inert, into, undefined);
  return into;
}

/** `.vscode/tasks.json` (module comment). */
function jsonc(file: HookText): HookTextCommands | undefined {
  const plain = plainJson(file.text);
  const read = plain === undefined ? undefined : structured({ ...file, text: plain }, "json");
  if (read === undefined) return undefined;
  const rooted = (value: string): string => value.replace(WORKSPACE_FOLDER, ".");
  return { commands: read.commands.map(rooted), roots: read.roots.map(rooted) };
}

/** `.npmrc` keys that hold a credential (never a command, never shown). */
const CREDENTIAL_KEY = /auth|token|pass|cert|key$/iu;

/** A yarn 1 `.yarnrc` line whose key holds a credential or names a registry. */
const credentialLine = (line: string): boolean => {
  const key = (/^\s*("[^"]*"|\S+)/u.exec(line)?.[1] ?? "").replace(/^"|"$/gu, "");
  return key.startsWith("//") || CREDENTIAL_KEY.test(key);
};

/** `.npmrc` values (module comment). */
function iniValues(text: string): HookTextCommands {
  const commands = text.split(/[\r\n]+/u).flatMap((line) => {
    const trimmed = line.trim();
    const equals = trimmed.indexOf("=");
    if (trimmed === "" || trimmed.startsWith(";") || trimmed.startsWith("#") || equals < 0) return trimmed === "" || trimmed.startsWith(";") || trimmed.startsWith("#") ? [] : [trimmed];
    const key = trimmed.slice(0, equals).trim();
    return key.startsWith("//") || key.startsWith("@") || CREDENTIAL_KEY.test(key) ? [] : [trimmed.slice(equals + 1).trim()];
  });
  return { commands, roots: [] };
}

/** Logical lines (a `\\`-newline joins two), without husky's boilerplate line. */
const shellLines = (text: string): string[] =>
  text.replace(/\\\r?\n/gu, " ").split(/\r?\n/u).filter((line) => line.trim() !== "" && !HUSKY_BOILERPLATE.has(line.trim()));

/** A shell hook: its logical lines, `$PWD` the root; an `.envrc` also names the nix files it evaluates. */
function shellScript(file: HookText, text: string): HookTextCommands {
  const lines = shellLines(text.replace(CURRENT_FOLDER, "."));
  const nix = baseOf(file.path) === ".envrc" ? flakeLine(text) : undefined;
  return { commands: nix === undefined ? lines : [nix, ...lines], roots: [], script: true };
}

/** A Taskfile (module comment). */
function taskfile(file: HookText): HookTextCommands | undefined {
  const read = structured(file, "yaml");
  return read === undefined || /^includes\s*:/mu.test(file.text) || read.commands.some((command) => command.includes("{{")) ? undefined : read;
}

/** The commands of a hook source; undefined when it is unmodelled (module comment). */
export function hookTextCommands(file: HookText): HookTextCommands | undefined {
  const text = file.text.replace(/^\uFEFF/u, "");
  const kind = file.kind ?? kindOf(file.path);
  switch (kind) {
    case "runner":
      return { commands: [], roots: [] };
    case "code":
      return undefined;
    case "shell":
      return shellScript(file, text);
    case "generated":
      return shellScript(file, isGenerated(text) ? withoutTemplateLines(text) : text);
    case "gyp":
      return gypCommands(text);
    case "make":
      return makeCommands(text);
    case "just":
      return justCommands(text);
    case "mise":
      return miseTemplates(stringCommands(text, "#"));
    case "taskfile":
      return taskfile({ ...file, text });
    case "lines":
      return { commands: text.split(/\r?\n/u).filter((line) => line.trim() !== "" && !(baseOf(file.path) === ".yarnrc" && credentialLine(line))), roots: [] };
    case "ini":
      return iniValues(text);
    case "json":
    case "yaml":
      return structured({ ...file, text }, kind);
    case "jsonc":
      return jsonc({ ...file, text });
    case "strings":
      return stringCommands(text, baseOf(file.path).endsWith(".prisma") ? "//" : "#");
  }
}
