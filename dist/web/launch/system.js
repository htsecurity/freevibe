/** The real process spawner and opener for the launch flow (tests inject a spy instead). */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { appMintPath, readAppMint, removeAppMint } from "../../lib/app-mint.js";
import { createOwnerCheck } from "../../lib/loopback-owner.js";
import { freevibeHome } from "../../lib/paths.js";
import { out } from "../../lib/term.js";
export const systemSpawn = (command, args) => {
    const child = spawn(command, [...args], { stdio: ["pipe", "ignore", "ignore"], detached: true });
    return {
        stdin: child.stdin,
        once: (event, listener) => {
            if (event === "spawn")
                child.once("spawn", () => listener());
            else
                child.once("error", (error) => listener(error));
        },
        unref: () => child.unref(),
    };
};
export function launchRunDir() {
    return join(freevibeHome(), "run");
}
export function systemOpener() {
    return { platform: process.platform, spawn: systemSpawn, runDir: launchRunDir() };
}
/**
 * An uncached owner check: `freevibe web` asks once before it may start the daemon and again before the
 * mint, and the process-wide 30 s cache would keep answering `none` for the daemon it just started.
 */
const freshOwner = (host, port) => createOwnerCheck()(host, port);
/** The real dependencies of `openWebPanel`: the mint record, the listener owner, the system opener. */
export function systemPanelDeps(options) {
    return {
        readMint: (port) => readAppMint(appMintPath(port), port),
        removeMint: (record) => removeAppMint(record.pid, appMintPath(record.port)),
        answersAsFreevibe: options.answersAsFreevibe,
        ensureDaemon: options.ensureDaemon,
        owner: freshOwner,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        print: (line) => out.line(line),
        opener: systemOpener(),
        lang: () => options.lang,
    };
}
