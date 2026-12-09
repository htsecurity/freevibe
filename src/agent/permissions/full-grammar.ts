/**
 * Full mode's closed grammar (slice C rebuild, lead decision 2026-12-07). On the host, Full runs a
 * command without asking only when BOTH hold (policy.ts fullRuns):
 *   1. this grammar accepts the RAW command string, and
 *   2. the classifier (classify.ts) raises nothing: known local, no hidden code, no network, not red.
 * The older per-tool tables (full-allowlist.ts, code-args.ts, interpreters.ts, wrappers.ts…) still feed
 * the red and network labels and Ask/Auto, but they can only add prompts: nothing in them makes Full
 * run a command this grammar rejects.
 *
 * Threat model. In Full on the host the AI can already write a file and run it through a project task
 * (`npm test`) without a card: a script the agent writes and then runs is not looked into. So this gate
 * is a speed bump, not containment: it stops writes and deletes outside the project, direct network
 * tools, and code loaded from outside the project from running unasked. Containment is the sandbox.
 *
 * The grammar: `&&` chains of `|` pipelines over the words full-grammar-scan.ts accepts; an exact
 * command name from full-grammar-tools.ts or a project task (full-grammar-tasks.ts); exact flag
 * spellings; operands that stay inside the project on disk (full-grammar-paths.ts). After a `|` only
 * filters (cat, grep, rg, head, tail, wc, sort, uniq, cut, tr) may stand. A path at or under an earlier
 * `cp`/`mv` destination in the same line asks: it is checked before that copy runs and could reach a
 * link the copy brings in. Both are compared as written and by realpath (review C-BYP-2: `al/p/x`
 * reaches the destination `box2/p` when `al` links to `box2`), folded on every platform (review
 * C-BYP-5: `'ſ'` and `s` are one name on APFS). cp and mv take plain files only (review round 3: no
 * `-r`, no folder or link as a source, no link as the destination); into an existing folder they write
 * `dest/name`, which must be new or a regular file and passes the same writer check, so a link already
 * planted there (`box/a.ts` pointing out) asks. Flags come before operands for every tool but find
 * and git (review R3-1, recheck C-R1-1); diff takes two regular files (C-R1-2); git runs only in
 * the project's own repository (C-R1-3): otherwise git finds a repository above the project (a monorepo,
 * a home-directory repo) and `git show HEAD:path`, `git diff`, `git log -p` and `git add -A` cover all of
 * it. That means a valid `.git` folder at the root, never a gitfile or a link, no git location or config
 * variable in the environment and no config that moves git or names a program (full-grammar-git.ts,
 * polish 2026-12-07). Pure given the injected GrammarProject (which reads the disk), and linear in the length of
 * the command (which is capped).
 */
import path from "node:path";
import { atOrUnder, chainPlace, pathOperandOk, resolvedPathOperand, type GrammarProject } from "./full-grammar-paths.js";
import { scanCommand, type GrammarSegment, type GrammarWord } from "./full-grammar-scan.js";
import { isGrammarTask, TASK_RUNNERS } from "./full-grammar-tasks.js";
import { DEV_TOOLS, FILE_TOOLS, type FlagValue, type ToolSpec } from "./full-grammar-tools.js";

export type { GrammarProject } from "./full-grammar-paths.js";

/** Counts and numeric flag values: plain digits, short. */
const NUMBER = /^[0-9]{1,6}$/u;
/** `-N` counts for tools with `count` (`head -5`, `git log -3`). */
const COUNT_FLAG = /^-[1-9][0-9]{0,3}$/u;

/** The state of a chain while its segments are checked left to right. */
interface ChainState {
  readonly project: GrammarProject;
  /** `cp`/`mv` destinations of earlier segments, normalized, each as written and by realpath. */
  readonly destinations: readonly string[];
}

interface Parsed {
  readonly flags: readonly string[];
  readonly operands: readonly GrammarWord[];
}

const textOk = (word: GrammarWord): boolean => !word.value.startsWith("-");

/** A path as written and by realpath, normalized and folded: the two places the chain rule compares. */
function placesOf(written: string, real: string): readonly string[] {
  return [chainPlace(written), chainPlace(real)];
}

/** A path or ref operand: inside the project, and not at or under an earlier copy or move destination (either form). */
function placeOk(word: GrammarWord, state: ChainState, writes: boolean): boolean {
  const real = resolvedPathOperand(word, state.project, writes);
  if (real === undefined) return false;
  const places = placesOf(word.value, real);
  return !places.some((place) => state.destinations.some((destination) => atOrUnder(place, destination)));
}

