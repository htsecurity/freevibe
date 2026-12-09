import { lstat, opendir } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { YAML_AS_TOOLS } from "./yaml-as-tools.js";
import { foldName } from "../../fs/deny.js";
import { objectAt, parseObject } from "./flags-hooks.js";
/** Entries the second pass lists at most, across every skipped folder; past it the folder is unreadable. */
export const UNENTERED_MAX_ENTRIES = 2_000;
/** Folded names the walk skips that this pass leaves out too. */
export const NOT_RECHECKED = new Set([".git", "node_modules"]);
/** Folders whose files run as hooks: husky's default, the `.githooks` convention, lefthook's source_dir defaults. */
export const HOOK_DIRS = new Set([".husky", ".githooks", ".lefthook", ".lefthook-local"]);
/** A pattern segment with any other glob syntax (classes, braces, extglobs) matches every name. */
const OPAQUE_SEGMENT = /[[\]{}()!+@\\]/u;
export const typeOf = (info) => info.isSymbolicLink() ? "symlink" : info.isDirectory() ? "directory" : info.isFile() ? "file" : "special";
export const foldedPath = (rel) => rel.split("/").map(foldName).join("/");
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
/** Every item of an array of strings; undefined for anything else (absent is the caller's business). */
const stringList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string") ? strings(value) : undefined;
/**
 * The `workspaces` patterns of a package.json text: an array, or yarn's `{ packages: [...] }`; none when
 * absent. Undefined for any other shape (a string, `packages` that isn't a list of strings): not modelled.
 */
export function manifestWorkspaces(text) {
    const workspaces = parseObject(text)?.["workspaces"];
    if (workspaces === undefined)
        return [];
    if (Array.isArray(workspaces))
        return stringList(workspaces);
    const packages = objectAt(workspaces)["packages"];
    return workspaces !== null && typeof workspaces === "object" && packages === undefined ? [] : stringList(packages);
}
/** The `packages` patterns of a pnpm-workspace.yaml text; undefined when it can't be parsed or they aren't a list of strings. */
export function pnpmWorkspaces(text) {
    try {
        const parsed = parseYaml(text, YAML_AS_TOOLS);
        if (parsed === null || parsed === undefined)
            return [];
        if (typeof parsed !== "object" || Array.isArray(parsed))
            return undefined;
        const packages = objectAt(parsed)["packages"];
        return packages === undefined ? [] : stringList(packages);
    }
    catch {
        return undefined;
    }
}
/** What a pattern the segments can't model reaches: every folder (a brace or extglob may span a `/`). */
const EVERY_FOLDER = ["**"];
const SPANNING_GLOB = /[{}()]/u;
/** Any glob syntax in one segment. */
const GLOB_SEGMENT = /[*?[\]{}()!+@]/u;
/**
 * The part of a pattern that leaves the root and comes back into it (`../<root name>/vendor/*`): the
 * segments below the root, EVERY_FOLDER when a glob could match the way back in, undefined when it stays out.
 */
function reentered(segments, realRoot) {
    const ups = segments.findIndex((segment) => segment !== "..");
    const up = ups < 0 ? segments.length : ups;
    const rootSegments = (realRoot ?? "").split(/[\\/]/u).filter((segment) => segment !== "").map(foldName);
    if (realRoot === undefined || up > rootSegments.length)
        return undefined;
    const back = segments.slice(up, up + up);
    if (back.some((segment) => GLOB_SEGMENT.test(segment)))
        return EVERY_FOLDER;
    const expected = rootSegments.slice(rootSegments.length - up);
    if (back.length < up || back.some((segment, index) => segment !== expected[index]))
        return undefined;
    const below = segments.slice(up + up);
    return below.length === 0 ? undefined : below;
}
/**
 * A pattern as folded segments, read as @npmcli/map-workspaces reads it: a run of leading `!` negates when
 * odd (dropped: it only removes) and is stripped when even; `\` is `/`; a leading `./` or `/` goes; `..`
 * folds lexically as glob does. A pattern that leaves the root counts when it comes back into it (given
 * the real root). Undefined for a negation, the root itself, or one that stays out of the root.
 */
