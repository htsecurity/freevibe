/** A local, authenticated scratchpad, separate from conversations and projects. Only
 * the unfinished text is recoverable. The key stays with this OS user, so this is not
 * protection against another process running as the same user. Never log failures. */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { revision } from "./draft-cleanup.js";
import { projectRoot } from "../../agent/fs/confine.js";
import { redactWith } from "../../agent/fs/secret-set.js";
import { lstatIfPresent, readWorkspaceRegularFile } from "../../agent/sandbox/workspace/safe-fs.js";
import { freevibeHome } from "../../lib/paths.js";
import { check, folderId, SENSITIVE_TEXT } from "./parallel-files.js";
const MAX_BYTES = 24 * 1024;
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const KEY = "local.key";
const memory = { state: "memory" };
const empty = { state: "empty" };
const permitted = (text, access) => text.trim() !== "" && Buffer.byteLength(text) <= MAX_BYTES &&
    !/^[!/]/u.test(text.trimStart()) && !SENSITIVE_TEXT.test(text) &&
    !/[\p{Cf}\p{Cc}]/u.test(text.replace(/[\n\r\t\u200d]/gu, "")) &&
    !/\b(?:contrase[ñn]a|clave privada|password|api[ -]?key|token|secret)\s+(?:es\s+|is\s+)?\S{8,}/iu.test(text) &&
    redactWith(text, []) === text && access.redact(text) === text;
