import { spawn } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { isInsideRoot } from "../agent/fs/confine.js";
import { windowsClientEnv } from "./installed.js";
import { workflowJournal } from "./workflow-journal.js";
import { answers } from "./events.js";
/** A tool receives its own sign-in from its standard home. Never inherit provider keys, URLs or project configuration. */
export function clientEnv(tool) {
    return {
        ...(process.env.CLAUDE_CODE_DISABLE_WORKFLOWS === "1" ? { CLAUDE_CODE_DISABLE_WORKFLOWS: "1" } : {}),
        ...(/^muse(?:-bin-[\d.R-]+)?(?:\.exe)?$/iu.test(basename(tool))
            ? { MUSE_NO_AUTO_UPDATE: "1", MUSE_CONTRIBUTOR_MODE: "0" } : {}),
        HOME: homedir(), USERPROFILE: homedir(), LANG: "en_US.UTF-8", NO_COLOR: "1",
        ...(process.platform === "win32"
            ? windowsClientEnv(process.env, process.execPath, tool, tmpdir())
            : { PATH: [dirname(process.execPath), dirname(tool), "/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"].join(delimiter) }),
    };
}
/** A separate empty working directory per invocation. Login is handled entirely by the native binary.
 * This module has no API, HTTP client, fallback provider, key store or access to the user's chat logs. */
export async function run(op) {
    const isolated = op.nativeProject === undefined ? await mkdtemp(join(tmpdir(), "fv-direct-")) : undefined;
    const cwd = isolated ?? op.nativeProject;
    const grouped = isolated === undefined && process.platform !== "win32";
    try {
        if (!cwd || op.signal.aborted)
            return null;
        if (isolated !== undefined) {
            if (op.project && isInsideRoot(op.project, await realpath(cwd)))
                return null;
        }
        else if (!op.project || op.project !== cwd || await realpath(cwd) !== cwd)
            return null;
        if (op.startedIn && isolated)
            op.startedIn(await realpath(cwd));
        return await new Promise((resolve) => {
            const child = spawn(op.client, op.args, { cwd, detached: grouped, env: clientEnv(op.client), shell: false, windowsHide: true, stdio: "pipe" });
            let killed = false;
            const abort = () => {
                if (killed)
                    return;
                killed = true;
                child.stdin.destroy();
                child.stdout.destroy();
                child.stderr.destroy();
                if (grouped && child.pid) {
                    try {
                        process.kill(-child.pid, "SIGKILL");
                        return;
                    }
                    catch { /* The group may already have exited. */ }
                }
                child.kill("SIGKILL");
            };
            const timer = op.ms === null ? undefined : setTimeout(abort, op.ms);
            const end = (code) => {
                clearTimeout(timer);
                op.signal.removeEventListener("abort", abort);
                resolve(killed || op.signal.aborted ? null : code);
            };
            child.once("error", () => end(null));
            child.once("close", end);
            child.stdin.on("error", () => undefined);
            for (const [pipe, accept] of [[child.stdout, op.out], [child.stderr, op.err]]) {
                pipe.on("error", abort);
                pipe.setEncoding("utf8");
                pipe.on("data", (data) => { if (accept && !accept(data))
                    abort(); });
            }
            op.signal.addEventListener("abort", abort, { once: true });
            if (op.signal.aborted)
                abort();
            else
                child.stdin.end(op.input ?? "");
        });
    }
    finally {
        if (isolated !== undefined)
            await rm(isolated, { recursive: true, force: true });
    }
}
/** Both direct chats and reviews consume the exact same bounded JSON stream. */
export async function exchange(op, who, progress = () => { }, work, say) {
    const journal = who === "claude" && work && !op.nativeProject && op.args.includes("Workflow") ? workflowJournal(work) : undefined;
    const reply = answers(who, progress, op.nativeProject !== undefined, journal ? (row) => { work?.(row); journal.event(row); } : work, say);
    try {
        const code = await run({ ...op, startedIn: journal?.cwd, out: chunk => reply.add(chunk) });
        return code === 0 && !op.signal.aborted ? reply.finish() : undefined;
    }
    finally {
        await journal?.close();
    }
}
