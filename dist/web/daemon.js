/**
 * The app plane as `serve`/`start` mount it (web spec SC-2, SC-18, SC-20, D13): the plane itself, its
 * meta features, and the 0600 `app-mint-<port>.json` written after the bind and removed on shutdown.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { detectEngine } from "../agent/sandbox/engine/detect.js";
import { createHostSpawner } from "../agent/sandbox/host-spawn.js";
import { appMintPath, removeAppMint, writeAppMint } from "../lib/app-mint.js";
import { freevibeHome } from "../lib/paths.js";
import { launchRunDir } from "./launch/system.js";
import { webShellSetting } from "./project/shell-run.js";
import { createAppPlane } from "./plane.js";
async function sandboxEngine() {
    try {
        const detection = await detectEngine({ spawner: createHostSpawner({ projectRoots: [] }), platform: process.platform, arch: process.arch, home: homedir(), freevibeHome: freevibeHome() });
        if (!detection.ok)
            return "none";
        return detection.engine.kind.startsWith("colima") ? "colima" : "docker";
    }
    catch {
        return "none";
    }
}
/** Features are detected once per process (the engine probe spawns programs); `webShell` is read live (D22). */
function cachedFeatures(native) {
    let features;
    return async () => {
        features ??= sandboxEngine().then((engine) => ({ nativePicker: native || process.platform === "darwin", sandboxEngine: engine, webShell: true }));
        const detected = await features;
        return { ...detected, webShell: await webShellSetting().catch(() => true) };
    };
}
export function createDaemonPlane(options) {
    return createAppPlane({
        version: options.version,
        auditFile: join(freevibeHome(), "app-audit.jsonl"),
        gatewayToken: options.gatewayToken,
        rotateGatewayToken: options.rotateGatewayToken,
        lang: options.lang,
        features: cachedFeatures(options.picker !== undefined),
        desktopDrafts: options.desktopDrafts === true,
        ...(options.picker ? { picker: options.picker } : {}),
        log: options.log,
        extraSecrets: () => [...Object.values(options.keys).map((key) => key.value), ...Object.values(options.liveKeys?.() ?? {}).map((key) => key.value), ...options.retiredGatewayTokens()],
        runDir: launchRunDir(),
        ...(options.admin !== undefined ? { admin: options.admin } : {}),
    });
}
/** Writes app-mint-<port>.json for the bound port; the returned function removes it (if still ours). */
export async function publishMintRecord(plane, port, origin) {
    const file = appMintPath(port);
    await writeAppMint({ pid: process.pid, port, instanceId: plane.instanceId, appOrigin: origin, mintSecret: plane.auth.mintSecret }, file);
    return () => removeAppMint(process.pid, file);
}
