import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { homedir } from "node:os";
import { deniedByName } from "../agent/fs/deny.js";
import { isInsideRoot } from "../agent/fs/confine.js";
import { freevibeHome } from "../lib/paths.js";
import { TREE_SKIP_DIRS } from "../lib/tree-skip.js";
const SKIP = new Set([...TREE_SKIP_DIRS, "vendor", "target", "out", "build", "dist", "coverage", "deriveddata", "pods", "bower_components", "venv"]);
const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rs|swift|java|kt|php|rb|c|h|cpp|cs|dart|html?|css|scss|vue|svelte|sql|sh|json|yaml|yml|toml)$/iu;
// Documentation and text are useful in the local Changes pane, but never expand
// the set of sources sent to a reviewer or a connected agent.
const DOCUMENT = /\.(?:txt|md|mdx|markdown|rst|xml|csv|tsv|ini|cfg|conf|s[ac]ss|less|astro|dart|lua|graphql|gql|prisma|properties|gradle|pl|r)$/iu;
const PRIVATE = /(?:^|[-_.])(?:credentials?|secrets?|tokens?|passwords?|keystore|auth|private|service[-_]?account|keys?)(?:[-_.]|$)/iu;
const MAX_FILE = 192 * 1024;
const MAX_TOTAL = 12 * 1024 * 1024;
const MAX_FILES = 3000;
const MAX_ENTRIES = 24_000;
export async function snapshot(folder, previous, scope = previous?.scope ?? "changes") {
    const others = [];
    const root = await realpath(folder);
    const base = await lstat(root, { bigint: true });
    const identity = [base.dev, base.ino].join(":");
    if (!base.isDirectory() || (previous && (previous.root !== root || previous.identity !== identity))
        || dirname(root) === root || root === resolve(homedir()) || isInsideRoot(resolve(freevibeHome()), root) || deniedByName(root)) {
        throw new Error("Cannot monitor this directory");
    }
    const files = new Map();
    let total = 0;
    let skipped = 0;
    let entries = 0;
    let partial = false;
    const opaque = new Set();
    const ignore = (key) => {
        skipped++;
        partial = true;
        opaque.add(key);
    };
    async function read(key, path) {
        const stat = await lstat(path, { bigint: true });
        const length = Number(stat.size);
        if (!stat.isFile() || stat.nlink !== 1n || length > MAX_FILE || total + length > MAX_TOTAL || files.size >= MAX_FILES)
            return ignore(key);
        total += length;
        const stamp = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, length].join(":");
        const cached = previous?.files.get(key);
        if (cached?.stamp === stamp) {
            files.set(key, cached);
            return;
        }
        const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
            const current = await handle.stat({ bigint: true });
            if (!current.isFile() || current.nlink !== 1n || current.ino !== stat.ino || current.dev !== stat.dev || await realpath(path) !== path)
                return ignore(key);
            const buffer = Buffer.alloc(length + 1);
            const { bytesRead } = await handle.read(buffer, 0, length + 1, 0);
            if (bytesRead !== length || buffer.subarray(0, length).includes(0) || (await handle.stat({ bigint: true })).ctimeNs !== stat.ctimeNs)
                return ignore(key);
            const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
            files.set(key, { stamp, text, ...(buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? { bom: true } : {}) });
        }
        finally {
            await handle.close();
        }
    }
    // Breadth first. No git, hooks, project configuration, install or test commands run here.
    const queue = [""];
    for (const prefix of queue) {
        if (entries >= MAX_ENTRIES) {
            partial = true;
            break;
        }
        const dir = join(root, prefix);
        if (await realpath(dir).catch(() => "") !== dir) {
            if (!prefix)
                throw new Error("Project directory changed");
            ignore(prefix);
            continue;
        }
        try {
            const handle = await opendir(dir);
            for await (const item of handle) {
                if (++entries >= MAX_ENTRIES) {
                    partial = true;
                    break;
                }
                const name = item.name;
                if (name.startsWith(".") || name.includes("\\") || deniedByName(name) || PRIVATE.test(name))
                    continue;
                const key = prefix === "" ? name : prefix + "/" + name;
                if (key.length > 512 || key.split("/").length > 32) {
                    partial = true;
                    continue;
                }
                if (item.isSymbolicLink() || (!item.isDirectory() && !item.isFile())) {
                    opaque.add(key);
                }
                else if (item.isDirectory()) {
                    if (!SKIP.has(name.toLowerCase()) && !isInsideRoot(resolve(freevibeHome()), join(dir, name)))
                        queue.push(key);
                }
                else if (item.isFile() && (SOURCE.test(name) || scope === "changes" && DOCUMENT.test(name)) && !/^(?:package-lock|pnpm-lock|composer.lock)\b|\.min\./iu.test(name)) {
                    try {
                        await read(key, join(dir, name));
                    }
                    catch {
                        ignore(key);
                    }
                }
                else if (scope === "changes" && item.isFile()) {
                    // No content from unsupported files. Detect omissions by a private, in-memory fingerprint.
                    try {
                        const info = await lstat(join(dir, name), { bigint: true });
                        others.push([key, info.ino, info.size, info.ctimeNs].join("\0"));
                    }
                    catch {
                        partial = true;
                    }
                }
            }
        }
        catch {
            if (!prefix)
                throw new Error("Cannot read project");
            ignore(prefix);
        }
    }
    const check = await lstat(root, { bigint: true });
    if (!check.isDirectory() || check.ino !== base.ino || check.dev !== base.dev)
        throw new Error("Project directory changed");
    const otherFiles = scope === "changes" ? createHash("sha256").update(JSON.stringify(others.sort())).digest("hex") : undefined;
    return { root, identity, files, opaque, cut: entries >= MAX_ENTRIES, skipped, partial, scope, ...(otherFiles ? { otherFiles } : {}) };
}
/** A file or any directory on the way to it stopped being readable. */
export function unavailable(state, key) {
    for (let at = key.length; at > 0; at = key.lastIndexOf("/", at - 1)) {
        if (state.opaque.has(key.slice(0, at)))
            return true;
    }
    return false;
}