async function readOnly(dir, name, maxBytes, live) {
    const stat = await lstatIfPresent(join(dir, name));
    if (!stat)
        return;
    if (process.platform !== "win32")
        check(stat.uid === BigInt(process.getuid?.() ?? -1) && (stat.mode & 63n) === 0n);
    return (await readWorkspaceRegularFile(dir, name, { maxBytes, quiescent: live }, stat)).bytes;
}
async function exclusive(dest, bytes) {
    const fd = await open(dest, "wx", 0o600);
    try {
        await fd.writeFile(bytes);
    }
    finally {
        await fd.close();
    }
}
async function keyFor(dir, live, create) {
    let key = await readOnly(dir, KEY, 32, live);
    if (!key && create && live()) {
        // Two windows may open the profile together. Never replace an existing key.
        const material = randomBytes(32);
        try {
            await exclusive(join(dir, KEY), material);
        }
        catch (error) {
            if (error.code !== "EEXIST")
                throw error;
        }
        finally {
            material.fill(0);
        }
        key = await readOnly(dir, KEY, 32, live);
    }
    if (!key || key.length !== 32)
        throw new Error("draft unavailable");
    return key;
}
async function accessDraft(access, op) {
    const { root, scope, live } = access;
    check(live() && /^(?:opening|chat:[A-Za-z0-9_-]{1,64})$/u.test(scope));
    const home = await projectRoot(freevibeHome());
    const homeId = await folderId(home, true);
    const dir = join(home, "private-drafts");
    const save = op.action === "save" && permitted(op.text, access);
    if (!await lstatIfPresent(dir)) {
        if (!save)
            return op.action === "save" && op.text.trim() ? memory : empty;
        await mkdir(dir, { mode: 0o700 });
    }
    const dirId = await folderId(dir, true);
    const identity = await folderId(root);
    const aad = createHash("sha256").update([access.assignment ? "draft-assignment-v1" : "draft-v1", root, identity, scope].join("\0")).digest();
    const name = aad.toString("hex") + ".bin";
    const dest = join(dir, name);
    const same = async () => live() && await folderId(dir, true) === dirId && await folderId(root) === identity && live();
    const prior = await readOnly(dir, name, MAX_BYTES + 36, live);
    const record = prior ? revision(home, name, prior) : undefined;
    const clear = async () => {
        if (!prior || !record)
            return empty;
        check(await same());
        // Recheck, since another window may already have saved the next message.
        const now = await readOnly(dir, name, MAX_BYTES + 36, live);
        if (!now || !now.equals(prior))
            return empty;
        check(await same());
        try {
            await unlink(dest);
        }
        catch (error) {
            if (await same() && await folderId(home, true) === homeId)
                await record.defer().catch(() => { });
            throw error;
        }
        await record.release().catch(() => { });
        return empty;
    };
    if (record && await record.blocked() && !save) {
        const cleared = await clear();
        return op.action === "save" && op.text.trim() ? memory : cleared;
    }
    // An explicit retry is never a blanket delete, even with multiple windows.
    if (op.action === "retry")
        return empty;
    if (op.action === "forget" || op.action === "save" && !save) {
        await clear();
        return op.action === "save" && op.text.trim() ? memory : empty;
    }
    if (!prior && !save)
        return empty;
    const key = await keyFor(dir, live, save);
    try {
        if (op.action === "save") {
            const iv = randomBytes(12);
            const cipher = createCipheriv("aes-256-gcm", key, iv);
            cipher.setAAD(aad);
            const time = Buffer.alloc(8);
            time.writeBigUInt64BE(BigInt(Date.now()));
            const encrypted = Buffer.concat([iv, cipher.update(time), cipher.update(op.text, "utf8"), cipher.final(), cipher.getAuthTag()]);
            const temporary = join(dir, randomBytes(16).toString("hex") + ".tmp");
            check(await same());
            try {
                await exclusive(temporary, encrypted);
                try {
                    check(await same());
                    await rename(temporary, dest);
                }
                finally {
                    await unlink(temporary).catch(() => undefined);
                }
            }
            catch (error) {
                if (live())
                    record?.failed(op.text);
                throw error;
            }
            await record?.release().catch(() => { });
            return { state: "saved" };
        }
        if (!prior || prior.length < 37)
            return empty;
        const cipher = createDecipheriv("aes-256-gcm", key, prior.subarray(0, 12));
        cipher.setAAD(aad);
        cipher.setAuthTag(prior.subarray(-16));
        const data = Buffer.concat([cipher.update(prior.subarray(12, -16)), cipher.final()]);
        const age = Date.now() - Number(data.readBigUInt64BE(0));
        const text = data.subarray(8).toString("utf8");
        data.fill(0);
        if (age < 0 || age > MAX_AGE || !permitted(text, access))
            return clear();
        // A reply may arrive while the user is writing the following message.
        if (op.action === "consume")
            return text.trim() === op.text.trim() || record?.wasReplacedBy(op.text) ? clear() : empty;
        return await same() ? { state: "restored", text } : memory;
    }
    finally {
        key.fill(0);
    }
}
// Keep saves, reads and acceptance of a send in arrival order, even during tab switches.
let serial = Promise.resolve();
function ordered(operation) {
    const result = serial.then(operation).catch(() => memory);
    serial = result.then(() => undefined);
    return result;
}
export function localDraft(access, op) {
    return ordered(() => accessDraft(access, op));
}
/** The first accepted message gives an empty copy a durable chat id. The
 * assignment and the next note use distinct encrypted records, even for
 * identical text. Move any remaining text before releasing the write queue.
 * A newer destination wins. Never delete a source if the write failed. */
export function consumeCopyDraft(access, id, text) {
    return ordered(async () => {
        check(/^[A-Za-z0-9_-]{1,64}$/u.test(id));
        const result = await accessDraft(access, { action: "consume", text });
        if (access.scope !== "opening" || result.state === "memory")
            return result;
        for (const assignment of [true, false]) {
            const source = { ...access, assignment };
            const next = { ...source, scope: "chat:" + id };
            const other = await accessDraft(source, { action: "load" });
            if (other.state === "memory")
                return memory;
            if (other.state !== "restored")
                continue;
            const current = await accessDraft(next, { action: "load" });
            if (current.state === "memory")
                return memory;
            if (current.state === "empty" && (await accessDraft(next, { action: "save", text: other.text })).state !== "saved")
                return memory;
            if ((await accessDraft(source, { action: "consume", text: other.text })).state !== "empty")
                return memory;
        }
        return result;
    });
}
