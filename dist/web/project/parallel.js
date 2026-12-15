/** A review is local and inert. Only a short-lived, single-use token, bound to an app session,
 * copy, file and both versions, can publish a selected text change. Never apply a deletion. */
import { randomBytes } from "node:crypto";
import { buildFileDiff } from "../../agent/diff.js";
import { check, folderId, publishText, scanTexts, spareName, textAt } from "./parallel-files.js";
import { acknowledge } from "./parallel-store.js";
const EXPIRES = 10 * 60_000;
const LIMIT = 64;
const BUDGET = 320_000;
function preview(path, before, after) {
    const prior = before?.bytes.toString("utf8");
    const next = after.bytes.toString("utf8");
    if (!next.length || (prior?.split("\n").length ?? 0) + next.split("\n").length > 5000)
        return undefined;
    const file = buildFileDiff(path, prior, next);
    return file.lines.length ? file : undefined;
}
function renderDiff(file) {
    const lines = [];
    let old = 0, current = 0;
    for (const line of file.lines) {
        const gap = line.line - (line.kind === "remove" ? old : current) - 1;
        if (gap > 0) {
            old += gap;
            current += gap;
            lines.push("@@ -" + (old + 1) + " +" + (current + 1) + " @@");
        }
        if (line.kind !== "add")
            old++;
        if (line.kind !== "remove")
            current++;
        lines.push((line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  ") + line.text);
    }
    return lines.join("\n");
}
export class ParallelReviews {
    now;
    tickets = new Map();
    constructor(now = Date.now) {
        this.now = now;
    }
    take(owner, pid, token) {
        const entry = this.tickets.get(token);
        check(entry && entry.owner === owner && entry.pid === pid, "conflict");
        this.tickets.delete(token);
        check(entry.until > this.now(), "conflict");
        return entry;
    }
    issue(entry) {
        const token = randomBytes(32).toString("base64url");
        const oldest = this.tickets.keys().next();
        if (this.tickets.size >= 512 && !oldest.done)
            this.tickets.delete(oldest.value);
        this.tickets.set(token, entry);
        return token;
    }
    async review(owner, copy, parent, access) {
        const { pid, root, manifest } = copy;
        const { parentPid, parentId, copyId } = manifest;
        for (const [key, ticket] of this.tickets) {
            if (ticket.until <= this.now() || (ticket.owner === owner && ticket.pid === pid))
                this.tickets.delete(key);
        }
        check(await folderId(root, true) === copyId && await folderId(parent) === parentId, "missing");
        const base = new Map(manifest.files.map(item => [item.path, item.hash]));
        const snapshot = await scanTexts(root, access);
        let remaining = BUDGET, skipped = snapshot.skipped;
        const changes = [];
        for (const path of new Set([...snapshot.files.keys(), ...base.keys()])) {
            check(access.live(), "busy");
            const next = snapshot.files.get(path);
            const initial = base.get(path);
            if (next?.hash === initial)
                continue;
            if (changes.length >= LIMIT || remaining <= 0 || access.redact(path) !== path) {
                skipped++;
                continue;
            }
            if (!next) {
                // An unreadable, hidden or now linked file is not proof of deletion.
                try {
                    if (!await textAt(root, path, access))
                        changes.push({ path, kind: "delete", conflict: false });
                }
                catch { /* The walker already counted the excluded entry. */ }
                continue;
            }
            const kind = initial ? "edit" : "add";
            let before;
            try {
                before = await textAt(parent, path, access);
            }
            catch {
                changes.push({ path, kind, conflict: true });
                continue;
            }
            if (before?.hash === next.hash)
                continue;
            if (before?.hash !== initial) {
                const conflict = { path, kind, conflict: true };
                // Only independently created plain-text files qualify. An existing edited file, a
                // deletion, ignored data, a link or an unknown base never grants a replacement.
                if (kind === "add" && before && before.bytes.length + next.bytes.length <= remaining && preview(path, undefined, next)) {
                    const original = before.bytes.toString("utf8"), proposal = next.bytes.toString("utf8");
                    if (access.redact(original) === original && access.redact(proposal) === proposal) {
                        conflict.compare = { original, proposal };
                        remaining -= before.bytes.length + next.bytes.length;
                        const candidate = await spareName(parent, path, manifest.index, access, s => base.has(s) || snapshot.files.has(s));
                        if (candidate)
                            conflict.compare.saveAs = { path: candidate, token: this.issue({
                                    owner, pid, parentPid, copyId, path, before: undefined, after: next.hash, until: this.now() + EXPIRES, keep: { path: candidate, original: before.hash }
                                }) };
                    }
                }
                changes.push(conflict);
                continue;
            }
            const file = preview(path, before, next);
            if (!file) {
                skipped++;
                continue;
            }
            const diff = renderDiff(file);
            if (Buffer.byteLength(diff) > remaining || access.redact(diff) !== diff) {
                skipped++;
                continue;
            }
            remaining -= Buffer.byteLength(diff);
            const token = this.issue({ owner, pid, parentPid, copyId, path, before: initial, after: next.hash, until: this.now() + EXPIRES });
            changes.push({ path, kind, conflict: false, token, diff });
        }
        check(access.live(), "busy");
        return { parentPid, changes, skipped };
    }
}
/** Caller holds the parent lock. A stale copy, changed target, expired owner, or a new turn on
 * either side invalidates the approval. Send the exact accepted diff to the project's history. */
export async function publishReviewed(copy, parent, approved, access, beforeWrite) {
    const { manifest, root } = copy;
    const { path } = approved;
    check(copy.pid === approved.pid && manifest.copyId === approved.copyId && manifest.parentPid === approved.parentPid &&
        manifest.files.find(f => f.path === path)?.hash === approved.before, "conflict");
    check(await folderId(root, true) === manifest.copyId && await folderId(parent) === manifest.parentId, "missing");
    const target = approved.keep?.path ?? path;
    const unchanged = async () => !approved.keep || (target !== path && approved.before === undefined && !manifest.files.some(f => f.path === target)
        && (await textAt(parent, path, access))?.hash === approved.keep.original);
    check(await unchanged(), "conflict");
    const from = await textAt(parent, target, access);
    const to = await textAt(root, path, access);
    check(to && from?.hash === approved.before && to.hash === approved.after, "conflict");
    const diff = preview(target, from, to);
    check(diff && access.live(), "conflict");
    await beforeWrite();
    check(access.live(), "busy");
    check(await folderId(root, true) === manifest.copyId && await folderId(parent) === manifest.parentId &&
        (await textAt(root, path, access))?.hash === approved.after, "conflict");
    check(await unchanged(), "conflict");
    await publishText(parent, target, from, to, access);
    // A sibling copy is not a new baseline for the conflicting name.
    if (approved.keep)
        return diff;
    // A failure saving ancillary metadata must not report a successful write as a failed one.
    // The old baseline will refuse any future overwrite, and the next review omits equal files.
    await acknowledge(copy, path, to.hash).catch(() => undefined);
    return diff;
}
