/**
 * SC-18 audit log: `~/.freevibe/app-audit.jsonl`, one JSON line per event, file 0600 in a 0700 folder,
 * rotated to `.1` at 5 MB. Every string loses terminal sequences, passes the plane's redactor and loses
 * any control character left. A write
 * that fails is reported to `onError` and never breaks the request it records.
 */
import { appendFile, chmod, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { stripControl, stripTerminal } from "../lib/sanitize.js";
export const AUDIT_MAX_BYTES = 5 * 1024 * 1024;
function cleanFields(fields, redact) {
    return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === "string" ? stripControl(redact(stripTerminal(value))) : value]));
}
async function sizeOf(file) {
    try {
        return (await stat(file)).size;
    }
    catch {
        return 0;
    }
}
export function createAuditLog(options) {
    const clock = options.clock ?? Date.now;
    const maxBytes = options.maxBytes ?? AUDIT_MAX_BYTES;
    let queue = Promise.resolve();
    async function append(line) {
        await mkdir(dirname(options.file), { recursive: true, mode: 0o700 });
        if ((await sizeOf(options.file)) + Buffer.byteLength(line) > maxBytes)
            await rename(options.file, `${options.file}.1`).catch(() => undefined);
        await appendFile(options.file, line, { mode: 0o600 });
        await chmod(options.file, 0o600);
    }
    return {
        write(event, fields) {
            const line = `${JSON.stringify({ at: clock(), event, ...cleanFields(fields, options.redact) })}\n`;
            queue = queue.then(() => append(line)).catch((error) => options.onError?.(error));
            return queue;
        },
        flush: () => queue,
    };
}
/** SC-18: a project's sandbox turned on or off, or changed its network (the desk's own outcomes). */
export function auditSandbox(audit, pid, line) {
    void audit.write(line.event, { pid, ...line.fields });
}
/** SC-18: a mode change is audited when it turns the session to Auto, Full or Accept all (the modes that run unasked). */
export function auditModeChange(audit, pid, change) {
    if (change.to !== "auto" && change.to !== "full" && change.to !== "accept-all")
        return;
    void audit.write("mode.change", { pid, from: change.from, to: change.to, via: change.via, by: change.by ?? "unknown" });
}
