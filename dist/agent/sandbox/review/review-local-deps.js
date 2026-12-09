/**
 * Local directory dependencies of a package.json (B1, review round 2), for the second pass's reach
 * (review-unentered.ts). npm links a `file:` directory dependency and runs its install scripts from its
 * own folder (arborist rebuild), and does the same for that package's own `file:` dependencies; yarn and
 * pnpm do it for `portal:` and `link:`. So the folders these specs name are read like workspace folders.
 * Fail closed by construction (readSpec): every `dependencies`, `devDependencies`, `optionalDependencies`,
 * `peerDependencies`, `overrides`, `resolutions` and `pnpm.overrides` value is read as a plain local path
 * (`file:`, `link:`, `portal:`, any case, or a bare path npm-package-arg reads as one: `.`, `/`, `\`,
 * `~/`, a drive letter), as provably remote (a range or tag, an `npm:` alias of one, `workspace:` with a
 * range, a git host or URL, a tarball), or as unmodelled: percent-encoding, a query or fragment, `file://`,
 * edge blanks, `patch:`, `exec:`, `git+file:`, `catalog:`, an alias wrapping a local spec, a value that
 * is not a string. An unmodelled spec makes the manifest unresolvable, which the caller reports unreadable.
 * A local path is resolved against the manifest's own folder both literally and with `\` as `/`; a target
 * outside the root (lexically) is looked up through its real path once, for an alias of the project; one
 * that still leaves the root is dropped. A target inside the root that is missing (the copy could create
 * it) or a lookup that fails other than "absent" also makes the manifest unresolvable.
 * Residual: an out-of-root dependency's own install scripts naming project files through `..`.
 */