function flagValueOk(kind: FlagValue, word: GrammarWord | undefined, state: ChainState): boolean {
  if (word === undefined) return false;
  if (kind === "number") return !word.quoted && NUMBER.test(word.value);
  if (kind === "text") return textOk(word);
  if (kind === "path") return placeOk(word, state, false);
  if (kind === "none") return true;
  if (kind instanceof RegExp) return textOk(word) && kind.test(word.value);
  return !word.quoted && kind.includes(word.value);
}

/**
 * Flags only before the first operand (review R3-1, recheck C-R1-1): macOS getopt stops reading flags
 * at the first operand, so `cp -R pkgs box -r` copies into a folder named `-r` that the chain rule never
 * saw and `cut -c 1 a.txt -d /abs` reads /abs. Every tool but find and git (ToolSpec.flagsAnywhere)
 * asks for a later `-` word.
 */
const optionsFirst = (spec: ToolSpec): boolean => spec.flagsAnywhere !== true;

/**
 * Splits flags (exact spellings, values checked) from operands; undefined on any unknown flag or bad
 * value, and (except for a ToolSpec.flagsAnywhere tool) on any `-` word after an operand. With ToolSpec.pathsAfterDashDash,
 * an unquoted `--` makes every later word a path operand (at least one).
 */
function parseWords(words: readonly GrammarWord[], spec: ToolSpec, state: ChainState): Parsed | undefined {
  const flags: string[] = [];
  const operands: GrammarWord[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] ?? { value: "", quoted: false };
    if (spec.pathsAfterDashDash === true && !word.quoted && word.value === "--") {
      const rest = words.slice(i + 1);
      return rest.length === 0 ? undefined : { flags, operands: [...operands, ...rest] };
    }
    if (!word.value.startsWith("-")) {
      operands.push(word);
      continue;
    }
    if (word.quoted || (operands.length > 0 && optionsFirst(spec))) return undefined;
    if (spec.count === true && COUNT_FLAG.test(word.value)) continue;
    const kind = Object.hasOwn(spec.flags, word.value) ? spec.flags[word.value] : undefined;
    if (kind === undefined) return undefined;
    flags.push(word.value);
    if (kind === "none") continue;
    if (!flagValueOk(kind, words[i + 1], state)) return undefined;
    i += 1;
  }
  return { flags, operands };
}

function operandsOk(parsed: Parsed, spec: ToolSpec, state: ChainState): boolean {
  const { operands } = parsed;
  if (operands.length < (spec.minOperands ?? 0) || operands.length > (spec.maxOperands ?? Number.POSITIVE_INFINITY)) return false;
  const writes = spec.writes === true;
  if (spec.globs === true && operands.some((word) => word.quoted)) return false;
  switch (spec.operands) {
    case "none":
      return operands.length === 0;
    case "texts":
      return operands.every(textOk);
    case "paths":
    case "refs":
      return operands.every((word) => placeOk(word, state, writes));
    case "pattern-paths": {
      const patternless = parsed.flags.some((flag) => spec.patternFlags?.includes(flag));
      const [pattern, ...rest] = operands;
      if (patternless) return operands.every((word) => placeOk(word, state, writes));
      return pattern !== undefined && textOk(pattern) && rest.every((word) => placeOk(word, state, writes));
    }
  }
}

/** `cp -r dir/ x` and `cp -r dir/. x` copy a folder's contents (a planted `.git` too) into the destination. */
const copiesContents = (word: GrammarWord): boolean => word.value === "." || word.value.endsWith("/") || word.value.endsWith("/.");

/** A new path or an existing regular file: what cp and mv may write (never a folder tree or a link). */
const fileOrNew = (project: GrammarProject, relative: string): boolean => ["missing", "file"].includes(project.entryKind(relative));

/**
 * Where `cp`/`mv` writes `source`: the destination itself (a new path or a regular file), or inside an
 * existing folder `destination/name`, which must be new or a regular file and passes the writer check.
 * A destination that is a link (to a folder or a file) asks.
 */
function landingOk(source: GrammarWord, destination: GrammarWord, project: GrammarProject): boolean {
  const kind = project.entryKind(destination.value);
  if (kind !== "directory") return kind === "missing" || kind === "file";
  const landing = path.posix.join(destination.value, path.posix.basename(source.value));
  return fileOrNew(project, landing) && pathOperandOk({ value: landing, quoted: false }, project, true);
}

/**
 * A flag given twice asks (`ls -l -l`, `git diff --stat --stat`: no real command needs it, so the table
 * does not have to reason about what each tool makes of a repeat), except a text-valued flag, which
 * adds one more value each time (review R1-6: `git commit -m subject -m body`, `grep -e a -e b`).
 */
