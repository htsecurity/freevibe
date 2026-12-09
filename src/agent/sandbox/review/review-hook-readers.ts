/**
 * Readers for hook sources whose format is not JSON, YAML or shell (S9 sec round 5, S9R2-01/09/12), for
 * review-hook-commands.ts. Pure. Fail closed by construction: a text is read in full or it is unmodelled.
 *  - gyp (`*.gyp`, `*.gypi`: node-gyp runs `binding.gyp` at install when a package has no install script,
 *    and every file it `includes`): Python literals; every string literal is a command (so `includes`
 *    entries and `action` words name paths), and the body of a `<!(…)` / `<!@(…)` / `>!(…)` command
 *    expansion is shell text too. `<(module_root_dir)` is the package folder; any other gyp variable
 *    (`<(x)`, `<@(x)`, `<|(…)`), a list command (`<!([…])`), an escape other than `\'`, `\"`, `\\`, or an
 *    open string is unmodelled.
 *  - make (`Makefile`, `GNUmakefile`, `makefile`, `*.mk`, read when a hook runs `make`): recipe lines,
 *    assignment values (`SHELL := …` included), prerequisites and the recipe after `;` are commands, and
 *    so is the body of `$(shell …)`, which runs when the file is read. `$$` is a shell `$`; any other make
 *    expansion, `define`, `.RECIPEPREFIX`, or an `include` of a file not named like a make file (those are
 *    all read too) is unmodelled.
 *  - just (`justfile`, `*.just`, read when a hook runs `just`): every line is a command; `{{…}}`
 *    interpolation, a `#!` recipe, a `[script]` recipe, `import` and `mod` are unmodelled.
 *  - mise (`mise.toml` and its variants): every string literal is a command (`[hooks]`, `_.source`,
 *    `[tasks]`); `{{config_root}}` is the config's folder, any other template is unmodelled.
 *  - direnv `use flake` / `use nix` / `use devenv` (and `use_flake`, `use_nix`) evaluate the folder's nix
 *    files: `flakeLine` names them for the `.envrc` reader.
 */
import type { HookTextCommands } from "./review-hook-commands.js";

const lineAt = (text: string, offset: number): string => {
  const start = text.lastIndexOf("\n", offset) + 1;
  const end = text.indexOf("\n", offset);
  return text.slice(start, end < 0 ? undefined : end).trim();
};

interface Literal {
  readonly value: string;
  readonly offset: number;
}

/** Python's escapes that keep the text as written; any other one is unmodelled. */
const PLAIN_ESCAPES: ReadonlySet<string> = new Set(["'", '"', "\\"]);

/**
 * How a format writes strings and comments: Python decodes `\'`, `\"`, `\\` in both quote kinds (gyp);
 * TOML and prisma keep `'…'` as written and any `\` in a `"…"` string is unmodelled.
 */
interface LiteralSyntax {
  readonly comment: "#" | "//";
  readonly escapes: "python" | "toml";
}

const PYTHON: LiteralSyntax = { comment: "#", escapes: "python" };

/** One string literal from its opening quote; undefined when it is open or has an escape the syntax doesn't keep. */
function stringAt(text: string, at: number, syntax: LiteralSyntax): { readonly value: string; readonly end: number } | undefined {
  const quote = text[at] ?? "";
  const triple = text.startsWith(quote.repeat(3), at);
  const close = triple ? quote.repeat(3) : quote;
  const escapes = syntax.escapes === "python" || quote === '"';
  let value = "";
  for (let index = at + close.length; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (text.startsWith(close, index)) return { value, end: index + close.length };
    if (char === "\n" && !triple) return undefined;
    if (char === "\\" && escapes) {
      const next = text[index + 1] ?? "";
      if (syntax.escapes === "toml" || !PLAIN_ESCAPES.has(next)) return undefined;
      value += next;
      index += 1;
    } else value += char;
  }
  return undefined;
}

