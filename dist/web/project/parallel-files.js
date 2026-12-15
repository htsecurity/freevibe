/** Bounded, text-only copies. Never invoke git, an interpreter or a project command here. */
import { createHash, randomBytes } from "node:crypto";
import { constants, linkSync, lstatSync, renameSync } from "node:fs";
import { lstat, mkdir, open, opendir, rm } from "node:fs/promises";
import path from "node:path";
import { isUtf8 } from "node:buffer";
import { confirmParentInside, inputRejection, projectRoot } from "../../agent/fs/confine.js";
import { deniedByName } from "../../agent/fs/deny.js";
import { redactWith } from "../../agent/fs/secret-set.js";
import { canonical, canonicalKey } from "../../agent/sandbox/canonical.js";
import { COPY_IN_EXCLUDED, FLAG_RULES, HOST_AUTORUN, LAUNCHER, matchesAny } from "../../agent/sandbox/review/flags-rules.js";
import { isWorkspaceRelativePath, lstatIfPresent, readWorkspaceRegularFile, sameRegularFile } from "../../agent/sandbox/workspace/safe-fs.js";
import { ignoreBudgetAfter, ignoredEntry, parseIgnore } from "../../agent/tools/ignore.js";
export const MAX_FILES = 600;
const MAX_ENTRIES = 6000;
const MAX_TOTAL = 4 * 1024 * 1024;
const MAX_FILE = 144 * 1024;
const MAX_DEPTH = 12;
const FILE_TYPES = /\.(?:html?|css|scss|less|sass|ts|tsx|js|jsx|mjs|cjs|vue|svelte|astro|py|rb|php|go|rs|java|swift|kt|c|h|cpp|hpp|cs|dart|scala|md|txt)$/u;
const SKIP = new Set([...COPY_IN_EXCLUDED, "vendor", "target", "venv", "env", "out", "cache", "site-packages",
    "dist-packages", "backups", "logs", "hooks", "sessions", "skills", "config", "credentials", "keys", "private", "secrets"]);
const RULES = [...HOST_AUTORUN, ...LAUNCHER, ...Object.values(FLAG_RULES).flat()];
const SENSITIVE_NAME = /(?:password|passwd|secret|credential|api[-_]?key|token|keypair|(?:^|[-. _])(?:private|sessions?|auth|id_rsa|cookies?|keystore|wallet|certificates?|settings|config|skill|mcp|agents?|copilot|gemini|claude|grok|codex|instructions?)(?:[-. _]|$))/u;
export const SENSITIVE_TEXT = /(?:\b(?:[a-z0-9_]*(?:passw(?:or)?d|api[-_]?key|secrets?|access[-_]?key|tokens?|private[-_]?key|session[-_]?id|credentials?)|authorization|cookie|credentials?|bearer|password|contraseña)["']?\s*[:=]\s*["'\x60]?[^\s,;)}\]]|(?:^|[\s"'])bearer\s+\S{5,}|[a-z]{2,12}:\/\/[^/\s:]{1,256}:[^/\s@]{1,512}@|[?&](?:key|sig|auth|code)=\S{5,}|-----BEGIN [^-]*KEY|AIza[0-9A-Za-z_-]{30,}|(?:xai-|hf_)[0-9A-Za-z_-]{12,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{5,})/iu;
export class ParallelError extends Error {
    reason;
    constructor(reason) {
        super(reason);
        this.reason = reason;
    }
}
export function check(value, reason = "unsafe") {
    if (!value)
        throw new ParallelError(reason);
}
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const safeText = (text, access) => !SENSITIVE_TEXT.test(text) &&
    !/^(?:\uFEFF)?#!/u.test(text) && !/[\p{Cf}\p{Cc}]/u.test(text.replace(/[\n\r\t]/gu, "")) &&
    redactWith(text, []) === text && access.redact(text) === text;
