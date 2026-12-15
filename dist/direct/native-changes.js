import { buildFileDiff } from "../agent/diff.js";
import { snapshot, unavailable } from "../guardian/snapshot.js";
/** Only active for consented native clients. Describe edits seen during the turn, without
 * assuming who made them. Reuse Guardian's scoped, local-only reader. No git, export, undo
 * or file write. A disappearing/opaque directory is never presented as deleted content. */
export async function collectNativeChanges(before, redact) {
    const after = await snapshot(before.root, before);
    const records = [];
    let budget = 280_000;
    let partial = before.partial || after.partial || before.otherFiles !== after.otherFiles;
    for (const name of new Set([...before.files.keys(), ...after.files.keys()])) {
        const a = before.files.get(name), b = after.files.get(name);
        if (a?.text === b?.text)
            continue;
        if (records.length >= 48 || budget <= 0) {
            partial = true;
            break;
        }
        if (!a && (before.cut || unavailable(before, name)) || !b && (after.cut || unavailable(after, name)) ||
            redact(name) !== name || /[\p{Cf}\p{Cc}]/u.test(name)) {
            partial = true;
            continue;
        }
        const size = (a?.text.length ?? 0) + (b?.text.length ?? 0);
        if (size > Math.min(140_000, budget)) {
            partial = true;
            continue;
        }
        const old = a ? redact(a.text) : undefined, now = b ? redact(b.text) : "";
        if (old === now)
            continue;
        if ((old?.split("\n").length ?? 0) + now.split("\n").length > 5500) {
            partial = true;
            continue;
        }
        records.push(buildFileDiff(name, old, now));
        budget -= size;
    }
    return { records, partial };
}
/** A completed native tool is not proof of an edit. On small projects check the
 * same bounded files as the final diff, at most eight times, with no background
 * polling and no file contents crossing into the activity stream. */
export function followNativeEdits(base, redact, report) {
    let pending;
    let closed = false, until = 0, attempts = 0, last = 0;
    return {
        onBoard(board) {
            if (closed || board.state !== "running" || attempts >= 8 || base.cut || base.files.size > 360 || base.skipped > 800)
                return;
            const done = board.nodes.reduce((id, n) => n.source !== "freevibe" && n.state === "done" && (n.kind === "write" || n.kind === "command") ? Math.max(id, n.id) : id, 0);
            if (done <= last || pending || Date.now() < until)
                return;
            attempts++;
            last = done;
            until = Date.now() + 2500;
            pending = collectNativeChanges(base, redact).then(({ records, partial }) => {
                if (!closed)
                    report(records.map(record => record.path), partial);
            }).catch(() => undefined).finally(() => { pending = undefined; });
        },
        async stop() { closed = true; await pending; },
    };
}
