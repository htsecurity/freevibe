import { chmod, mkdir, readFile, rename, writeFile, copyFile, stat } from "node:fs/promises";
import { dirname, basename, join } from "node:path";
import { randomBytes } from "node:crypto";
/** Creates a directory (and parents). `mode` applies to the leaf only. */
export async function ensureDir(path, mode = 0o755) {
    await mkdir(path, { recursive: true, mode });
    await chmod(path, mode).catch(() => undefined);
}
/** Writes a file atomically: temp file in the same folder, then rename. */
export async function writeFileAtomic(path, content, mode = 0o644) {
    await mkdir(dirname(path), { recursive: true });
    const temp = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
    await writeFile(temp, content, { encoding: "utf8", mode });
    await chmod(temp, mode).catch(() => undefined);
    await renameWithRetry(temp, path);
}
const RENAME_RETRIES = 10;
const RENAME_RETRY_MS = 25;
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
/** Windows refuses a rename over a file another handle has open for a moment (EPERM/EACCES/EBUSY); retry briefly there. */
async function renameWithRetry(from, to) {
    for (let attempt = 0;; attempt += 1) {
        try {
            await rename(from, to);
            return;
        }
        catch (error) {
            const code = error.code ?? "";
            if (process.platform !== "win32" || attempt >= RENAME_RETRIES || !TRANSIENT_RENAME_CODES.has(code))
                throw error;
            await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_MS * (attempt + 1)));
        }
    }
}
export async function readTextIfExists(path) {
    try {
        return await readFile(path, "utf8");
    }
    catch (error) {
        if (isNotFound(error))
            return undefined;
        throw error;
    }
}
export async function exists(path) {
    try {
        await stat(path);
        return true;
    }
    catch {
        return false;
    }
}
/** Copies `path` next to itself with a timestamped suffix and returns the backup path. */
export async function backupFile(path, now = new Date()) {
    if (!(await exists(path)))
        return undefined;
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const target = `${path}.freevibe-backup-${stamp}`;
    await copyFile(path, target);
    return target;
}
export function isNotFound(error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
