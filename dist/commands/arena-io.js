/**
 * Everything `freevibe arena` touches outside itself, behind one interface so tests drive it with the
 * offline gateway and fake streams: the folder and trust gate, the gateway and model list, the terminal,
 * signals and the clock. `systemArenaIo()` is the real one.
 */
import { startEmbeddedGateway } from "../agent/gateway/embedded.js";
import { startArena } from "../arena/index.js";
import { readAppState, trustProject } from "../app/app-state.js";
import { inspectFolder } from "../app/trust.js";
import { freevibePaths } from "../lib/paths.js";
import { confirmOrInterrupt, isInteractive, openUrl } from "../lib/term.js";
import { discoverAllReadyModels } from "../providers/live-catalog.js";
function onInterrupt(handler) {
    process.on("SIGINT", handler);
    process.on("SIGTERM", handler);
    return () => {
        process.off("SIGINT", handler);
        process.off("SIGTERM", handler);
    };
}
export function systemArenaIo() {
    return {
        stdout: process.stdout,
        stderr: process.stderr,
        env: process.env,
        platform: process.platform,
        cwd: () => process.cwd(),
        interactive: isInteractive,
        confirm: (question) => confirmOrInterrupt(question, false),
        now: Date.now,
        folder: (cwd) => inspectFolder(cwd, true),
        appState: readAppState,
        trust: trustProject,
        gateway: async (state) => {
            const local = { numCtx: state.localNumCtx, thinking: state.thinking };
            const gateway = await startEmbeddedGateway({ local });
            return { gateway, close: () => gateway.close(), laneGateway: (shared) => startEmbeddedGateway({ load: async () => shared.runtime(), local }) };
        },
        liveModels: (gateway) => discoverAllReadyModels(gateway.runtime(), { localInfo: gateway.localInfo(), marketCacheDir: freevibePaths().cache }).catch(() => []),
        startArena,
        openUrl,
        onInterrupt,
        waitForInterrupt: () => new Promise((resolve) => {
            const remove = onInterrupt(() => {
                remove();
                resolve();
            });
        }),
        exit: (code) => {
            process.exit(code);
        },
    };
}
