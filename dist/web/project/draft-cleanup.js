/** A pending erase is tied to a single encrypted revision (fresh IV, scoped
 * authenticated record). Never persist a message, key, session id or path here.
 * If private-drafts is temporarily read-only, the marker lets the next read
 * finish the erase. Even the same text saved again has a different revision. */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { lstatIfPresent } from "../../agent/sandbox/workspace/safe-fs.js";
const pending = new Set();
const failed = new Map();
const salt = randomBytes(32);
const proof = (text) => createHmac("sha256", salt).update(text.trim()).digest("hex");
function prune(items) {
    if (items.size > 512) {
        const first = items.keys().next();
        if (!first.done)
            items.delete(first.value);
    }
}
export function revision(home, name, encrypted) {
    const digest = createHash("sha256").update(name).update(encrypted).digest("hex");
    const marker = join(home, ".discard-" + digest);
    async function marked() {
        const stat = await lstatIfPresent(marker);
        return !!stat && stat.isFile() && stat.nlink === 1n && stat.size === 0n &&
            (process.platform === "win32" || stat.uid === BigInt(process.getuid?.() ?? -1) && (stat.mode & 63n) === 0n);
    }
    return {
        failed(text) { failed.set(digest, proof(text)); prune(failed); },
        wasReplacedBy(text) { return failed.get(digest) === proof(text); },
        async blocked() { return pending.has(digest) || await marked(); },
        async defer() {
            pending.add(digest);
            prune(pending);
            const file = await open(marker, "wx", 0o600);
            await file.close();
        },
        async release() {
            failed.delete(digest);
            pending.delete(digest);
            if (await marked())
                await unlink(marker);
        },
    };
}
