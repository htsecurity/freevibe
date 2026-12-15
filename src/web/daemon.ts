/**
 * The app plane as `serve`/`start` mount it (web spec SC-2, SC-18, SC-20, D13): the plane itself, its
 * meta features, and the 0600 `app-mint-<port>.json` written after the bind and removed on shutdown.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { detectEngine } from "../agent/sandbox/engine/detect.js";
import { createHostSpawner } from "../agent/sandbox/host-spawn.js";
import { appMintPath, removeAppMint, writeAppMint } from "../lib/app-mint.js";
import type { ResolvedKey } from "../lib/keys.js";
import { freevibeHome } from "../lib/paths.js";
import { launchRunDir } from "./launch/system.js";
import type { AdminOptions } from "./admin.js";
import { webShellSetting } from "./project/shell-run.js";
import type { FolderPicker } from "./fs-pick.js";
import { createAppPlane, type AppPlane } from "./plane.js";
import type { MetaFeatures, WireLang } from "./protocol.js";

export interface DaemonPlaneOptions {
  readonly version: string;
  readonly gatewayToken: () => string;
  /** F11: saves and swaps in a new gateway token (the daemon's token holder). */
  readonly rotateGatewayToken: () => Promise<unknown>;
  /** Tokens the holder retired, its own rotations and the ones it followed (S4-R2-02): kept redacted. */
  readonly retiredGatewayTokens: () => readonly string[];
  readonly lang: () => WireLang;
  readonly keys: Readonly<Record<string, ResolvedKey>>;
  /** S8: the keys of the latest runtime load, so a key saved after the start is redacted too. */
  readonly liveKeys?: () => Readonly<Record<string, ResolvedKey>>;
  readonly log: (line: string) => void;
  /** S8: providers, keys, settings, tools and Sistema (absent → those routes 404). */
  readonly admin?: AdminOptions;
  /** Optional, OS-owned dialog supplied by the standalone desktop host. */
  readonly picker?: FolderPicker;
  readonly desktopDrafts?: boolean;
}

async function sandboxEngine(): Promise<MetaFeatures["sandboxEngine"]> {
  try {
    const detection = await detectEngine({ spawner: createHostSpawner({ projectRoots: [] }), platform: process.platform, arch: process.arch, home: homedir(), freevibeHome: freevibeHome() });
    if (!detection.ok) return "none";
    return detection.engine.kind.startsWith("colima") ? "colima" : "docker";
  } catch {
    return "none";
  }
}

/** Features are detected once per process (the engine probe spawns programs); `webShell` is read live (D22). */
function cachedFeatures(native: boolean): () => Promise<MetaFeatures> {
  let features: Promise<MetaFeatures> | undefined;
  return async () => {
    features ??= sandboxEngine().then((engine) => ({ nativePicker: native || process.platform === "darwin", sandboxEngine: engine, webShell: true }));
    const detected = await features;
    return { ...detected, webShell: await webShellSetting().catch(() => true) };
  };
}

export function createDaemonPlane(options: DaemonPlaneOptions): AppPlane {
  return createAppPlane({
    version: options.version,
    auditFile: join(freevibeHome(), "app-audit.jsonl"),
    gatewayToken: options.gatewayToken,
    rotateGatewayToken: options.rotateGatewayToken,
    lang: options.lang,
    features: cachedFeatures(options.picker !== undefined),
    desktopDrafts: options.desktopDrafts===true,
    ...(options.picker ? { picker: options.picker } : {}),
    log: options.log,
    extraSecrets: () => [...Object.values(options.keys).map((key) => key.value), ...Object.values(options.liveKeys?.() ?? {}).map((key) => key.value), ...options.retiredGatewayTokens()],
    runDir: launchRunDir(),
    ...(options.admin !== undefined ? { admin: options.admin } : {}),
  });
}

/** Writes app-mint-<port>.json for the bound port; the returned function removes it (if still ours). */
export async function publishMintRecord(plane: AppPlane, port: number, origin: string): Promise<() => Promise<void>> {
  const file = appMintPath(port);
  await writeAppMint({ pid: process.pid, port, instanceId: plane.instanceId, appOrigin: origin, mintSecret: plane.auth.mintSecret }, file);
  return () => removeAppMint(process.pid, file);
}
