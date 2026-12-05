import { readdir } from "node:fs/promises";
import { exists } from "../lib/fsx.js";
import { findExecutable } from "../providers/executables.js";
import { editorExtensionDirs } from "./paths.js";
async function findExtension(ctx, ids) {
    const prefixes = ids.map((id) => `${id.toLowerCase()}-`);
    for (const dir of editorExtensionDirs(ctx)) {
        let entries;
        try {
            entries = await readdir(dir);
        }
        catch {
            continue;
        }
        const hit = entries.find((entry) => prefixes.some((prefix) => entry.toLowerCase().startsWith(prefix)));
        if (hit)
            return `${dir}/${hit}`;
    }
    return undefined;
}
/** Is the tool on this machine? PATH first, then known install locations, then editor extension folders. */
export async function detectTarget(target, ctx) {
    for (const name of target.executables) {
        const found = await findExecutable(name, { env: ctx.env, platform: ctx.platform });
        if (found)
            return { installed: true, where: found, via: "path" };
    }
    for (const path of target.knownPaths(ctx)) {
        if (await exists(path))
            return { installed: true, where: path, via: "known" };
    }
    if (target.extensionIds && target.extensionIds.length > 0) {
        const where = await findExtension(ctx, target.extensionIds);
        if (where)
            return { installed: true, where, via: "extension" };
    }
    return { installed: false };
}
