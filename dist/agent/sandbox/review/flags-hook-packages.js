/**
 * Workspace package names and bin names, for the hook table (flags-hooks.ts, S9 sec round 5, S9R2-03).
 * Pure. npm, pnpm and yarn link every workspace package into `node_modules` under its `name` and its bins
 * into `node_modules/.bin`, so a hook word may name project files by package or bin name:
 *  - a word equal to a package's `name`, or a path below it (`@repo/env`, `@repo/env/register`), names that
 *    package's folder (its `main` and indexes, flags-hook-targets.ts expandTarget) and every file its
 *    `exports` names;
 *  - a word equal to a bin name names the bin file: each key of a `bin` map, the unscoped package name for a
 *    `bin` string, and every file below `directories.bin` (by its name, with and without its extension).
 * Only manifests inside the root count (an ancestor workspace root's are outside it).
 */
import path from "node:path";
import { objectAt, parseObject, stringsIn } from "./flags-hooks.js";
import { projectRel } from "./flags-hook-targets.js";
const folderOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const inFolder = (folder, value) => {
    const rel = projectRel(path.posix.join(folder || ".", value), undefined);
    return rel === undefined || rel === "" ? undefined : rel;
};
const unscoped = (name) => name.slice(name.lastIndexOf("/") + 1);
/** The bins of one manifest (module comment). */
function binsOf(manifest, folder, files) {
    const bin = manifest["bin"];
    const name = typeof manifest["name"] === "string" ? manifest["name"] : undefined;
    const placed = (key, value) => {
        const file = typeof value === "string" ? inFolder(folder, value) : undefined;
        return file === undefined ? [] : [[key, file]];
    };
    if (typeof bin === "string")
        return name === undefined ? [] : placed(unscoped(name), bin);
    if (bin !== undefined)
        return Object.entries(objectAt(bin)).flatMap(([key, value]) => placed(key, value));
    const dir = objectAt(manifest["directories"])["bin"];
    const binFolder = typeof dir === "string" ? inFolder(folder, dir) : undefined;
    if (binFolder === undefined)
        return [];
    return files
        .filter((file) => file.startsWith(`${binFolder}/`))
        .flatMap((file) => {
        const base = file.slice(file.lastIndexOf("/") + 1);
        return [[base, file], [base.replace(/\.[^.]*$/u, ""), file]];
    });
}
/** The package and bin names of the root's manifests (module comment). */
export function packageMap(manifests, files) {
    const byName = new Map();
    const bins = new Map();
    for (const file of manifests.filter((manifest) => !manifest.path.startsWith("../"))) {
        const manifest = parseObject(file.text);
        if (manifest === undefined)
            continue;
        const folder = folderOf(file.path);
        const name = manifest["name"];
        if (typeof name === "string" && name !== "") {
            const exported = stringsIn(manifest["exports"]).flatMap((value) => {
                const target = value.startsWith("./") ? inFolder(folder, value) : undefined;
                return target === undefined ? [] : [target];
            });
            byName.set(name, { folder, exported });
        }
        for (const [key, target] of binsOf(manifest, folder, files))
            bins.set(key, [...(bins.get(key) ?? []), target]);
    }
    return { byName, bins };
}
/** What a word names through the package map: folders (to expand) and files (bins and exports). */
export function packageTargets(map, word) {
    const folders = [];
    const files = [...(map.bins.get(word) ?? [])];
    for (const [name, entry] of map.byName) {
        if (word !== name && !word.startsWith(`${name}/`))
            continue;
        const rest = word.slice(name.length + 1);
        const folder = rest === "" ? entry.folder : inFolder(entry.folder, rest);
        if (folder !== undefined)
            folders.push(folder);
        files.push(...entry.exported);
    }
    return { folders, files };
}
