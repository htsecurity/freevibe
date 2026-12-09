/**
 * One file's diff on the §7.5 review card (web spec §7.5 step 3, P64 "a diff per file"). The page names
 * the file only by the open `confirm/sandbox-apply` prompt and the index that card showed, never by a
 * path (F13), so it can only see a file the review listed. Both sides are read with the copy's
 * no-follow walk (copy-read.ts: no link anywhere, the handle is the walked file) while nothing in the VM
 * can write the copy (the quiescence hold), each capped at FILE_DIFF_MAX_BYTES; a binary or unreadable
 * side answers `unavailable` with why. The caller redacts the result before it leaves the process.
 */
import { realpath } from "node:fs/promises";
import { buildFileDiff } from "../../agent/diff.js";
import { readTreeFileNoFollow } from "../../agent/sandbox/copy-read.js";
/** Each side of a file diff is read up to this size; a larger one is not shown. */
export const FILE_DIFF_MAX_BYTES = 256 * 1024;
/** The entry `index` of the open review card `promptId`, if both exist. */
export function reviewEntryOf(pending, promptId, index) {
    const prompt = pending.find((candidate) => candidate.id === promptId && candidate.kind === "confirm/sandbox-apply");
    return prompt?.detail?.applyReview?.entries.find((entry) => entry.index === index);
}
const decoder = new TextDecoder("utf-8", { fatal: false });
/** One side: absent when it should be (added on the host, deleted in the copy), else its text. */
async function side(root, rel, expected) {
    if (!expected)
        return { ok: true, text: undefined };
    const bytes = await readTreeFileNoFollow(root, rel, { maxBytes: FILE_DIFF_MAX_BYTES + 1 }).catch(() => undefined);
    if (bytes === undefined)
        return { ok: false, reason: "unreadable" };
    if (bytes.length > FILE_DIFF_MAX_BYTES)
        return { ok: false, reason: "too-large" };
    if (bytes.includes(0))
        return { ok: false, reason: "binary" };
    return { ok: true, text: decoder.decode(bytes) };
}
/** The diff of one reviewed entry: the project's bytes before, the copy's after. */
export async function applyFileDiff(projectRoot, copy, entry) {
    const root = await realpath(projectRoot);
    const held = await copy.whileQuiescent(async () => {
        const before = await side(root, entry.path, entry.kind !== "added");
        const after = await side(copy.root, entry.path, entry.kind !== "deleted");
        return { before, after };
    });
    if (!held.ok)
        return { status: "sandbox-busy" };
    const { before, after } = held.value;
    if (!before.ok)
        return { status: "unavailable", path: entry.path, reason: before.reason };
    if (!after.ok)
        return { status: "unavailable", path: entry.path, reason: after.reason };
    return { status: "ok", diff: buildFileDiff(entry.path, before.text, after.text ?? "") };
}