function repeatsOk(flags: readonly string[], spec: ToolSpec): boolean {
  const once = flags.filter((flag) => {
    const kind = spec.flags[flag];
    return kind !== "text" && !(kind instanceof RegExp);
  });
  return new Set(once).size === once.length;
}

/** The chain state after a cp or mv: its destination recorded as written and by realpath; undefined when it may not run. */
function afterCopy(parsed: Parsed, state: ChainState): ChainState | undefined {
  const destination = parsed.operands.at(-1);
  const sources = parsed.operands.slice(0, -1);
  if (destination === undefined || sources.some(copiesContents)) return undefined;
  if (!sources.every((source) => state.project.entryKind(source.value) === "file")) return undefined;
  if (!sources.every((source) => landingOk(source, destination, state.project))) return undefined;
  const real = state.project.realRelative(destination.value);
  if (real === undefined) return undefined;
  return { ...state, destinations: [...state.destinations, ...placesOf(destination.value, real)] };
}

/** At least one operand, each an existing regular file by lstat (no folder, no link, nothing new). */
const regularFilesOnly = (operands: readonly GrammarWord[], project: GrammarProject): boolean =>
  operands.length > 0 && operands.every((word) => project.entryKind(word.value) === "file");

/**
 * `eslint --fix`, `prettier --write`: at least one operand, each an existing regular file (C rebuild
 * ~15:15: a folder may hold files hard-linked elsewhere, such as pnpm's store, rewritten in place).
 * diff (ToolSpec.regularFiles) always: given a folder it compares the files in it, following links
 * out of the project (recheck C-R1-2).
 */
function fileOperandsOk(parsed: Parsed, spec: ToolSpec, project: GrammarProject): boolean {
  const inPlace = parsed.flags.some((flag) => spec.inPlace?.includes(flag));
  return inPlace || spec.regularFiles === true ? regularFilesOnly(parsed.operands, project) : true;
}

/** One tool call against its spec: the chain state after it (a copy or move records its destination), or undefined. */
function toolOk(words: readonly GrammarWord[], spec: ToolSpec, state: ChainState): ChainState | undefined {
  const parsed = parseWords(words, spec, state);
  if (parsed === undefined || !operandsOk(parsed, spec, state) || !fileOperandsOk(parsed, spec, state.project)) return undefined;
  if (spec.requires !== undefined && !parsed.flags.some((flag) => spec.requires?.includes(flag))) return undefined;
  if (!repeatsOk(parsed.flags, spec)) return undefined;
  return spec.destination === true ? afterCopy(parsed, state) : state;
}

/** The spec for a segment's command name, or undefined when the name is not in the table. */
function specFor(segment: GrammarSegment): { readonly spec: ToolSpec; readonly words: readonly GrammarWord[] } | undefined {
  const [name, ...rest] = segment;
  if (name === undefined || name.quoted) return undefined;
  // Full never runs git unasked (polish review F1–F3, 2026-12-07): even in the project's own repository git
  // runs programs named in .git/config (a promisor remote's uploadpack), walks nested repositories and runs
  // .git/hooks. Telling those apart means emulating git, so every git command asks, as in Default mode.
  if (name.value === "git") return undefined;
  const table = Object.hasOwn(FILE_TOOLS, name.value) ? FILE_TOOLS : Object.hasOwn(DEV_TOOLS, name.value) ? DEV_TOOLS : undefined;
  const spec = table?.[name.value];
  return spec === undefined ? undefined : { spec, words: rest };
}

/** One segment: the chain state after it, or undefined when the grammar does not accept it. */
function segmentOk(segment: GrammarSegment, afterPipe: boolean, state: ChainState): ChainState | undefined {
  const [name, ...rest] = segment;
  if (name === undefined || name.quoted) return undefined;
  if (TASK_RUNNERS.has(name.value)) {
    const task = !afterPipe && isGrammarTask(name.value, rest, state.project, (word) => placeOk(word, state, false));
    return task ? state : undefined;
  }
  const found = specFor(segment);
  if (found === undefined || (afterPipe && found.spec.filter !== true)) return undefined;
  return toolOk(found.words, found.spec, state);
}

/** Whether Full mode's closed grammar accepts this raw bash command in this project. */
export function acceptsFullGrammar(command: string, project: GrammarProject): boolean {
  if (project.holdsFreevibeHome()) return false;
  const chain = scanCommand(command);
  if (chain === undefined) return false;
  const segments = chain.flatMap((pipeline) => pipeline.map((segment, i) => ({ segment, afterPipe: i > 0 })));
  let state: ChainState | undefined = { project, destinations: [] };
  for (const { segment, afterPipe } of segments) {
    state = segmentOk(segment, afterPipe, state);
    if (state === undefined) return false;
  }
  return true;
}