export function permittedName(rel, folder = false) {
    if (!isWorkspaceRelativePath(rel) || inputRejection(rel, "win32") || rel.length > 200 ||
        /[\p{Cf}\p{Cc}\uFFFD<>:"|?*]/u.test(rel) || deniedByName(rel))
        return false;
    const parts = rel.split("/");
    if (parts.length > MAX_DEPTH || parts.some(p => p.trim() !== p || p.endsWith(".") || canonical(p, "win32").kind !== "name"))
        return false;
    const names = canonicalKey(rel, "win32").split("/");
    if (names.length !== parts.length || names.some(p => p.startsWith(".") || SKIP.has(p) || SENSITIVE_NAME.test(p)))
        return false;
    return !matchesAny(RULES, names) && (folder || FILE_TYPES.test(names.at(-1) ?? ""));
}
export async function folderId(dir, privateDir = false) {
    const info = await lstat(dir, { bigint: true });
    check(info.isDirectory() && await projectRoot(dir) === dir);
    if (privateDir && process.platform !== "win32") {
        check(info.uid === BigInt(process.getuid?.() ?? -1) && (info.mode & 63n) === 0n);
    }
    return [info.dev, info.ino, info.birthtimeNs].join(":");
}
async function ignoreRules(root, rel, inherited, live) {
    const rules = inherited.slice();
    for (const basename of [".gitignore", ".ignore", ".freevibeignore"]) {
        const name = rel ? rel + "/" + basename : basename;
        const stat = await lstatIfPresent(path.join(root, name));
        if (!stat)
            continue;
        const { bytes } = await readWorkspaceRegularFile(root, name, { quiescent: live, maxBytes: 32_768 }, stat);
        check(isUtf8(bytes) && !bytes.includes(0));
        const rule = parseIgnore(bytes.toString("utf8"), rel, ignoreBudgetAfter(rules));
        check(!rule.skipped);
        rules.push(rule);
    }
    return rules;
}
async function plainFile(root, rel, expected, access) {
    check(expected.isFile() && expected.nlink === 1n && expected.size <= BigInt(MAX_FILE) &&
        (process.platform === "win32" || (expected.mode & 3145n) === 0n));
    const { bytes, info } = await readWorkspaceRegularFile(root, rel, { maxBytes: MAX_FILE, quiescent: access.live }, expected);
    check(isUtf8(bytes) && safeText(bytes.toString("utf8"), access));
    return { bytes, hash: digest(bytes), stat: info };
}
async function nestedProject(folder) {
    for (const marker of [".git", ".hg", ".svn", ".bzr"]) {
        if (await lstatIfPresent(path.join(folder, marker)))
            return true;
    }
    return false;
}
/** No names are ever returned for excluded files. Do not descend into nested repositories. */
export async function scanTexts(root, access) {
    const files = new Map();
    const dirs = new Set();
    let total = 0, entries = 0, skipped = 0, inspected = 0;
    const visit = async (dir, parent) => {
        check(access.live(), "busy");
        const full = path.join(root, dir);
        const before = await folderId(full);
        if (dir && await nestedProject(full)) {
            skipped++;
            return;
        }
        const rules = await ignoreRules(root, dir, parent, access.live);
        const names = new Set();
        const stream = await opendir(full);
        for await (const item of stream) {
            check(++entries <= MAX_ENTRIES, "large");
            check(access.live(), "busy");
            const rel = dir ? dir + "/" + item.name : item.name;
            const folder = item.isDirectory();
            if ((!folder && !item.isFile()) || !permittedName(rel, folder) || !safeText(rel, access) || ignoredEntry(rules, rel, folder)) {
                skipped++;
                continue;
            }
            const key = canonicalKey(rel, "win32");
            check(!names.has(key));
            names.add(key);
            if (folder) {
                dirs.add(rel);
                await visit(rel, rules);
                continue;
            }
            const stat = await lstat(path.join(root, rel), { bigint: true });
            if (stat.size > BigInt(MAX_FILE)) {
                skipped++;
                continue;
            }
            inspected += Number(stat.size);
            check(inspected <= MAX_TOTAL * 2, "large");
            const file = await plainFile(root, rel, stat, access).catch(() => undefined);
            if (!file) {
                skipped++;
                continue;
            }
            total += file.bytes.length;
            check(files.size < MAX_FILES && total <= MAX_TOTAL, "large");
            files.set(rel, file);
        }
        check(await folderId(full) === before, "conflict");
    };
    await visit("", []);
    return { files, dirs, skipped };
}
/** Validate every existing component. Missing parents are allowed only for a new file.
 * Re-evaluate the project's ignore rules even for names introduced in a copy. */
async function parentFor(root, rel, access, create) {
    check(permittedName(rel) && safeText(rel, access));
    let base = "";
    let inherited = [];
    const parts = rel.split("/");
    for (const [i, part] of parts.entries()) {
        check(access.live(), "busy");
        const full = path.join(root, base);
        await folderId(full);
        if (base)
            check(!await nestedProject(full));
        inherited = await ignoreRules(root, base, inherited, access.live);
        const folder = i < parts.length - 1;
        base = base ? base + "/" + part : part;
        check(!ignoredEntry(inherited, base, folder));
        const dir = path.join(root, base);
        const exists = await lstatIfPresent(dir);
        if (exists) {
            check((folder ? exists.isDirectory() : exists.isFile()) && await projectRoot(dir) === dir);
            continue;
        }
        if (!folder)
            return false;
        if (!create) {
            const remaining = parts.slice(i + 1);
            for (const [n, next] of remaining.entries()) {
                base += "/" + next;
                check(!ignoredEntry(inherited, base, n < remaining.length - 1));
            }
            return false;
        }
        check(access.live(), "busy");
        await mkdir(dir, { mode: 0o700 });
    }
    return true;
}
/** Candidate names are generated here. A collision, ignored name or symlink is never read. */
export async function spareName(root, rel, index, access, taken) {
    const end = rel.lastIndexOf(".");
    const letter = "ABC"[index - 1];
    if (end < 1 || !letter)
        return;
    for (let n = 1; n <= 12; n++) {
        check(access.live(), "busy");
        const name = rel.slice(0, end) + "-" + letter + (n > 1 ? "-" + n : "") + rel.slice(end);
        if (taken(name) || !permittedName(name) || !safeText(name, access))
            continue;
        const occupied = await parentFor(root, name, access, false).catch(() => true);
        if (!occupied)
            return name;
    }
}
/** Missing is distinct from opaque, ignored, or no longer safe. */
export async function textAt(root, rel, access) {
    if (!await parentFor(root, rel, access, false))
        return undefined;
    return plainFile(root, rel, await lstat(path.join(root, rel), { bigint: true }), access);
}
/** Build only in a freshly minted copy. The files are independent inodes, never links to the original. */
export async function fillCopy(root, files, live) {
    const made = new Set();
    for (const [rel, file] of files) {
        check(live(), "busy");
        check(permittedName(rel));
        let dir = root;
        for (const component of rel.split("/").slice(0, -1)) {
            dir = path.join(dir, component);
            if (made.has(dir))
                continue;
            check(await confirmParentInside(root, dir));
            await mkdir(dir, { mode: 0o700 });
            await folderId(dir, true);
            made.add(dir);
        }
        const dest = path.join(root, rel);
        check(await confirmParentInside(root, dest));
        const fd = await open(dest, "wx", 0o600);
        try {
            await fd.writeFile(file.bytes);
        }
        finally {
            await fd.close();
        }
    }
}
/** Stage a privately owned inode beside the destination, then check the exact preimage again.
 * Use an exclusive link for a creation so even a concurrent new name is never replaced. */
export async function publishText(root, rel, from, to, access) {
    check(access.live(), "busy");
    const dest = path.join(root, rel);
    const existing = await parentFor(root, rel, access, !from);
    check(existing === !!from && await confirmParentInside(root, dest), "conflict");
    const tmp = path.join(path.dirname(dest), ".fv-parallel-" + randomBytes(16).toString("hex") + ".tmp");
    const flags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0);
    const handle = await open(tmp, flags, 0o600);
    let staged;
    try {
        try {
            staged = await handle.stat({ bigint: true });
            await handle.writeFile(to.bytes);
            if (from && process.platform !== "win32")
                await handle.chmod(Number(from.stat.mode & 511n));
            await handle.sync();
        }
        finally {
            await handle.close();
        }
        // On Windows a close can finalize file times. Compare the ID of the created inode and
        // capture the final stat only after closing the writable handle.
        const stagedName = path.relative(root, tmp).split(path.sep).join("/");
        const checked = await readWorkspaceRegularFile(root, stagedName, { quiescent: access.live, maxBytes: MAX_FILE });
        check(checked.info.dev === staged.dev && checked.info.ino === staged.ino && checked.bytes.equals(to.bytes), "conflict");
        const current = await textAt(root, rel, access);
        check(from ? current && from.hash === current.hash && sameRegularFile(from.stat, current.stat) : !current, "conflict");
        check(await confirmParentInside(root, dest), "conflict");
        check(access.live(), "busy");
        // Stay on the same event-loop turn for the final identity checks and publication. The parent
        // lock serializes other Freevibe approvals even across separate desktop processes.
        check(sameRegularFile(checked.info, lstatSync(tmp, { bigint: true })), "conflict");
        if (from) {
            check(sameRegularFile(from.stat, lstatSync(dest, { bigint: true })), "conflict");
            renameSync(tmp, dest);
        }
        else
            linkSync(tmp, dest);
    }
    finally {
        if (await confirmParentInside(root, dest)) {
            const current = await lstatIfPresent(tmp);
            if (staged && current?.isFile() && current.dev === staged.dev && current.ino === staged.ino)
                await rm(tmp, { force: true });
        }
    }
}
