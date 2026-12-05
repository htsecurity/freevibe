import { readdir, stat } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { join } from "node:path";
import { z } from "zod";
import { PROTECTED_TAG, deniedByName, foldName } from "../fs/deny.js";
import { tr } from "../../lib/lang.js";
import { parseToolArgs } from "./coerce.js";
import { compileGlob, invalidPatternMessage } from "./glob.js";
import { ignoreBudgetAfter, ignoredEntry, parseIgnore, unreadIgnore } from "./ignore.js";
import { displayPath, failure, readHardened, resolveTarget } from "./read-file.js";
import { LIST_MAX_ENTRIES } from "./truncate.js";
/** .gitignore files larger than this are ignored. */
export const IGNORE_MAX_BYTES = 256 * 1024;
/** Added by list_files and grep when a .gitignore that applies had rules skipped (ignore.ts). */
export const IGNORE_SKIPPED_NOTE = "[some .gitignore rules were skipped (too long, too many wildcards or file too large); files they would hide are included]";
/** At most this many entries are looked at in one walk. */
export const MAX_WALK_ENTRIES = 50_000;
/** The walk gives the event loop a turn (so Esc is seen) every this many entries. */
const YIELD_EVERY = 256;
/** Read through a call, so a check after an `await` is not narrowed away by the one before it. */
const isAborted = (signal) => signal?.aborted === true;
const childRel = (parent, name) => (parent === "" ? name : `${parent}/${name}`);
/** The folder's .gitignore, within what is left of the wildcard budget of the files above it. */
async function loadIgnore(dirAbs, rel, above) {
    const read = await readHardened(join(dirAbs, ".gitignore"), IGNORE_MAX_BYTES);
    if (!read.ok)
        return read.error === "too-large" ? unreadIgnore(rel) : undefined;
    return parseIgnore(read.file.bytes.toString("utf8"), rel, ignoreBudgetAfter(above));
}
/** The .gitignore files of the folders above the start (root included), shallow first. */
async function ancestorIgnores(root, startRel) {
    const parts = startRel === "" ? [] : startRel.split("/");
    const matchers = [];
    for (let depth = 0; depth < parts.length; depth += 1) {
        const rel = parts.slice(0, depth).join("/");
        const found = await loadIgnore(join(root, ...parts.slice(0, depth)), rel, matchers);
        if (found !== undefined)
            matchers.push(found);
    }
    return matchers;
}
function classify(entry, rel, matchers, skipDirs) {
    const folded = foldName(entry.name);
    if (entry.isDirectory()) {
        if (folded === ".git" || skipDirs.has(folded) || ignoredEntry(matchers, rel, true))
            return "skip";
        return deniedByName(rel) === undefined ? "dir" : "protected-dir";
    }
    if (ignoredEntry(matchers, rel, false))
        return "skip";
    if (deniedByName(rel) !== undefined)
        return "protected-file";
    if (entry.isSymbolicLink())
        return "link";
    return entry.isFile() ? "file" : "special";
}
/** Breadth-first walk of the project from `start` (module comment). Entries are sorted by name per folder. */
export async function* walkProject(options) {
    const ancestors = await ancestorIgnores(options.root, options.start.rel);
    if (ancestors.some((matcher) => matcher.skipped > 0))
        options.onIgnoreSkipped?.();
    const queue = [{ abs: options.start.real, rel: options.start.rel, matchers: ancestors }];
    let seen = 0;
    for (let next = 0; next < queue.length; next += 1) {
        const dir = queue[next];
        if (dir === undefined || options.signal?.aborted === true)
            return;
        const own = await loadIgnore(dir.abs, dir.rel, dir.matchers);
        if (own !== undefined && own.skipped > 0)
            options.onIgnoreSkipped?.();
        const matchers = own === undefined ? dir.matchers : [...dir.matchers, own];
        const entries = await readdir(dir.abs, { withFileTypes: true }).catch(() => []);
        for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
            if ((seen += 1) > MAX_WALK_ENTRIES) {
                options.onLimit?.();
                return;
            }
            if (seen % YIELD_EVERY === 0) {
                await nextTurn();
                if (isAborted(options.signal))
                    return;
            }
            const rel = childRel(dir.rel, entry.name);
            const kind = classify(entry, rel, matchers, options.skipDirs);
            if (kind === "skip")
                continue;
            const abs = join(dir.abs, entry.name);
            if (kind === "dir")
                queue.push({ abs, rel, matchers });
            yield { rel, abs, kind };
        }
    }
}
/** Skip names apply unless the searched folder is already inside one of them (§4.7). */
export function skipsFor(start, names) {
    const inside = start.rel.split("/").some((part) => names.includes(foldName(part)));
    return new Set(inside ? [] : names);
}
/** Longest accepted glob pattern. */
export const MAX_PATTERN_CHARS = 200;
const LIST_SKIP = ["node_modules"];
const schema = z.object({ path: z.string().optional(), pattern: z.string().max(MAX_PATTERN_CHARS).optional() });
const SPEC = {
    tool: "list_files",
    fields: { path: "string", pattern: "string" },
    repairable: true,
    expected: "{path?: string, pattern?: string}",
    example: '{"path":".","pattern":"src/**/*.ts"}',
};
export const LIST_FILES_DEF = {
    type: "function",
    function: {
        name: "list_files",
        description: "List files and folders in the project (folders end with '/'). pattern is a glob like 'src/**/*.ts'. Skips .git, node_modules and .gitignore'd files.",
        parameters: {
            type: "object",
            properties: {
                path: { type: "string", description: "Folder, default '.'" },
                pattern: { type: "string" },
            },
        },
    },
};
function entryLine(entry) {
    switch (entry.kind) {
        case "dir":
            return `${entry.rel}/`;
        case "link":
            return `${entry.rel}  (link)`;
        case "special":
            return `${entry.rel}  (not a regular file)`;
        case "protected-file":
            return `${entry.rel}  ${tr(PROTECTED_TAG)}`;
        case "protected-dir":
            return `${entry.rel}/  ${tr(PROTECTED_TAG)}`;
        default:
            return entry.rel;
    }
}
const fromStart = (start, rel) => (start.rel === "" ? rel : rel.slice(start.rel.length + 1));
async function collect(context, start, glob) {
    const lines = [];
    let total = 0;
    let truncated = false;
    let ignoreSkipped = false;
    const onLimit = () => {
        truncated = true;
    };
    const onIgnoreSkipped = () => {
        ignoreSkipped = true;
    };
    const walk = walkProject({ root: context.root, start, skipDirs: skipsFor(start, LIST_SKIP), signal: context.signal, onLimit, onIgnoreSkipped });
    for await (const entry of walk) {
        if (glob !== undefined && !glob.matches(fromStart(start, entry.rel)))
            continue;
        total += 1;
        if (lines.length < LIST_MAX_ENTRIES)
            lines.push(entryLine(entry));
    }
    return { lines: lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), total, truncated, ignoreSkipped };
}
async function executeList(deps, args, context) {
    const resolved = await resolveTarget(deps, context, args.path ?? ".");
    if (!resolved.ok)
        return failure(resolved.message);
    const start = resolved.target;
    const shown = displayPath(start);
    const info = start.exists ? await stat(start.real).catch(() => undefined) : undefined;
    if (info === undefined)
        return failure(`Folder not found: ${shown}`);
    if (!info.isDirectory())
        return failure(`${shown} is a file; use read_file.`);
    const glob = args.pattern !== undefined && args.pattern.trim() !== "" ? compileGlob(args.pattern) : undefined;
    if (glob !== undefined && !glob.valid)
        return failure(invalidPatternMessage(args.pattern ?? ""));
    const { lines, total, truncated, ignoreSkipped } = await collect(context, start, glob);
    const empty = glob === undefined ? "(empty folder)" : `No files match ${args.pattern ?? ""}.`;
    const more = total > lines.length ? [`[+${total - lines.length} more; use a pattern]`] : [];
    const stopped = truncated ? [`[stopped after looking at ${MAX_WALK_ENTRIES} entries; list a smaller folder]`] : [];
    const skipped = ignoreSkipped ? [IGNORE_SKIPPED_NOTE] : [];
    const content = [...(lines.length === 0 && !truncated ? [empty] : [...lines, ...more, ...stopped]), ...skipped].join("\n");
    return { content: context.redactor.redact(content), ok: true, summary: { es: `${total} entradas`, en: `${total} entries` } };
}
export function createListFilesTool(deps) {
    return {
        name: "list_files",
        kind: "read",
        def: LIST_FILES_DEF,
        parse: (raw) => parseToolArgs(SPEC, schema, raw),
        prepare: async (args, context) => {
            const resolved = await resolveTarget(deps, context, args.path ?? ".");
            return resolved.ok ? { name: "list_files", args } : { name: "list_files", args, refusal: resolved.message };
        },
        execute: (args, context) => executeList(deps, args, context),
    };
}