/** Every string literal outside comments; undefined when one can't be read (fail closed: no quote is left unread). */
function scanLiterals(text: string, syntax: LiteralSyntax): Literal[] | undefined {
  const literals: Literal[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? "";
    if (text.startsWith(syntax.comment, at)) {
      const end = text.indexOf("\n", at);
      at = end < 0 ? text.length : end;
    } else if (char === "'" || char === '"') {
      const string = stringAt(text, at, syntax);
      if (string === undefined) return undefined;
      literals.push({ value: string.value, offset: at });
      at = string.end - 1;
    }
  }
  return literals;
}

/** Every string literal of a TOML (`#` comments) or prisma (`//` comments) text is a command, shown with its line. */
export function stringCommands(text: string, comment: "#" | "//"): HookTextCommands | undefined {
  const literals = scanLiterals(text, { comment, escapes: "toml" });
  if (literals === undefined) return undefined;
  return { commands: literals.map((literal) => literal.value), displays: literals.map((literal) => lineAt(text, literal.offset)), roots: [] };
}

const MODULE_ROOT = /[<>]\(module_root_dir\)/gu;
const GYP_VARIABLE = /[<>](?:@|\|)?\(/u;
const GYP_COMMAND = /[<>]!@?\(/gu;

/** The body of each `<!(…)` in a gyp string, balanced; undefined when one is open or a list. */
function gypBodies(value: string): string[] | undefined {
  const bodies: string[] = [];
  for (const match of value.matchAll(GYP_COMMAND)) {
    let depth = 1;
    const start = (match.index ?? 0) + match[0].length;
    let at = start;
    for (; at < value.length && depth > 0; at += 1) depth += value[at] === "(" ? 1 : value[at] === ")" ? -1 : 0;
    if (depth > 0) return undefined;
    const body = value.slice(start, at - 1);
    if (body.trimStart().startsWith("[")) return undefined;
    bodies.push(body);
  }
  return bodies;
}

/** A gyp file (module comment). */
export function gypCommands(text: string): HookTextCommands | undefined {
  const literals = scanLiterals(text, PYTHON);
  if (literals === undefined) return undefined;
  const commands: string[] = [];
  const displays: string[] = [];
  for (const literal of literals) {
    const value = literal.value.replace(MODULE_ROOT, ".");
    const bodies = gypBodies(value);
    if (bodies === undefined || GYP_VARIABLE.test(value)) return undefined;
    for (const command of [value, ...bodies]) {
      commands.push(command);
      displays.push(lineAt(text, literal.offset));
    }
  }
  return { commands, displays, roots: [] };
}

/* ───────────────────────── make ───────────────────────── */

const MAKE_FILE = /(?:^|\/)(?:gnumakefile|makefile|[^/]*\.mk)$/iu;
const INCLUDE = /^\s*(?:-include|sinclude|include)\s+(.*)$/u;
const ASSIGNMENT = /^\s*(?:(?:export|override|private)\s+)*[^\s:#=]+\s*(?:::|:::|[:?+!])?=(.*)$/u;

/** A make text as shell text: `$$` is `$`, `$(shell …)` bodies are commands of their own; undefined for any other expansion. */
function makeText(text: string, commands: string[]): string | undefined {
  let out = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? "";
    if (char !== "$") {
      out += char;
      continue;
    }
    const next = text[at + 1] ?? "";
    if (next === "$") {
      out += "$";
      at += 1;
      continue;
    }
    const close = next === "(" ? ")" : next === "{" ? "}" : "";
    if (close === "" || !text.startsWith("shell ", at + 2)) return undefined;
    let depth = 1;
    let end = at + 2;
    for (; end < text.length && depth > 0; end += 1) depth += text[end] === next ? 1 : text[end] === close ? -1 : 0;
    if (depth > 0) return undefined;
    const body = makeText(text.slice(at + 8, end - 1), commands);
    if (body === undefined) return undefined;
    commands.push(body);
    at = end - 1;
  }
  return out;
}

/** The commands of one make line; false when it can't be modelled. */
function makeLine(line: string, commands: string[]): boolean {
  if (line.startsWith("\t")) {
    const recipe = makeText(line.replace(/^\t[\s@+-]*/u, ""), commands);
    if (recipe !== undefined) commands.push(recipe.trim());
    return recipe !== undefined;
  }
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.startsWith("#")) return true;
  if (/^(?:define|\.RECIPEPREFIX)\b/u.test(trimmed)) return false;
  const include = INCLUDE.exec(line);
  if (include !== null && !(include[1] ?? "").split(/\s+/u).filter(Boolean).every((name) => MAKE_FILE.test(name))) return false;
  const assignment = include === null ? ASSIGNMENT.exec(line) : null;
  const parts = assignment !== null ? [assignment[1] ?? ""] : (include?.[1] ?? line.slice(line.indexOf(":") + 1)).split(";");
  for (const [index, part] of parts.entries()) {
    // After a rule's `;` comes its first recipe line, with the same `@`, `-`, `+` prefixes.
    const read = makeText(index > 0 ? part.replace(/^[\s@+-]*/u, "") : part, commands);
    if (read === undefined) return false;
    commands.push(read.trim());
  }
  return true;
}

/** A make file (module comment). */
export function makeCommands(text: string): HookTextCommands | undefined {
  const commands: string[] = [];
  const lines = text.replace(/\\\r?\n/gu, " ").split(/\r?\n/u);
  return lines.every((line) => makeLine(line, commands)) ? { commands: commands.filter((command) => command.trim() !== ""), roots: [] } : undefined;
}

/** A make file by its folded name (also what `include` may name without being unmodelled). */
export const isMakeFile = (foldedRel: string): boolean => MAKE_FILE.test(foldedRel);

/* ───────────────────────── just ───────────────────────── */

const JUST_UNMODELLED = /\{\{|^\s*\[(?:script|extension)|^\s*(?:import|mod)\b|^\s+#!/u;

/** A justfile (module comment). */
export function justCommands(text: string): HookTextCommands | undefined {
  const lines = text.replace(/\\\r?\n/gu, " ").split(/\r?\n/u).filter((line) => line.trim() !== "" && !/^\s*#(?!!)/u.test(line));
  if (lines.some((line) => JUST_UNMODELLED.test(line))) return undefined;
  return { commands: lines.map((line) => line.replace(/^\s+[@-]*/u, "")), roots: [] };
}

/* ───────────────────────── mise ───────────────────────── */

const CONFIG_ROOT = /\{\{\s*config_root\s*\}\}/gu;

/** mise's templates in commands read from a mise config: `{{config_root}}` is its folder; undefined for any other. */
export function miseTemplates(read: HookTextCommands | undefined): HookTextCommands | undefined {
  if (read === undefined) return undefined;
  const commands = read.commands.map((command) => command.replace(CONFIG_ROOT, "."));
  return commands.some((command) => command.includes("{{")) ? undefined : { ...read, commands };
}

/** A mise config by its folded path (module comment of flags-rules.ts editor-autorun). */
export const isMiseConfig = (foldedRel: string): boolean =>
  /(?:^|\/)\.?mise(?:\.[^/]+)?\.toml$/u.test(foldedRel) || /(?:^|\/)(?:\.config\/mise|\.mise|mise)\/(?:config|conf\.d\/[^/]+)\.toml$/u.test(foldedRel);

/* ───────────────────────── direnv ───────────────────────── */

const USE_NIX = /^\s*use(?:_flake|_nix|_devenv|\s+(?:flake|nix|devenv))\b/mu;
/** What `use flake` / `use nix` / `use devenv` evaluate and watch. */
export const NIX_FILES = ": flake.nix flake.lock shell.nix default.nix devenv.nix devenv.yaml devenv.lock";

/** The line naming the nix files an `.envrc` evaluates, when it uses them. */
export const flakeLine = (text: string): string | undefined => (USE_NIX.test(text) ? NIX_FILES : undefined);