import { homedir as osHomedir } from "node:os";
import { realpath as fsRealpath } from "node:fs/promises";
import path from "node:path";
import { foldName } from "../../fs/deny.js";
import { objectAt, parseObject } from "./flags-hooks.js";
import { inRoot } from "./review-git.js";
import { foldedPath, patternReaches, unenteredSources } from "./review-unentered.js";
/** Rounds of the second pass that follow the local dependencies of the manifests the last round found. */
export const LOCAL_DEPENDENCY_ROUNDS = 8;
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const OVERRIDE_FIELDS = ["overrides", "resolutions"];
const LOCAL_PROTOCOL = /^(?:file|link|portal):/iu;
/** npm-package-arg's isFilespec: a spec starting like a path is a local one without `file:`. */
const PATH_SPEC = /^(?:\.|~[/\\]|[/\\]|[A-Za-z]:)/u;
const HOME_SPEC = /^~(?:[/\\]|$)/u;
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);
/** Specs that are provably fetched from elsewhere (registry, git host, URL): nothing in the project runs from them. */
const REMOTE_PROTOCOL = /^(?:git\+(?:ssh|https?):|git:|ssh:|https?:|github:|gitlab:|bitbucket:|gist:|jsr:)/iu;
const RANGE_OR_TAG = /^[A-Za-z0-9.^~<>=|*+\s-]*$/u;
const HOSTED_SHORTHAND = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+(?:#\S*)?$/u;
const NPM_ALIAS = /^npm:(?:@[^/@\s]+\/)?[^/@\s]+(?:@(.*))?$/isu;
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/iu;
/** A local path npm or yarn would read differently from a plain path: percent-encoding, a query or fragment, a URL host, edge blanks. */
const UNPLAIN_PATH = /[%?#]|^\/\/|^\s|\s$/u;
const NOT_LOCAL = { kind: "none" };
const UNMODELLED = { kind: "unmodelled" };
/** A plain local path (a tarball runs nothing from the project: its bytes are flagged `binary` when changed). */
const localPath = (raw) => (UNPLAIN_PATH.test(raw) ? UNMODELLED : TARBALL.test(raw) ? NOT_LOCAL : { kind: "path", path: raw });
/**
 * One spec (fail closed by construction): only a plain `file:` / `link:` / `portal:` or bare path is
 * resolved, only a registry range or tag, an `npm:` alias of one, `workspace:` with a range, a git host or
 * URL is proved remote; anything else (`patch:`, `exec:`, `git+file:`, `catalog:`, an alias of a local
 * spec, an encoded path) is unmodelled.
 */
export function readSpec(spec) {
    if (LOCAL_PROTOCOL.test(spec))
        return localPath(spec.replace(LOCAL_PROTOCOL, ""));
    if (PATH_SPEC.test(spec))
        return localPath(spec);
    if (spec.startsWith("$"))
        return NOT_LOCAL; // an npm override naming a root dependency's own spec
    const alias = NPM_ALIAS.exec(spec);
    if (alias !== null)
        return RANGE_OR_TAG.test(alias[1] ?? "") ? NOT_LOCAL : UNMODELLED;
    if (/^workspace:/iu.test(spec))
        return RANGE_OR_TAG.test(spec.slice("workspace:".length)) ? NOT_LOCAL : UNMODELLED;
    if (REMOTE_PROTOCOL.test(spec) || RANGE_OR_TAG.test(spec))
        return NOT_LOCAL;
    if (spec.includes(":"))
        return UNMODELLED;
    return HOSTED_SHORTHAND.test(spec) || TARBALL.test(spec) ? NOT_LOCAL : UNMODELLED;
}
function stringsIn(value) {
    if (Array.isArray(value))
        return value.flatMap(stringsIn);
    return value !== null && typeof value === "object" ? Object.values(objectAt(value)).flatMap(stringsIn) : [value];
}
/** A dependency map's spec values; a field that is not a map, or a value that is not a string, is unmodelled. */
function dependencyValues(value) {
    if (value === undefined)
        return [];
    if (value === null || typeof value !== "object" || Array.isArray(value))
        return [value];
    return Object.values(objectAt(value));
}
/** The local directory specs of a manifest and the ones it can't read; undefined when the text is not a JSON object. */
export function localSpecPaths(text) {
    const manifest = parseObject(text);
    if (manifest === undefined)
        return undefined;
    const dependencies = DEPENDENCY_FIELDS.flatMap((field) => dependencyValues(manifest[field]));
    const overrides = [...OVERRIDE_FIELDS.map((field) => manifest[field]), objectAt(manifest["pnpm"])["overrides"]].flatMap((value) => (value === undefined ? [] : stringsIn(value)));
    const readings = [...dependencies, ...overrides].map((spec) => ({ spec, reading: typeof spec === "string" ? readSpec(spec) : UNMODELLED }));
    return {
        paths: [...new Set(readings.flatMap(({ reading }) => (reading.kind === "path" ? [reading.path] : [])))],
        unmodelled: readings.filter(({ reading }) => reading.kind === "unmodelled").map(({ spec }) => String(spec)),
    };
}
const REAL_IO = { realpath: fsRealpath, homedir: osHomedir };
const errorCode = (error) => (error instanceof Error && "code" in error ? String(error.code) : "");
/** Where a spec's folder is: lexically, and through its real path (npm runs the scripts from the real folder). */
async function targetOf(realRoot, from, raw, io) {
    const abs = HOME_SPEC.test(raw) ? path.join(io.homedir(), raw.slice(2)) : path.resolve(from, raw);
    const lexical = inRoot(realRoot, abs);
    try {
        const real = inRoot(realRoot, await io.realpath(abs));
        return { rels: [...new Set([...(lexical === undefined ? [] : [lexical]), ...(real === undefined ? [] : [real])])], unresolvable: false };
    }
    catch (error) {
        // A missing folder inside the project is one the copy can create: not modelled.
        return { rels: lexical === undefined ? [] : [lexical], unresolvable: lexical !== undefined || !ABSENT.has(errorCode(error)) };
    }
}
/** The in-root folders (folded) a manifest's local directory specs name, from its own folder. */
export async function localDependencyFolders(realRoot, manifestRel, text, io = REAL_IO) {
    const from = path.join(realRoot, ...path.posix.dirname(manifestRel).split("/"));
    const specs = localSpecPaths(text);
    const raws = (specs?.paths ?? []).flatMap((raw) => [...new Set([raw, raw.split("\\").join("/")])]);
    const folders = [];
    let unresolvable = (specs?.unmodelled.length ?? 0) > 0;
    // One at a time, as the rest of the review's reads.
    for (const raw of raws) {
        const target = await targetOf(realRoot, from, raw, io);
        unresolvable ||= target.unresolvable;
        folders.push(...target.rels.map(foldedPath));
    }
    return { folders: [...new Set(folders)], unresolvable };
}
/**
 * Workspace patterns carried through the listing's in-root links they reach: glob follows a linked folder,
 * so `link/*` with `link -> vendor` also reaches `vendor/*`. The rest of the pattern applies below the
 * link's real target (all of it when a `**` came before the link). A link out of the root is dropped.
 */
export async function patternsThroughLinks(realRoot, listing, patterns, io = REAL_IO) {
    const extra = [];
    const unreadable = [];
    for (const link of listing.filter((entry) => entry.type === "symlink")) {
        const segments = foldedPath(link.path).split("/");
        const reaching = patterns.filter((pattern) => patternReaches(pattern, segments));
        if (reaching.length === 0)
            continue;
        let real;
        try {
            real = inRoot(realRoot, await io.realpath(path.join(realRoot, ...link.path.split("/"))));
        }
        catch (error) {
            if (!ABSENT.has(errorCode(error)))
                unreadable.push(link.path);
        }
        if (real === undefined)
            continue;
        const target = foldedPath(real).split("/");
        for (const pattern of reaching) {
            const before = pattern.slice(0, segments.length);
            extra.push([...target, ...(before.some((part) => part.includes("**")) ? ["**"] : pattern.slice(segments.length))]);
        }
    }
    return { patterns: [...patterns, ...extra], unreadable };
}
const isManifest = (entry) => entry.type !== "directory" && foldName(entry.path.slice(entry.path.lastIndexOf("/") + 1)) === "package.json";
async function scanManifests(realRoot, manifests, readText, io) {
    const named = [];
    const unresolvable = [];
    for (const manifest of manifests) {
        const text = await readText(manifest);
        if (text === undefined)
            continue;
        const found = await localDependencyFolders(realRoot, manifest.path, text, io);
        named.push(...found.folders.map((folder) => ({ manifest: manifest.path, folder })));
        if (found.unresolvable)
            unresolvable.push(manifest.path);
    }
    return { named, unresolvable };
}
/**
 * The second pass with the folders the local dependencies of every manifest name added to its reach
 * (as literal workspace patterns): those of the listing first, then those the last round found, for at most
 * LOCAL_DEPENDENCY_ROUNDS rounds. A manifest whose new folders are past the last round, or whose spec can't
 * be resolved, is reported unreadable (fail closed).
 */
export async function unenteredWithDependencies(realRoot, plan, listing, readText, io = REAL_IO) {
    const scanned = new Set();
    const unresolvable = [];
    let reach = [];
    let pending = listing.filter(isManifest);
    let found;
    for (let round = 0;; round += 1) {
        const scan = await scanManifests(realRoot, pending, readText, io);
        for (const manifest of pending)
            scanned.add(manifest.path);
        unresolvable.push(...scan.unresolvable);
        const fresh = scan.named.filter((named) => !reach.includes(named.folder));
        if (fresh.length === 0 || round === LOCAL_DEPENDENCY_ROUNDS) {
            const last = found ?? (await unenteredSources(realRoot, plan));
            const unfollowed = new Set(fresh.map((named) => named.manifest));
            return { entries: last.entries, unreadable: [...last.unreadable, ...unresolvable, ...unfollowed] };
        }
        reach = [...new Set([...reach, ...fresh.map((named) => named.folder)])];
        found = await unenteredSources(realRoot, { ...plan, workspaces: [...plan.workspaces, ...reach.map((folder) => folder.split("/"))] });
        pending = found.entries.filter((entry) => isManifest(entry) && !scanned.has(entry.path));
    }
}