export function patternSegments(pattern, realRoot) {
    const bangs = /^!*/u.exec(pattern)?.[0].length ?? 0;
    if (bangs % 2 === 1)
        return undefined;
    const slashed = pattern.slice(bangs).replace(/\\/gu, "/").replace(/^\.?\/+/u, "");
    if (SPANNING_GLOB.test(slashed))
        return EVERY_FOLDER;
    const normal = path.posix.normalize(slashed);
    const segments = normal.split("/").filter((segment) => segment !== "" && segment !== ".").map(foldName);
    if (segments[0] === "..")
        return reentered(segments, realRoot);
    return segments.length === 0 ? undefined : segments;
}
function segmentMatches(pattern, name) {
    if (OPAQUE_SEGMENT.test(pattern))
        return true;
    const source = [...pattern].map((char) => (char === "*" ? "[^/]*" : char === "?" ? "[^/]" : char.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))).join("");
    return new RegExp(`^${source}$`, "u").test(name);
}
/** True when the folder (folded segments) is a match of the pattern or may hold one below it. */
export function patternReaches(pattern, folder) {
    for (const [index, name] of folder.entries()) {
        const part = pattern[index];
        if (part === undefined)
            return false;
        if (part.includes("**"))
            return true;
        if (!segmentMatches(part, name))
            return false;
    }
    return true;
}
const NOTHING = { entries: [], unreadable: [] };
/** Whether the second pass lists this folder (folded): a hook folder, on the way to one, or a workspace reach. */
function worthListing(plan, folded) {
    const segments = folded.split("/");
    if (segments.some((segment) => HOOK_DIRS.has(segment)))
        return true;
    for (const dir of plan.hookDirs)
        if (dir === folded || dir.startsWith(`${folded}/`) || folded.startsWith(`${dir}/`))
            return true;
    return plan.workspaces.some((pattern) => patternReaches(pattern, segments));
}
const lstatOrError = (abs) => lstat(abs).catch((error) => error);
const isStats = (value) => !(value instanceof Error);
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);
/** `<folder>/package.json` by one lstat: listed when present, unreadable when the lookup itself fails. */
async function manifestLookup(root, folder) {
    const rel = `${folder}/package.json`;
    const info = await lstatOrError(path.join(root, ...rel.split("/")));
    if (isStats(info))
        return { entries: [{ path: rel, type: typeOf(info) }], unreadable: [] };
    return ABSENT.has(info.code ?? "") ? NOTHING : { entries: [], unreadable: [rel] };
}
/** Lists `start` and the subfolders `descend` accepts, breadth first; undefined when a folder or entry can't be read or the cap is hit. */
async function listFolder(root, start, descend, budget) {
    const entries = [];
    const queue = [start];
    for (let at = 0; at < queue.length; at += 1) {
        const folder = queue[at] ?? "";
        const dir = await opendir(path.join(root, ...folder.split("/"))).catch(() => undefined);
        if (dir === undefined)
            return undefined;
        try {
            for await (const child of dir) {
                budget.left -= 1;
                if (budget.left < 0)
                    return undefined;
                const rel = `${folder}/${child.name}`;
                const info = await lstatOrError(path.join(root, ...rel.split("/")));
                if (!isStats(info))
                    return undefined;
                const type = typeOf(info);
                entries.push({ path: rel, type });
                if (type === "directory" && !NOT_RECHECKED.has(foldName(child.name)) && descend(foldedPath(rel)))
                    queue.push(rel);
            }
        }
        catch {
            return undefined;
        }
    }
    return entries;
}
/**
 * Links the pass listed where a workspace or dependency reach goes through them: npm and pnpm follow
 * them, this pass never does, so what lies behind is unread (unreadable, fail closed).
 */
function reachedLinks(plan, found) {
    return found
        .filter((entry) => entry.type === "symlink" && plan.workspaces.some((pattern) => patternReaches(pattern, foldedPath(entry.path).split("/"))))
        .map((entry) => entry.path);
}
/** The hook and manifest entries inside the folders the walk skipped, and the ones it couldn't read. */
export async function unenteredSources(root, plan) {
    const budget = { left: plan.maxEntries };
    const wholeBudget = { left: plan.maxWholeEntries };
    const worth = (folded) => worthListing(plan, folded);
    const entries = [];
    const unreadable = [];
    for (const { rel, whole } of plan.folders) {
        if (!whole && !worth(foldedPath(rel))) {
            const lookup = await manifestLookup(root, rel);
            entries.push(...lookup.entries);
            unreadable.push(...lookup.unreadable);
            continue;
        }
        const found = whole ? await listFolder(root, rel, () => true, wholeBudget) : await listFolder(root, rel, worth, budget);
        if (found === undefined)
            unreadable.push(rel);
        else {
            entries.push(...found);
            unreadable.push(...reachedLinks(plan, found));
        }
    }
    return { entries, unreadable };
}
