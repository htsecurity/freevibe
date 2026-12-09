import { lstat, opendir, readlink, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { readTreeFileNoFollow } from "../copy-read.js";
import { parseGitConfig } from "./review-git-config.js";
import { foldedPath, typeOf } from "./review-unentered.js";
/** Text files the review reads from the real project (manifests, hook files, git config). */
export const REAL_TEXT_MAX_BYTES = 1_000_000;
/** Hook-folder entries read at most from a folder the walk never lists; past it the folder is unreadable. */
const MAX_GIT_HOOK_ENTRIES = 1_000;
/** Dangling links followed at most when resolving a hooks folder that doesn't exist yet. */
const MAX_LINK_HOPS = 8;
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);
const INCLUDE_SECTIONS = new Set(["include", "includeif"]);
/** A real text file, without a leading UTF-8 BOM (npm, git and the JSON readers skip it too). */
export const readRealText = async (root, rel) => (await readTreeFileNoFollow(root, rel, { maxBytes: REAL_TEXT_MAX_BYTES }))?.toString("utf8").replace(/^\uFEFF/u, "");
const NONE = { kind: "none" };
const found = (value) => ({ kind: "found", value });
const unmodelled = (label) => ({ kind: "unmodelled", label });
const codeOf = (error) => (error instanceof Error && "code" in error ? String(error.code) : "");
const lstatOrCode = (abs) => lstat(abs).catch((error) => codeOf(error));
/** `abs` relative to the root, POSIX; undefined when it is the root or leaves it. */
export function inRoot(realRoot, abs) {
    const relative = path.relative(realRoot, abs);
    if (relative === "" || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`))
        return undefined;
    return relative.split(path.sep).join("/");
}
const labelOf = (realRoot, abs) => inRoot(realRoot, abs) ?? (path.relative(realRoot, abs).split(path.sep).join("/") || ".");
/** The real folder `abs` names (through links); unmodelled when it is anything else. */
async function realFolder(abs, label) {
    try {
        const real = await realpath(abs);
        return (await stat(real)).isDirectory() ? found(real) : unmodelled(label);
    }
    catch {
        return unmodelled(label);
    }
}
/** A one-line pointer file (`gitdir: x`, `commondir`), resolved from `from`; unmodelled when it isn't one. */
async function pointer(file, from, prefix, label) {
    const text = await readRealText(path.dirname(file), path.basename(file));
    const line = text === undefined ? undefined : new RegExp(`^${prefix}([^\\r\\n]+)[\\r\\n]*$`, "u").exec(text)?.[1];
    return line === undefined ? unmodelled(label) : realFolder(path.resolve(from, line), label);
}
async function withCommon(realRoot, worktree, gitDir) {
    const file = path.join(gitDir, "commondir");
    const info = await lstatOrCode(file);
    if (typeof info === "string")
        return ABSENT.has(info) ? found({ worktree, gitDir, common: gitDir }) : unmodelled(labelOf(realRoot, file));
    const common = await pointer(file, gitDir, "", labelOf(realRoot, file));
    return common.kind === "found" ? found({ worktree, gitDir, common: common.value }) : common;
}
/** The repository whose `.git` sits in `worktree`; none when there is no `.git` there. */
async function repoAt(realRoot, worktree) {
    const abs = path.join(worktree, ".git");
    const label = labelOf(realRoot, abs);
    const info = await lstatOrCode(abs);
    if (typeof info === "string")
        return ABSENT.has(info) ? NONE : unmodelled(label);
    const gitDir = info.isDirectory() ? found(abs) : info.isSymbolicLink() ? await realFolder(abs, label) : info.isFile() ? await pointer(abs, worktree, "gitdir: ", label) : unmodelled(label);
    return gitDir.kind === "found" ? withCommon(realRoot, worktree, gitDir.value) : gitDir;
}
/** The repository git uses for the root: its own, or the nearest one above it. */
async function findRepo(realRoot) {
    for (let folder = realRoot;; folder = path.dirname(folder)) {
        const repo = await repoAt(realRoot, folder);
        if (repo.kind !== "none" || path.dirname(folder) === folder)
            return { worktree: folder, repo };
    }
}
/** Every entry of the repository's config files, in git's order; unmodelled for a file git won't read or one that includes another. */
async function configOf(realRoot, repo) {
    const entries = [];
    for (const file of [path.join(repo.common, "config"), path.join(repo.gitDir, "config.worktree")]) {
        const label = labelOf(realRoot, file);
        const info = await lstatOrCode(file);
        if (typeof info === "string") {
            if (ABSENT.has(info))
                continue;
            return unmodelled(label);
        }
        const text = await readRealText(path.dirname(file), path.basename(file));
        const parsed = text === undefined ? undefined : parseGitConfig(text);
        if (parsed === undefined || parsed.some((entry) => INCLUDE_SECTIONS.has(entry.section)))
            return unmodelled(label);
        entries.push(...parsed);
    }
    return found(entries);
}
/** The last `core.<key>` value; null when the key has no `=` (git rejects that for a path). */
function coreValue(entries, key) {
    const last = entries.filter((entry) => entry.section === "core" && entry.subsection === undefined && entry.key === key).at(-1);
    return last === undefined ? undefined : (last.value ?? null);
}
/** git's `:(optional)` path prefix (git 2.52+): a missing path counts as unset. */
const OPTIONAL_PREFIX = ":(optional)";
/** Where a config path value points (git's interpolation); undefined for `~user`, `%(prefix)` or another `:(` magic, which aren't modelled. */
function configPath(raw, worktree) {
    const optional = raw.startsWith(OPTIONAL_PREFIX);
    const value = optional ? raw.slice(OPTIONAL_PREFIX.length) : raw;
    if (value.startsWith(":("))
        return undefined;
    if (value.startsWith("~/"))
        return { abs: path.join(homedir(), value.slice(2)), optional };
    if (value.startsWith("~") || value.startsWith("%("))
        return undefined;
    return { abs: path.resolve(worktree, value), optional };
}
/** Where git runs hooks from: in-root folders, or one folder outside the root. */
async function hooksPlace(realRoot, repo, entries) {
    const setting = coreValue(entries, "hookspath");
    const label = labelOf(realRoot, path.join(repo.common, "config"));
    if (setting === null)
        return unmodelled(label);
    const fallback = path.join(repo.common, "hooks");
    if (setting === undefined)
        return placeOf(realRoot, fallback, label);
    // `~` is never read: the home a hook runs with is not known here.
    const configured = setting.replace(OPTIONAL_PREFIX, "").startsWith("~") ? undefined : configPath(setting, repo.worktree);
    if (configured === undefined)
        return unmodelled(label);
    const place = await placeOf(realRoot, configured.abs, label);
    if (!configured.optional || (await realOrAbsent(configured.abs)) !== null)
        return place;
    // A missing optional hooksPath: git uses the default hooks now, and the copy may create the folder later.
    return mergedPlaces(place, await placeOf(realRoot, fallback, label), label);
}
/** Both places; unmodelled when they can't be told as one (one inside, one outside the root). */
function mergedPlaces(first, second, label) {
    if (first.kind === "unmodelled")
        return first;
    if (second.kind === "unmodelled")
        return second;
    if (first.kind === "none")
        return second;
    if (second.kind === "none")
        return first;
    if (first.value.kind === "inside" && second.value.kind === "inside")
        return found({ kind: "inside", dirs: [...new Set([...first.value.dirs, ...second.value.dirs])] });
    return unmodelled(label);
}
/** The hooks folder at `abs` (module comment). */
async function placeOf(realRoot, abs, label) {
    const lexical = inRoot(realRoot, abs);
    if (path.resolve(abs) === realRoot)
        return unmodelled(label);
    const real = await realOrAbsent(abs);
    // A folder that doesn't exist yet is where the copy may create it: through any dangling link on the way.
    const placed = real === null ? await missingReal(abs, 0) : real;
    const placeLabel = labelOf(realRoot, abs);
    if (placed === undefined)
        return unmodelled(placeLabel);
    const realRel = inRoot(realRoot, placed);
    if (placed === realRoot || (lexical !== undefined && realRel === undefined))
        return unmodelled(placeLabel);
    if (realRel === undefined)
        return real === null ? NONE : found({ kind: "outside", dir: placed });
    return found({ kind: "inside", dirs: [...new Set([lexical, realRel].flatMap((rel) => (rel === undefined ? [] : [rel])))] });
}
/** The real path of `abs`; null when it doesn't exist, undefined on any other error (a loop, no access). */
async function realOrAbsent(abs) {
    try {
        return await realpath(abs);
    }
    catch (error) {
        return ABSENT.has(codeOf(error)) ? null : undefined;
    }
}
/**
 * Where a missing `abs` would be once created: its real parent plus its name, and when that name is a
 * dangling link, where the link leads (at most MAX_LINK_HOPS links); undefined when it can't be told.
 */
async function missingReal(abs, hops) {
    const parent = path.dirname(abs);
    if (hops > MAX_LINK_HOPS || parent === abs)
        return undefined;
    const realParent = await realOrAbsent(parent);
    const placedParent = realParent === null ? await missingReal(parent, hops) : realParent;
    if (placedParent === undefined)
        return undefined;
    const step = path.join(placedParent, path.basename(abs));
    const info = await lstatOrCode(step);
    if (typeof info === "string")
        return ABSENT.has(info) ? step : undefined;
    if (!info.isSymbolicLink())
        return undefined;
    const target = await readlink(step).catch(() => undefined);
    return target === undefined ? undefined : missingReal(path.resolve(placedParent, target), hops + 1);
}
/** The hooks of a folder no walk lists (`.git/...` or outside the root), no `.sample`; unmodelled past the cap or on an error. */
async function folderHooks(realRoot, dir) {
    const label = labelOf(realRoot, dir);
    const rel = inRoot(realRoot, dir);
    const entries = [];
    const files = [];
    try {
        for await (const child of await opendir(dir)) {
            if (child.name.endsWith(".sample"))
                continue;
            if (entries.length + files.length >= MAX_GIT_HOOK_ENTRIES)
                return unmodelled(label);
            const info = await lstat(path.join(dir, child.name));
            if (rel !== undefined) {
                entries.push({ path: `${rel}/${child.name}`, type: typeOf(info) });
                continue;
            }
            if (info.isDirectory())
                continue;
            const text = info.isFile() ? await readRealText(dir, child.name) : undefined;
            if (text === undefined)
                return unmodelled(label);
            files.push({ path: labelOf(realRoot, path.join(dir, child.name)), text });
        }
    }
    catch (error) {
        return ABSENT.has(codeOf(error)) ? found({ entries: [], files: [] }) : unmodelled(label);
    }
    return found({ entries, files });
}
/** Settings that only name remotes, branches, identities, formats or credentials: their values run nothing. */
const INERT_KEYS = new Set([
    "core.repositoryformatversion", "core.filemode", "core.bare", "core.logallrefupdates", "core.ignorecase", "core.precomposeunicode",
    "core.symlinks", "core.autocrlf", "core.safecrlf", "core.eol", "core.quotepath", "core.checkstat", "core.trustctime", "core.untrackedcache",
    "core.hookspath", "core.excludesfile", "remote.url", "remote.pushurl", "remote.fetch", "remote.push", "remote.tagopt", "remote.prune",
    "branch.remote", "branch.merge", "branch.rebase", "branch.pushremote", "branch.description", "user.name", "user.email",
    "init.defaultbranch", "pull.rebase", "pull.ff", "push.default", "push.autosetupremote", "fetch.prune", "submodule.url", "submodule.active",
    "submodule.branch", "lfs.repositoryformatversion",
    // Credentials and URL rewrites: they run nothing, and a risky line must never show a token.
    "http.extraheader", "http.proxy", "http.cookiefile", "url.insteadof", "url.pushinsteadof",
]);
const INERT_SECTIONS = new Set(["extensions", "color", "i18n"]);
const isInert = (entry) => INERT_SECTIONS.has(entry.section) || INERT_KEYS.has(`${entry.section}.${entry.key}`);
/**
 * A remote helper address (`<transport>::<address>`, S9R2-16): git runs `git-remote-<transport>`, and
 * `ext::` runs the address as a command, so the address is read as one. Credentials never take this form.
 */
const TRANSPORT = /^[A-Za-z][A-Za-z0-9+.-]*::([\s\S]*)$/u;
const URL_KEYS = new Set(["remote.url", "remote.pushurl", "submodule.url", "url.insteadof", "url.pushinsteadof"]);
/** The commands remote helper addresses carry: a url-like value, or a `[url "<transport>::…"]` subsection. */
function transportCommands(entry) {
    const values = [...(URL_KEYS.has(`${entry.section}.${entry.key}`) && entry.value !== undefined ? [entry.value] : []), ...(entry.section === "url" && entry.subsection !== undefined ? [entry.subsection] : [])];
    return values.flatMap((value) => {
        const address = TRANSPORT.exec(value.trim())?.[1];
        return address === undefined ? [] : [address];
    });
}
/** The config values (but inert ones) as a hook file of command lines; with a prefix (a repository above the root), stripped of it too. */
function valueCommands(entries, prefix) {
    const values = entries.flatMap((entry) => [...(entry.value === undefined || isInert(entry) ? [] : [entry.value]), ...transportCommands(entry)]);
    const lines = values.flatMap((value) => value.split("\n"));
    const stripped = prefix === "" ? [] : lines.map((line) => line.split(`${prefix}/`).join(""));
    return { path: ".git/config", text: [...lines, ...stripped].join("\n"), kind: "lines" };
}
const NO_EXCLUDES = { excludes: [], excludesComplete: true };
const NO_GIT = { hookDirs: [], hookEntries: [], hookFiles: [], unreadable: [], ...NO_EXCLUDES };
const unreadableOnly = (label) => ({ ...NO_GIT, unreadable: [label] });
/** A file's text; "" when it is absent, undefined when it exists but can't be read. */
async function optionalText(abs) {
    const info = await lstatOrCode(abs);
    if (typeof info === "string")
        return ABSENT.has(info) ? "" : undefined;
    return readRealText(path.dirname(abs), path.basename(abs));
}
/**
 * The project repository's exclude texts. Without its config (unparseable, or it includes another file),
 * `core.excludesFile` is unknown: an ignore gap, so the facts are incomplete (the review blocks).
 */
async function excludesOf(repo, entries) {
    if (entries === undefined) {
        const own = await optionalText(path.join(repo.common, "info", "exclude"));
        return { excludes: own === undefined || own === "" ? [] : [own], excludesComplete: false };
    }
    const setting = coreValue(entries, "excludesfile");
    const configured = setting === undefined ? undefined : setting === null ? null : configPath(setting, repo.worktree);
    if (configured === null || (setting !== undefined && configured === undefined))
        return { excludes: [], excludesComplete: false };
    // A missing file (`:(optional)` or not) adds no rule: git reads none either.
    const texts = await Promise.all([path.join(repo.common, "info", "exclude"), ...(configured === undefined ? [] : [configured.abs])].map(optionalText));
    return { excludes: texts.flatMap((text) => (text === undefined || text === "" ? [] : [text])), excludesComplete: texts.every((text) => text !== undefined) };
}
/** The hook side of a repository above the root: any hook there runs from a folder the review doesn't model. */
async function ancestorHooks(realRoot, repo, place, configured) {
    const label = labelOf(realRoot, path.join(repo.common, "hooks"));
    if (configured || place.kind === "inside")
        return [label];
    const hooks = await folderHooks(realRoot, place.dir);
    return hooks.kind !== "found" || hooks.value.files.length > 0 ? [label] : [];
}
/** The git facts of the review (module comment). */
export async function gitFacts(realRoot) {
    const { worktree, repo } = await findRepo(realRoot);
    const own = worktree === realRoot;
    if (repo.kind === "none")
        return NO_GIT;
    // The project's own `.git` can't be read: its exclude rules are unknown too.
    if (repo.kind === "unmodelled")
        return { ...unreadableOnly(repo.label), excludesComplete: !own };
    const config = await configOf(realRoot, repo.value);
    const entries = config.kind === "found" ? config.value : undefined;
    const excludes = own ? await excludesOf(repo.value, entries) : NO_EXCLUDES;
    if (entries === undefined)
        return { ...NO_GIT, ...excludes, unreadable: [config.kind === "unmodelled" ? config.label : ".git/config"] };
    const prefix = own ? "" : (inRoot(repo.value.worktree, realRoot) ?? "");
    const modules = own ? await submodules(realRoot, repo.value) : undefined;
    const known = { ...NO_GIT, ...excludes, hookFiles: [valueCommands(entries, prefix)], unreadable: modules === undefined ? [] : [modules] };
    const place = await hooksPlace(realRoot, repo.value, entries);
    if (place.kind === "none")
        return known;
    if (place.kind === "unmodelled")
        return { ...known, unreadable: [...known.unreadable, place.label] };
    if (!own)
        return { ...known, unreadable: await ancestorHooks(realRoot, repo.value, place.value, coreValue(entries, "hookspath") !== undefined) };
    if (place.value.kind === "inside") {
        const inside = await insideHooks(realRoot, place.value.dirs);
        return { ...known, ...inside, unreadable: [...known.unreadable, ...inside.unreadable] };
    }
    const hooks = await folderHooks(realRoot, place.value.dir);
    if (hooks.kind !== "found")
        return { ...known, unreadable: [...known.unreadable, hooks.kind === "unmodelled" ? hooks.label : place.value.dir] };
    return { ...known, hookFiles: [...known.hookFiles, ...hooks.value.files] };
}
/** The label of a non-empty (or unreadable) `<common>/modules`; undefined when there is none. */
async function submodules(realRoot, repo) {
    const dir = path.join(repo.common, "modules");
    try {
        const handle = await opendir(dir);
        const first = await handle.read();
        await handle.close();
        return first === null ? undefined : labelOf(realRoot, dir);
    }
    catch (error) {
        return ABSENT.has(codeOf(error)) ? undefined : labelOf(realRoot, dir);
    }
}
/** In-root hook folders; those below `.git` (never walked) are listed here. */
async function insideHooks(realRoot, dirs) {
    const hookEntries = [];
    const unreadable = [];
    for (const dir of dirs.filter((rel) => foldedPath(rel).split("/")[0] === ".git")) {
        const hooks = await folderHooks(realRoot, path.join(realRoot, ...dir.split("/")));
        if (hooks.kind === "found")
            hookEntries.push(...hooks.value.entries);
        else
            unreadable.push(hooks.kind === "unmodelled" ? hooks.label : dir);
    }
    // husky's `core.hooksPath` is `<folder>/_`, whose scripts run `<folder>/<hook>`.
    const folded = dirs.map(foldedPath);
    return { hookDirs: [...new Set([...folded, ...folded.filter((dir) => dir.endsWith("/_")).map((dir) => dir.slice(0, -2))])], hookEntries, unreadable };
}
