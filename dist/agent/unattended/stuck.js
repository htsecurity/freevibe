import { createHash } from "node:crypto";
import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";
const ENTRY_CAP = 70_000;
const GROWTH_CAP_BYTES = 1024 ** 3;
const IDLE_STEP_CAP = 12;
const COMMAND_REPEAT_CAP = 5;
/**
 * Check growth and return a fingerprint of entry metadata. Only directories are traversed.
 * Commands can change files without emitting a tool diff, so consecutive steps compare this value.
 */
export async function copyFingerprint(root, baselineBytes) {
    const byteLimit = baselineBytes + GROWTH_CAP_BYTES;
    let entries = 0;
    let bytes = 0;
    const folders = [root];
    const signatures = [];
    try {
        if (!(await lstat(root)).isDirectory())
            return undefined;
        for (const folder of folders) {
            const dir = await opendir(folder);
            for await (const entry of dir) {
                const path = join(folder, entry.name);
                const info = await lstat(path, { bigint: true });
                entries += 1;
                bytes += Number(info.size);
                if (entries > ENTRY_CAP || bytes > byteLimit)
                    return undefined;
                if (info.isDirectory())
                    folders.push(path);
                signatures.push(createHash("sha256").update(path).update(`\0${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`).digest("hex"));
            }
        }
        return createHash("sha256").update(signatures.sort().join("")).digest("hex");
    }
    catch {
        // An unreadable or moving copy cannot be checked within these bounds.
        return undefined;
    }
}
/** Replays the same completed step and command observations the live host records. */
export class StuckDetector {
    #hasStep = false;
    #madeProgress = false;
    #idleSteps = 0;
    #stuck = false;
    #commands = new Map();
    get stopped() {
        return this.#stuck;
    }
    observe(event) {
        switch (event.k) {
            case "step":
                if (this.#hasStep)
                    this.#idleSteps = this.#madeProgress || event.changed === true ? 0 : this.#idleSteps + 1;
                this.#hasStep = true;
                this.#madeProgress = false;
                this.#stuck ||= this.#idleSteps >= IDLE_STEP_CAP;
                break;
            case "tool":
                this.#madeProgress ||= event.changed === true;
                break;
            case "command": {
                const key = event.identity ?? event.command;
                const outcomes = this.#commands.get(key) ?? new Map();
                this.#madeProgress ||= outcomes.size === 0;
                const times = (outcomes.get(event.exitCode) ?? 0) + 1;
                outcomes.set(event.exitCode, times);
                this.#commands.set(key, outcomes);
                this.#stuck ||= event.diskGuard === true || times >= COMMAND_REPEAT_CAP;
                break;
            }
        }
    }
}
