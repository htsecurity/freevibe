/**
 * Killing a command and everything it started (spec §5.4, T15), on Esc, timeout and app exit.
 *
 * POSIX: commands start in their own process group (run.ts spawns them detached), so SIGTERM goes to
 * the whole group, then SIGKILL after 2 s if anything in it is still alive. Windows:
 * `%SystemRoot%\System32\taskkill.exe /PID <pid> /T /F`, started by absolute path with no shell.
 * Process starting is injected by run.ts, the only file under src/agent that may start one (A13.3).
 */
import path from "node:path";
export const KILL_GRACE_MS = 2_000;
/** taskkill by absolute path; C:\Windows when SystemRoot is missing or not absolute. */
export function taskkillPath(systemRoot) {
    const root = systemRoot && path.win32.isAbsolute(systemRoot) && /^[A-Za-z]:/.test(systemRoot) ? systemRoot : "C:\\Windows";
    return path.win32.join(root, "System32", "taskkill.exe");
}
const taskkillArgs = (pid) => ["/PID", String(pid), "/T", "/F"];
/** Sends a signal to the group, ignoring a group that is already gone. */
function signalGroup(deps, pid, signal) {
    try {
        deps.signal(-pid, signal);
    }
    catch {
        // ESRCH: nothing left to kill.
    }
}
/** Whether anything is left in the command's process group (POSIX). */
export function groupAlive(deps, pid) {
    try {
        deps.signal(-pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
/** Kills the command's whole tree; resolves when the last signal has been sent (or taskkill has finished). */
export function killTree(pid, deps) {
    if (deps.platform === "win32") {
        return new Promise((resolve) => {
            deps.execFile(taskkillPath(deps.systemRoot), taskkillArgs(pid), { windowsHide: true }, () => resolve());
        });
    }
    signalGroup(deps, pid, "SIGTERM");
    return new Promise((resolve) => {
        setTimeout(() => {
            if (groupAlive(deps, pid))
                signalGroup(deps, pid, "SIGKILL");
            resolve();
        }, deps.graceMs ?? KILL_GRACE_MS);
    });
}
/** Synchronous kill for app exit, when no timer will fire again: SIGKILL to the group, or taskkill. */
export function killTreeNow(pid, deps) {
    if (deps.platform === "win32") {
        try {
            deps.execFileSync(taskkillPath(deps.systemRoot), taskkillArgs(pid), { windowsHide: true, stdio: "ignore" });
        }
        catch {
            // The tree is already gone, or taskkill failed: nothing more can be done at exit.
        }
        return;
    }
    signalGroup(deps, pid, "SIGKILL");
}
