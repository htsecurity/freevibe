import { readClaudePlan } from "./claude-plan.js";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { freevibePaths } from "../lib/paths.js";
import { localBalances, newer } from "./limits.js";
const target = (name, dir) => join(dir, "claude-" + name + ".json");
const bands = ["session", "week"];
/** A version of Claude may report only one window per event. Store each as a separate numeric reading. */
export async function saveClaude(data, dir = freevibePaths().usageDir, now = Date.now()) {
    const clean = localBalances(data, now);
    if (!clean)
        return;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const band of bands) {
        const value = clean[band];
        if (!value)
            continue;
        const dest = target(band, dir);
        const tmp = dest + "." + randomBytes(12).toString("hex");
        try {
            await writeFile(tmp, JSON.stringify({ [band]: value }) + "\n", { mode: 0o600, flag: "wx" });
            await rename(tmp, dest);
        }
        finally {
            await rm(tmp, { force: true });
        }
    }
}
export async function readClaude(dir = freevibePaths().usageDir, now = Date.now(), signal) {
    if (signal) {
        const plan = await readClaudePlan(signal).catch(() => undefined);
        // A live report is authoritative, including its omissions. Never graft an older account onto it.
        if (plan)
            return plan;
    }
    let latest = {};
    for (const key of bands) {
        try {
            const file = await open(target(key, dir), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
                const info = await file.stat();
                if (info.isFile() && info.size <= 512) {
                    const buf = Buffer.alloc(513);
                    const { bytesRead } = await file.read(buf, 0, 513, 0);
                    const item = bytesRead <= 512 ? localBalances(JSON.parse(buf.toString("utf8", 0, bytesRead)), now)?.[key] : undefined;
                    if (item)
                        latest = newer(latest, { [key]: item });
                }
            }
            finally {
                await file.close();
            }
        }
        catch { /* No fresh local reading for this window. */ }
    }
    return latest;
}
// Double quoting via a shell is unsafe for spaces, quotes, $ expansions, backticks and globbing.
// The settings JSON is scoped to one invocation. Freevibe never changes an existing status line.
function quote(text) { return "'" + text.replaceAll("'", "'\"'\"'") + "'"; }
export function bridgeCommand(client, home = freevibePaths().home, exec = process.execPath, script = fileURLToPath(new URL("./status-bridge.js", import.meta.url))) {
    if (process.platform === "win32" || [client, home, exec, script].some(x => !x.startsWith("/") || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(x)))
        return;
    const command = "FREEVIBE_HOME=" + quote(home) + " " + quote(exec) + " " + quote(script);
    const settings = JSON.stringify({ statusLine: { type: "command", command } });
    return quote(client) + " --settings " + quote(settings);
}
