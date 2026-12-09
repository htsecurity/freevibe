/**
 * Operand rules of Full mode's closed grammar (full-grammar.ts): a path is project-relative, never
 * climbs, resolves (realpath, or the nearest existing parent for a new file) inside the project, and
 * a write never targets a place that runs code later on its own (autorun: git hooks and config, husky
 * hooks, direnv, editor tasks, package bins), installed code (node_modules), or a file with another
 * hard link (written in place, the other name changes too; review C-BYP-6).
 */
import path from "node:path";
import { foldName } from "../fs/deny.js";
import { movedHomeNames } from "./moved-home.js";
/** The default home's folder name; a moved home's own names come from moved-home.ts. */
const DEFAULT_HOME_NAME = ".freevibe";
/**
 * A path whose segment is freevibe's home by name: `.freevibe`, or a moved FREEVIBE_HOME's last segment
 * (and its realpath's), folded like deny.ts, whatever the file system's case rule (asks more, never less).
 */
export function namesFreevibeHome(relative) {
    const names = new Set([DEFAULT_HOME_NAME, ...movedHomeNames()]);
    return relative.split("/").some((segment) => segment !== "" && names.has(foldName(segment)));
}
/** Folders whose files run on their own: git hooks and config, husky hooks, editor tasks. */
const AUTORUN_FOLDERS = new Set([".git", ".husky", ".vscode", ".idea"]);
/** direnv runs `.envrc` in any folder the user enters. */
const AUTORUN_FILES = new Set([".envrc"]);
function segmentsOf(relative, fold) {
    const segments = relative.split("/").filter((segment) => segment !== "" && segment !== ".");
    return fold ? segments.map(foldName) : segments;
}
/** A path inside `.git`, `.husky`, `.vscode` or `.idea` (any depth), named `.envrc`, or inside `node_modules/.bin`. */
export function isAutorunPath(relative, fold) {
    const segments = segmentsOf(relative, fold);
    return segments.some((segment, i) => AUTORUN_FOLDERS.has(segment) || AUTORUN_FILES.has(segment) || (segment === "node_modules" && segments[i + 1] === ".bin"));
}
/**
 * Installed code (review C-BYP-6): a path at or under any `node_modules`. pnpm and bun link packages
 * there as hard links to a global store on Linux, so a write in place would change that package for
 * every project on the machine; a `cp -R` merge into it could reach one too.
 */
function isInstalledCodePath(relative, fold) {
    return segmentsOf(relative, fold).includes("node_modules");
}
/** A place no writer may take as an operand, as written or by realpath. */
const writerOffLimits = (relative, fold) => isAutorunPath(relative, fold) || isInstalledCodePath(relative, fold);
/**
 * A quoted path holds only printable ASCII and letters, marks and digits of any script (review R2-4
 * lets punctuation and symbols into quoted text, such as `€` or `→` in a commit message, but not into
 * paths, whose name comparisons were only worked out for letters, marks and digits).
 */
const PATH_CHARS = /^[\p{L}\p{M}\p{N} -~]+$/u;
/**
 * Written as a relative path: not empty, no leading `/`, `-`, `@`, `:` (git pathspec magic) or `=`, no
 * `~` anywhere (as unquoted, where the scanner rejects it: `git diff 'HEAD~1'` asks too), and no `..`
 * at all (a climb, or a git range `a..b`; stricter than a `..` segment). A quoted word
 * gets the same checks on its value (review R1-5: `'app/[id]/page.tsx'`); inside quotes bash expands
 * nothing, so the realpath check below sees the very name the command gets. Tools that expand globs
 * in their own operands take no quoted path (ToolSpec.globs).
 */
export function isRelativePathWord(word) {
    const { value } = word;
    return value !== "" && PATH_CHARS.test(value) && !/^[/@:=-]/u.test(value) && !value.includes("~") && !value.includes("..");
}
/** foldName is not idempotent (`ẞ` folds to `ß`, which folds to `ss`); a few passes reach its fixed point. */
const MAX_FOLD_PASSES = 4;
/** One segment folded until it stops changing (bounded), so every spelling APFS equates folds alike. */
function foldSegment(segment) {
    let current = segment;
    for (let pass = 0; pass < MAX_FOLD_PASSES; pass += 1) {
        const next = foldName(current);
        if (next === current)
            return next;
        current = next;
    }
    return current;
}
/**
 * The same place written two ways (`./b/x`, `b/x/`), for the chain rule. Always folded like the
 * autorun check (NFKC, case, invisible characters; review C-BYP-5: `ſ`/`s`, NFC/NFD `café`, `ﬀ`/`ff`
 * and `ẞ`/`ss` are one name on APFS), on every platform: a case-sensitive file system only makes a
 * few more chains ask.
 */
export function chainPlace(relative) {
    const normal = path.posix.normalize(relative).replace(/\/+$/u, "");
    return normal.split("/").map(foldSegment).join("/");
}
/** `under` is `folder` or inside it (both normalized). */
export function atOrUnder(under, folder) {
    return folder === "." || under === folder || under.startsWith(`${folder}/`);
}
/**
 * The project-relative realpath of a path operand Full may pass (relative, inside the project on disk,
 * never freevibe's home by name, and for a writer no autorun location, nothing under node_modules and no
 * hard-linked file), or undefined when it may not.
 */
export function resolvedPathOperand(word, project, writes) {
    if (!isRelativePathWord(word) || namesFreevibeHome(word.value))
        return undefined;
    const real = project.realRelative(word.value);
    if (real === undefined || namesFreevibeHome(real))
        return undefined;
    if (!writes)
        return real;
    const offLimits = writerOffLimits(word.value, project.foldCase) || writerOffLimits(real, project.foldCase) || project.hardLinked(real);
    return offLimits ? undefined : real;
}
/** A path operand Full may pass: relative, inside the project on disk, and (for a writer) no autorun location. */
export const pathOperandOk = (word, project, writes) => resolvedPathOperand(word, project, writes) !== undefined;
